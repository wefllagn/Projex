const CLASSROOM_API = 'https://classroom.googleapis.com/v1'
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo'
export class AddonError extends Error {}

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/classroom.addons.teacher',
]

export function validateContextInput(value, discovery = false) {
  if (!value || value.itemType !== 'courseWork') throw new AddonError('Open this add-on from a Classroom assignment.')
  for (const key of ['courseId', 'itemId']) {
    if (typeof value[key] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value[key])) throw new AddonError('Classroom launch details are missing or invalid.')
  }
  if (discovery) {
    if (typeof value.addOnToken !== 'string' || value.addOnToken.length < 1 || value.addOnToken.length > 4096) throw new AddonError('Open this add-on from the Classroom Add-ons menu.')
  } else if (typeof value.attachmentId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.attachmentId)) {
    throw new AddonError('Open the Java Submission Tester attachment in Classroom.')
  }
  return value
}

export function classroomContextUrl(value, discovery = false) {
  const context = validateContextInput(value, discovery)
  const url = new URL(`${CLASSROOM_API}/courses/${encodeURIComponent(context.courseId)}/courseWork/${encodeURIComponent(context.itemId)}/addOnContext`)
  url.searchParams.set(discovery ? 'addOnToken' : 'attachmentId', discovery ? context.addOnToken : context.attachmentId)
  return url
}

async function googleJson(url, options, fetcher) {
  const response = await fetcher(url, options)
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new AddonError('Google could not verify this Classroom request. Check the account, course, and add-on installation.')
  return body
}

export async function exchangeCode({ code, verifier, clientId, clientSecret, redirectUri, fetcher = fetch }) {
  const body = new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code' })
  const result = await googleJson(GOOGLE_TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }, fetcher)
  if (typeof result?.access_token !== 'string' || !GOOGLE_SCOPES.every(scope => result.scope?.split(' ').includes(scope))) throw new AddonError('Required Google permissions were not granted.')
  return result
}

export async function readGoogleIdentity(accessToken, fetcher = fetch) {
  const identity = await googleJson(GOOGLE_USERINFO, { headers: { authorization: `Bearer ${accessToken}` } }, fetcher)
  if (typeof identity?.sub !== 'string' || typeof identity?.email !== 'string' || identity.email_verified !== true) throw new AddonError('Google account identity could not be verified.')
  return { id: identity.sub, email: identity.email }
}

export async function verifyTeacherContext(accessToken, value, discovery, fetcher = fetch) {
  const context = await googleJson(classroomContextUrl(value, discovery), { headers: { authorization: `Bearer ${accessToken}` } }, fetcher)
  if (!context?.teacherContext || context.courseId !== value.courseId || context.itemId !== value.itemId) throw new AddonError('This account is not an Instructor for the selected Classroom assignment.')
  return context
}

export async function createContentAttachment(accessToken, value, publicOrigin, fetcher = fetch) {
  validateContextInput(value, true)
  const url = new URL(`${CLASSROOM_API}/courses/${encodeURIComponent(value.courseId)}/courseWork/${encodeURIComponent(value.itemId)}/addOnAttachments`)
  url.searchParams.set('addOnToken', value.addOnToken)
  const body = {
    title: 'Java Submission Tester',
    teacherViewUri: { uri: `${publicOrigin}/classroom/teacher` },
    studentViewUri: { uri: `${publicOrigin}/classroom/student` },
  }
  const result = await googleJson(url, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }, fetcher)
  if (typeof result?.id !== 'string') throw new AddonError('Classroom did not confirm the add-on attachment.')
  return { id: result.id, title: result.title }
}
