import { screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cloneData, renderApp, seedLearner } from './helpers'

// The lazy panel chunk fails to load (offline, or a redeploy removed the old hashed file).
vi.mock('@/components/labs/BedrockLabLauncher', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

function consoleData() {
  const data = cloneData()
  data.labs.find((l) => l.id === 'bedrock-lab')!.consoleLab = 'bedrock'
  return data
}

beforeEach(() => {
  vi.stubEnv('VITE_LAB_API_URL', 'https://abc123.execute-api.ap-southeast-2.amazonaws.com')
  // React logs the caught render error; keep the test output clean.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('console lab panel that cannot load', () => {
  it('keeps the lab page, with its steps, and explains what to do', async () => {
    seedLearner()
    renderApp('/labs/bedrock-lab', consoleData())
    expect(await screen.findByText('The console lab panel could not load')).toBeInTheDocument()
    expect(screen.getByText(/Please reload the page/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Steps' })).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0)
  })
})
