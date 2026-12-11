import useConfirmation from '../components/useConfirmation.jsx'
import SubmissionSections from './SubmissionSections.jsx'
import InstructorSimilarityPanel from './InstructorSimilarityPanel.jsx'
import { submissionStatusLabel } from './submission-display.js'
import AppDialog from '../components/AppDialog.jsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, NavLink, useParams } from 'react-router-dom'
import { activityApi } from '../activities/activity-api.js'
import { activityClassMatches, formatActivityDate } from '../activities/activity-utils.js'
import { ApiError } from '../api/api-client.js'
import { classHref } from '../classes/class-links.js'
import { useClasses } from '../classes/class-context.js'
import RequestState from '../components/RequestState.jsx'
import AcademicEmptyState from '../components/AcademicEmptyState.jsx'
import ProjexIcon from '../components/icons/ProjexIcon.jsx'
import OutlinedSelect from '../components/OutlinedSelect.jsx'
import { useCapabilities } from '../capabilities/capability-context.js'
import {
  canCorrectOrReview,
  canRelease,
  canResolveAssessmentFailure,
  isInstructorSubmissionPending,
  projectInstructorSubmission,
  projectInstructorReviewRun,
  projectInstructorSubmissionSummary,
} from './instructor-submission-projections.js'
import { submissionApi } from './submission-api.js'
import useBoundedPolling from './use-bounded-polling.js'

const FIRST_PAGE = { page: 1, pageSize: 20, status: '' }
const SUBMISSION_STATUSES = [
  'QUEUED',
  'ASSESSING',
  'ASSESSED',
  'ASSESSMENT_FAILED',
  'REVIEWED',
  'RELEASED',
  'FAILED_RESOLVED',
]

function contextMismatchError(message = 'This record does not belong to the selected class.') {
  return new ApiError({ status: 404, code: 'CONTEXT_MISMATCH', message })
}

function formatStatus(value) {
  return String(value || '').replaceAll('_', ' ').toLowerCase().replace(/^./, (letter) => letter.toUpperCase())
}

function formatDate(value) {
  if (!value) return 'Not available'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not available' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function score(value) {
  return value === null || value === undefined ? 'Not available' : Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })
}

function rubricTotal(values) {
  return values.reduce((sum, row) => sum + Math.round(Number(row.points || 0) * 100), 0) / 100
}

function reviewForm(record) {
  return {
    instructorPoints: String(record?.scores?.instructorPoints ?? 0),
    feedbackText: record?.feedback?.text ?? '',
    rubricScores: (record?.rubricCriteria ?? []).map(row => ({ criterionId: row.id, points: String(record?.rubricScores?.find(score => score.criterionId === row.id)?.points ?? 0) })),
  }
}

function errorKind(error) {
  if (error?.status === 404) return 'notFound'
  if (error?.status === 403) return 'forbidden'
  return 'unavailable'
}

function SubmissionQueueRow({ record, classId }) {
  return (
    <NavLink className="academic-submission-row" to={classHref(`/instructor/activity/${record.activityId}/submissions/${record.id}`, classId)}>
      <span className="academic-row-icon origin-activity-icon"><ProjexIcon name="activity" size={22} /></span>
      <span className="academic-submission-student"><strong>{record.student.fullName}</strong>{record.student.email && <small>{record.student.email}</small>}<small>{record.attemptLabel}{record.isCreditedResult ? ' · Credited result' : ''}</small></span>
      <span className="academic-submission-state"><em className={`submission-status submission-status--${record.gradingMode === 'COMPLETION' ? 'complete' : record.status}`}>{submissionStatusLabel(record, formatStatus)}</em><time dateTime={record.submittedAt}>{formatDate(record.submittedAt)}</time>{record.isLate && <small>Accepted late</small>}</span>
      <ProjexIcon name="chevronRight" size={18} />
    </NavLink>
  )
}

