import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AWS_SIGN_OUT_URL, UUID_V4_PATTERN, readStoredSession, storeSession } from '@/lib/labSession'
import { readIdToken, saveIdToken } from '@/lib/labToken'
import { storageKeys } from '@/lib/storage'
import { LEARNER, renderApp, seedLearner } from './helpers'
import { fixtureData } from './labFixtures'
import { stubLabFetch } from './labFetch'

const BASE = 'https://abc123.execute-api.ap-southeast-2.amazonaws.com'
const SIGNIN_URL =
  'https://signin.aws.amazon.com/federation?Action=login&Issuer=https%3A%2F%2Fsite.example%2F&Destination=x&SigninToken=SECRET-SIGNIN-TOKEN'
const HEADING = 'Try it in the real AWS Console'

const inOneHour = () => Math.floor(Date.now() / 1000) + 3600

const okBody = (extra: Record<string, unknown> = {}) => ({
  url: SIGNIN_URL,
  expiresAt: new Date(Date.now() + 3599_000).toISOString(),
  remainingSeconds: 3599,
  linkValidSeconds: 900,
  sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c',
  reused: false,
  modelSet: 'nova',
  region: 'ap-southeast-2',
  ...extra,
})

const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => reply(status, body))
  stubLabFetch(fetchMock)
  return fetchMock
}

/** Course data where lab-1 is a console lab. */
function consoleData() {
  const data = fixtureData()
  data.labs.find((l) => l.id === 'lab-1')!.consoleLab = 'bedrock'
  return data
}

/** A signed-in learner with a real-looking ID token, on a site where the lab API is set. */
function signedIn() {
  seedLearner()
  saveIdToken('id.token.value', inOneHour(), LEARNER.email)
}

async function openPanel(path = '/labs/lab-1') {
  const view = renderApp(path, consoleData())
  await screen.findByRole('heading', { name: HEADING })
  return view
}

const startButton = () => screen.getByRole('button', { name: 'Start lab' })

let openSpy: ReturnType<typeof vi.spyOn>
/** What a browser gives back when the tab opened. It has an opener until the panel cuts it. */
let openedTab: { opener: unknown }

