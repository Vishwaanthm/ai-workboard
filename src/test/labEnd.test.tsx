import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AWS_SIGN_OUT_URL, endLabSession, fetchLabStatus, readStoredSession, storeSession } from '@/lib/labSession'
import { readIdToken, saveIdToken } from '@/lib/labToken'
import { LEARNER, renderApp, seedLearner } from './helpers'
import { fixtureData } from './labFixtures'

const BASE = 'https://abc123.execute-api.ap-southeast-2.amazonaws.com'
const SIGNIN_URL =
  'https://signin.aws.amazon.com/federation?Action=login&Issuer=https%3A%2F%2Fsite.example%2F&Destination=x&SigninToken=SECRET-SIGNIN-TOKEN'
const HEADING = 'Try it in the real AWS Console'

const inOneHour = () => Math.floor(Date.now() / 1000) + 3600

const CODE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

const startBody = () => ({
  learnerCode: CODE,
  url: SIGNIN_URL,
  expiresAt: new Date(Date.now() + 3599_000).toISOString(),
  remainingSeconds: 3599,
  linkValidSeconds: 900,
  sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c',
  reused: false,
  modelSet: 'nova',
  region: 'ap-southeast-2',
})

const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

/** Answers POST (start) with a session and DELETE (end) with the given reply, or fails it when given a rejecter. */
function stubApi(end: ReturnType<typeof reply> | (() => Promise<never>)) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'DELETE') return typeof end === 'function' ? end() : end
    return reply(200, startBody())
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function consoleData() {
  const data = fixtureData()
  data.labs.find((l) => l.id === 'lab-1')!.consoleLab = 'bedrock'
  return data
}

async function runningLab() {
  seedLearner()
  saveIdToken('id.token.value', inOneHour(), LEARNER.email)
  stubApi(reply(200, { ended: true }))
  renderApp('/labs/lab-1', consoleData())
  await screen.findByRole('heading', { name: HEADING })
  await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
  await screen.findByRole('heading', { name: 'Your lab is running' })
}

