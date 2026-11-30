import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppStateProvider } from '@/context/AppState'
import { useAppState } from '@/context/useAppState'
import { courseData } from '@/data'
import { readIdToken, saveIdToken } from '@/lib/labToken'
import { storageKeys } from '@/lib/storage'
import { seedLearner } from './helpers'

const EMAIL = 'asha@example.com'
const TOKEN = 'header.payload.signature'
const nowSec = () => Math.floor(Date.now() / 1000)

function Who() {
  const { user } = useAppState()
  return <p data-testid="who">{user ? user.email : 'nobody'}</p>
}

const renderProvider = () =>
  render(
    <AppStateProvider data={courseData}>
      <Who />
    </AppStateProvider>,
  )

/** A Cognito learner whose sign-in (and ID token) ends `inSec` seconds from now. */
function seedCognito(inSec: number) {
  window.localStorage.setItem(
    storageKeys.accounts,
    JSON.stringify({ [EMAIL]: { name: 'Asha', email: EMAIL, provider: 'cognito', createdAt: '2026-10-28T09:00:00.000Z' } }),
  )
  window.localStorage.setItem(storageKeys.session, JSON.stringify({ email: EMAIL, exp: nowSec() + inSec }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the lab token follows the signed-in learner across tabs', () => {
  it('is forgotten when the learner logs out in another tab', () => {
    seedLearner()
    saveIdToken(TOKEN, nowSec() + 3600, EMAIL)
    renderProvider()
    expect(screen.getByTestId('who')).toHaveTextContent(EMAIL)

    // The other tab logs out: it removes the session from the shared local storage, and this tab is told.
    window.localStorage.removeItem(storageKeys.session)
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: storageKeys.session }))
    })
    expect(screen.getByTestId('who')).toHaveTextContent('nobody')
    expect(readIdToken()).toBeNull()
  })

  it('is forgotten when a different learner signs in from another tab', () => {
    seedLearner()
    saveIdToken(TOKEN, nowSec() + 3600, EMAIL)
    renderProvider()

    window.localStorage.clear()
    seedLearner(undefined, 'ben@example.com', 'Ben Hart')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: storageKeys.session }))
    })
    expect(screen.getByTestId('who')).toHaveTextContent('ben@example.com')
    expect(readIdToken()).toBeNull()
  })

  it('is kept while the same learner is still signed in', () => {
    seedLearner()
    saveIdToken(TOKEN, nowSec() + 3600, EMAIL)
    renderProvider()
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: storageKeys.session }))
    })
    expect(readIdToken()).toMatchObject({ email: EMAIL })
  })
})

describe('an OAuth sign-in ends when its token expires, even while the page stays open', () => {
  it('signs the learner out and drops the token at the expiry time', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    seedCognito(60)
    saveIdToken(TOKEN, nowSec() + 60, EMAIL)
    renderProvider()
    expect(screen.getByTestId('who')).toHaveTextContent(EMAIL)

    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(screen.getByTestId('who')).toHaveTextContent(EMAIL) // still signed in halfway through

    act(() => {
      vi.advanceTimersByTime(31_000)
    })
    expect(screen.getByTestId('who')).toHaveTextContent('nobody')
    expect(readIdToken()).toBeNull()
  })

  it('does not start a timer for a demo login, which has no expiry', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    seedLearner()
    renderProvider()
    expect(vi.getTimerCount()).toBe(0)
    act(() => {
      vi.advanceTimersByTime(48 * 3600 * 1000)
    })
    expect(screen.getByTestId('who')).toHaveTextContent(EMAIL)
  })
})
