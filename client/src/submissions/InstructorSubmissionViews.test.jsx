import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/api-client.js'
import { ClassContext } from '../classes/class-context.js'
import {
  InstructorActivityMonitorRedirect,
  InstructorSubmissionQueue,
  InstructorSubmissionReview,
} from './InstructorSubmissionViews.jsx'

const classId = '00000000-0000-4000-8000-000000000001'
const otherClassId = '00000000-0000-4000-8000-000000000002'
const activityId = '00000000-0000-4000-8000-000000000010'
const submissionId = '00000000-0000-4000-8000-000000000020'

const selectedClass = { id: classId, className: 'Programming Fundamentals', section: 'BSIT 1A', status: 'ACTIVE' }
const activity = { id: activityId, classId, title: 'Repository-backed Assessment', dueDate: '2099-09-03T09:00:00.000Z', status: 'PUBLISHED' }
const pagination = { page: 1, pageSize: 20, totalItems: 1, totalPages: 1, hasNextPage: false, hasPreviousPage: false }

function record(overrides = {}) {
  return {
    id: submissionId,
    activityId,
    activityTitle: activity.title,
    attemptLabel: 'Attempt 1',
    replacementForAttemptNumber: null,
    attemptNumber: 1,
    countsTowardAttemptLimit: true,
    submittedAt: '2026-08-10T01:00:00.000Z',
    status: 'assessed',
    isLate: false,
    updatedAt: '2026-08-10T01:00:00.000Z',
    student: { id: 'student-1', fullName: 'Synthetic Student', email: 'student@example.edu' },
    sourceCode: 'public class Main { public static void main(String[] args) {} }',
    assessment: {
      compileStatus: 'succeeded',
      runtimeStatus: 'succeeded',
      compilerOutput: 'Compilation succeeded.',
      infrastructureFailureCode: null,
      startedAt: '2026-08-10T01:00:01.000Z',
      completedAt: '2026-08-10T01:00:02.000Z',
      testResults: [
        { testCaseId: 'visible-1', name: 'Visible sample', order: 1, input: '1', expectedOutput: '1', isHidden: false, outcome: 'passed', actualOutput: '1', automatedPoints: 40, maximumPoints: 40, executionTimeMs: 2 },
        { testCaseId: 'hidden-1', name: 'Hidden boundary', order: 2, input: 'HIDDEN-INPUT', expectedOutput: 'HIDDEN-EXPECTED', isHidden: true, outcome: 'failed', actualOutput: 'HIDDEN-ACTUAL', errorMessage: null, automatedPoints: 0, maximumPoints: 40, executionTimeMs: 3 },
      ],
    },
    scores: { originalAutomatedScore: 40, effectiveAutomatedScore: 40, automatedMaximum: 80, instructorPoints: 0, instructorMaximum: 20, finalScore: null, totalPoints: 100 },
    corrections: [],
    feedback: null,
    failureResolution: null,
    ...overrides,
  }
}

function activityTransport(overrides = {}) {
  return { getActivity: vi.fn().mockResolvedValue({ data: activity }), ...overrides }
}

function submissionTransport(overrides = {}) {
  return {
    listSubmissions: vi.fn().mockResolvedValue({ data: [record()], pagination }),
    getSubmission: vi.fn().mockResolvedValue({ data: record() }),
    compareSimilarity: vi.fn(),
    correctAutomatedScore: vi.fn(),
    saveReview: vi.fn(),
    releaseSubmission: vi.fn(),
    retryAssessment: vi.fn(),
    createReviewRun: vi.fn(),
    getReviewRun: vi.fn(),
    resolveAssessmentFailure: vi.fn(),
    ...overrides,
  }
}

function renderInstructor(element, {
  entry = `/instructor/activity/${activityId}/submissions/${submissionId}?classId=${classId}`,
  path = '/instructor/activity/:activityId/submissions/:submissionId',
  context = {},
  destination = false,
} = {}) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ClassContext.Provider value={{ selectedClass, requestedClassId: classId, selectionStatus: 'ready', selectionError: null, ...context }}>
        <Routes>
          <Route path={path} element={element} />
          {destination && <Route path="/instructor/activity/:activityId/submissions" element={<LocationProbe />} />}
        </Routes>
      </ClassContext.Provider>
    </MemoryRouter>,
  )
}

function LocationProbe() {
  const location = useLocation()
  return <p>{location.pathname}{location.search}</p>
}

afterEach(() => vi.restoreAllMocks())

