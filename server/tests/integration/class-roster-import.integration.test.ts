import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import express, { type ErrorRequestHandler, type RequestHandler } from 'express'
import pino from 'pino'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createClassRosterImportRouter } from '../../src/modules/class-invitations/class-roster-import.routes.js'
import { createTokenService } from '../../src/modules/auth/auth.tokens.js'
import { createUserProvisioningService } from '../../src/modules/users/user-provisioning.service.js'
import { createPrismaUserProvisioningRepository } from '../../src/modules/users/user-provisioning.repository.js'
import { cleanIntegrationDatabase, createActiveClass, createActiveMembership, createActiveUser, createIntegrationPrisma } from './database.js'

const prisma = createIntegrationPrisma()
const logger = pino({ level: 'silent' })
const tokenService = createTokenService('r'.repeat(64), 15)
const pass: RequestHandler = (_request, _response, next) => next()

function app(delivery: { sent: string[]; fail?: boolean }, database: PrismaClient = prisma) {
  const server = express()
  server.use(express.json({ limit: '1mb' }))
  server.use(async (req, _res, next) => {
    try {
      req.requestId = randomUUID()
      const actor = req.header('x-test-actor')
      if (actor) req.auth = { user: await prisma.user.findUniqueOrThrow({ where: { id: actor } }) } as unknown as typeof req.auth
      next()
    } catch (error) { next(error) }
  })
  server.use('/classes', createClassRosterImportRouter({
    prisma: database, tokenService, logger, frontendOrigin: 'http://localhost:5173', setupTokenTtlHours: 24,
    emailClient: { async send(message) { if (delivery.fail) throw Error('mail unavailable'); delivery.sent.push(message.text); return {} } },
    requireAuthentication: pass, requireCsrf: pass,
  }))
  const failure: ErrorRequestHandler = (error, _req, response, _next) => response.status(error.statusCode ?? 500).json({ code: error.code ?? 'INTERNAL_ERROR' })
  server.use(failure)
  return server
}

beforeEach(async () => cleanIntegrationDatabase(prisma))
afterAll(async () => { await cleanIntegrationDatabase(prisma); await prisma.$disconnect() })

