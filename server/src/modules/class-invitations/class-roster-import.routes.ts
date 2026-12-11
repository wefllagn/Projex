import { createHash } from 'node:crypto'
import { Prisma, type PrismaClient } from '@prisma/client'
import { Router, type RequestHandler } from 'express'
import type { Logger } from 'pino'
import { z } from 'zod'
import type { EmailClient } from '../../infrastructure/email/email.types.js'
import { createAccountSetupEmail } from '../../infrastructure/email/account-setup-email.js'
import { createRateLimiter } from '../../middleware/rate-limit.js'
import { requireJson } from '../../middleware/require-json.js'
import { AppError } from '../../shared/errors/app-error.js'
import { parseBoundedCsv } from '../../shared/csv/preview-csv.js'
import { successResponse } from '../../shared/http/response.js'
import { parseRequest } from '../../shared/http/validation.js'
import { requireActiveUser, requireRole } from '../auth/auth.authorization.js'
import { normalizedEmailSchema } from '../auth/auth.schemas.js'
import type { TokenService } from '../auth/auth.tokens.js'

const paramsSchema = z.object({ classId: z.uuid() }).strict()
const uploadSchema = z.object({ csv: z.string().min(1).max(262_144) }).strict()
const confirmSchema = uploadSchema.extend({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  stateFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
})
const nameSchema = z.string().trim().min(1).max(200)

type Database = PrismaClient | Prisma.TransactionClient
type RowStatus =
  | 'CREATE_AND_ENROLL' | 'INVITE' | 'ALREADY_MEMBER' | 'ALREADY_PENDING'
  | 'SETUP_PENDING_IN_CLASS' | 'INVALID_ROW' | 'DUPLICATE_EMAIL'
  | 'BLOCKED_ACCOUNT' | 'BLOCKED_SETUP_PENDING' | 'BLOCKED_MEMBERSHIP'

interface CheckedRow {
  row: number
  fullName: string
  universityEmail: string
  status: RowStatus
  existingName?: string
  userId?: string
  state?: unknown
}

function repreview(): never {
  throw new AppError({ statusCode: 409, code: 'ROSTER_IMPORT_REPREVIEW_REQUIRED', message: 'The roster changed. Preview the file again.' })
}

async function requireTeachingClass(db: Database, classId: string, instructorId: string) {
  const record = await db.class.findUnique({
    where: { id: classId },
    select: { status: true, instructorId: true, teachingStaff: { where: { instructorId, status: 'ACTIVE' }, select: { id: true } } },
  })
  if (!record || (record.instructorId !== instructorId && record.teachingStaff.length === 0)) {
    throw new AppError({ statusCode: 404, code: 'CLASS_NOT_FOUND', message: 'Class not found.' })
  }
  if (record.status !== 'ACTIVE') {
    throw new AppError({ statusCode: 409, code: 'CLASS_NOT_ACTIVE', message: 'The Class is not active.' })
  }
}

async function preview(db: Database, classId: string, actorId: string, csv: string) {
  const parsed = parseBoundedCsv(csv, ['fullName', 'universityEmail'], 30)
  const seen = new Set<string>()
  const initial: CheckedRow[] = parsed.rows.map((columns, index) => {
    const fullName = columns[0] ?? ''
    const candidate = columns.length === 2
      ? nameSchema.safeParse(fullName) : null
    const email = columns.length === 2
      ? normalizedEmailSchema.safeParse(columns[1] ?? '') : null
    const universityEmail = email?.success ? email.data : (columns[1] ?? '').trim().toLowerCase()
    const duplicate = seen.has(universityEmail)
    if (universityEmail) seen.add(universityEmail)
    return {
      row: index + 2,
      fullName: candidate?.success ? candidate.data : fullName,
      universityEmail,
      status: !candidate?.success || !email?.success ? 'INVALID_ROW' : duplicate ? 'DUPLICATE_EMAIL' : 'CREATE_AND_ENROLL',
    }
  })
  const emails = initial.filter((row) => row.status === 'CREATE_AND_ENROLL').map((row) => row.universityEmail)
  const users = emails.length ? await db.user.findMany({
    where: { email: { in: emails } },
    select: {
      id: true, email: true, fullName: true, role: true, status: true, updatedAt: true,
      classMemberships: { where: { classId }, select: { status: true, updatedAt: true } },
      classInvitationsReceived: { where: { classId, status: 'PENDING' }, select: { id: true, createdAt: true } },
    },
  }) : []
  const byEmail = new Map(users.map((user) => [user.email, user]))
  const rows: CheckedRow[] = initial.map((row) => {
    if (row.status !== 'CREATE_AND_ENROLL') return row
    const user = byEmail.get(row.universityEmail)
    if (!user) return row
    const member = user.classMemberships[0]
    const pending = user.classInvitationsReceived[0]
    let status: RowStatus
    if (user.role !== 'STUDENT' || user.status === 'INACTIVE' || user.status === 'SUSPENDED') status = 'BLOCKED_ACCOUNT'
    else if (member?.status === 'PENDING') status = 'BLOCKED_MEMBERSHIP'
    else if (user.status === 'SETUP_PENDING') status = member?.status === 'ACTIVE' ? 'SETUP_PENDING_IN_CLASS' : 'BLOCKED_SETUP_PENDING'
    else if (member?.status === 'ACTIVE') status = 'ALREADY_MEMBER'
    else if (pending) status = 'ALREADY_PENDING'
    else status = 'INVITE'
    return {
      ...row, status, ...(user.role === 'STUDENT' ? { existingName: user.fullName } : {}), userId: user.id,
      state: { id: user.id, role: user.role, status: user.status, updatedAt: user.updatedAt, member, pending },
    }
  })
  const publicRows = rows.map(({ row, fullName, universityEmail, status, existingName, userId }) => ({ row, fullName, universityEmail, status, ...(existingName ? { existingName } : {}), ...(status === 'SETUP_PENDING_IN_CLASS' ? { userId } : {}) }))
  const stateFingerprint = createHash('sha256').update(JSON.stringify({ classId, actorId, fingerprint: parsed.fingerprint, rows })).digest('hex')
  const valid = rows.every((row) => ['CREATE_AND_ENROLL', 'INVITE', 'ALREADY_MEMBER', 'ALREADY_PENDING', 'SETUP_PENDING_IN_CLASS'].includes(row.status))
  return { fingerprint: parsed.fingerprint, stateFingerprint, rows: publicRows, valid, checkedRows: rows }
}

