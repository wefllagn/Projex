import { inspectJavaFiles, renderSelection, PROVENANCE_NOTICE } from './file-inspection.js'

const view = location.pathname.split('/').pop()
const params = new URLSearchParams(location.search)
const byId = id => document.getElementById(id)
const status = byId('status')
const authButton = byId('auth-button')
const attachButton = byId('attach-button')
const picker = byId('java-file')
const result = byId('file-result')
const sourcePanel = byId('source-panel')
let session = null
let popup = null

function context(discovery) {
  return {
    itemType: params.get('itemType'), courseId: params.get('courseId'), itemId: params.get('itemId'),
    attachmentId: params.get('attachmentId'), addOnToken: params.get('addOnToken'), discovery,
  }
}

async function api(path, body) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session}` }, body: JSON.stringify(body) })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Classroom could not verify this request.')
  return data
}

if (view === 'student') {
  byId('student-view').hidden = false
  status.textContent = 'Submit your Java file using the Classroom assignment. This tester is for your Instructor.'
} else {
  authButton.hidden = false
  status.textContent = 'Sign in to verify your Instructor access to this Classroom assignment.'
  authButton.addEventListener('click', () => {
    const hint = params.get('login_hint') || ''
    popup = window.open(`/auth/start?login_hint=${encodeURIComponent(hint)}`, 'classroom-addon-auth', 'popup,width=520,height=660')
    if (!popup) status.textContent = 'Allow the sign-in popup, then try again.'
  })
  window.addEventListener('message', async event => {
    if (event.origin !== location.origin || event.source !== popup || event.data?.type !== 'classroom-addon-auth') return
    session = event.data.session
    try {
      const checked = await api('/api/context', context(view === 'attach'))
      authButton.hidden = true
      status.textContent = `Instructor verified: ${checked.email}`
      if (view === 'attach') attachButton.hidden = false
      if (view === 'teacher') byId('teacher-view').hidden = false
    } catch (error) { status.textContent = error.message }
  })
  attachButton.addEventListener('click', async () => {
    attachButton.disabled = true
    try {
      await api('/api/attachments', context(true))
      status.textContent = 'Java Submission Tester was attached. Close this window and open its card in Classroom.'
      attachButton.hidden = true
    } catch (error) { status.textContent = error.message; attachButton.disabled = false }
  })
}

if (picker) picker.addEventListener('change', async () => {
  result.hidden = true
  sourcePanel.textContent = ''
  try {
    const inspected = await inspectJavaFiles(picker.files)
    renderSelection(inspected, {
      filename: byId('file-name'), size: byId('file-size'), hash: byId('file-hash'),
      source: sourcePanel, provenance: byId('provenance'),
    })
    result.hidden = false
    status.textContent = 'Local Java file selected. No code was executed or uploaded.'
  } catch (error) { picker.value = ''; status.textContent = error.message }
})

byId('provenance').textContent = PROVENANCE_NOTICE