export function InstructorSubmissionQueue({ api = activityApi, submissions = submissionApi }) {
  const { activityId } = useParams()
  const { selectedClass, selectionStatus } = useClasses()
  const [query, setQuery] = useState(FIRST_PAGE)
  const [state, setState] = useState({ key: null, status: 'idle', activity: null, items: [], pagination: null, error: null })
  const key = `${selectedClass?.id}:${activityId}:${query.page}:${query.status}`

  const load = useCallback(async ({ signal } = {}) => {
    if (!selectedClass || !activityId) return
    try {
      const [activityResponse, submissionResponse] = await Promise.all([
        api.getActivity(activityId, { signal }),
        submissions.listSubmissions(activityId, query, { signal }),
      ])
      if (!activityClassMatches(activityResponse.data, selectedClass)) throw contextMismatchError()
      const items = submissionResponse.data.map(projectInstructorSubmissionSummary)
      if (items.some((item) => !item.id || item.activityId !== activityId)) throw contextMismatchError('A returned submission does not match this activity.')
      setState({ key, status: 'ready', activity: activityResponse.data, items, pagination: submissionResponse.pagination, error: null })
    } catch (error) {
      if (error?.name !== 'AbortError') setState({ key, status: 'error', activity: null, items: [], pagination: null, error })
    }
  }, [activityId, api, key, query, selectedClass, submissions])

  useEffect(() => {
    if (selectionStatus !== 'ready') return undefined
    const controller = new AbortController()
    Promise.resolve().then(() => load({ signal: controller.signal }))
    return () => controller.abort()
  }, [load, selectionStatus])

  const current = state.key === key ? state : { ...state, status: 'loading', activity: null, items: [] }
  if (current.status === 'loading' || current.status === 'idle') return <RequestState kind="loading" message="Loading the activity submission queue." />
  if (current.status === 'error') return <RequestState kind={errorKind(current.error)} error={current.error} action={<button type="button" className="student-outline-action" onClick={() => load()}>Try again</button>} />
  if (!current.activity) return null

  return (
    <section className="student-assignment-panel instructor-assignment-panel instructor-submission-queue academic-class-frame">
      <nav className="academic-project-toolbar" aria-label="Activity navigation"><NavLink to={classHref('/instructor/activity', selectedClass.id)} className="student-back-link">Back to activities</NavLink><NavLink to={classHref(`/instructor/activity/${activityId}/settings`, selectedClass.id)} className="student-outline-action">Activity settings</NavLink></nav>
      <header className="academic-project-heading"><div><p>Activity submissions</p><h2>{current.activity.title}</h2><span>Due {formatActivityDate(current.activity.dueDate)} · {formatStatus(current.activity.status)} · {current.activity.creditPolicy === 'HIGHEST' ? 'Highest released attempt credited' : 'Latest released attempt credited'}</span></div></header>
      <div className="academic-submission-toolbar"><h3>Submissions</h3><OutlinedSelect label="Status" value={query.status} onChange={status => setQuery({ ...FIRST_PAGE, status })} options={[{ value: '', label: 'All statuses' }, ...SUBMISSION_STATUSES.map(status => ({ value: status, label: formatStatus(status) }))]} /></div>
      {current.items.length === 0
        ? <AcademicEmptyState icon="activity" title="No submissions to show" description="No accepted submissions match this status." />
        : <ul className="academic-submission-list" aria-label="Activity submissions">{current.items.map(record => <li key={record.id}><SubmissionQueueRow record={record} classId={selectedClass.id} /></li>)}</ul>}
      {current.pagination && current.pagination.totalPages > 1 && <nav className="activity-pagination" aria-label="Submission queue pages"><button type="button" className="student-outline-action" disabled={!current.pagination.hasPreviousPage} onClick={() => setQuery((value) => ({ ...value, page: value.page - 1 }))}>Previous</button><span>Page {current.pagination.page} of {current.pagination.totalPages}</span><button type="button" className="student-outline-action" disabled={!current.pagination.hasNextPage} onClick={() => setQuery((value) => ({ ...value, page: value.page + 1 }))}>Next</button></nav>}
    </section>
  )
}

function AssessmentEvidence({ record }) {
  if (!record.assessment) return <RequestState kind="empty" compact title="Assessment not started" message="No automated assessment evidence is available yet." />
  const passed = record.assessment.testResults.filter((result) => result.outcome === 'passed').length
  return (
    <>
      <section className="instructor-output-card">
        <div className="instructor-section-title"><h3>Compiler and runtime evidence</h3><span>{formatStatus(record.assessment.compileStatus)} · {formatStatus(record.assessment.runtimeStatus)}</span></div>
        <details className="academic-compiler-output"><summary>Compiler output</summary>{record.assessment.compilerOutput ? <pre>{record.assessment.compilerOutput}</pre> : <p>No compiler messages.</p>}</details>
        {record.assessment.infrastructureFailureCode && <p className="submission-notice">Infrastructure failure code: {record.assessment.infrastructureFailureCode}</p>}
      </section>
      <section className="instructor-testcase-panel">
        <div className="instructor-section-title"><h3>Automated assessment evidence</h3><span>{passed} / {record.assessment.testResults.length} passed</span></div>
        <p className="instructor-evidence-note">Saved assessment · Includes authorized hidden cases</p>
        {record.assessment.testResults.length === 0
          ? <RequestState kind="empty" compact message="No test-case results were recorded." />
          : record.assessment.testResults.map((result) => (
            <details className="instructor-assessment-case" key={result.testCaseId || `${result.order}:${result.name}`}>
              <summary><strong>{result.name}</strong><span>{result.isHidden ? 'Hidden' : 'Visible'}</span><em className={result.outcome === 'passed' ? 'is-passed' : 'is-failed'}>{formatStatus(result.outcome)}</em>{record.gradingMode !== 'COMPLETION' && <span>{score(result.automatedPoints)} / {score(result.maximumPoints)} points</span>}</summary>
              <dl><div><dt>Input</dt><dd><pre>{result.input ?? 'No input'}</pre></dd></div><div><dt>Expected output</dt><dd><pre>{result.expectedOutput}</pre></dd></div><div><dt>Actual output</dt><dd><pre>{result.actualOutput ?? 'No output'}</pre></dd></div>{result.errorMessage && <div><dt>Error</dt><dd><pre>{result.errorMessage}</pre></dd></div>}</dl>
            </details>
          ))}
      </section>
    </>
  )
}

