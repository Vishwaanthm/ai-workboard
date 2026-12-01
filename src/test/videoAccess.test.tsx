import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoAccessGate } from '@/components/video/VideoAccessGate'
import { AppStateProvider } from '@/context/AppState'
import { courseData } from '@/data'
import { readIdToken, saveIdToken } from '@/lib/labToken'
import { startSignIn } from '@/lib/oauth'
import { storageKeys } from '@/lib/storage'
import { clearVideoPass, requestVideoAccess } from '@/lib/videoAccess'
import { renderApp, seedLearner } from './helpers'

vi.mock('@/lib/oauth', () => ({ startSignIn: vi.fn(() => Promise.resolve()) }))

const TOKEN = 'header.payload.signature'
const NOW_SEC = Math.floor(Date.now() / 1000)

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
const html = (status = 200) => Promise.resolve(new Response('<!doctype html>', { status, headers: { 'content-type': 'text/html' } }))

function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl)
  vi.stubGlobal('fetch', fn)
  return fn
}

beforeEach(() => {
  vi.stubEnv('VITE_VIDEO_GATE', 'true')
  window.sessionStorage.clear()
  saveIdToken(TOKEN, NOW_SEC + 86_400, 'asha@example.com')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('requestVideoAccess', () => {
  it('does nothing when this build does not lock the videos', async () => {
    vi.stubEnv('VITE_VIDEO_GATE', '')
    const fetchFn = stubFetch(() => json({ ok: true }))
    expect((await requestVideoAccess()).state).toBe('ready')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('asks the learner to log in again, without calling the server, when there is no usable token', async () => {
    const fetchFn = stubFetch(() => json({ ok: true }))
    window.sessionStorage.clear()
    expect((await requestVideoAccess()).state).toBe('sign-in')
    saveIdToken(TOKEN, NOW_SEC - 10, 'asha@example.com') // already expired
    expect((await requestVideoAccess()).state).toBe('sign-in')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('sends the token only as a Bearer header on a same-origin POST, never in the address', async () => {
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    expect(await requestVideoAccess()).toEqual({ state: 'ready', expiresInSec: 3600 })
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe('/video-access')
    expect(url).not.toContain(TOKEN)
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { Authorization: `Bearer ${TOKEN}` } })
  })

  it('maps each answer: expired sign-in, not enrolled, and every kind of failure', async () => {
    stubFetch(() => json({ message: 'Unauthorized' }, 401))
    expect((await requestVideoAccess()).state).toBe('sign-in')
    stubFetch(() => json({ ok: false, code: 'not_enrolled' }))
    expect((await requestVideoAccess()).state).toBe('not-enrolled')
    stubFetch(() => json({ ok: false, code: 'something_else' }))
    expect((await requestVideoAccess()).state).toBe('error')
    stubFetch(() => json({ message: 'boom' }, 500))
    expect((await requestVideoAccess()).state).toBe('error')
    stubFetch(() => Promise.reject(new TypeError('network')))
    expect((await requestVideoAccess()).state).toBe('error')
  })

  it('never treats the site\'s own page (an HTML answer) as a pass', async () => {
    stubFetch(() => html(200))
    expect((await requestVideoAccess()).state).toBe('error')
    stubFetch(() => html(404))
    expect((await requestVideoAccess()).state).toBe('error')
  })

  it('reports a pass without a length as 0 so nothing is scheduled', async () => {
    stubFetch(() => json({ ok: true }))
    expect(await requestVideoAccess()).toEqual({ state: 'ready', expiresInSec: 0 })
  })

  it('uses the token when it belongs to the signed-in learner (any letter case)', async () => {
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 60 }))
    expect((await requestVideoAccess(fetch, Date.now(), ' Asha@Example.com ')).state).toBe('ready')
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it("never asks for a pass with another learner's token: it drops the token and asks to sign in again", async () => {
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    // The tab still holds asha's token, but ben is the learner signed in now.
    expect((await requestVideoAccess(fetch, Date.now(), 'ben@example.com')).state).toBe('sign-in')
    expect(fetchFn).not.toHaveBeenCalled()
    expect(readIdToken()).toBeNull()
    // And with nobody signed in at all.
    saveIdToken(TOKEN, NOW_SEC + 86_400, 'asha@example.com')
    expect((await requestVideoAccess(fetch, Date.now(), null)).state).toBe('sign-in')
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('clearVideoPass', () => {
  it('asks the server to expire the pass, as a same-origin POST that survives the page leaving', () => {
    const fetchFn = stubFetch(() => json({ ok: true }))
    clearVideoPass()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe('/video-access/clear')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', keepalive: true })
    expect(JSON.stringify(init)).not.toContain(TOKEN) // no sign-in is needed, so none is sent
  })

  it('does nothing when the videos are not locked, and never throws when the request fails', () => {
    vi.stubEnv('VITE_VIDEO_GATE', '')
    const off = stubFetch(() => json({ ok: true }))
    clearVideoPass()
    expect(off).not.toHaveBeenCalled()
    vi.stubEnv('VITE_VIDEO_GATE', 'true')
    stubFetch(() => Promise.reject(new TypeError('network')))
    expect(() => clearVideoPass()).not.toThrow()
    vi.stubGlobal('fetch', () => {
      throw new Error('sync failure')
    })
    expect(() => clearVideoPass()).not.toThrow()
  })
})

/** The gate reads the router's location (to return to the same lesson), so it always renders inside a router. */
const renderGate = (path = '/learn/1', basename?: string) =>
  render(
    <MemoryRouter initialEntries={[path]} basename={basename}>
      <AppStateProvider data={courseData}>
        <VideoAccessGate>
          <p>the player</p>
        </VideoAccessGate>
      </AppStateProvider>
    </MemoryRouter>,
  )

describe('VideoAccessGate', () => {
  // The lesson page is only reachable signed in, and the gate checks the token against that learner.
  beforeEach(() => {
    seedLearner()
  })


  it('shows a waiting message, then the player once the pass is granted', async () => {
    stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    renderGate()
    expect(screen.getByRole('status')).toHaveTextContent('Getting your video ready')
    expect(screen.queryByText('the player')).toBeNull()
    expect(await screen.findByText('the player')).toBeTruthy()
  })

  it("does not show the video on another learner's leftover token (a restored tab)", async () => {
    window.localStorage.clear()
    seedLearner(undefined, 'ben@example.com', 'Ben Hart') // ben is signed in; the tab still holds asha's token
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    renderGate()
    expect(await screen.findByRole('alert')).toHaveTextContent('Please log in again to watch')
    expect(screen.queryByText('the player')).toBeNull()
    expect(fetchFn).not.toHaveBeenCalled()
    expect(readIdToken()).toBeNull()
  })

  it('shows the not-enrolled message and never the player', async () => {
    stubFetch(() => json({ ok: false, code: 'not_enrolled' }))
    renderGate()
    expect(await screen.findByRole('alert')).toHaveTextContent('Your account is not enrolled yet')
    expect(screen.queryByText('the player')).toBeNull()
  })

  it('shows an error, not a broken player, when the server answers with the site page', async () => {
    stubFetch(() => html(200))
    renderGate()
    expect(await screen.findByRole('alert')).toHaveTextContent('The video could not be prepared')
    expect(screen.queryByText('the player')).toBeNull()
  })

  it('offers to try again after a failure, and recovers', async () => {
    let calls = 0
    stubFetch(() => (++calls === 1 ? json({ message: 'boom' }, 500) : json({ ok: true })))
    renderGate()
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('the player')).toBeTruthy()
    expect(calls).toBe(2)
  })

  it('asks for a new log in when the sign-in has expired', async () => {
    window.sessionStorage.clear()
    stubFetch(() => json({ ok: true }))
    renderGate()
    expect(await screen.findByRole('alert')).toHaveTextContent('Please log in again to watch')
    expect(screen.getByRole('button', { name: 'Log out' })).toBeTruthy()
  })

  describe('a Cognito learner whose tab has no video token (new tab, reopened browser)', () => {
    const seedCognito = () => {
      const email = 'asha@example.com'
      window.localStorage.setItem(
        storageKeys.accounts,
        JSON.stringify({ [email]: { name: 'Asha', email, provider: 'cognito', createdAt: '2026-10-28T09:00:00.000Z' } }),
      )
      window.localStorage.setItem(storageKeys.session, JSON.stringify({ email, exp: NOW_SEC + 3600 }))
    }

    it('does not claim the sign-in expired, and offers Sign in again instead of Log out', async () => {
      seedCognito()
      window.sessionStorage.clear() // a second tab: local storage is shared, session storage is not
      const fetchFn = stubFetch(() => json({ ok: true }))
      renderGate()
      expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again to watch')
      expect(screen.queryByText(/has expired/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Sign in again' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull()
      expect(screen.queryByText('the player')).toBeNull()
      expect(fetchFn).not.toHaveBeenCalled()
    })

    it('starts a Cognito sign-in that comes back to this same lesson', async () => {
      seedCognito()
      window.sessionStorage.clear()
      stubFetch(() => json({ ok: true }))
      renderGate('/learn/3?t=42')
      await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }))
      await waitFor(() => expect(startSignIn).toHaveBeenCalledWith('email', '/learn/3?t=42'))
    })

    it('offers Sign in again when the account is not enrolled yet, so a new enrolment is picked up', async () => {
      seedCognito()
      saveIdToken('token-for-asha', NOW_SEC + 3600, 'asha@example.com')
      stubFetch(() => json({ ok: false, code: 'not_enrolled' }))
      renderGate('/learn/2')
      expect(await screen.findByRole('alert')).toHaveTextContent('Your account is not enrolled yet')
      await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }))
      await waitFor(() => expect(startSignIn).toHaveBeenCalledWith('email', '/learn/2'))
      expect(screen.queryByText('the player')).toBeNull()
    })

    it('returns to the router path, not the browser path, when the site is built under a base path', async () => {
      seedCognito()
      window.sessionStorage.clear()
      stubFetch(() => json({ ok: true }))
      // The browser address is /ai-workboard/learn/3; the router (basename /ai-workboard) sees /learn/3. Sending the
      // browser path back would make the router add the base path twice and land on "not found".
      renderGate('/ai-workboard/learn/3', '/ai-workboard')
      await userEvent.click(await screen.findByRole('button', { name: 'Sign in again' }))
      await waitFor(() => expect(startSignIn).toHaveBeenCalledWith('email', '/learn/3'))
    })
  })
})

describe('VideoAccessGate keeps the pass fresh', () => {
  beforeEach(() => {
    seedLearner()
  })
  const MIN = 60_000
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('asks again after 60% of the pass has gone, and keeps showing the player', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    renderGate()
    await advance(10)
    expect(screen.getByText('the player')).toBeTruthy()
    expect(fetchFn).toHaveBeenCalledTimes(1)
    await advance(35 * MIN) // before 36 minutes: still only the first request
    expect(fetchFn).toHaveBeenCalledTimes(1)
    await advance(2 * MIN) // past 36 minutes
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(screen.getByText('the player')).toBeTruthy()
    await advance(36 * MIN) // 36 minutes after the renewal: the next one
    expect(fetchFn).toHaveBeenCalledTimes(3)
  })

  it('does not cut off a video while the pass still has time, then shows the message when it ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let calls = 0
    const fetchFn = stubFetch(() => (++calls === 1 ? json({ ok: true, expiresIn: 3600 }) : json({ message: 'Unauthorized' }, 401)))
    renderGate()
    await advance(10)
    await advance(37 * MIN) // renewal fails with an expired sign-in
    expect(fetchFn).toHaveBeenCalledTimes(2)
    expect(screen.getByText('the player')).toBeTruthy() // 23 minutes of pass left: keep playing
    await advance(20 * MIN)
    expect(screen.getByText('the player')).toBeTruthy()
    await advance(5 * MIN) // the pass has now run out
    expect(screen.queryByText('the player')).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('Please log in again to watch')
  })

  it('retries a renewal that only hiccuped, instead of waiting for the pass to run out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let calls = 0
    const fetchFn = stubFetch(() => {
      calls += 1
      return calls === 2 ? json({ message: 'boom' }, 500) : json({ ok: true, expiresIn: 3600 })
    })
    renderGate()
    await advance(10)
    await advance(36 * MIN + 10_000) // the renewal (at 36 minutes) hits a 500
    expect(fetchFn).toHaveBeenCalledTimes(2)
    await advance(MIN) // retried a minute later and succeeded
    expect(fetchFn).toHaveBeenCalledTimes(3)
    expect(screen.getByText('the player')).toBeTruthy()
  })

  it('stops asking when the lesson is closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    const view = renderGate()
    await advance(10)
    view.unmount()
    await advance(120 * MIN)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })
})

