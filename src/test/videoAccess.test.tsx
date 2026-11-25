import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VideoAccessGate } from '@/components/video/VideoAccessGate'
import { AppStateProvider } from '@/context/AppState'
import { courseData } from '@/data'
import { saveIdToken } from '@/lib/labToken'
import { requestVideoAccess } from '@/lib/videoAccess'
import { renderApp, seedLearner } from './helpers'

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
  saveIdToken(TOKEN, NOW_SEC + 3600, 'asha@example.com')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('requestVideoAccess', () => {
  it('does nothing when this build does not lock the videos', async () => {
    vi.stubEnv('VITE_VIDEO_GATE', '')
    const fetchFn = stubFetch(() => json({ ok: true }))
    expect(await requestVideoAccess()).toBe('ready')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('asks the learner to log in again, without calling the server, when there is no usable token', async () => {
    const fetchFn = stubFetch(() => json({ ok: true }))
    window.sessionStorage.clear()
    expect(await requestVideoAccess()).toBe('sign-in')
    saveIdToken(TOKEN, NOW_SEC - 10, 'asha@example.com') // already expired
    expect(await requestVideoAccess()).toBe('sign-in')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('sends the token only as a Bearer header on a same-origin POST, never in the address', async () => {
    const fetchFn = stubFetch(() => json({ ok: true, expiresIn: 10800 }))
    expect(await requestVideoAccess()).toBe('ready')
    const [url, init] = fetchFn.mock.calls[0]!
    expect(url).toBe('/video-access')
    expect(url).not.toContain(TOKEN)
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { Authorization: `Bearer ${TOKEN}` } })
  })

  it('maps each answer: expired sign-in, not enrolled, server trouble, and a missing server side', async () => {
    stubFetch(() => json({ message: 'Unauthorized' }, 401))
    expect(await requestVideoAccess()).toBe('sign-in')
    stubFetch(() => json({ ok: false, code: 'not_enrolled' }))
    expect(await requestVideoAccess()).toBe('not-enrolled')
    stubFetch(() => json({ ok: false, code: 'something_else' }))
    expect(await requestVideoAccess()).toBe('error')
    stubFetch(() => json({ message: 'boom' }, 500))
    expect(await requestVideoAccess()).toBe('error')
    stubFetch(() => Promise.reject(new TypeError('network')))
    expect(await requestVideoAccess()).toBe('error')
    // Before the lock is switched on, the path answers with the site's own page: nothing to wait for.
    stubFetch(() => html(200))
    expect(await requestVideoAccess()).toBe('ready')
  })
})

describe('VideoAccessGate', () => {
  const renderGate = () =>
    render(
      <AppStateProvider data={courseData}>
        <VideoAccessGate>
          <p>the player</p>
        </VideoAccessGate>
      </AppStateProvider>,
    )

  it('shows a waiting message, then the player once the pass is granted', async () => {
    stubFetch(() => json({ ok: true, expiresIn: 10800 }))
    renderGate()
    expect(screen.getByRole('status')).toHaveTextContent('Getting your video ready')
    expect(screen.queryByText('the player')).toBeNull()
    expect(await screen.findByText('the player')).toBeTruthy()
  })

  it('shows the not-enrolled message and never the player', async () => {
    stubFetch(() => json({ ok: false, code: 'not_enrolled' }))
    renderGate()
    expect(await screen.findByRole('alert')).toHaveTextContent('Your account is not enrolled yet')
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
    stubFetch(() => json({ ok: true, expiresIn: 10800 }))
    renderApp('/learn/1')
    await waitFor(() => expect(screen.getByTestId('episode-video')).toBeTruthy())
  })
})
