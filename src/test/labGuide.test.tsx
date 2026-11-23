import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GUIDED_PARTS, GUIDE_SCOPE, armGuide, extensionVersion } from '@/lib/guide'
import { saveIdToken } from '@/lib/labToken'
import { LEARNER, renderApp, seedLearner } from './helpers'
import { fixtureData } from './labFixtures'
import { stubLabFetch } from './labFetch'

const BASE = 'https://abc123.execute-api.ap-southeast-2.amazonaws.com'
const HEADING = 'Try it in the real AWS Console'
const SIGNIN_URL =
  'https://signin.aws.amazon.com/federation?Action=login&Issuer=https%3A%2F%2Fsite.example%2F&Destination=x&SigninToken=SECRET-SIGNIN-TOKEN'

const okBody = () => ({
  url: SIGNIN_URL,
  expiresAt: new Date(Date.now() + 3599_000).toISOString(),
  remainingSeconds: 3599,
  linkValidSeconds: 900,
  sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c',
  reused: false,
  modelSet: 'nova',
  region: 'ap-southeast-2',
})

function stubFetch() {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200, json: async () => okBody() }))
  stubLabFetch(fetchMock)
  return fetchMock
}

function consoleData() {
  const data = fixtureData()
  data.labs.find((l) => l.id === 'lab-1')!.consoleLab = 'bedrock'
  return data
}

async function openPanel() {
  seedLearner()
  saveIdToken('id.token.value', Math.floor(Date.now() / 1000) + 3600, LEARNER.email)
  renderApp('/labs/lab-1', consoleData())
  await screen.findByRole('heading', { name: HEADING })
}

/** Everything that happened, in order: guide signals ("guide:<detail>") and tab opens ("open"). */
let order: string[]
const onGuide = (e: Event) => order.push('guide:' + (e as CustomEvent<string>).detail)

beforeEach(() => {
  vi.stubEnv('VITE_LAB_API_URL', BASE)
  window.sessionStorage.clear()
  order = []
  window.addEventListener('aiwb:guide', onGuide)
  vi.spyOn(window, 'open').mockImplementation(() => {
    order.push('open')
    return { opener: 'the site' } as unknown as Window
  })
})

afterEach(() => {
  window.removeEventListener('aiwb:guide', onGuide)
  delete document.documentElement.dataset.aiwbExt
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
})

describe('guide bridge helpers', () => {
  it('reads the extension marker, and is null without it', () => {
    expect(extensionVersion(document.createElement('div'))).toBeNull()
    const root = document.createElement('div')
    root.dataset.aiwbExt = '0.5.0'
    expect(extensionVersion(root)).toBe('0.5.0')
    root.dataset.aiwbExt = ''
    expect(extensionVersion(root)).toBeNull()
    expect(extensionVersion(null)).toBeNull()
  })

  it('sends "on" with the region scope and "off" with nothing else, as a JSON string', () => {
    const dispatchEvent = vi.fn((_event: Event) => true)
    armGuide(true, { dispatchEvent })
    armGuide(false, { dispatchEvent })
    const sent = dispatchEvent.mock.calls.map(([e]) => e as CustomEvent<string>)
    const on = sent[0]!
    const off = sent[1]!
    expect(on.type).toBe('aiwb:guide')
    expect(JSON.parse(on.detail)).toEqual({ on: true, account: GUIDE_SCOPE })
    expect(JSON.parse(off.detail)).toEqual({ on: false })
    expect(GUIDE_SCOPE).toBe('ap-southeast-2')
  })

  it('names the guide to run, and only sends it when one is given', () => {
    const dispatchEvent = vi.fn((_event: Event) => true)
    armGuide(true, { dispatchEvent }, 'e04')
    armGuide(false, { dispatchEvent }, 'e04')
    const sent = dispatchEvent.mock.calls.map(([e]) => JSON.parse((e as CustomEvent<string>).detail))
    expect(sent[0]).toEqual({ on: true, account: GUIDE_SCOPE, guide: 'e04' })
    expect(sent[1]).toEqual({ on: false })
  })

  it('lists a guide for each part that has one, with ids the extension knows', () => {
    expect(GUIDED_PARTS.map((p) => p.guide)).toEqual(['e01', 'e02', 'e04', 'e05'])
    for (const p of GUIDED_PARTS) expect(p.guide).toMatch(/^[a-z0-9-]{1,16}$/)
  })
})

describe('the panel without the extension', () => {
  it('offers no guided button, points to the prototype extension, and starts the lab normally', async () => {
    const fetchMock = stubFetch()
    await openPanel()
    expect(screen.queryByRole('button', { name: /guided lab|with the guide/i })).not.toBeInTheDocument()
    expect(screen.getByText(/Add the browser extension/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Download the extension/ })).toHaveAttribute(
      'href',
      expect.stringMatching(/downloads\/ghost-cursor-aws\.zip$/),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(order).toEqual(['open']))
  })
})

describe('the panel with the extension installed', () => {
  beforeEach(() => {
    document.documentElement.dataset.aiwbExt = '0.5.0'
  })

  it('shows Start guided lab and no install hint', async () => {
    stubFetch()
    await openPanel()
    expect(screen.getByRole('button', { name: 'Start guided lab' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start lab' })).toBeInTheDocument()
    expect(screen.queryByText(/browser extension/i)).not.toBeInTheDocument()
  })

  it('Start guided lab arms the guide for the lab region BEFORE the console tab opens', async () => {
    const fetchMock = stubFetch()
    await openPanel()
    await userEvent.click(screen.getByRole('button', { name: 'Start guided lab' }))
    await waitFor(() => expect(order).toHaveLength(2))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(order[1]).toBe('open')
    expect(JSON.parse(order[0]!.replace(/^guide:/, ''))).toEqual({ on: true, account: 'ap-southeast-2', guide: 'e01' })
  })

  it('starts the guide the learner picked in the "Guide me through" list', async () => {
    stubFetch()
    await openPanel()
    await userEvent.selectOptions(screen.getByLabelText(/Guide me through/i), 'e04')
    await userEvent.click(screen.getByRole('button', { name: 'Start guided lab' }))
    await waitFor(() => expect(order).toHaveLength(2))
    expect(JSON.parse(order[0]!.replace(/^guide:/, ''))).toEqual({ on: true, account: 'ap-southeast-2', guide: 'e04' })
  })

  it('plain Start lab switches the guide off, so an old session cannot show the cursor', async () => {
    stubFetch()
    await openPanel()
    await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
    await waitFor(() => expect(order).toHaveLength(2))
    expect(JSON.parse(order[0]!.replace(/^guide:/, ''))).toEqual({ on: false })
    expect(order[1]).toBe('open')
  })

  it('never puts the console link or a credential into the guide signal', async () => {
    stubFetch()
    await openPanel()
    await userEvent.click(screen.getByRole('button', { name: 'Start guided lab' }))
    await waitFor(() => expect(order).toHaveLength(2))
    expect(order[0]).not.toMatch(/signin|SECRET|id\.token/i)
  })
})