describe('Instructor Class roster setup CSV', () => {
  it('previews without writes, atomically creates new accounts and invitations, and does not expose setup links', async () => {
    const instructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const existing = await createActiveUser(prisma, 'STUDENT', 'Stored Student Name')
    const member = await createActiveUser(prisma, 'STUDENT')
    const pending = await createActiveUser(prisma, 'STUDENT')
    const classRecord = await createActiveClass(prisma, instructor.id)
    await createActiveMembership(prisma, classRecord.id, member.id)
    await prisma.classInvitation.create({ data: { classId: classRecord.id, inviteeId: pending.id, invitedById: instructor.id } })
    const csv = `fullName,universityEmail\nNew Student,new@slu.edu.ph\nDifferent CSV Name,${existing.email}\nAlready Member,${member.email}\nPending Invite,${pending.email}`
    const delivery = { sent: [] as string[] }
    const server = app(delivery)
    const endpoint = `/classes/${classRecord.id}/roster-import`
    const preview = await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    expect(preview.body.data.rows.map((row: { status: string }) => row.status)).toEqual(['CREATE_AND_ENROLL', 'INVITE', 'ALREADY_MEMBER', 'ALREADY_PENDING'])
    expect(preview.body.data.rows[1].existingName).toBe(existing.fullName)
    expect(await prisma.user.count()).toBe(4)
    expect(await prisma.classMember.count()).toBe(1)
    expect(await prisma.classInvitation.count()).toBe(1)
    const confirmed = await request(server).post(`${endpoint}/confirm`).set('x-test-actor', instructor.id).send({ csv, fingerprint: preview.body.data.fingerprint, stateFingerprint: preview.body.data.stateFingerprint }).expect(200)
    expect(confirmed.body.data).toMatchObject({ created: 1, invited: 1, alreadyMember: 1, alreadyPending: 1, deliveryFailed: 0 })
    expect(confirmed.headers['cache-control']).toBe('no-store')
    expect(JSON.stringify(confirmed.body)).not.toMatch(/#token=|setupLink|rawToken|tokenHash/)
    const created = await prisma.user.findUniqueOrThrow({ where: { email: 'new@slu.edu.ph' }, include: { classMemberships: true, accountSetupTokens: true } })
    expect(created).toMatchObject({ status: 'SETUP_PENDING', role: 'STUDENT', passwordHash: null })
    expect(created.classMemberships).toMatchObject([{ classId: classRecord.id, status: 'ACTIVE' }])
    expect(created.accountSetupTokens).toHaveLength(1)
    expect(created.accountSetupTokens[0]?.tokenHash).toMatch(/^[a-f0-9]{64}$/)
    expect(delivery.sent).toHaveLength(1)
    expect(delivery.sent[0]).toContain('/account-setup#token=')
    expect(await prisma.classMember.count({ where: { studentId: existing.id } })).toBe(0)
    expect(await prisma.classInvitation.count({ where: { classId: classRecord.id, inviteeId: existing.id, status: 'PENDING' } })).toBe(1)
    await request(server).post(`${endpoint}/confirm`).set('x-test-actor', instructor.id).send({ csv, fingerprint: preview.body.data.fingerprint, stateFingerprint: preview.body.data.stateFingerprint }).expect(409)
    const retryPreview = await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    expect(retryPreview.body.data.rows.map((row: { status: string }) => row.status)).toEqual(['SETUP_PENDING_IN_CLASS', 'ALREADY_PENDING', 'ALREADY_MEMBER', 'ALREADY_PENDING'])
    expect(retryPreview.body.data.rows[0].userId).toBe(created.id)
    expect(retryPreview.body.data.rows[1]).not.toHaveProperty('userId')
    expect(await prisma.user.count({ where: { email: 'new@slu.edu.ph' } })).toBe(1)
  })

  it('blocks invalid rows, duplicates, unexpected headers, and row/file limits without writes', async () => {
    const instructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const classRecord = await createActiveClass(prisma, instructor.id)
    const server = app({ sent: [] })
    const endpoint = `/classes/${classRecord.id}/roster-import`
    const csv = 'fullName,universityEmail\nStudent One,new@slu.edu.ph\nStudent Two,NEW@slu.edu.ph\n,invalid'
    const preview = await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    expect(preview.body.data.rows.map((row: { status: string }) => row.status)).toEqual(['CREATE_AND_ENROLL', 'DUPLICATE_EMAIL', 'INVALID_ROW'])
    expect(preview.body.data.valid).toBe(false)
    await request(server).post(`${endpoint}/confirm`).set('x-test-actor', instructor.id).send({ csv, fingerprint: preview.body.data.fingerprint, stateFingerprint: preview.body.data.stateFingerprint }).expect(409)
    expect(await prisma.user.count()).toBe(1)
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv: 'email\nnew@slu.edu.ph' }).expect(422)
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv: 'fullName,universityEmail\n"unclosed' }).expect(422)
    const tooMany = `fullName,universityEmail\n${Array.from({ length: 31 }, (_, index) => `Student ${index},student${index}@slu.edu.ph`).join('\n')}`
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv: tooMany }).expect(422)
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv: `fullName,universityEmail\nStudent,${'x'.repeat(262_144)}` }).expect(400)
    expect(await prisma.user.count()).toBe(1)
  })

  it('denies outsiders and archived Classes, and requires a fresh preview after account state changes', async () => {
    const instructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const outsider = await createActiveUser(prisma, 'INSTRUCTOR')
    const student = await createActiveUser(prisma, 'STUDENT')
    const classRecord = await createActiveClass(prisma, instructor.id)
    const server = app({ sent: [] })
    const endpoint = `/classes/${classRecord.id}/roster-import`
    const csv = 'fullName,universityEmail\nNew Student,new@slu.edu.ph'
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', outsider.id).send({ csv }).expect(404)
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', student.id).send({ csv }).expect(403)
    const preview = await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    await prisma.user.create({ data: { fullName: 'Created Elsewhere', email: 'new@slu.edu.ph', role: 'STUDENT', status: 'ACTIVE', passwordHash: 'test-hash' } })
    await request(server).post(`${endpoint}/confirm`).set('x-test-actor', instructor.id).send({ csv, fingerprint: preview.body.data.fingerprint, stateFingerprint: preview.body.data.stateFingerprint }).expect(409)
    expect(await prisma.classInvitation.count()).toBe(0)
    expect(await prisma.classMember.count()).toBe(0)
    await prisma.class.update({ where: { id: classRecord.id }, data: { status: 'ARCHIVED' } })
    await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(409)
  })

  it('blocks non-Students, inactive users, and setup-pending users outside this Class', async () => {
    const instructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const otherInstructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const inactive = await createActiveUser(prisma, 'STUDENT')
    await prisma.user.update({ where: { id: inactive.id }, data: { status: 'INACTIVE' } })
    const classRecord = await createActiveClass(prisma, instructor.id)
    const pendingHere = await prisma.user.create({ data: { fullName: 'Pending Here', email: 'pending-here@slu.edu.ph', role: 'STUDENT', status: 'SETUP_PENDING' } })
    await createActiveMembership(prisma, classRecord.id, pendingHere.id)
    const pendingElsewhere = await prisma.user.create({ data: { fullName: 'Pending Elsewhere', email: 'pending-elsewhere@slu.edu.ph', role: 'STUDENT', status: 'SETUP_PENDING' } })
    const server = app({ sent: [] })
    const csv = `fullName,universityEmail\nPending Here,${pendingHere.email}\nPending Elsewhere,${pendingElsewhere.email}\nInstructor,${otherInstructor.email}\nInactive,${inactive.email}`
    const preview = await request(server).post(`/classes/${classRecord.id}/roster-import/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    expect(preview.body.data.rows.map((row: { status: string }) => row.status)).toEqual(['SETUP_PENDING_IN_CLASS', 'BLOCKED_SETUP_PENDING', 'BLOCKED_ACCOUNT', 'BLOCKED_ACCOUNT'])
    expect(preview.body.data.rows[2]).not.toHaveProperty('existingName')
    expect(preview.body.data.valid).toBe(false)
    expect(await prisma.classMember.count()).toBe(1)
  })

  it('rolls back earlier account writes if a later database write fails', async () => {
    const instructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const classRecord = await createActiveClass(prisma, instructor.id)
    const failingDatabase = prisma.$extends({ query: { user: { async create({ args, query }) {
      if (args.data.email === 'second@slu.edu.ph') throw Error('injected database write failure')
      return query(args)
    } } } }) as unknown as PrismaClient
    const server = app({ sent: [] }, failingDatabase)
    const csv = 'fullName,universityEmail\nFirst Student,first@slu.edu.ph\nSecond Student,second@slu.edu.ph'
    const endpoint = `/classes/${classRecord.id}/roster-import`
    const preview = await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    await request(server).post(`${endpoint}/confirm`).set('x-test-actor', instructor.id).send({ csv, fingerprint: preview.body.data.fingerprint, stateFingerprint: preview.body.data.stateFingerprint }).expect(500)
    expect(await prisma.user.count({ where: { email: { in: ['first@slu.edu.ph', 'second@slu.edu.ph'] } } })).toBe(0)
    expect(await prisma.classMember.count()).toBe(0)
    expect(await prisma.accountSetupToken.count()).toBe(0)
  })

  it('keeps a created account after mail failure and permits the existing secret-free Instructor reissue path', async () => {
    const instructor = await createActiveUser(prisma, 'INSTRUCTOR')
    const classRecord = await createActiveClass(prisma, instructor.id)
    const delivery = { sent: [] as string[], fail: true }
    const server = app(delivery)
    const csv = 'fullName,universityEmail\nMail Failure,failed@slu.edu.ph'
    const endpoint = `/classes/${classRecord.id}/roster-import`
    const preview = await request(server).post(`${endpoint}/preview`).set('x-test-actor', instructor.id).send({ csv }).expect(200)
    const confirmed = await request(server).post(`${endpoint}/confirm`).set('x-test-actor', instructor.id).send({ csv, fingerprint: preview.body.data.fingerprint, stateFingerprint: preview.body.data.stateFingerprint }).expect(200)
    expect(confirmed.body.data).toMatchObject({ created: 1, deliveryFailed: 1, delivery: [{ status: 'FAILED' }] })
    expect(JSON.stringify(confirmed.body)).not.toMatch(/#token=|setupLink|rawToken|tokenHash/)
    const created = await prisma.user.findUniqueOrThrow({ where: { email: 'failed@slu.edu.ph' }, include: { classMemberships: true } })
    expect(created.status).toBe('SETUP_PENDING')
    expect(created.classMemberships[0]?.classId).toBe(classRecord.id)
    const service = createUserProvisioningService({
      repository: createPrismaUserProvisioningRepository(prisma), tokenService,
      emailClient: { async send(message) { delivery.sent.push(message.text); return {} } }, logger,
      frontendOrigin: 'http://localhost:5173', setupTokenTtlHours: 24,
      now: () => new Date(Date.now() + 6 * 60 * 1000),
    })
    expect(await service.resendSetup(instructor, created.id)).toBeNull()
    expect(delivery.sent).toHaveLength(1)
    expect(await prisma.accountSetupToken.count({ where: { userId: created.id } })).toBe(2)
  })
})