describe('instructor submission queue', () => {
  it('loads only the selected activity, supports status filtering, and links real identities', async () => {
    const submissions = submissionTransport()
    renderInstructor(<InstructorSubmissionQueue api={activityTransport()} submissions={submissions} />, {
      entry: `/instructor/activity/${activityId}/submissions?classId=${classId}`,
      path: '/instructor/activity/:activityId/submissions',
    })

    expect(await screen.findByText('Synthetic Student')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Synthetic Student/ })).toHaveAttribute('href', `/instructor/activity/${activityId}/submissions/${submissionId}?classId=${classId}`)
    expect(screen.queryByText(/Missing student/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Similarity/i)).not.toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Activity settings' })).toHaveAttribute('href', `/instructor/activity/${activityId}/settings?classId=${classId}`)
    expect(screen.getByRole('link', { name: 'Back to activities' })).toHaveAttribute('href', `/instructor/activity?classId=${classId}`)
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }))
    await userEvent.click(screen.getByRole('option', { name: 'Reviewed' }))
    await waitFor(() => expect(submissions.listSubmissions).toHaveBeenLastCalledWith(activityId, { page: 1, pageSize: 20, status: 'REVIEWED' }, expect.any(Object)))
  })

  it('fails closed when the activity or returned submission disagrees with route context', async () => {
    renderInstructor(<InstructorSubmissionQueue api={activityTransport({ getActivity: vi.fn().mockResolvedValue({ data: { ...activity, classId: otherClassId } }) })} submissions={submissionTransport()} />, {
      entry: `/instructor/activity/${activityId}/submissions?classId=${classId}`,
      path: '/instructor/activity/:activityId/submissions',
    })
    expect(await screen.findByText('The requested Origin record was not found.')).toBeInTheDocument()
  })

  it('redirects the legacy monitor route to the canonical queue without inventing totals', async () => {
    renderInstructor(<InstructorActivityMonitorRedirect />, {
      entry: `/instructor/activity/${activityId}/monitor?classId=${classId}`,
      path: '/instructor/activity/:activityId/monitor',
      destination: true,
    })
    expect(await screen.findByText(`/instructor/activity/${activityId}/submissions?classId=${classId}`)).toBeInTheDocument()
  })
})

