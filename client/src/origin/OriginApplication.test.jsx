import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import OriginApplication from './OriginApplication.jsx'

afterEach(() => localStorage.removeItem('origin-public-theme'))

describe('Origin workspace identity', () => {
  it.each([
    { id: 'student', label: 'Student View' },
    { id: 'instructor', label: 'Instructor View' },
    { id: 'admin', label: 'Administrator View' },
  ])('shows the institutional identity for $id without changing the role context', (role) => {
    render(<MemoryRouter><OriginApplication role={role}><main>Workspace content</main></OriginApplication></MemoryRouter>)
    expect(screen.getByText('Saint Louis University · SAMCIS')).toBeInTheDocument()
    expect(screen.getByText(role.label.replace(' View', ''))).toBeInTheDocument()
    expect(screen.getByText('Workspace content')).toBeInTheDocument()
  })
})