export function createClassRosterImportRouter(dependencies: {
  prisma: PrismaClient
  tokenService: TokenService
  emailClient: EmailClient
  logger: Logger
  frontendOrigin: string
  setupTokenTtlHours: number
  requireAuthentication: RequestHandler
  requireCsrf: RequestHandler
}): Router {
  const { prisma, tokenService, emailClient, logger } = dependencies
  const router = Router()
  const mutation = [requireJson, dependencies.requireAuthentication, requireActiveUser, requireRole('INSTRUCTOR'), dependencies.requireCsrf]
  const previewLimit = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 60, key: (request) => request.auth!.user.id })
  const confirmLimit = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 3, key: (request) => request.auth!.user.id })

  router.post('/:classId/roster-import/preview', ...mutation, previewLimit, async (request, response, next) => {
    try {
      const { classId } = parseRequest(paramsSchema, request.params)
      const { csv } = parseRequest(uploadSchema, request.body)
      await requireTeachingClass(prisma, classId, request.auth!.user.id)
      const checked = await preview(prisma, classId, request.auth!.user.id, csv)
      response.setHeader('Cache-Control', 'no-store')
      response.json(successResponse({ fingerprint: checked.fingerprint, stateFingerprint: checked.stateFingerprint, rows: checked.rows, valid: checked.valid }, request.requestId))
    } catch (error) { next(error) }
  })

  router.post('/:classId/roster-import/confirm', ...mutation, confirmLimit, async (request, response, next) => {
    try {
      const { classId } = parseRequest(paramsSchema, request.params)
      const { csv, fingerprint, stateFingerprint } = parseRequest(confirmSchema, request.body)
      const actorId = request.auth!.user.id
      const result = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "class_id" FROM "classes" WHERE "class_id" = ${classId}::uuid FOR UPDATE`
        await requireTeachingClass(tx, classId, actorId)
        const checked = await preview(tx, classId, actorId, csv)
        if (!checked.valid || checked.fingerprint !== fingerprint || checked.stateFingerprint !== stateFingerprint) repreview()
        const created: Array<{ userId: string; fullName: string; universityEmail: string; rawToken: string; expiresAt: Date }> = []
        let invited = 0
        for (const row of checked.checkedRows) {
          if (row.status === 'CREATE_AND_ENROLL') {
            const rawToken = tokenService.createOpaqueToken()
            const issuedAt = new Date()
            const expiresAt = new Date(issuedAt.getTime() + dependencies.setupTokenTtlHours * 60 * 60 * 1000)
            const user = await tx.user.create({ data: {
              fullName: row.fullName, email: row.universityEmail, role: 'STUDENT', status: 'SETUP_PENDING', passwordHash: null,
              classMemberships: { create: { classId, status: 'ACTIVE' } },
              accountSetupTokens: { create: { tokenHash: tokenService.hashOpaqueToken(rawToken), createdAt: issuedAt, expiresAt } },
            }, select: { id: true } })
            created.push({ userId: user.id, fullName: row.fullName, universityEmail: row.universityEmail, rawToken, expiresAt })
          } else if (row.status === 'INVITE') {
            await tx.classInvitation.create({ data: { classId, inviteeId: row.userId!, invitedById: actorId, status: 'PENDING' } })
            invited += 1
          }
        }
        return { created, invited, alreadyMember: checked.checkedRows.filter((row) => row.status === 'ALREADY_MEMBER').length, alreadyPending: checked.checkedRows.filter((row) => row.status === 'ALREADY_PENDING').length, setupPendingInClass: checked.checkedRows.filter((row) => row.status === 'SETUP_PENDING_IN_CLASS').length }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) repreview()
        throw error
      })

      const delivery = []
      for (const account of result.created) {
        try {
          const setupUrl = `${dependencies.frontendOrigin.replace(/\/$/, '')}/account-setup#token=${encodeURIComponent(account.rawToken)}`
          await emailClient.send(createAccountSetupEmail({ recipientName: account.fullName, accountEmail: account.universityEmail, setupUrl, expiresInHours: dependencies.setupTokenTtlHours }))
          delivery.push({ userId: account.userId, universityEmail: account.universityEmail, status: 'SENT' })
        } catch {
          delivery.push({ userId: account.userId, universityEmail: account.universityEmail, status: 'FAILED' })
        }
      }
      const deliveryFailed = delivery.filter((item) => item.status === 'FAILED').length
      logger.info({ event: 'class.roster_import.confirmed', actorId, classId, created: result.created.length, invited: result.invited, deliveryFailed, alreadyMember: result.alreadyMember, alreadyPending: result.alreadyPending, setupPendingInClass: result.setupPendingInClass }, 'class roster import confirmed')
      response.setHeader('Cache-Control', 'no-store')
      response.json(successResponse({ created: result.created.length, invited: result.invited, alreadyMember: result.alreadyMember, alreadyPending: result.alreadyPending, setupPendingInClass: result.setupPendingInClass, deliveryFailed, delivery }, request.requestId))
    } catch (error) { next(error) }
  })
  return router
}
