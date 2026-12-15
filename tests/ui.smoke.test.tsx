import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { App } from '../src/ui/App'
import { defaultProbe, fullDisk, makeService } from './support'

afterEach(cleanup)

describe('App smoke', () => {
  it('renders the overview, runs checks and shows the resulting finding', async () => {
    const context = makeService({ probe: defaultProbe({ disk: fullDisk }) })
    render(<App service={context.service} />)

    expect(screen.getByRole('heading', { name: 'SysPilot Reliability' })).toBeTruthy()
    expect(screen.getByText(/Capability matrix/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Run all checks' }))
    await waitFor(() => expect(context.service.store.getState().checks).toHaveLength(5))
    expect(await screen.findByText(/Ran 5 check\(s\)/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Findings/ }))
    expect(await screen.findByText('Disk capacity check failed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy()
  })
})
