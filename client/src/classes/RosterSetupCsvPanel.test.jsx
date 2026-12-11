import userEvent from '@testing-library/user-event'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/api-client.js'
import RosterSetupCsvPanel from './RosterSetupCsvPanel.jsx'

const csv = 'fullName,universityEmail\nNew Student,new@slu.edu.ph\nExisting Student,existing@slu.edu.ph'
const preview = {
  fingerprint: 'a'.repeat(64), stateFingerprint: 'b'.repeat(64), valid: true,
  rows: [
    { row: 2, fullName: 'New Student', universityEmail: 'new@slu.edu.ph', status: 'CREATE_AND_ENROLL' },
    { row: 3, fullName: 'Existing Student', universityEmail: 'existing@slu.edu.ph', status: 'INVITE' },
  ],
}

describe('class roster setup CSV', () => {
  it.each([
    ['CSV_HEADER_INVALID', 'Expected the fullName,universityEmail header.'],
    ['CSV_INVALID', 'The CSV has invalid quoting.'],
    ['CSV_INVALID', 'The CSV has an unclosed quoted field.'],
    ['CSV_ROW_LIMIT', 'Use between 1 and 30 data rows.'],
    ['CSV_TOO_LARGE', 'The CSV exceeds the import limit.'],
  ])('shows the safe %s validation message', async (code, message) => {
    const user = userEvent.setup()
    const api = { previewStudentRosterCsv: vi.fn().mockRejectedValue(new ApiError({ status: code === 'CSV_TOO_LARGE' ? 413 : 422, code, message })) }
    render(<RosterSetupCsvPanel api={api} classId="class-1" />)
    await user.click(screen.getByRole('button', { name: 'Set up Students from roster CSV' }))
    const file = new File([csv], 'roster.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    await user.upload(screen.getByLabelText('Student roster CSV'), file)
    await user.click(screen.getByRole('button', { name: 'Preview roster' }))
    expect(await screen.findByRole('status')).toHaveTextContent(message)
    expect(screen.queryByText('Please check the highlighted fields and try again.')).not.toBeInTheDocument()
  })

  it('does not display unexpected server details in a CSV validation error', async () => {
    const user = userEvent.setup()
    const api = { previewStudentRosterCsv: vi.fn().mockRejectedValue(new ApiError({ status: 422, code: 'CSV_HEADER_INVALID', message: 'Private server path and token' })) }
    render(<RosterSetupCsvPanel api={api} classId="class-1" />)
    await user.click(screen.getByRole('button', { name: 'Set up Students from roster CSV' }))
    const file = new File([csv], 'roster.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    await user.upload(screen.getByLabelText('Student roster CSV'), file)
    await user.click(screen.getByRole('button', { name: 'Preview roster' }))
    expect(await screen.findByRole('status')).toHaveTextContent('The header must be fullName,universityEmail.')
    expect(screen.queryByText(/Private server path and token/)).not.toBeInTheDocument()
  })

  it('previews before confirmation and distinguishes account creation from invitation', async () => {
    const user = userEvent.setup()
    const onCompleted = vi.fn()
    const api = {
      previewStudentRosterCsv: vi.fn().mockResolvedValue({ data: preview }),
      confirmStudentRosterCsv: vi.fn().mockResolvedValue({ data: { created: 1, invited: 1, alreadyMember: 0, alreadyPending: 0, setupPendingInClass: 0, deliveryFailed: 0, delivery: [{ userId: 'new-1', universityEmail: 'new@slu.edu.ph', status: 'SENT' }] } }),
    }
    render(<RosterSetupCsvPanel api={api} classId="class-1" onCompleted={onCompleted} />)
    await user.click(screen.getByRole('button', { name: 'Set up Students from roster CSV' }))
    expect(screen.getByText(/existing active Students receive invitations they must accept/)).toBeInTheDocument()
    const file = new File([csv], 'roster.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    await user.upload(screen.getByLabelText('Student roster CSV'), file)
    await user.click(screen.getByRole('button', { name: 'Preview roster' }))
    await waitFor(() => expect(api.previewStudentRosterCsv).toHaveBeenCalledWith('class-1', csv))
    expect(api.confirmStudentRosterCsv).not.toHaveBeenCalled()
    expect(screen.getByText('Create account and enroll')).toBeInTheDocument()
    expect(screen.getByText('Invite; Student accepts to join')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirm roster setup' }))
    await waitFor(() => expect(api.confirmStudentRosterCsv).toHaveBeenCalledWith('class-1', csv, preview.fingerprint, preview.stateFingerprint))
    expect(onCompleted).toHaveBeenCalledOnce()
    expect(screen.getByRole('status')).toHaveTextContent('1 accounts created and enrolled; 1 existing Students invited')
  })

  it('blocks invalid previews and offers secret-free resend after delivery failure', async () => {
    const user = userEvent.setup()
    const invalid = { ...preview, valid: false, rows: [{ row: 2, fullName: 'Bad', universityEmail: 'bad@slu.edu.ph', status: 'DUPLICATE_EMAIL' }] }
    const api = {
      previewStudentRosterCsv: vi.fn().mockResolvedValueOnce({ data: invalid }).mockResolvedValueOnce({ data: preview }),
      confirmStudentRosterCsv: vi.fn().mockResolvedValue({ data: { created: 1, invited: 1, alreadyMember: 0, alreadyPending: 0, setupPendingInClass: 0, deliveryFailed: 1, delivery: [{ userId: 'new-1', universityEmail: 'new@slu.edu.ph', status: 'FAILED' }] } }),
      resendStudentSetup: vi.fn().mockResolvedValue({ data: { setupLinkSent: true } }),
    }
    render(<RosterSetupCsvPanel api={api} classId="class-1" />)
    await user.click(screen.getByRole('button', { name: 'Set up Students from roster CSV' }))
    const file = new File([csv], 'roster.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    await user.upload(screen.getByLabelText('Student roster CSV'), file)
    await user.click(screen.getByRole('button', { name: 'Preview roster' }))
    expect(await screen.findByText('Duplicate email in file')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm roster setup' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Preview again' }))
    await user.click(await screen.findByRole('button', { name: 'Confirm roster setup' }))
    await user.click(await screen.findByRole('button', { name: 'Resend setup email' }))
    expect(api.resendStudentSetup).toHaveBeenCalledWith('new-1')
    expect(screen.queryByText(/#token=/)).not.toBeInTheDocument()
  })

  it('offers reissue for an already-enrolled setup-pending Student after a new preview', async () => {
    const user = userEvent.setup()
    const api = {
      previewStudentRosterCsv: vi.fn().mockResolvedValue({ data: { ...preview, rows: [{ row: 2, fullName: 'Pending Student', universityEmail: 'pending@slu.edu.ph', status: 'SETUP_PENDING_IN_CLASS', userId: 'pending-1' }] } }),
      resendStudentSetup: vi.fn().mockResolvedValue({ data: { setupLinkSent: true } }),
    }
    render(<RosterSetupCsvPanel api={api} classId="class-1" />)
    await user.click(screen.getByRole('button', { name: 'Set up Students from roster CSV' }))
    const file = new File([csv], 'roster.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    await user.upload(screen.getByLabelText('Student roster CSV'), file)
    await user.click(screen.getByRole('button', { name: 'Preview roster' }))
    await user.click(await screen.findByRole('button', { name: 'Resend setup email' }))
    expect(api.resendStudentSetup).toHaveBeenCalledWith('pending-1')
    expect(screen.getByRole('status')).toHaveTextContent('configured delivery channel')
  })
})