function CorrectionHistory({ corrections }) {
  return (
    <section className="instructor-correction-history">
      <h3>Automated-score correction history</h3>
      {corrections.length === 0
        ? <p>No automated-score corrections have been recorded.</p>
        : corrections.map((item) => <article key={item.correctionNumber}><div><strong>Correction {item.correctionNumber}</strong><span>{formatDate(item.correctedAt)}{item.correctedById ? ` · Instructor ${item.correctedById}` : ''}</span></div><p>{score(item.previousEffectiveScore)} → {score(item.newEffectiveScore)} points</p><p>{item.reason}</p></article>)}
    </section>
  )
}

export function InstructorSubmissionReview({ api = activityApi, submissions = submissionApi, pollingOptions }) {
  const [confirm, confirmation] = useConfirmation()
  const capabilities = useCapabilities()
  const { activityId, submissionId } = useParams()
  const { selectedClass, selectionStatus } = useClasses()
  const [state, setState] = useState({ key: null, status: 'idle', activity: null, record: null, error: null, notice: '', bounded: false })
  const [correction, setCorrection] = useState({ newEffectiveScore: '', reason: '' })
  const [confirmAction, setConfirmAction] = useState('')
  const actionLock = useRef(false)
  const [review, setReview] = useState({ instructorPoints: '0', feedbackText: '', rubricScores: [] })
  const [rerun, setRerun] = useState(null)
  const [rerunError, setRerunError] = useState(null)
  const [rerunBounded, setRerunBounded] = useState(false)
  const [rerunRefreshing, setRerunRefreshing] = useState(false)
  const [resolution, setResolution] = useState({ resolutionType: 'CLOSED_WITHOUT_REPLACEMENT', reason: '', replacementExpiresAt: '' })
  const [busy, setBusy] = useState('')
  const key = `${selectedClass?.id}:${activityId}:${submissionId}`

  const fetchRecord = useCallback(async ({ signal } = {}) => {
    if (!selectedClass || !activityId || !submissionId) return null
    const [activityResponse, submissionResponse] = await Promise.all([
      api.getActivity(activityId, { signal }),
      submissions.getSubmission(submissionId, { signal }),
    ])
    if (!activityClassMatches(activityResponse.data, selectedClass)) throw contextMismatchError()
    const record = projectInstructorSubmission(submissionResponse.data)
    if (record.id !== submissionId || record.activityId !== activityId) throw contextMismatchError('The submission does not match this activity.')
    return { activity: activityResponse.data, record }
  }, [activityId, api, selectedClass, submissionId, submissions])

  const load = useCallback(async ({ signal, preserveDraft = false, notice = '' } = {}) => {
    try {
      const result = await fetchRecord({ signal })
      if (!result) return null
      setState({ key, status: 'ready', ...result, error: null, notice, bounded: false })
      if (!preserveDraft) setReview(reviewForm(result.record))
      return result
    } catch (error) {
      if (error?.name !== 'AbortError') setState((current) => ({ ...current, key, status: current.record ? 'ready' : 'error', error, notice: '', bounded: false }))
      return null
    }
  }, [fetchRecord, key])

  useEffect(() => {
    if (selectionStatus !== 'ready') return undefined
    const controller = new AbortController()
    Promise.resolve().then(() => load({ signal: controller.signal }))
    return () => controller.abort()
  }, [load, selectionStatus])

  const pollLoad = useCallback(async (_identity, options) => {
    const result = await fetchRecord(options)
    return { data: result }
  }, [fetchRecord])
  const pollData = useCallback((response) => {
    if (!response.data) return false
    setState((current) => current.key === key ? { ...current, ...response.data, error: null, bounded: false } : current)
    return isInstructorSubmissionPending(response.data.record)
  }, [key])
  const pollError = useCallback((error) => setState((current) => current.key === key ? { ...current, error, bounded: false } : current), [key])
  const pollBounded = useCallback(() => setState((current) => current.key === key ? { ...current, bounded: true } : current), [key])

  const current = state.key === key ? state : { ...state, status: 'loading', activity: null, record: null }
  useBoundedPolling({
    identity: current.record?.id,
    active: Boolean(current.record && isInstructorSubmissionPending(current.record) && !current.error && !current.bounded),
    load: pollLoad,
    onData: pollData,
    onError: pollError,
    onBoundedStop: pollBounded,
    ...pollingOptions,
  })

  const currentRerun = rerun?.submissionId === submissionId && rerun.activityId === activityId ? rerun : null
  const acceptRerun = useCallback((response, expectedId) => {
    const projected = projectInstructorReviewRun(response.data)
    if (!projected.id || (expectedId && projected.id !== expectedId) ||
        projected.submissionId !== submissionId || projected.activityId !== activityId) {
      throw contextMismatchError('The review rerun does not match this submission.')
    }
    setRerun(projected)
    setRerunError(null)
    return projected
  }, [activityId, submissionId])
  const refreshRerun = useCallback(async (runId, options) => {
    try {
      const response = await submissions.getReviewRun(submissionId, runId, options)
      return acceptRerun(response, runId)
    } catch (error) {
      if (error?.name !== 'AbortError') setRerunError(error)
      throw error
    }
  }, [acceptRerun, submissionId, submissions])
  const refreshRerunManually = async () => {
    if (!currentRerun || rerunRefreshing) return
    setRerunBounded(true)
    setRerunError(null)
    setRerunRefreshing(true)
    try {
      await refreshRerun(currentRerun.id)
      setRerunBounded(false)
    } catch {
      // refreshRerun records the error for the visible retry state.
    } finally {
      setRerunRefreshing(false)
    }
  }
  useBoundedPolling({
    identity: currentRerun?.id,
    active: Boolean(currentRerun && ['queued', 'running'].includes(currentRerun.status) && !rerunError && !rerunBounded),
    load: (runId, options) => submissions.getReviewRun(submissionId, runId, options),
    onData: (response) => ['queued', 'running'].includes(acceptRerun(response, currentRerun?.id).status),
    onError: setRerunError,
    onBoundedStop: () => setRerunBounded(true),
    ...pollingOptions,
  })

  const adopt = useCallback((response, notice, syncReview = false) => {
    const record = projectInstructorSubmission(response.data)
    if (record.id !== submissionId || record.activityId !== activityId) {
      throw contextMismatchError('The updated submission does not match this review route.')
    }
    setState((value) => ({ ...value, status: 'ready', record, error: null, notice, bounded: false }))
    if (syncReview) setReview(reviewForm(record))
    return record
  }, [activityId, submissionId])

  const handleMutationError = useCallback(async (error) => {
    if (error?.code === 'STALE_SUBMISSION_VERSION') {
      await load({ preserveDraft: true, notice: 'Another change was recorded. The latest server version is loaded; review your preserved draft before submitting again.' })
    } else {
      setState((value) => ({ ...value, error, notice: '' }))
    }
  }, [load])

  const correctScore = async (event) => {
    event.preventDefault()
    const value = Number(correction.newEffectiveScore)
    if (!Number.isFinite(value) || value < 0 || value > current.record.scores.automatedMaximum || correction.reason.trim().length < 10 || correction.reason.trim().length > 2000) return
    setBusy('correction')
    try {
      const response = await submissions.correctAutomatedScore(submissionId, { newEffectiveScore: value, reason: correction.reason.trim(), expectedUpdatedAt: current.record.updatedAt })
      adopt(response, 'Automated-score correction recorded. Original assessment evidence remains unchanged.')
      setCorrection({ newEffectiveScore: '', reason: '' })
    } catch (error) { await handleMutationError(error) } finally { setBusy('') }
  }

  const saveReview = async (event) => {
    event.preventDefault()
    const points = current.record.rubricCriteria.length ? rubricTotal(review.rubricScores) : Number(review.instructorPoints)
    if ((current.record.gradingMode !== 'COMPLETION' && (!Number.isFinite(points) || points < 0 || points > current.record.scores.instructorMaximum)) || review.feedbackText.trim().length > 20_000) return
    setBusy('review')
    try {
      const response = await submissions.saveReview(submissionId, { ...(current.record.gradingMode === 'COMPLETION' ? {} : { instructorPoints: points }), ...(current.record.rubricCriteria.length ? { rubricScores: review.rubricScores.map(row => ({ ...row, points: Number(row.points) })) } : {}), feedbackText: review.feedbackText.trim(), expectedUpdatedAt: current.record.updatedAt })
      adopt(response, review.feedbackText.trim() ? 'Review and private feedback draft saved.' : 'Review saved and the unreleased feedback draft was cleared.', true)
    } catch (error) { await handleMutationError(error) } finally { setBusy('') }
  }

  const release = async () => {
    if (actionLock.current || reviewDirty || correctionDirty) return
    actionLock.current = true
    setBusy('release')
    try {
      const response = await submissions.releaseSubmission(submissionId, { expectedUpdatedAt: current.record.updatedAt })
      adopt(response, current.record.gradingMode === 'COMPLETION' ? 'Feedback released.' : 'Final score and feedback released.', true)
    } catch (error) { await handleMutationError(error) } finally { setBusy(''); setConfirmAction(''); actionLock.current = false }
  }

  const retry = async () => {
    if (!capabilities.java.execution) return
    if (!await confirm('Retry assessment for this same immutable submission?', 'Retry assessment?')) return
    setBusy('retry')
    try {
      const response = await submissions.retryAssessment(submissionId, { expectedUpdatedAt: current.record.updatedAt })
      adopt(response, 'Assessment retry queued for the same immutable submission.')
    } catch (error) { await handleMutationError(error) } finally { setBusy('') }
  }

  const startRerun = async () => {
    if (!capabilities.java.execution || !await confirm('Rerun this immutable submitted source against its saved test inputs? This will not change the score or consume an attempt.', 'Rerun submitted source?')) return
    setBusy('rerun')
    setRerunError(null)
    setRerunBounded(false)
    try {
      const response = await submissions.createReviewRun(submissionId)
      acceptRerun(response)
    } catch (error) { setRerunError(error) } finally { setBusy('') }
  }

  const resolveFailure = async (event) => {
    event.preventDefault()
    const reason = resolution.reason.trim()
    const expiresAt = resolution.replacementExpiresAt ? new Date(resolution.replacementExpiresAt) : null
    if (reason.length < 10 || reason.length > 2000) return
    if (resolution.resolutionType === 'REPLACEMENT_GRANTED' && (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now())) return
    setBusy('resolution')
    const payload = { resolutionType: resolution.resolutionType, reason, expectedUpdatedAt: current.record.updatedAt }
    if (expiresAt) payload.replacementExpiresAt = expiresAt.toISOString()
    try {
      const response = await submissions.resolveAssessmentFailure(submissionId, payload)
      adopt(response, resolution.resolutionType === 'REPLACEMENT_GRANTED' ? 'Time-limited replacement attempt granted.' : 'Infrastructure failure closed without a replacement.')
      setResolution({ resolutionType: 'CLOSED_WITHOUT_REPLACEMENT', reason: '', replacementExpiresAt: '' })
    } catch (error) { await handleMutationError(error) } finally { setBusy('') }
  }

  if (current.status === 'loading' || current.status === 'idle') return <RequestState kind="loading" message="Loading the instructor submission review." />
  if (current.status === 'error' && !current.record) return <RequestState kind={errorKind(current.error)} error={current.error} action={<button type="button" className="student-outline-action" onClick={() => load()}>Try again</button>} />
  if (!current.record || !current.activity) return null

  const record = current.record
  const archived = current.activity.status === 'ARCHIVED' || selectedClass.status === 'ARCHIVED'
  const editable = !archived && canCorrectOrReview(record)
  const completion = record.gradingMode === 'COMPLETION'
  const weighted = Boolean(record.gradingConfiguration)
  const rubricValid = record.rubricCriteria.every(criterion => { const row = review.rubricScores.find(score => score.criterionId === criterion.id); return row && row.points !== '' && Number.isFinite(Number(row.points)) && Number(row.points) >= 0 && Number(row.points) <= criterion.maximumPoints })
  const rubricDirty = record.rubricCriteria.some(criterion => { const row = review.rubricScores.find(score => score.criterionId === criterion.id); return !row || row.points === '' || Number(row.points) !== (record.rubricScores.find(score => score.criterionId === criterion.id)?.points ?? 0) })
  const reviewDirty = rubricDirty || review.feedbackText.trim() !== (record.feedback?.text ?? '') || (!completion && !record.rubricCriteria.length && (review.instructorPoints === '' || Number(review.instructorPoints) !== record.scores.instructorPoints))
  const correctionDirty = correction.newEffectiveScore !== '' || correction.reason.trim() !== ''
  const projectedFinalScore = completion ? null : record.scores.effectiveAutomatedScore === null ? null : (Math.round(record.scores.effectiveAutomatedScore * 100) + Math.round(record.scores.instructorPoints * 100)) / 100
  const correctionHint = completion ? '' : correction.newEffectiveScore === '' ? `Enter an automated score between 0 and ${record.scores.automatedMaximum}.` : !Number.isFinite(Number(correction.newEffectiveScore)) || Number(correction.newEffectiveScore) < 0 || Number(correction.newEffectiveScore) > record.scores.automatedMaximum ? `The automated score must be between 0 and ${record.scores.automatedMaximum}; Instructor points are separate.` : correction.reason.trim().length < 10 ? 'Explain the correction in at least 10 characters.' : correction.reason.trim().length > 2000 ? 'Keep the correction reason within 2,000 characters.' : ''
  const correctionValid = !completion && !correctionHint
  const reviewValid = !rubricValid ? false : completion ? review.feedbackText.trim().length <= 20_000 : Number.isFinite(Number(review.instructorPoints)) && review.instructorPoints !== '' && Number(review.instructorPoints) >= 0 && Number(review.instructorPoints) <= record.scores.instructorMaximum && review.feedbackText.trim().length <= 20_000
  const resolutionValid = resolution.reason.trim().length >= 10 && resolution.reason.trim().length <= 2000 && (resolution.resolutionType !== 'REPLACEMENT_GRANTED' || (resolution.replacementExpiresAt && new Date(resolution.replacementExpiresAt).getTime() > Date.now()))

  return (
    <section className="instructor-review-page instructor-live-review academic-submission-review academic-class-frame">
      <nav className="academic-project-toolbar" aria-label="Submission navigation"><NavLink to={classHref(`/instructor/activity/${activityId}/submissions`, selectedClass.id)} className="student-back-link">Back to queue</NavLink><em className={`submission-status submission-status--${completion ? 'complete' : record.status}`}>{submissionStatusLabel(record, formatStatus)}</em></nav>
      <header className="academic-project-heading"><div><p>Submission review</p><h2>{record.student.fullName} · {record.activityTitle}</h2><span>{record.attemptLabel} · Submitted {formatDate(record.submittedAt)}{record.isLate ? ' · Accepted late' : ''}{record.student.email ? ` · ${record.student.email}` : ''}</span></div></header>
      {state.notice && <RequestState kind={state.notice.startsWith('Another') ? 'conflict' : 'empty'} compact title={state.notice.startsWith('Another') ? 'Latest version loaded' : 'Submission updated'} message={state.notice} />}
      {current.error && <RequestState kind="unavailable" compact error={current.error} action={<button type="button" className="student-outline-action" onClick={() => load({ preserveDraft: true })}>Refresh record</button>} />}
      {archived && <RequestState kind="unavailable" compact title="Archived record" message="Archived classes and activities are read-only." />}
      {isInstructorSubmissionPending(record) && <p className="submission-notice">Assessment is processing. This page refreshes the authoritative status without changing the submission.</p>}
      {current.bounded && <p className="submission-notice">Automatic refresh stopped after the bounded polling window. Assessment may still be processing.</p>}
      {(current.bounded || current.error) && isInstructorSubmissionPending(record) && <button type="button" className="student-outline-action" onClick={() => load({ preserveDraft: true })}>Refresh assessment status</button>}


      <SubmissionSections label="Instructor submission sections" sections={[
        { id: 'review', label: 'Review', content: <>
          {record.status === 'released' && <section className="submission-released-result"><p className="student-feedback-eyebrow">{record.isCreditedResult ? 'Credited result' : 'Released result'}</p><h2>{completion ? 'Feedback released · Complete' : `${score(record.scores.finalScore)} / ${score(record.scores.totalPoints)} points`}</h2><p>{record.feedback?.text || 'No textual feedback was released.'}</p>{record.feedback?.releasedAt && <small>Feedback released {formatDate(record.feedback.releasedAt)}</small>}</section>}
          {editable && !completion && <p className="academic-inline-help">Inspect Submitted code and Test results before scoring. Add scores and feedback, save the review draft, then release the result.</p>}
          {record.status !== 'released' && !completion && <div className="academic-review-summary"><div><span>Saved grade preview</span><strong>{score(projectedFinalScore)} / {score(record.scores.totalPoints)} points</strong></div><small>Not released to the Student</small></div>}
          {(reviewDirty || correctionDirty) && <p className="academic-inline-help" role="status">{correctionDirty ? 'Record or clear your automated-score correction before releasing.' : 'Save your grading and feedback changes before releasing.'} The preview shows the saved result.</p>}
          {completion && <section className="instructor-score-panel"><h3>Complete · Ungraded</h3><p>Official submission accepted. Feedback release is separate from completion.</p></section>}
          {weighted && !completion && <p className="academic-inline-help">Correctness (automated): {score(record.scores.effectiveAutomatedScore)} / {score(record.scores.automatedMaximum)}. {editable ? 'To correct it with a reason, open Tools & history. The other criteria are awarded below.' : 'Released results are locked.'}</p>}{editable && <form className="instructor-feedback-panel instructor-live-feedback" onSubmit={saveReview}><label>Private feedback draft<textarea aria-label="Private feedback draft" aria-describedby="feedback-draft-help" value={review.feedbackText} maxLength={20000} onChange={(event) => setReview((value) => ({ ...value, feedbackText: event.target.value }))} /><small id="feedback-draft-help">Saving an empty field clears the unreleased draft.</small></label>{!completion && record.rubricCriteria.length > 0 && <fieldset><legend>Instructor rubric</legend>{record.rubricCriteria.map(criterion => <label key={criterion.id}>{criterion.name} / {criterion.maximumPoints}<input type="number" min="0" max={criterion.maximumPoints} step="0.01" value={review.rubricScores.find(row => row.criterionId === criterion.id)?.points ?? ''} onChange={event => setReview(value => ({ ...value, rubricScores: value.rubricScores.map(row => row.criterionId === criterion.id ? { ...row, points: event.target.value } : row) }))} /></label>)}<p>Instructor total: {rubricTotal(review.rubricScores)} / {record.scores.instructorMaximum}</p></fieldset>}{!completion && !record.rubricCriteria.length && <label>Instructor points<input type="number" min="0" max={record.scores.instructorMaximum} step="0.01" value={review.instructorPoints} onChange={(event) => setReview((value) => ({ ...value, instructorPoints: event.target.value }))} /></label>}<div className="instructor-form-actions"><button type="submit" className="student-primary-action" disabled={!reviewValid || Boolean(busy)}>{busy === 'review' ? 'Saving…' : 'Save review draft'}</button></div></form>}
          {canRelease(record) && !archived && <section className="instructor-release-panel"><div><h3>{completion ? 'Release feedback' : 'Release result'}</h3><p>{completion ? 'Share your saved comments with the Student.' : 'Share the final score and feedback with the Student.'} This cannot be undone.</p></div><button type="button" className="student-primary-action" disabled={Boolean(busy) || reviewDirty || correctionDirty} onClick={() => setConfirmAction('release')}>{busy === 'release' ? 'Releasing…' : completion ? 'Release feedback' : 'Release final result'}</button></section>}
          {!completion && <details className="instructor-score-panel academic-score-breakdown"><summary>Score breakdown</summary>
        <div className="instructor-section-title"><h3>Score components</h3></div>
        <dl className="activity-facts"><div><dt>Original automated</dt><dd>{score(record.scores.originalAutomatedScore)} / {score(record.scores.automatedMaximum)}</dd></div><div><dt>{weighted ? 'Correctness (effective)' : 'Effective automated'}</dt><dd>{score(record.scores.effectiveAutomatedScore)} / {score(record.scores.automatedMaximum)}</dd></div><div><dt>Instructor points</dt><dd>{score(record.scores.instructorPoints)} / {score(record.scores.instructorMaximum)}</dd></div><div><dt>{record.status === 'released' ? 'Released final score' : 'Projected final score'}</dt><dd>{record.status === 'released' ? score(record.scores.finalScore) : score(projectedFinalScore)} / {score(record.scores.totalPoints)}</dd></div></dl>
        {record.rubricCriteria.length > 0 && <dl className="activity-facts">{record.rubricCriteria.map(criterion => <div key={criterion.id}><dt>{criterion.name}</dt><dd>{score(record.rubricScores.find(row => row.criterionId === criterion.id)?.points ?? 0)} / {score(criterion.maximumPoints)}</dd></div>)}</dl>}
      </details>}
          <details className="academic-record-metadata"><summary>Submission details</summary><dl className="academic-record-facts"><div><dt>Attempt record</dt><dd>{record.attemptLabel}<small>{record.countsTowardAttemptLimit ? 'Counts toward normal allowance' : 'Does not count toward normal allowance'}</small></dd></div><div><dt>{completion ? 'Completion' : 'Credited-result policy'}</dt><dd>{completion ? 'Complete · official submission accepted' : current.activity.creditPolicy === 'HIGHEST' ? 'Highest released attempt' : 'Latest released attempt'}{record.isCreditedResult && <small>Current credited result</small>}</dd></div><div><dt>Activity state</dt><dd>{formatStatus(current.activity.status)}</dd></div></dl></details>
          {canResolveAssessmentFailure(record) && !archived && <section className="instructor-failure-panel"><div className="instructor-section-title"><h3>Infrastructure assessment failure</h3><span>The original submission remains immutable</span></div><p>Retry the same assessment first when appropriate, or explicitly resolve the infrastructure failure.</p><button type="button" className="student-outline-action" onClick={retry} disabled={Boolean(busy) || !capabilities.java.execution}>{busy === 'retry' ? 'Queueing retry…' : 'Retry same assessment'}</button>{!capabilities.java.execution && <p className="activity-lifecycle-note">Java assessment retry is unavailable in this environment.</p>}<form onSubmit={resolveFailure}><label>Resolution<select value={resolution.resolutionType} onChange={(event) => setResolution((value) => ({ ...value, resolutionType: event.target.value, replacementExpiresAt: '' }))}><option value="CLOSED_WITHOUT_REPLACEMENT">Close without replacement</option><option value="REPLACEMENT_GRANTED">Grant replacement attempt</option></select></label>{resolution.resolutionType === 'REPLACEMENT_GRANTED' && <label>Replacement expires (local time)<input type="datetime-local" value={resolution.replacementExpiresAt} onChange={(event) => setResolution((value) => ({ ...value, replacementExpiresAt: event.target.value }))} /><small>Local time; availability is checked when the Student submits.</small></label>}<label>Mandatory reason<textarea value={resolution.reason} maxLength={2000} onChange={(event) => setResolution((value) => ({ ...value, reason: event.target.value }))} /></label><button type="submit" className="student-primary-action" disabled={!resolutionValid || Boolean(busy)}>{busy === 'resolution' ? 'Resolving…' : 'Resolve failure'}</button></form></section>}

      {record.failureResolution && <section className="submission-resolution instructor-resolution-record"><h2>Infrastructure resolution</h2><p>{formatStatus(record.failureResolution.resolutionType)}</p><p>{record.failureResolution.reason}</p><dl><div><dt>Resolved</dt><dd>{formatDate(record.failureResolution.resolvedAt)}</dd></div>{record.failureResolution.replacementExpiresAt && <div><dt>Replacement expiration</dt><dd>{formatDate(record.failureResolution.replacementExpiresAt)}</dd></div>}<div><dt>Replacement status</dt><dd>{record.failureResolution.replacementConsumedAt ? `Consumed ${formatDate(record.failureResolution.replacementConsumedAt)}` : record.failureResolution.replacementExpiresAt ? 'Unconsumed; the server enforces expiration when the student submits' : 'No replacement granted'}</dd></div></dl></section>}
        </> },
        { id: 'source', label: 'Submitted code', content: <>
          <section className="instructor-code-card"><div className="instructor-section-title"><h3>Immutable submitted source</h3><span>Read-only</span></div><pre>{record.sourceCode || 'No source snapshot was returned.'}</pre></section>
          <InstructorSimilarityPanel key={key} submissions={submissions} submissionId={submissionId} activityId={activityId} classId={selectedClass.id} />
        </> },
        { id: 'tests', label: 'Test results', content: <AssessmentEvidence record={record} /> },
        { id: 'tools', label: 'Tools & history', content: <>
          <section className="instructor-testcase-panel instructor-review-rerun">
        <div className="instructor-section-title"><h3>Fresh Instructor rerun</h3><span>Separate from the original assessment</span></div>
        <details className="academic-inline-help"><summary>About reruns</summary><p>Runs the saved source and test inputs without changing attempts, grades, feedback, or original evidence.</p></details>
        {!archived && <button type="button" className="student-outline-action" onClick={startRerun} disabled={Boolean(busy) || !capabilities.java.execution || isInstructorSubmissionPending(record) || Boolean(currentRerun && ['queued', 'running'].includes(currentRerun.status))}>{busy === 'rerun' ? 'Queueing rerun…' : 'Rerun submitted source'}</button>}
        {!capabilities.java.execution && <p className="activity-lifecycle-note">Java execution is unavailable in this environment.</p>}
        {archived && <p className="activity-lifecycle-note">Archived records cannot start a new rerun.</p>}
        {rerunError && <RequestState kind={errorKind(rerunError)} compact error={rerunError} />}
        {currentRerun && <><p role="status">Rerun {formatStatus(currentRerun.status)} · compile {formatStatus(currentRerun.compileStatus)} · runtime {formatStatus(currentRerun.runtimeStatus)}</p>{currentRerun.compilerOutput && <><strong>Fresh compiler output</strong><pre>{currentRerun.compilerOutput}</pre></>}{currentRerun.status === 'failed' && <p>Worker execution failed. The original assessment and score remain unchanged.</p>}{currentRerun.testOutcomes.map((item) => <details className="instructor-assessment-case" key={item.order}><summary><strong>{item.name}</strong><span>{item.isHidden ? 'Hidden' : 'Visible'}</span><em>{formatStatus(item.outcome)}</em></summary><dl><div><dt>Saved input</dt><dd><pre>{item.input ?? 'No input'}</pre></dd></div><div><dt>Expected output</dt><dd><pre>{item.expectedOutput}</pre></dd></div><div><dt>Fresh actual output</dt><dd><pre>{item.actualOutput ?? 'No output'}</pre></dd></div>{item.errorMessage && <div><dt>Runtime detail</dt><dd><pre>{item.errorMessage}</pre></dd></div>}</dl></details>)}</>}
        {(rerunBounded || rerunError) && currentRerun && <><p>Automatic refresh stopped. The server-side job may still be processing.</p><button type="button" className="student-outline-action" disabled={rerunRefreshing} onClick={() => { void refreshRerunManually() }}>{rerunRefreshing ? 'Refreshing rerun…' : 'Refresh rerun'}</button></>}
      </section>
          {!completion && <section className="academic-score-tools"><CorrectionHistory corrections={record.corrections} />{editable && <form className="instructor-correction-form" onSubmit={correctScore}><h3>{weighted ? 'Edit Correctness Score' : 'Edit Automated Score'}</h3><p>This appends a correction; it never rewrites the original evidence.</p><label>{weighted ? 'New effective Correctness score' : 'New effective automated score'}<input type="number" min="0" max={record.scores.automatedMaximum} step="0.01" aria-describedby="origin-correction-hint" value={correction.newEffectiveScore} onChange={(event) => setCorrection((value) => ({ ...value, newEffectiveScore: event.target.value }))} /></label><label>Correction reason<textarea aria-describedby="origin-correction-hint" minLength={10} value={correction.reason} maxLength={2000} onChange={(event) => setCorrection((value) => ({ ...value, reason: event.target.value }))} /></label><p id="origin-correction-hint" className="academic-inline-help" aria-live="polite">{busy ? 'Wait for the current action to finish.' : correctionHint || 'Ready to record this correction. Original assessment evidence is retained.'}</p><button type="submit" className="student-outline-action" aria-describedby="origin-correction-hint" disabled={!correctionValid || Boolean(busy)}>{busy === 'correction' ? 'Recording…' : 'Record correction'}</button></form>}</section>}
        </> },
      ]} />
      {confirmation}
      {confirmAction === 'release' && <AppDialog title={completion ? 'Release feedback?' : 'Release final result?'} busy={Boolean(busy)} onClose={() => setConfirmAction('')}><p>Release this saved review to the Student? Released reviews cannot be edited.</p><footer><button type="button" className="student-outline-action" onClick={() => setConfirmAction('')} disabled={Boolean(busy)}>Cancel</button><button type="button" className="student-primary-action" onClick={release} disabled={Boolean(busy) || reviewDirty || correctionDirty}>Confirm release</button></footer></AppDialog>}
    </section>
  )
}

export function InstructorActivityMonitorRedirect() {
  const { activityId } = useParams()
  const { selectedClass, requestedClassId, selectionStatus } = useClasses()
  if (selectionStatus !== 'ready') return <RequestState kind="loading" message="Resolving the selected class." />
  if (!selectedClass || !activityId) return <RequestState kind="notFound" />
  return <Navigate replace to={classHref(`/instructor/activity/${activityId}/submissions`, selectedClass.id || requestedClassId)} />
}