describe('instructor submission review', () => {
  it('compares official source only on request and links the matched attempt into the existing review', async () => {
    const peerId = '00000000-0000-4000-8000-000000000021'
    const submissions = submissionTransport({
      compareSimilarity: vi.fn().mockResolvedValue({
        data: {
          submissionId, activityId, status: 'ready', candidateCount: 2, comparedCount: 1,
          matches: [{ submissionId: peerId, studentName: 'Synthetic Peer', attemptNumber: 2, percentage: 80, sharedWindows: 40, totalWindows: 50 }],
        },
      }),
      getSubmission: vi.fn((id) => Promise.resolve({ data: record({ id }) })),
    })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    await userEvent.click(await screen.findByRole('tab', { name: 'Submitted code' }))
    expect(submissions.compareSimilarity).not.toHaveBeenCalled()
    expect(screen.getByText(/does not establish plagiarism/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Compare Submissions' }))
    expect(submissions.compareSimilarity).toHaveBeenCalledWith(submissionId, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(await screen.findByText('80% similarity')).toBeVisible()
    const link = screen.getByRole('link', { name: 'Synthetic Peer · Attempt 2' })
    expect(link).toHaveAttribute('href', `/instructor/activity/${activityId}/submissions/${peerId}?classId=${classId}`)
    await userEvent.click(link)
    await waitFor(() => expect(submissions.getSubmission).toHaveBeenLastCalledWith(peerId, expect.any(Object)))
    expect(screen.queryByText('80% similarity')).not.toBeInTheDocument()
    expect(submissions.compareSimilarity).toHaveBeenCalledTimes(1)
    expect(submissions.saveReview).not.toHaveBeenCalled()
    expect(submissions.createReviewRun).not.toHaveBeenCalled()
  })

  it('keeps the review usable after comparison errors and withholds a percentage for insufficient code', async () => {
    const submissions = submissionTransport({
      compareSimilarity: vi.fn()
        .mockRejectedValueOnce(new ApiError({ status: 503, code: 'SERVICE_UNAVAILABLE' }))
        .mockResolvedValueOnce({ data: { submissionId, activityId, status: 'insufficient_source', matches: [] } }),
    })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    await userEvent.click(await screen.findByRole('tab', { name: 'Submitted code' }))
    await userEvent.click(screen.getByRole('button', { name: 'Compare Submissions' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByText('Immutable submitted source')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Compare Submissions' }))
    expect(await screen.findByText(/too little distinct code/)).toBeVisible()
    expect(screen.queryByText(/% similarity/)).not.toBeInTheDocument()
  })

  it.each(['class Main {}\n', '/*\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> student\n*/\nclass Main {}\n'])('renders the exact immutable source without inserting or stripping markers', async (sourceCode) => {
    const submissions = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: record({ sourceCode }) }) })
    const { container } = renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Submitted code' }))
    expect(container.querySelector('.instructor-code-card pre').textContent).toBe(sourceCode)
  })

  it('saves each rubric criterion with the version and blocks release of unsaved criterion changes', async () => {
    const criteria = [{ id: 'readability', name: 'Readability', maximumPoints: 10 }, { id: 'organization', name: 'Organization', maximumPoints: 10 }]
    const saved = record({ status: 'reviewed', rubricCriteria: criteria, rubricScores: criteria.map(row => ({ criterionId: row.id, points: 0 })) })
    const submissions = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: saved }), saveReview: vi.fn().mockResolvedValue({ data: { ...saved, scores: { ...saved.scores, instructorPoints: 17 }, rubricScores: [{ criterionId: 'readability', points: 8 }, { criterionId: 'organization', points: 9 }], updatedAt: '2026-08-10T02:00:00.000Z' } }) })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    const first = await screen.findByRole('spinbutton', { name: 'Readability / 10' })
    fireEvent.change(first, { target: { value: '8' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Organization / 10' }), { target: { value: '9' } })
    expect(screen.getByText('Instructor total: 17 / 20')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Release final result' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Save review draft' }))
    expect(submissions.saveReview).toHaveBeenCalledWith(submissionId, { expectedUpdatedAt: saved.updatedAt, instructorPoints: 17, feedbackText: '', rubricScores: [{ criterionId: 'readability', points: 8 }, { criterionId: 'organization', points: 9 }] })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Release final result' })).toBeEnabled())
    expect(screen.getByText('57 / 100 points')).toBeInTheDocument()
  })

  it('shows immutable source and authorized hidden evidence without per-test edits', async () => {
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissionTransport()} />)

    expect(await screen.findByText('Immutable submitted source')).toBeInTheDocument()
    expect(screen.getByText('Hidden boundary')).toBeInTheDocument()
    expect(screen.getByText('Hidden')).toBeInTheDocument()
    expect(screen.getByText('HIDDEN-INPUT')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Run Tests' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Java source similarity' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Hidden boundary points/i)).not.toBeInTheDocument()
    expect(screen.getByText('Saved grade preview')).toBeInTheDocument()
  })

  it('reruns the submitted source separately without changing the original review or score', async () => {
    const runId = '00000000-0000-4000-8000-000000000030'
    const queued = { id: runId, submissionId, activityId, status: 'queued', compileStatus: 'pending', runtimeStatus: 'not_run', testOutcomes: [] }
    const done = { ...queued, status: 'succeeded', compileStatus: 'success', runtimeStatus: 'passed', testOutcomes: [
      { name: 'Hidden rerun', order: 1, isHidden: true, input: '3', expectedOutput: '6', actualOutput: '6', outcome: 'passed' },
    ] }
    const submissions = submissionTransport({
      createReviewRun: vi.fn().mockResolvedValue({ data: queued }),
      getReviewRun: vi.fn().mockResolvedValue({ data: done }),
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} pollingOptions={{ initialDelayMs: 10, maximumDurationMs: 500 }} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
    await userEvent.click(screen.getByRole('button', { name: 'Rerun submitted source' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm', exact: true }))
    expect(submissions.createReviewRun).toHaveBeenCalledWith(submissionId)
    expect(await screen.findByText('Hidden rerun')).toBeInTheDocument()
    expect(screen.getByText('Fresh actual output')).toBeInTheDocument()
    expect(screen.getByText('Separate from the original assessment')).toBeInTheDocument()
    expect(submissions.getReviewRun).toHaveBeenCalledWith(submissionId, runId, expect.any(Object))
    expect(submissions.saveReview).not.toHaveBeenCalled()
    expect(submissions.correctAutomatedScore).not.toHaveBeenCalled()
    expect(submissions.releaseSubmission).not.toHaveBeenCalled()
  })

  it('does not restart automatic polling while a manual rerun refresh is pending', async () => {
    const runId = '00000000-0000-4000-8000-000000000030'
    const queued = { id: runId, submissionId, activityId, status: 'queued', compileStatus: 'pending', runtimeStatus: 'not_run', testOutcomes: [] }
    const submissions = submissionTransport({
      createReviewRun: vi.fn().mockResolvedValue({ data: queued }),
      getReviewRun: vi.fn().mockResolvedValue({ data: queued }),
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} pollingOptions={{ initialDelayMs: 10, maximumDelayMs: 10, maximumDurationMs: 30 }} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
    await userEvent.click(screen.getByRole('button', { name: 'Rerun submitted source' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm', exact: true }))
    await screen.findByRole('button', { name: 'Refresh rerun' })

    submissions.getReviewRun.mockClear()
    let resolveRefresh
    submissions.getReviewRun.mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve }))
      .mockResolvedValue({ data: queued })
    await userEvent.click(screen.getByRole('button', { name: 'Refresh rerun' }))
    expect(submissions.getReviewRun).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(submissions.getReviewRun).toHaveBeenCalledTimes(1)
    resolveRefresh({ data: queued })
    await waitFor(() => expect(submissions.getReviewRun).toHaveBeenCalledTimes(2))
  })

  it('ends the manual refresh state when the rerun has completed', async () => {
    const runId = '00000000-0000-4000-8000-000000000030'
    const queued = { id: runId, submissionId, activityId, status: 'queued', compileStatus: 'pending', runtimeStatus: 'not_run', testOutcomes: [] }
    const submissions = submissionTransport({
      createReviewRun: vi.fn().mockResolvedValue({ data: queued }),
      getReviewRun: vi.fn().mockResolvedValue({ data: queued }),
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} pollingOptions={{ initialDelayMs: 10, maximumDelayMs: 10, maximumDurationMs: 30 }} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
    await userEvent.click(screen.getByRole('button', { name: 'Rerun submitted source' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm', exact: true }))
    await screen.findByRole('button', { name: 'Refresh rerun' })

    submissions.getReviewRun.mockResolvedValue({ data: { ...queued, status: 'succeeded', compileStatus: 'success', runtimeStatus: 'passed' } })
    await userEvent.click(screen.getByRole('button', { name: 'Refresh rerun' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Rerun succeeded/i))
    expect(screen.queryByRole('button', { name: 'Refresh rerun' })).not.toBeInTheDocument()
    expect(screen.queryByText(/server-side job may still be processing/i)).not.toBeInTheDocument()
  })

  it('adopts every returned version across correction, review, and release', async () => {
    const versionA = '2026-08-10T01:00:00.000Z'
    const versionB = '2026-08-10T01:01:00.000Z'
    const versionC = '2026-08-10T01:02:00.000Z'
    const versionD = '2026-08-10T01:03:00.000Z'
    const submissions = submissionTransport({
      correctAutomatedScore: vi.fn().mockResolvedValue({ data: record({ updatedAt: versionB, scores: { ...record().scores, effectiveAutomatedScore: 38 }, corrections: [{ correctionNumber: 1, originalAutomatedScore: 40, previousEffectiveScore: 40, newEffectiveScore: 38, reason: 'Correction supported by evidence.', correctedById: 'instructor-1', correctedAt: versionB }] }) }),
      saveReview: vi.fn().mockResolvedValue({ data: record({ status: 'reviewed', updatedAt: versionC, scores: { ...record().scores, effectiveAutomatedScore: 38, instructorPoints: 12 }, feedback: { text: 'Private draft feedback.', instructorId: 'instructor-1', updatedAt: versionC, releasedAt: null } }) }),
      releaseSubmission: vi.fn().mockResolvedValue({ data: record({ status: 'released', updatedAt: versionD, scores: { ...record().scores, effectiveAutomatedScore: 38, instructorPoints: 12, finalScore: 50 }, feedback: { text: 'Private draft feedback.', instructorId: 'instructor-1', updatedAt: versionC, releasedAt: versionD } }) }),
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)

    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
    await userEvent.type(screen.getByLabelText('New effective automated score'), '38')
    await userEvent.type(screen.getByLabelText('Correction reason'), 'Correction supported by evidence.')
    await userEvent.click(screen.getByRole('button', { name: 'Record correction' }))
    await screen.findByText('Automated-score correction recorded. Original assessment evidence remains unchanged.')

    await userEvent.click(screen.getByRole('tab', { name: 'Review' }))
    fireEvent.change(screen.getByLabelText('Instructor points'), { target: { value: '12' } })
    await userEvent.type(screen.getByLabelText(/^Private feedback draft/), 'Private draft feedback.')
    await userEvent.click(screen.getByRole('button', { name: 'Save review draft' }))
    await screen.findByText('Review and private feedback draft saved.')
    await userEvent.click(screen.getByRole('button', { name: 'Release final result' }))
    expect(submissions.releaseSubmission).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm release' }))
    expect(await screen.findByText('Final score and feedback released.')).toBeInTheDocument()

    expect(submissions.correctAutomatedScore).toHaveBeenCalledWith(submissionId, expect.objectContaining({ expectedUpdatedAt: versionA, newEffectiveScore: 38 }))
    expect(submissions.saveReview).toHaveBeenCalledWith(submissionId, expect.objectContaining({ expectedUpdatedAt: versionB, instructorPoints: 12, feedbackText: 'Private draft feedback.' }))
    expect(submissions.releaseSubmission).toHaveBeenCalledWith(submissionId, { expectedUpdatedAt: versionC })
    expect(screen.getByText('Released final score')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record correction' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save review draft' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Review Again/i)).not.toBeInTheDocument()
  })

  it('preserves unsaved forms and refetches without replaying a stale mutation', async () => {
    const submissions = submissionTransport({
      getSubmission: vi.fn()
        .mockResolvedValueOnce({ data: record() })
        .mockResolvedValueOnce({ data: record({ updatedAt: '2026-08-10T02:00:00.000Z' }) }),
      correctAutomatedScore: vi.fn().mockRejectedValue(new ApiError({ status: 409, code: 'STALE_SUBMISSION_VERSION', message: 'stale' })),
    })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))

    await userEvent.type(screen.getByLabelText('New effective automated score'), '39')
    await userEvent.type(screen.getByLabelText('Correction reason'), 'Preserve this correction reason.')
    await userEvent.click(screen.getByRole('tab', { name: 'Review' }))
    fireEvent.change(screen.getByLabelText('Instructor points'), { target: { value: '11' } })
    await userEvent.type(screen.getByLabelText(/^Private feedback draft/), 'Preserved review draft.')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
    await userEvent.click(screen.getByRole('button', { name: 'Record correction' }))

    expect(await screen.findByText('Latest version loaded')).toBeInTheDocument()
    expect(screen.getByLabelText('New effective automated score')).toHaveValue(39)
    expect(screen.getByLabelText('Correction reason')).toHaveValue('Preserve this correction reason.')
    expect(screen.getByLabelText('Instructor points')).toHaveValue(11)
    expect(screen.getByLabelText(/^Private feedback draft/)).toHaveValue('Preserved review draft.')
    expect(submissions.correctAutomatedScore).toHaveBeenCalledTimes(1)
    expect(submissions.getSubmission).toHaveBeenCalledTimes(2)
  })

  it('rejects a mutation response whose identifiers disagree with the review route', async () => {
    const submissions = submissionTransport({
      correctAutomatedScore: vi.fn().mockResolvedValue({ data: record({ id: '00000000-0000-4000-8000-000000000099' }) }),
    })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
    fireEvent.change(screen.getByLabelText('New effective automated score'), { target: { value: '39' } })
    await userEvent.type(screen.getByLabelText('Correction reason'), 'Reject mismatched response identity.')
    await userEvent.click(screen.getByRole('button', { name: 'Record correction' }))

    expect(await screen.findByText('The requested Origin record was not found.')).toBeInTheDocument()
    expect(screen.getByText('Assessed')).toBeInTheDocument()
  })

  it('clears feedback only by sending the backend-defined empty string', async () => {
    const reviewed = record({ status: 'reviewed', feedback: { text: 'Existing draft', instructorId: 'instructor-1', updatedAt: '2026-08-10T01:00:00.000Z', releasedAt: null } })
    const submissions = submissionTransport({
      getSubmission: vi.fn().mockResolvedValue({ data: reviewed }),
      saveReview: vi.fn().mockResolvedValue({ data: record({ status: 'reviewed', updatedAt: '2026-08-10T02:00:00.000Z', feedback: null }) }),
    })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    expect(await screen.findByLabelText(/^Private feedback draft/)).toHaveValue('Existing draft')
    await userEvent.clear(screen.getByLabelText(/^Private feedback draft/))
    await userEvent.click(screen.getByRole('button', { name: 'Save review draft' }))
    expect(await screen.findByText('Review saved and the unreleased feedback draft was cleared.')).toBeInTheDocument()
    expect(submissions.saveReview).toHaveBeenCalledWith(submissionId, expect.objectContaining({ feedbackText: '' }))
  })

  it('enforces correction and instructor-point bounds before calling the backend', async () => {
    const submissions = submissionTransport()
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    await screen.findByText('Immutable submitted source')
    await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))

    fireEvent.change(screen.getByLabelText('New effective automated score'), { target: { value: '81' } })
    await userEvent.type(screen.getByLabelText('Correction reason'), 'A sufficiently detailed correction reason.')
    expect(screen.getByRole('button', { name: 'Record correction' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('New effective automated score'), { target: { value: '70' } })
    await userEvent.clear(screen.getByLabelText('Correction reason'))
    await userEvent.type(screen.getByLabelText('Correction reason'), 'short')
    expect(screen.getByRole('button', { name: 'Record correction' })).toBeDisabled()

    await userEvent.click(screen.getByRole('tab', { name: 'Review' }))
    fireEvent.change(screen.getByLabelText('Instructor points'), { target: { value: '21' } })
    expect(screen.getByRole('button', { name: 'Save review draft' })).toBeDisabled()
    expect(submissions.correctAutomatedScore).not.toHaveBeenCalled()
    expect(submissions.saveReview).not.toHaveBeenCalled()
  })

  it('retries the same failed submission and boundedly polls the returned version', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const failed = record({ status: 'assessment_failed', assessment: { ...record().assessment, infrastructureFailureCode: 'JAVA_RUNTIME_UNAVAILABLE' } })
    const queued = record({ status: 'queued', updatedAt: '2026-08-10T02:00:00.000Z', assessment: { ...record().assessment, compileStatus: 'pending', runtimeStatus: 'not_run', testResults: [] } })
    const submissions = submissionTransport({
      getSubmission: vi.fn().mockResolvedValueOnce({ data: failed }).mockResolvedValueOnce({ data: record({ status: 'assessed', updatedAt: '2026-08-10T03:00:00.000Z' }) }),
      retryAssessment: vi.fn().mockResolvedValue({ data: queued }),
    })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} pollingOptions={{ initialDelayMs: 1, maximumDelayMs: 1, maximumDurationMs: 100 }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Retry same assessment' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm', exact: true }))
    expect(submissions.retryAssessment).toHaveBeenCalledWith(submissionId, { expectedUpdatedAt: failed.updatedAt })
    await waitFor(() => expect(submissions.getSubmission).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Assessed')).toBeInTheDocument()
  })

  it('resolves failures with exact close and time-limited replacement contracts', async () => {
    const failed = record({ status: 'assessment_failed' })
    const resolved = record({ status: 'failed_resolved', updatedAt: '2026-08-10T02:00:00.000Z', failureResolution: { resolutionType: 'REPLACEMENT_GRANTED', reason: 'Infrastructure failed after retry.', resolvedById: 'instructor-1', resolvedAt: '2026-08-10T02:00:00.000Z', replacementExpiresAt: '2099-09-04T09:00:00.000Z', replacementSubmissionId: null, replacementConsumedAt: null } })
    const submissions = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: failed }), resolveAssessmentFailure: vi.fn().mockResolvedValue({ data: resolved }) })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)

    await screen.findByText('Infrastructure assessment failure')
    await userEvent.selectOptions(screen.getByLabelText('Resolution'), 'REPLACEMENT_GRANTED')
    fireEvent.change(screen.getByLabelText(/^Replacement expires \(local time\)/), { target: { value: '2099-09-04T17:00' } })
    await userEvent.type(screen.getByLabelText('Mandatory reason'), 'Infrastructure failed after retry.')
    await userEvent.click(screen.getByRole('button', { name: 'Resolve failure' }))

    expect(submissions.resolveAssessmentFailure).toHaveBeenCalledWith(submissionId, expect.objectContaining({
      resolutionType: 'REPLACEMENT_GRANTED',
      reason: 'Infrastructure failed after retry.',
      expectedUpdatedAt: failed.updatedAt,
      replacementExpiresAt: expect.stringMatching(/^2099-09-04T/),
    }))
    expect(await screen.findByText('Time-limited replacement attempt granted.')).toBeInTheDocument()
    expect(screen.getByText('Unconsumed; the server enforces expiration when the student submits')).toBeInTheDocument()
  })

  it('closes infrastructure failure without sending replacement expiration', async () => {
    const failed = record({ status: 'assessment_failed' })
    const resolved = record({ status: 'failed_resolved', updatedAt: '2026-08-10T02:00:00.000Z', failureResolution: { resolutionType: 'CLOSED_WITHOUT_REPLACEMENT', reason: 'No replacement is appropriate.', resolvedById: 'instructor-1', resolvedAt: '2026-08-10T02:00:00.000Z', replacementExpiresAt: null, replacementSubmissionId: null, replacementConsumedAt: null } })
    const submissions = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: failed }), resolveAssessmentFailure: vi.fn().mockResolvedValue({ data: resolved }) })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)

    await userEvent.type(await screen.findByLabelText('Mandatory reason'), 'No replacement is appropriate.')
    await userEvent.click(screen.getByRole('button', { name: 'Resolve failure' }))
    expect(submissions.resolveAssessmentFailure).toHaveBeenCalledWith(submissionId, {
      resolutionType: 'CLOSED_WITHOUT_REPLACEMENT',
      reason: 'No replacement is appropriate.',
      expectedUpdatedAt: failed.updatedAt,
    })
    expect(await screen.findByText('Infrastructure failure closed without a replacement.')).toBeInTheDocument()
  })

  it('fails closed on mismatched submission identity and keeps released records immutable', async () => {
    const mismatch = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: record({ activityId: '00000000-0000-4000-8000-000000000099' }) }) })
    const first = renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={mismatch} />)
    expect(await screen.findByText('The requested Origin record was not found.')).toBeInTheDocument()
    first.unmount()

    const released = record({ status: 'released', scores: { ...record().scores, finalScore: 40 }, feedback: { text: 'Released feedback', instructorId: 'instructor-1', updatedAt: '2026-08-10T01:00:00.000Z', releasedAt: '2026-08-10T02:00:00.000Z' } })
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: released }) })} />)
    expect(await screen.findByText('Released final score')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record correction' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Release final result' })).not.toBeInTheDocument()
  })

  it('keeps closed-activity review available but makes archived records read-only', async () => {
    const closedApi = activityTransport({ getActivity: vi.fn().mockResolvedValue({ data: { ...activity, status: 'CLOSED' } }) })
    const first = renderInstructor(<InstructorSubmissionReview api={closedApi} submissions={submissionTransport()} />)
    await userEvent.click(await screen.findByRole('tab', { name: 'Tools & history' }))
    expect(await screen.findByRole('button', { name: 'Record correction' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Review' }))
    expect(screen.getByRole('button', { name: 'Save review draft' })).toBeInTheDocument()
    first.unmount()

    const archivedApi = activityTransport({ getActivity: vi.fn().mockResolvedValue({ data: { ...activity, status: 'ARCHIVED' } }) })
    renderInstructor(<InstructorSubmissionReview api={archivedApi} submissions={submissionTransport()} />)
    expect(await screen.findByText('Archived classes and activities are read-only.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Record correction' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save review draft' })).not.toBeInTheDocument()
  })
})

describe('Ungraded Instructor feedback', () => {
  it('reviews and deliberately releases comments without numeric controls or artificial scores', async () => {
    const ungraded = record({ gradingMode: 'COMPLETION', completionState: 'COMPLETE', scores: null })
    const submissions = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: ungraded }), saveReview: vi.fn().mockResolvedValue({ data: { ...ungraded, status: 'reviewed', updatedAt: '2026-10-20T01:00:00Z', feedback: { text: 'Keep practicing', updatedAt: '2026-10-20T01:00:00Z' } } }), releaseSubmission: vi.fn().mockResolvedValue({ data: { ...ungraded, status: 'released', feedback: { text: 'Keep practicing', releasedAt: '2026-10-20T02:00:00Z' } } }) })
    const user = userEvent.setup()
    renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
    expect(await screen.findByText('Complete · Ungraded')).toBeInTheDocument()
    expect(screen.queryByText(/Inspect Submitted code and Test results before scoring/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Instructor points')).not.toBeInTheDocument()
    expect(screen.queryByText('Score components')).not.toBeInTheDocument()
    expect(screen.queryByText(/0 \/ 0/)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('Private feedback draft'), 'Keep practicing')
    await user.click(screen.getByRole('button', { name: 'Save review draft' }))
    await waitFor(() => expect(submissions.saveReview).toHaveBeenCalled())
    expect(submissions.saveReview.mock.calls[0][1]).not.toHaveProperty('instructorPoints')
    await user.click(await screen.findByRole('button', { name: 'Release feedback' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(submissions.releaseSubmission).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Release feedback' }))
    await user.click(screen.getByRole('button', { name: 'Confirm release' }))
    expect(await screen.findByText('Feedback released · Complete')).toBeInTheDocument()
    expect(submissions.releaseSubmission).toHaveBeenCalledOnce()
  })
})


it('starts with the released result and keeps source and diagnostic controls in their own sections', async () => {
  const released = record({ status: 'released', scores: { ...record().scores, finalScore: 92 }, feedback: { text: 'Released guidance.', releasedAt: '2026-10-23T01:00:00Z' } })
  const submissions = submissionTransport({ getSubmission: vi.fn().mockResolvedValue({ data: released }) })
  renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
  expect(await screen.findByText('92 / 100 points')).toBeVisible()
  expect(screen.queryByText(/Inspect Submitted code and Test results before scoring/)).not.toBeInTheDocument()
  expect(screen.getByText('Released guidance.')).toBeVisible()
  expect(screen.getByText('Immutable submitted source')).not.toBeVisible()
  expect(screen.queryByRole('button', { name: 'Rerun submitted source' })).not.toBeInTheDocument()
  const tab = screen.getByRole('tab', { name: 'Review' })
  tab.focus()
  await userEvent.keyboard('{ArrowRight}')
  expect(screen.getByText('Immutable submitted source')).toBeVisible()
  expect(screen.getByRole('tab', { name: 'Submitted code' })).toHaveFocus()
  await userEvent.click(screen.getByRole('tab', { name: 'Test results' }))
  expect(screen.getByText('Hidden boundary')).toBeVisible()
  expect(submissions.getSubmission).toHaveBeenCalledTimes(1)
  expect(submissions.createReviewRun).not.toHaveBeenCalled()
})

it('guides active graded review through evidence, scoring, draft, and release without changing the default section', async () => {
  renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissionTransport()} />)
  const guidance = await screen.findByText(/Inspect Submitted code and Test results before scoring/)
  expect(guidance).toHaveTextContent('Add scores and feedback, save the review draft, then release the result.')
  expect(screen.getByRole('tab', { name: 'Review' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tab', { name: 'Submitted code' })).toBeVisible()
  expect(screen.getByRole('tab', { name: 'Test results' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Save review draft' })).toBeVisible()
})

it('explains the automated-score limit and correction-reason requirement, then enables valid input', async () => {
  const submissions=submissionTransport()
  renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
  await screen.findByText('Immutable submitted source')
  await userEvent.click(screen.getByRole('tab',{name:'Tools & history'}))
  const button=screen.getByRole('button',{name:'Record correction'})
  expect(button).toBeDisabled()
  expect(button).toHaveAccessibleDescription('Enter an automated score between 0 and 80.')
  await userEvent.type(screen.getByLabelText('New effective automated score'),'100')
  await userEvent.type(screen.getByLabelText('Correction reason'),'Reason retained while fixing this score.')
  expect(button).toBeDisabled()
  expect(button).toHaveAccessibleDescription(/between 0 and 80; Instructor points are separate/)
  await userEvent.clear(screen.getByLabelText('New effective automated score'))
  await userEvent.type(screen.getByLabelText('New effective automated score'),'70')
  expect(button).toBeEnabled()
  expect(screen.getByLabelText('Correction reason')).toHaveValue('Reason retained while fixing this score.')
  expect(submissions.correctAutomatedScore).not.toHaveBeenCalled()
})

it('shows persisted points and blocks release until grading and feedback edits are saved', async () => {
  const saved = record({ status: 'reviewed' })
  const submissions = submissionTransport({
    getSubmission: vi.fn().mockResolvedValue({ data: saved }),
    saveReview: vi.fn().mockResolvedValue({ data: record({ status: 'reviewed', scores: { ...saved.scores, instructorPoints: 5 }, feedback: { text: 'Saved feedback.', releasedAt: null } }) }),
  })
  renderInstructor(<InstructorSubmissionReview api={activityTransport()} submissions={submissions} />)
  await screen.findByText('Immutable submitted source')
  const release = screen.getByRole('button', { name: 'Release final result' })
  expect(release).toBeEnabled()
  fireEvent.change(screen.getByLabelText('Instructor points'), { target: { value: '5' } })
  await userEvent.type(screen.getByLabelText(/^Private feedback draft/), 'Saved feedback.')
  expect(release).toBeDisabled()
  expect(screen.getByText('Saved grade preview').parentElement).toHaveTextContent('40 / 100')
  await userEvent.click(screen.getByRole('button', { name: 'Save review draft' }))
  await screen.findByText('Review and private feedback draft saved.')
  expect(screen.getByText('Saved grade preview').parentElement).toHaveTextContent('45 / 100')
  expect(release).toBeEnabled()
  await userEvent.click(screen.getByRole('tab', { name: 'Tools & history' }))
  await userEvent.type(screen.getByLabelText('Correction reason'), 'Unrecorded correction.')
  expect(release).toBeDisabled()
  expect(submissions.releaseSubmission).not.toHaveBeenCalled()
})