beforeEach(() => {
  vi.stubEnv('VITE_LAB_API_URL', BASE)
  window.sessionStorage.clear()
  vi.spyOn(window, 'open').mockReturnValue({ opener: 'the site' } as unknown as Window)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('endLabSession', () => {
  it('sends DELETE with the sign-in token and nothing stored, and reports what the server said', async () => {
    const fetchMock = stubApi(reply(200, { ended: true }))
    const result = await endLabSession('tok', BASE)
    expect(result).toEqual({ ok: true, ended: true })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE}/lab/session`)
    expect(init.method).toBe('DELETE')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(init.credentials).toBe('omit')
    expect(init.cache).toBe('no-store')
  })

  it('reports ended:false when there was nothing to end', async () => {
    stubApi(reply(200, { ended: false }))
    expect(await endLabSession('tok', BASE)).toEqual({ ok: true, ended: false })
  })

  it('maps an error reply, a network failure and a missing address, and never throws', async () => {
    stubApi(reply(401, { error: 'unauthorized' }))
    expect(await endLabSession('tok', BASE)).toEqual({ ok: false, error: { code: 'unauthorized' } })
    stubApi(() => Promise.reject(new TypeError('offline')))
    expect(await endLabSession('tok', BASE)).toEqual({ ok: false, error: { code: 'network' } })
    expect(await endLabSession('tok', null)).toEqual({ ok: false, error: { code: 'internal_error' } })
  })
})

describe('the Lambda function name prefix in the panel', () => {
  it('shows the learner their own prefix while a lab runs, with a button that copies it', async () => {
    const user = userEvent.setup()
    await runningLab()
    const hint = screen.getByTestId('function-name-hint')
    expect(hint).toHaveTextContent(`bedrock-demo-${CODE}-`)
    await user.click(within(hint).getByRole('button', { name: 'Copy function name prefix' }))
    expect(await within(hint).findByRole('button', { name: 'Copy function name prefix: copied' })).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe(`bedrock-demo-${CODE}-`)
    // The bare code is there too, for the guardrail's second tag.
    await user.click(within(hint).getByRole('button', { name: 'Copy learner code' }))
    expect(await navigator.clipboard.readText()).toBe(CODE)
  })

  it('saves it with the remembered session (so a reload can show it), and drops it when the lab ends', async () => {
    await runningLab()
    expect(readStoredSession(LEARNER.email)?.learnerCode).toBe(CODE)
    await userEvent.click(screen.getByRole('button', { name: 'End lab' }))
    await screen.findByRole('heading', { name: 'Your lab has ended' })
    expect(screen.queryByTestId('function-name-hint')).not.toBeInTheDocument()
  })

  it('shows nothing when the API sent no code (an older API)', async () => {
    seedLearner()
    saveIdToken('id.token.value', inOneHour(), LEARNER.email)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        if (init.method === 'POST') return reply(200, { ...startBody(), learnerCode: undefined })
        return reply(200, { active: false })
      }),
    )
    renderApp('/labs/lab-1', consoleData())
    await screen.findByRole('heading', { name: HEADING })
    await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(screen.queryByTestId('function-name-hint')).not.toBeInTheDocument()
  })
})

describe('End lab in the panel', () => {
  it('is offered only while a lab is running', async () => {
    seedLearner()
    saveIdToken('id.token.value', inOneHour(), LEARNER.email)
    stubApi(reply(200, { ended: true }))
    renderApp('/labs/lab-1', consoleData())
    await screen.findByRole('heading', { name: HEADING })
    expect(screen.queryByRole('button', { name: 'End lab' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
    expect(await screen.findByRole('button', { name: 'End lab' })).toBeEnabled()
  })

  it('ends the lab, forgets the session, and shows the closing note with the sign-out link', async () => {
    await runningLab()
    const fetchMock = stubApi(reply(200, { ended: true }))
    await userEvent.click(screen.getByRole('button', { name: 'End lab' }))

    expect(await screen.findByRole('heading', { name: 'Your lab has ended' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![1].method).toBe('DELETE')
    expect(readStoredSession(LEARNER.email)).toBeNull()
    expect(screen.queryByRole('button', { name: 'End lab' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open console again' })).not.toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Sign out of the AWS Console/ })
    expect(link).toHaveAttribute('href', AWS_SIGN_OUT_URL)
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
    expect(screen.getByRole('status')).toHaveTextContent('Your lab has ended')
    // A new lab can start straight away, and the closing note goes away.
    await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
    expect(await screen.findByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Sign out of the AWS Console/ })).not.toBeInTheDocument()
  })

  it('keeps the lab running and shows the error when ending fails', async () => {
    await runningLab()
    stubApi(reply(502, { error: 'internal_error' }))
    await userEvent.click(screen.getByRole('button', { name: 'End lab' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End lab' })).toBeEnabled()
    expect(readStoredSession(LEARNER.email)).not.toBeNull()
  })

  it('treats a 401 as a sign-in problem: forgets the token and keeps the lab', async () => {
    await runningLab()
    stubApi(reply(401, { error: 'unauthorized' }))
    await userEvent.click(screen.getByRole('button', { name: 'End lab' }))
    await waitFor(() => expect(readIdToken()).toBeNull())
    expect(readStoredSession(LEARNER.email)).not.toBeNull()
  })
})

/** Answers GET (status) with the given reply, DELETE (end) with ended:true, and anything else with a start. */
function stubStatusApi(status: ReturnType<typeof reply> | (() => Promise<never>)) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'GET') return typeof status === 'function' ? status() : status
    if (init.method === 'DELETE') return reply(200, { ended: true })
    return reply(200, startBody())
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const liveStatus = (extra: Record<string, unknown> = {}) =>
  reply(200, {
    active: true,
    sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c',
    expiresAt: new Date(Date.now() + 1500_000).toISOString(),
    remainingSeconds: 1500,
    ...extra,
  })

describe('fetchLabStatus', () => {
  it('sends GET with the sign-in token and nothing stored, and reads a live lab', async () => {
    const fetchMock = stubStatusApi(liveStatus())
    const result = await fetchLabStatus('tok', BASE)
    expect(result).toMatchObject({ ok: true, active: { sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c', remainingSeconds: 1500 } })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE}/lab/session`)
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(init.credentials).toBe('omit')
  })

  it('reads none running, ignores a reply with the wrong shape, and never throws', async () => {
    stubStatusApi(reply(200, { active: false }))
    expect(await fetchLabStatus('tok', BASE)).toEqual({ ok: true, active: null })
    for (const bad of [{ active: true }, { active: true, sessionId: '../x', expiresAt: 'nope', remainingSeconds: 5 }, { active: true, sessionId: 'a', expiresAt: new Date().toISOString(), remainingSeconds: 0 }, null]) {
      stubStatusApi(reply(200, bad))
      expect(await fetchLabStatus('tok', BASE)).toEqual({ ok: true, active: null })
    }
    stubStatusApi(reply(401, { error: 'unauthorized' }))
    expect(await fetchLabStatus('tok', BASE)).toEqual({ ok: false, error: { code: 'unauthorized' } })
    stubStatusApi(() => Promise.reject(new TypeError('offline')))
    expect(await fetchLabStatus('tok', BASE)).toEqual({ ok: false, error: { code: 'network' } })
    expect(await fetchLabStatus('tok', null)).toEqual({ ok: false, error: { code: 'internal_error' } })
  })
})