beforeEach(() => {
  vi.stubEnv('VITE_LAB_API_URL', BASE)
  window.sessionStorage.clear()
  openedTab = { opener: 'the site' }
  openSpy = vi.spyOn(window, 'open').mockReturnValue(openedTab as unknown as Window)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

describe('where the panel appears', () => {
  it('is left out of a lab that is not a console lab', async () => {
    signedIn()
    renderApp('/labs/lab-1', fixtureData())
    await screen.findByRole('heading', { name: 'Lab 1 title' })
    expect(screen.queryByRole('heading', { name: HEADING })).not.toBeInTheDocument()
  })

  it('shows on a console lab, between the cost note and the steps', async () => {
    signedIn()
    await openPanel()
    const panel = screen.getByRole('heading', { name: HEADING }).closest('section')!
    const cost = screen.getByText('Cost note goes here.')
    const steps = screen.getByRole('heading', { name: 'Steps' })
    expect(cost.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(panel.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('not configured', () => {
  it('says labs are not on yet, offers no button and never calls the network', async () => {
    vi.stubEnv('VITE_LAB_API_URL', '')
    signedIn()
    const fetchMock = stubFetch(200, okBody())
    await openPanel()
    expect(screen.getByText('Console labs are not switched on yet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /start lab|sign in again/i })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('does not restore a saved session either', async () => {
    vi.stubEnv('VITE_LAB_API_URL', '')
    signedIn()
    storeSession(LEARNER.email, { sessionId: 'lab-abc-1234', expiresAt: new Date(Date.now() + 600_000).toISOString() })
    await openPanel()
    expect(screen.queryByText(/time left/i)).not.toBeInTheDocument()
  })
})

describe('not signed in with Cognito', () => {
  it('asks the learner to sign in again when there is no ID token', async () => {
    seedLearner()
    const fetchMock = stubFetch(200, okBody())
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Sign in to start a lab' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start lab' })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not use a token that belongs to another learner', async () => {
    seedLearner()
    saveIdToken('id.token.value', inOneHour(), 'someone.else@example.com')
    await openPanel()
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })

  it('does not use an expired token', async () => {
    seedLearner()
    saveIdToken('id.token.value', Math.floor(Date.now() / 1000) - 5, LEARNER.email)
    await openPanel()
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })

  it('signs out and goes to log in, then back to this lab', async () => {
    seedLearner()
    const { router } = await openPanel()
    await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/labs/lab-1')}`)
  })

  describe('a Cognito learner with no lab token (new tab, reopened browser)', () => {
    const DOMAIN = 'workboard.auth.ap-southeast-2.amazoncognito.com'
    let assign: ReturnType<typeof vi.fn>

    beforeEach(() => {
      vi.stubEnv('VITE_COGNITO_DOMAIN', DOMAIN)
      vi.stubEnv('VITE_COGNITO_CLIENT_ID', 'client123')
      assign = vi.fn()
      vi.stubGlobal('location', { origin: 'http://localhost:3000', assign })
      const account = { name: LEARNER.name, email: LEARNER.email, provider: 'cognito', createdAt: '2026-10-28T09:00:00.000Z' }
      window.localStorage.setItem(storageKeys.accounts, JSON.stringify({ [LEARNER.email]: account }))
      window.localStorage.setItem(storageKeys.session, JSON.stringify({ email: LEARNER.email }))
    })

    it('starts a fresh Cognito sign-in that returns to this lab, without signing out first', async () => {
      await openPanel()
      await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
      await waitFor(() => expect(assign).toHaveBeenCalledTimes(1))
      const url = new URL(assign.mock.calls[0]![0] as string)
      // the sign-in page, not Cognito's /logout page (which would end on the home page)
      expect(url.host).toBe(DOMAIN)
      expect(url.pathname).toBe('/oauth2/authorize')
      const pending = JSON.parse(window.sessionStorage.getItem('awb:oauth:pending') ?? 'null') as { next: string }
      expect(pending.next).toBe('/labs/lab-1')
      // the site session is untouched
      expect(window.localStorage.getItem(storageKeys.session)).not.toBeNull()
    })
  })

  it('notices a token that expired while the page was open, without calling the API', async () => {
    signedIn()
    const fetchMock = stubFetch(200, okBody())
    await openPanel()
    window.sessionStorage.clear()
    await userEvent.click(startButton())
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('ready and starting', () => {
  it('is ready with a Start lab button and the honest facts', async () => {
    signedIn()
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Ready to start' })).toBeInTheDocument()
    expect(startButton()).toBeEnabled()
    const panel = screen.getByRole('heading', { name: HEADING }).closest('section')!
    const text = panel.textContent ?? ''
    expect(text).toMatch(/about 1 hour/)
    expect(text).toMatch(/within 15 minutes/)
    expect(text).toMatch(/recorded by who and when/)
    expect(text).toMatch(/text of your prompts is not stored/)
    expect(text).toMatch(/On-demand, not the apac\. profile/)
    expect(text).toMatch(/Classic tier/)
    expect(text).toMatch(/lab.*bedrock-lab/)
    expect(text).toMatch(/Nothing is billed to you/)
    expect(text).not.toMatch(/webcam|camera|proctor|attention|snapshot/i)
  })

  it('shows a disabled Starting button and a status while the request is out', async () => {
    signedIn()
    let finish: (value: ReturnType<typeof reply>) => void = () => undefined
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => (finish = resolve))))
    await openPanel()
    await userEvent.click(startButton())
    expect(screen.getByRole('heading', { name: 'Starting your lab' })).toBeInTheDocument()
    const busy = screen.getByRole('button', { name: 'Starting...' })
    expect(busy).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('Starting your lab')
    expect(screen.getByRole('group', { name: 'Starting your lab' })).toHaveAttribute('aria-busy', 'true')
    finish(reply(200, okBody()))
    expect(await screen.findByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
  })

  it('sends one request even if the button is pressed twice fast', async () => {
    signedIn()
    let finish: (value: ReturnType<typeof reply>) => void = () => undefined
    const fetchMock = vi.fn(() => new Promise((resolve) => (finish = resolve)))
    stubLabFetch(fetchMock)
    await openPanel()
    // Two clicks in the same tick, before React re-renders and disables the button: only the in-flight guard
    // in start() stops the second one (a user double click is also stopped by the disabled button).
    const button = startButton()
    act(() => {
      button.click()
      button.click()
    })
    finish(reply(200, okBody()))
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('active', () => {
  it('calls the API with the token, opens the link without an opener, and shows the countdown', async () => {
    signedIn()
    const fetchMock = stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe(`${BASE}/lab/session`)
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer id.token.value')
    expect(headers['Idempotency-Key']).toMatch(UUID_V4_PATTERN)
    expect(openSpy).toHaveBeenCalledTimes(1)
    // No "noopener" feature: with it browsers always return null, so a blocked pop-up could not be detected.
    // The opener is cut by hand instead.
    expect(openSpy).toHaveBeenCalledWith(SIGNIN_URL, '_blank')
    expect(openedTab.opener).toBeNull()

    expect(screen.getByText(/^(59:5\d|59:4\d)$/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open console again' })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent('Your lab is ready')
  })

  it('moves focus to the result after starting', async () => {
    signedIn()
    stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    const group = await screen.findByRole('group', { name: 'Your lab is running' })
    await waitFor(() => expect(group).toHaveFocus())
  })

  it('counts down from the time left that the API reported, not from a fixed hour', async () => {
    signedIn()
    stubFetch(200, okBody({ remainingSeconds: 1500, reused: true }))
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByText(/^2[45]:\d\d$/)).toBeInTheDocument()
  })

  it('shows no extra button when the browser opened the tab', async () => {
    signedIn()
    stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(screen.getByText(/The console opened in a new tab/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open the AWS Console/ })).not.toBeInTheDocument()
  })

  it('shows the fallback button only when the pop-up was blocked (window.open gave null)', async () => {
    signedIn()
    openSpy.mockReturnValue(null)
    stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    const link = await screen.findByRole('link', { name: /Open the AWS Console/ })
    expect(link).toHaveAttribute('href', SIGNIN_URL)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toMatch(/noopener/)
    expect(link.getAttribute('rel')).toMatch(/noreferrer/)
  })

  it('tells a screen reader the tab was blocked, and to use the button, when window.open gives null', async () => {
    signedIn()
    openSpy.mockReturnValue(null)
    stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('link', { name: /Open the AWS Console/ })
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('blocked')
    expect(status).toHaveTextContent('Open the AWS Console button')
    expect(status).not.toHaveTextContent('opens in a new tab')
  })

  it('drops the link when its 15 minutes are over, and keeps the session', async () => {
    signedIn()
    openSpy.mockReturnValue(null)
    stubFetch(200, okBody({ linkValidSeconds: 1 }))
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('link', { name: /Open the AWS Console/ })
    await waitFor(() => expect(screen.queryByRole('link', { name: /Open the AWS Console/ })).not.toBeInTheDocument(), {
      timeout: 4000,
    })
    expect(screen.getByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
  })

  it('asks for a new link with a new key when Open console again is pressed', async () => {
    signedIn()
    const fetchMock = stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    await userEvent.click(await screen.findByRole('button', { name: 'Open console again' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const keys = fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)['Idempotency-Key'])
    expect(keys[0]).not.toBe(keys[1])
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2))
  })

  it('keeps running and says so when the session is about to end', async () => {
    signedIn()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(200, okBody()))
      .mockResolvedValueOnce(reply(409, { error: 'session_ending', message: 'x', remainingSeconds: 120 }))
    stubLabFetch(fetchMock)
    await openPanel()
    await userEvent.click(startButton())
    await userEvent.click(await screen.findByRole('button', { name: 'Open console again' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Your lab session is about to end')
    expect(screen.getByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('says whether Claude Haiku 5.5 is available, from the model set', async () => {
    signedIn()
    stubFetch(200, okBody({ modelSet: 'nova-haiku' }))
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByText('Claude Haiku 5.5 is available in this lab.')).toBeInTheDocument()
  })

  it('says Claude Haiku 5.5 is not available when the lab has only Nova', async () => {
    signedIn()
    stubFetch(200, okBody({ modelSet: 'nova' }))
    await openPanel()
    // Before the first start the model set is unknown, so the panel does not promise or deny Haiku.
    expect(screen.getByText(/Claude Haiku 5.5 is only available if your course admin has switched it on/)).toBeInTheDocument()
    expect(screen.queryByText('Claude Haiku 5.5 is available in this lab.')).not.toBeInTheDocument()
    await userEvent.click(startButton())
    expect(await screen.findByText('Claude Haiku 5.5 is not available in this lab yet.')).toBeInTheDocument()
    expect(screen.queryByText(/only available if your course admin/)).not.toBeInTheDocument()
  })

  it('shows the neutral Haiku line after a reload that restores a stored session', async () => {
    signedIn()
    storeSession(LEARNER.email, { sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c', expiresAt: new Date(Date.now() + 3_000_000).toISOString() }, Date.now() + 3_000_000)
    stubFetch(200, okBody())
    await openPanel()
    expect(await screen.findByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(screen.getByText(/Claude Haiku 5.5 is only available if your course admin has switched it on/)).toBeInTheDocument()
  })
})

describe('storage', () => {
  it('saves only the session id and end time, never the link or the sign-in token', async () => {
    signedIn()
    stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(readStoredSession(LEARNER.email)).toMatchObject({ sessionId: 'lab-1a2b3c4d5e6f7a8b-9f8e7d6c' })
    const local = JSON.stringify({ ...window.localStorage })
    const session = JSON.stringify({ ...window.sessionStorage })
    for (const dump of [local, session]) {
      expect(dump).not.toContain('SECRET-SIGNIN-TOKEN')
      expect(dump).not.toContain('signin.aws.amazon.com')
    }
    expect(local).not.toContain('id.token.value') // the ID token stays in sessionStorage only
    expect(window.location.href).not.toContain('SigninToken')
  })

  it('never puts the link in a toast or the page text unless the fallback button needs it', async () => {
    signedIn()
    stubFetch(200, okBody())
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(document.body.textContent).not.toContain('SECRET-SIGNIN-TOKEN')
  })
})

describe('link versus session end', () => {
  it('never keeps a console link alive after the session it belongs to has ended', async () => {
    signedIn()
    openSpy.mockReturnValue(null)
    // 2 s of session left but a 15 minute link, as the API returns for a late re-mint.
    stubFetch(200, okBody({ remainingSeconds: 2, linkValidSeconds: 900 }))
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('link', { name: /Open the AWS Console/ })
    await screen.findByRole('heading', { name: 'Your lab session has ended' }, { timeout: 5000 })
    expect(screen.queryByRole('link', { name: /Open the AWS Console/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/The link works once/)).not.toBeInTheDocument()
  })
})

describe('clock skew', () => {
  it('stores the end time on this browser clock next to the session id', async () => {
    signedIn()
    // The server clock is 10 minutes ahead of this browser: its expiresAt is far from received + remaining.
    stubFetch(200, okBody({ expiresAt: new Date(Date.now() + 4199_000).toISOString(), remainingSeconds: 3599 }))
    await openPanel()
    const before = Date.now()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    const stored = readStoredSession(LEARNER.email)
    expect(stored?.endsAt).toBeGreaterThanOrEqual(before + 3599_000)
    expect(stored?.endsAt).toBeLessThan(Date.now() + 3600_000)
  })

  it('restores the countdown from the saved client end time, not the server time', async () => {
    signedIn()
    // A slow PC clock: the server expiresAt says about 70 minutes left, but the session really has 5.
    storeSession(
      LEARNER.email,
      { sessionId: 'lab-abc-1234', expiresAt: new Date(Date.now() + 4200_000).toISOString() },
      Date.now() + 300_000,
    )
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(screen.getByText(/^(04:5\d|05:00)$/)).toBeInTheDocument()
  })

  it('does not end a live session on a fast clock', async () => {
    signedIn()
    // The server time is already past on this browser, but the session still has 20 minutes on the saved basis.
    storeSession(
      LEARNER.email,
      { sessionId: 'lab-abc-1234', expiresAt: new Date(Date.now() - 600_000).toISOString() },
      Date.now() + 1200_000,
    )
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(readStoredSession(LEARNER.email)).not.toBeNull()
  })
})

describe('reload', () => {
  it('shows the countdown again from the saved end time, with no request and no link', async () => {
    signedIn()
    const fetchMock = stubFetch(200, okBody())
    storeSession(LEARNER.email, {
      sessionId: 'lab-abc-1234',
      expiresAt: new Date(Date.now() + 1200_000).toISOString(),
    })
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
    expect(screen.getByText(/^(19:5\d|20:00)$/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open console again' })).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('restores after a start, a remount and a second render', async () => {
    signedIn()
    stubFetch(200, okBody())
    const first = await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    first.unmount()
    renderApp('/labs/lab-1', consoleData())
    expect(await screen.findByRole('heading', { name: 'Your lab is running' })).toBeInTheDocument()
  })

  it('shows an ended session and clears it when the saved end time has passed', async () => {
    signedIn()
    storeSession(LEARNER.email, { sessionId: 'lab-abc-1234', expiresAt: new Date(Date.now() - 60_000).toISOString() })
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Your lab session has ended' })).toBeInTheDocument()
    expect(startButton()).toBeEnabled()
    await waitFor(() => expect(readStoredSession(LEARNER.email)).toBeNull())
  })

  // Bug seen live 2026-11-21: after a session ran out, an old console tab was still open. Its sign-in had expired and
  // it signed the browser out of AWS everywhere, including the tab the next Start opened ("Session is invalid").
  // The panel must tell the learner about the old tab and offer the sign-out link before the next start.
  it('after a session ran out, warns about the old console tab and offers the AWS sign-out link', async () => {
    signedIn()
    storeSession(LEARNER.email, { sessionId: 'lab-abc-1234', expiresAt: new Date(Date.now() - 60_000).toISOString() })
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Your lab session has ended' })).toBeInTheDocument()
    expect(screen.getByText(/old console tab/i)).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Sign out of the AWS Console/ })
    expect(link).toHaveAttribute('href', AWS_SIGN_OUT_URL)
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
    // Start still works straight away, and the sign-out note goes away with the new session.
    stubFetch(200, okBody())
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(screen.queryByRole('link', { name: /Sign out of the AWS Console/ })).not.toBeInTheDocument()
  })

  it('always tells the learner, before a start, to close old console tabs from an earlier lab', async () => {
    signedIn()
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Ready to start' })).toBeInTheDocument()
    expect(screen.getByText(/Close any AWS Console tab left over from an earlier lab/)).toBeInTheDocument()
  })

  it('ignores a saved session that belongs to another learner', async () => {
    signedIn()
    storeSession('someone.else@example.com', {
      sessionId: 'lab-abc-1234',
      expiresAt: new Date(Date.now() + 1200_000).toISOString(),
    })
    await openPanel()
    expect(screen.getByRole('heading', { name: 'Ready to start' })).toBeInTheDocument()
  })
})

describe('expiry', () => {
  it('moves to the ended state when the time runs out, and forgets the session', async () => {
    signedIn()
    stubFetch(200, okBody({ remainingSeconds: 1 }))
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(await screen.findByRole('heading', { name: 'Your lab session has ended' }, { timeout: 4000 })).toBeInTheDocument()
    expect(readStoredSession(LEARNER.email)).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Your lab session has ended.')
    expect(startButton()).toBeEnabled()
  })
})

describe('errors', () => {
  it('explains the daily limit with the wait, as a caution, and leaves Start lab available', async () => {
    signedIn()
    stubFetch(429, { error: 'daily_limit', message: 'x', retryAfterSeconds: 7200 })
    await openPanel()
    await userEvent.click(startButton())
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Lab limit reached for today')).toBeInTheDocument()
    expect(alert).toHaveTextContent('Please try again in about 2 hours.')
    expect(startButton()).toBeEnabled()
    expect(openSpy).not.toHaveBeenCalled()
  })

  it.each([
    ['capacity', 429, 'Labs are full for today'],
    ['too_many_links', 429, 'Too many links requested'],
    ['email_not_verified', 403, 'Verify your email first'],
    ['not_enrolled', 403, 'Your account is not enrolled yet'],
    ['labs_disabled', 503, 'Labs are switched off for now'],
    ['lab_unavailable', 502, 'The lab could not start'],
    ['internal_error', 500, 'Something went wrong'],
    ['duplicate_request', 409, 'The request was not accepted'],
    ['bad_request', 400, 'The request was not accepted'],
  ])('maps %s to its own message', async (code, status, title) => {
    signedIn()
    stubFetch(status, { error: code, message: 'x' })
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent(title)
  })

  it('maps a gateway 429 with no code to a slow-down message', async () => {
    signedIn()
    stubFetch(429, { message: 'Too Many Requests' })
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('Please slow down')
  })

  it('maps a gateway 504 to a lab-unavailable message', async () => {
    signedIn()
    stubFetch(504, { message: 'Endpoint request timed out' })
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('The lab could not start')
  })

  it('reports a network failure and allows another try', async () => {
    signedIn()
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the lab service')
    expect(startButton()).toBeEnabled()
  })

  it('shows an error once: in the alert, not again in the status region', async () => {
    signedIn()
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the lab service')
    expect(screen.getByRole('status')).not.toHaveTextContent('Could not reach the lab service')
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('treats a 401 as a sign-in problem: forgets the token and offers Sign in again', async () => {
    signedIn()
    stubFetch(401, { message: 'Unauthorized' })
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('Please sign in again')
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
    expect(readIdToken()).toBeNull()
  })

  it('never opens a link from an error, and clears the error on the next try', async () => {
    signedIn()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(502, { error: 'lab_unavailable', message: 'x' }))
      .mockResolvedValueOnce(reply(200, okBody()))
    stubLabFetch(fetchMock)
    await openPanel()
    await userEvent.click(startButton())
    await screen.findByRole('alert')
    expect(openSpy).not.toHaveBeenCalled()
    await userEvent.click(startButton())
    await screen.findByRole('heading', { name: 'Your lab is running' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('refuses a success reply whose link is not an AWS sign-in address', async () => {
    signedIn()
    stubFetch(200, okBody({ url: 'https://evil.example/login' }))
    await openPanel()
    await userEvent.click(startButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('The lab could not start')
    expect(openSpy).not.toHaveBeenCalled()
  })
})
