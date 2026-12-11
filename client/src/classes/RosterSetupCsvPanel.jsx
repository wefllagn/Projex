import { useRef, useState } from 'react'
import AppDialog from '../components/AppDialog.jsx'
import { ApiError, describeApiError } from '../api/api-client.js'

const safeCsvMessages = {
  CSV_HEADER_INVALID: new Set(['Expected the fullName,universityEmail header.']),
  CSV_INVALID: new Set(['The CSV has invalid quoting.', 'The CSV has an unclosed quoted field.']),
  CSV_ROW_LIMIT: new Set(['Use between 1 and 30 data rows.']),
  CSV_TOO_LARGE: new Set(['The CSV exceeds the import limit.']),
}

function describeRosterCsvError(error) {
  if (error instanceof ApiError) {
    if (safeCsvMessages[error.code]?.has(error.message)) return error.message
    if (error.status === 400 || error.status === 422) return 'Check the CSV format and try again. The header must be fullName,universityEmail.'
  }
  return describeApiError(error)
}

const labels = {
  CREATE_AND_ENROLL: 'Create account and enroll',
  INVITE: 'Invite; Student accepts to join',
  ALREADY_MEMBER: 'Already enrolled; no action',
  ALREADY_PENDING: 'Invitation pending; no action',
  SETUP_PENDING_IN_CLASS: 'Account setup pending in this Class; no action',
  INVALID_ROW: 'Invalid name, email, or column count',
  DUPLICATE_EMAIL: 'Duplicate email in file',
  BLOCKED_ACCOUNT: 'Account is not an active Student',
  BLOCKED_SETUP_PENDING: 'Setup-pending account cannot be attached to this Class',
  BLOCKED_MEMBERSHIP: 'Membership state needs review',
}

export default function RosterSetupCsvPanel({ api, classId, onCompleted }) {
  const [open, setOpen] = useState(false)
  const [csv, setCsv] = useState('')
  const [filename, setFilename] = useState('')
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  const lock = useRef(false)

  const choose = async (event) => {
    const request = ++sequence.current
    setPreview(null); setResult(null); setNotice(''); setCsv(''); setFilename('')
    const file = event.target.files?.[0]
    if (!file) return
    if (!/\.csv$/i.test(file.name)) { setNotice('Choose a .csv file.'); return }
    if (file.size > 262_144) { setNotice('CSV must be at most 256 KiB.'); return }
    setFilename(file.name)
    try { const text = await file.text(); if (request === sequence.current) setCsv(text) }
    catch { if (request === sequence.current) setNotice('The file could not be read. Choose it again.') }
  }

  const inspect = async () => {
    setBusy(true); setNotice(''); setPreview(null); setResult(null)
    try { setPreview((await api.previewStudentRosterCsv(classId, csv)).data) }
    catch (error) { setNotice(describeRosterCsvError(error)) }
    finally { setBusy(false) }
  }

  const confirm = async () => {
    if (lock.current || !preview?.valid) return
    lock.current = true; setBusy(true); setNotice('')
    try {
      const completed = (await api.confirmStudentRosterCsv(classId, csv, preview.fingerprint, preview.stateFingerprint)).data
      setResult(completed); setPreview(null); setCsv(''); setFilename('')
      onCompleted?.()
    } catch (error) { setNotice(describeRosterCsvError(error)); setPreview(null) }
    finally { setBusy(false); lock.current = false }
  }

  const retryDelivery = async (account) => {
    setBusy(true); setNotice('')
    try {
      await api.resendStudentSetup(account.userId)
      setResult((current) => ({ ...current, delivery: current.delivery.map((item) => item.userId === account.userId ? { ...item, status: 'SENT' } : item), deliveryFailed: current.deliveryFailed - 1 }))
      setNotice('A new setup message was sent through the configured delivery channel.')
    } catch (error) { setNotice(describeApiError(error)) }
    finally { setBusy(false) }
  }

  const resendPending = async (userId) => {
    setBusy(true); setNotice('')
    try {
      await api.resendStudentSetup(userId)
      setNotice('A new setup message was sent through the configured delivery channel.')
    } catch (error) { setNotice(describeApiError(error)) }
    finally { setBusy(false) }
  }

  return <section className="class-csv-panel">
    <button type="button" className="student-outline-action" onClick={() => setOpen(true)}>Set up Students from roster CSV</button>
    {open && <AppDialog title="Set up Students from roster CSV" className="projex-dialog--csv" busy={busy} onClose={() => setOpen(false)}>
      <div className="csv-dialog-body">
        <p className="csv-dialog-description">Use <code>fullName,universityEmail</code>. Missing accounts are created and enrolled; existing active Students receive invitations they must accept. To invite only registered Students, use “Invite students from CSV.”</p>
        <div className="csv-format-example"><code style={{ display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{'fullName,universityEmail\nStudent Example,student@slu.edu.ph'}</code></div>
        <label className={`csv-upload-zone${busy ? ' is-disabled' : ''}`}>
          <span className="csv-upload-content"><strong>{filename || 'Upload roster CSV'}</strong><span>.csv only · Up to 30 rows · 256 KiB max</span></span>
          <input type="file" accept=".csv,text/csv" aria-label="Student roster CSV" onChange={choose} disabled={busy} />
        </label>
        {preview && <div className="csv-preview-results">
          <p>{preview.valid ? 'Review every row before confirming.' : 'Fix blocked or invalid rows and preview again.'}</p>
          <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>Row</th><th>File name</th><th>University email</th><th>Action</th></tr></thead><tbody>{preview.rows.map((row) => <tr key={row.row}><td>{row.row}</td><td>{row.fullName}{row.existingName && row.existingName !== row.fullName ? <small> Existing account: {row.existingName}</small> : null}</td><td>{row.universityEmail}</td><td>{labels[row.status] ?? row.status}{row.status === 'SETUP_PENDING_IN_CLASS' && row.userId ? <button type="button" className="student-outline-action" disabled={busy} onClick={() => resendPending(row.userId)}>Resend setup email</button> : null}</td></tr>)}</tbody></table></div>
        </div>}
        {result && <div className="csv-preview-results" role="status">
          <p>{result.created} accounts created and enrolled; {result.invited} existing Students invited; {result.alreadyMember} already enrolled; {result.alreadyPending} invitations already pending; {result.setupPendingInClass} already awaiting setup. {result.deliveryFailed} setup deliveries failed.</p>
          {result.delivery.filter((item) => item.status === 'FAILED').map((item) => <p key={item.userId}>Setup delivery failed for {item.universityEmail}. The account exists. <button type="button" className="student-outline-action" disabled={busy} onClick={() => retryDelivery(item)}>Resend setup email</button> Retry is subject to the existing cooldown.</p>)}
        </div>}
        {notice && <p className="csv-dialog-notice" role="status">{notice}</p>}
      </div>
      <footer className="csv-dialog-footer">
        <button type="button" className="student-outline-action" onClick={() => setOpen(false)} disabled={busy}>Close</button>
        {preview && !preview.valid ? <button type="button" className="student-primary-action" onClick={inspect} disabled={busy}>{busy ? 'Previewing…' : 'Preview again'}</button> : preview ? <button type="button" className="student-primary-action" onClick={confirm} disabled={busy}>{busy ? 'Setting up…' : 'Confirm roster setup'}</button> : !result && <button type="button" className="student-primary-action" onClick={inspect} disabled={!csv || busy}>{busy ? 'Previewing…' : 'Preview roster'}</button>}
      </footer>
    </AppDialog>}
  </section>
}
