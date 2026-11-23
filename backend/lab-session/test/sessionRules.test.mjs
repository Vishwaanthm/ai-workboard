// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  counterTtl,
  decideSession,
  isLive,
  secondsToNextUtcMidnight,
  startOfNextUtcDay,
  toIso,
  utcDayKey,
} from '../src/sessionRules.mjs'

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0) / 1000

const live = (remaining) => ({ sessionId: 'abcdef01', startedAt: NOW - 100, expiresAt: NOW + remaining, mintCount: 1, lastMintAt: NOW - 100 })

describe('decideSession', () => {
  it('starts a NEW 3600 s session when there is none', () => {
    expect(decideSession({ active: null, now: NOW })).toEqual({
      path: 'new',
      startedAt: NOW,
      expiresAt: NOW + 3600,
      durationSeconds: 3600,
    })
  })

  it('treats an item at or past its expiry as dead (never relies on DynamoDB TTL)', () => {
    expect(decideSession({ active: live(0), now: NOW }).path).toBe('new')
    expect(decideSession({ active: live(-5000), now: NOW }).path).toBe('new')
    expect(isLive(live(1), NOW)).toBe(true)
    expect(isLive(live(0), NOW)).toBe(false)
    expect(isLive(null, NOW)).toBe(false)
  })

  it('refuses under 300 s with session_ending and no duration', () => {
    for (const remaining of [1, 100, 299]) {
      expect(decideSession({ active: live(remaining), now: NOW })).toEqual({
        path: 'session_ending',
        expiresAt: NOW + remaining,
        remainingSeconds: remaining,
      })
    }
  })

  it('uses the STS minimum of 900 s between 300 and 899 s left', () => {
    for (const remaining of [300, 301, 600, 899]) {
      const d = decideSession({ active: live(remaining), now: NOW })
      expect(d).toMatchObject({ path: 'remint', durationSeconds: 900, expiresAt: NOW + remaining })
    }
  })

  it('uses the remaining time from 900 s up to 3600 s, never above 3600', () => {
    expect(decideSession({ active: live(900), now: NOW }).durationSeconds).toBe(900)
    expect(decideSession({ active: live(1234), now: NOW }).durationSeconds).toBe(1234)
    expect(decideSession({ active: live(3599), now: NOW }).durationSeconds).toBe(3599)
    expect(decideSession({ active: live(3600), now: NOW }).durationSeconds).toBe(3600)
    // A corrupt expiry far in the future still cannot exceed 3600.
    expect(decideSession({ active: live(99999), now: NOW }).durationSeconds).toBe(3600)
  })

  it('never moves the expiry on a remint', () => {
    const active = live(1500)
    expect(decideSession({ active, now: NOW }).expiresAt).toBe(active.expiresAt)
  })

  it('every duration is within 900..3600', () => {
    for (let remaining = 300; remaining <= 3600; remaining += 7) {
      const d = decideSession({ active: live(remaining), now: NOW })
      expect(d.durationSeconds).toBeGreaterThanOrEqual(900)
      expect(d.durationSeconds).toBeLessThanOrEqual(3600)
    }
  })
})

describe('UTC day helpers', () => {
  it('builds yyyymmdd keys', () => {
    expect(utcDayKey(NOW)).toBe('20261103')
    expect(utcDayKey(Date.UTC(2026, 0, 5, 23, 59, 59) / 1000)).toBe('20260105')
    expect(utcDayKey(Date.UTC(2026, 11, 31, 23, 59, 59) / 1000)).toBe('20261231')
  })

  it('counts seconds to the next 00:00 UTC', () => {
    expect(secondsToNextUtcMidnight(NOW)).toBe(12 * 3600)
    expect(secondsToNextUtcMidnight(Date.UTC(2026, 10, 3, 23, 59, 59) / 1000)).toBe(1)
    expect(secondsToNextUtcMidnight(Date.UTC(2026, 10, 3, 0, 0, 0) / 1000)).toBe(86400)
  })

  it('expires counters two days after the end of their day', () => {
    expect(counterTtl(NOW)).toBe(startOfNextUtcDay(NOW) + 2 * 86400)
    expect(counterTtl(NOW)).toBe(Date.UTC(2026, 10, 6, 0, 0, 0) / 1000)
  })

  it('formats ISO without milliseconds', () => {
    expect(toIso(NOW)).toBe('2026-11-03T12:00:00Z')
  })
})
