import test from 'node:test'
import assert from 'node:assert/strict'
import { classroomContextUrl, createContentAttachment, verifyTeacherContext } from './google.js'

const discovery = { itemType: 'courseWork', courseId: 'course1', itemId: 'assignment1', addOnToken: 'test-token' }
const review = { itemType: 'courseWork', courseId: 'course1', itemId: 'assignment1', attachmentId: 'attachment1' }

test('discovery context uses Classroom addOnToken and only accepts courseWork', () => {
  assert.equal(classroomContextUrl(discovery, true).searchParams.get('addOnToken'), 'test-token')
  assert.equal(classroomContextUrl(review, false).searchParams.get('attachmentId'), 'attachment1')
  assert.throws(() => classroomContextUrl({ ...discovery, itemType: 'announcements' }, true), /assignment/)
})

test('rejects missing teacher context and mismatched course', async () => {
  const student = async () => ({ ok: true, json: async () => ({ courseId: 'course1', itemId: 'assignment1', studentContext: {} }) })
  const wrongCourse = async () => ({ ok: true, json: async () => ({ courseId: 'other', itemId: 'assignment1', teacherContext: {} }) })
  await assert.rejects(verifyTeacherContext('token', review, false, student), /not an Instructor/)
  await assert.rejects(verifyTeacherContext('token', review, false, wrongCourse), /not an Instructor/)
})

test('creates only a content-type attachment with Teacher and Student views', async () => {
  let request
  const fetcher = async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ id: 'attachment1', title: 'Java Submission Tester' }) } }
  const result = await createContentAttachment('token', discovery, 'https://example.test', fetcher)
  assert.equal(result.id, 'attachment1')
  assert.equal(request.url.searchParams.get('addOnToken'), 'test-token')
  const body = JSON.parse(request.options.body)
  assert.equal(body.teacherViewUri.uri, 'https://example.test/classroom/teacher')
  assert.equal(body.studentViewUri.uri, 'https://example.test/classroom/student')
  assert.equal(body.studentWorkReviewUri, undefined)
  assert.equal(body.maxPoints, undefined)
})