describe('a lab this browser does not remember', () => {
  async function openSignedIn() {
    seedLearner()
    saveIdToken('id.token.value', inOneHour(), LEARNER.email)
    renderApp('/labs/lab-1', consoleData())
    await screen.findByRole('heading', { name: HEADING })
  }

  it('shows the running lab and End lab when the server says one is live, and remembers it', async () => {
    stubStatusApi(liveStatus())
    await openSignedIn()
    expect(await screen.findByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'End lab' })).toBeEnabled()
    expect(screen.getByText(/^(24:5\d|25:00)$/)).toBeInTheDocument()
    expect(readStoredSession(LEARNER.email)).not.toBeNull()
  })

  it('can then end that lab', async () => {
    const fetchMock = stubStatusApi(liveStatus())
    await openSignedIn()
    await userEvent.click(await screen.findByRole('button', { name: 'End lab' }))
    expect(await screen.findByRole('heading', { name: 'Your lab has ended' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'DELETE'])
    expect(readStoredSession(LEARNER.email)).toBeNull()
  })

  it('ignores a status reply that arrives after the learner has started and ended a lab', async () => {
    // The panel asks the server once when it opens. If that slow answer ("a lab is live") lands after the learner
    // has already pressed End lab, it is out of date and must not bring the countdown back.
    let answer!: (r: ReturnType<typeof reply>) => void
    const slowStatus = new Promise<ReturnType<typeof reply>>((resolve) => {
      answer = resolve
    })
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === 'GET') return slowStatus
      if (init.method === 'DELETE') return reply(200, { ended: true })
      return reply(200, startBody())
    })
    vi.stubGlobal('fetch', fetchMock)
    await openSignedIn()
    await userEvent.click(screen.getByRole('button', { name: 'Start lab' }))
    await userEvent.click(await screen.findByRole('button', { name: 'End lab' }))
    expect(await screen.findByRole('heading', { name: 'Your lab has ended' })).toBeInTheDocument()

    await act(async () => {
      answer(liveStatus())
      await slowStatus
    })
    expect(screen.getByRole('heading', { name: 'Your lab has ended' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End lab' })).not.toBeInTheDocument()
    expect(readStoredSession(LEARNER.email)).toBeNull()
  })

  it('stays on Ready to start when none is running', async () => {
    stubStatusApi(reply(200, { active: false }))
    await openSignedIn()
    expect(screen.getByRole('heading', { name: 'Ready to start' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'End lab' })).not.toBeInTheDocument())
  })

  it('stays quiet and keeps Start lab working when the status check fails', async () => {
    stubStatusApi(() => Promise.reject(new TypeError('offline')))
    await openSignedIn()
    expect(screen.getByRole('button', { name: 'Start lab' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('does not ask the server when this browser already remembers the lab, or when signed out', async () => {
    seedLearner()
    saveIdToken('id.token.value', inOneHour(), LEARNER.email)
    storeSession(LEARNER.email, { sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c', expiresAt: new Date(Date.now() + 1200_000).toISOString() }, Date.now() + 1200_000)
    const remembered = stubStatusApi(liveStatus())
    renderApp('/labs/lab-1', consoleData())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(remembered).not.toHaveBeenCalled()
  })

  it('tells a signed-out learner with a remembered lab to sign in to end it', async () => {
    seedLearner()
    storeSession(LEARNER.email, { sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c', expiresAt: new Date(Date.now() + 1200_000).toISOString() }, Date.now() + 1200_000)
    const fetchMock = stubStatusApi(liveStatus())
    renderApp('/labs/lab-1', consoleData())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
    expect(screen.getByText(/Sign in again to end this lab/)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