describe('Log out', () => {
  it('takes the video pass away, so the next person on a shared computer cannot watch', async () => {
    const fetchFn = stubFetch(() => json({ ok: true }))
    seedLearner()
    renderApp('/dashboard')
    await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(fetchFn).toHaveBeenCalled())
    const [url, init] = fetchFn.mock.calls.find(([u]) => u === '/video-access/clear')!
    expect(url).toBe('/video-access/clear')
    expect(init).toMatchObject({ method: 'POST', keepalive: true })
  })

  it.each(['/dashboard', '/course', '/labs'])('lands on the home page, not on the log in page, from %s', async (path) => {
    // The signed-out render must not win over the move to home by sending the learner to /login?next=...
    stubFetch(() => json({ ok: true }))
    seedLearner()
    const { router } = renderApp(path)
    await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull())
    expect(router.state.location.pathname).toBe('/')
  })

  it('makes no request when the videos are not locked', async () => {
    vi.stubEnv('VITE_VIDEO_GATE', '')
    const fetchFn = stubFetch(() => json({ ok: true }))
    seedLearner()
    renderApp('/dashboard')
    await userEvent.click(await screen.findByRole('button', { name: 'Log out' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull())
    expect(fetchFn).not.toHaveBeenCalled()
  })
})

describe('lesson page', () => {
  it('does not load the video file for an account that is not enrolled', async () => {
    seedLearner()
    stubFetch(() => json({ ok: false, code: 'not_enrolled' }))
    renderApp('/learn/1')
    expect(await screen.findByRole('alert')).toHaveTextContent('Your account is not enrolled yet')
    expect(screen.queryByTestId('episode-video')).toBeNull()
  })

  it('loads the video once the pass is granted', async () => {
    seedLearner()
    stubFetch(() => json({ ok: true, expiresIn: 3600 }))
    renderApp('/learn/1')
    await waitFor(() => expect(screen.getByTestId('episode-video')).toBeTruthy())
  })
})
