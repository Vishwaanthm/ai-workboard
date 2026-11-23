// Pure session decisions and UTC day maths. No I/O. All times are epoch seconds.

import { MIN_DURATION, MIN_REMINT_REMAINING, SESSION_SECONDS } from './config.mjs'

const DAY = 86400

export function isLive(active, now) {
  return Boolean(active) && Number.isInteger(active.expiresAt) && active.expiresAt > now
}

// Decides what a Start click does.
//  - no live session: a NEW session of 3600 s
//  - live, under 300 s left: session_ending (no STS call)
//  - live, 300 s or more: remint, the expiry never moves
// DurationSeconds is never above 3600 and never below 900 (the STS minimum). When fewer than 900 s are
// left the credentials outlive the session, and the time Deny in the session policy covers the gap.
export function decideSession({ active, now }) {
  if (!isLive(active, now)) {
    return {
      path: 'new',
      startedAt: now,
      expiresAt: now + SESSION_SECONDS,
      durationSeconds: SESSION_SECONDS,
    }
  }
  const remaining = active.expiresAt - now
  if (remaining < MIN_REMINT_REMAINING) {
    return { path: 'session_ending', expiresAt: active.expiresAt, remainingSeconds: remaining }
  }
  const durationSeconds = remaining >= MIN_DURATION ? Math.min(SESSION_SECONDS, remaining) : MIN_DURATION
  return {
    path: 'remint',
    expiresAt: active.expiresAt,
    remainingSeconds: remaining,
    durationSeconds,
  }
}

export function utcDayKey(now) {
  const d = new Date(now * 1000)
  const y = String(d.getUTCFullYear()).padStart(4, '0')
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

export function startOfNextUtcDay(now) {
  return (Math.floor(now / DAY) + 1) * DAY
}

export function secondsToNextUtcMidnight(now) {
  return startOfNextUtcDay(now) - now
}

// Daily counters expire two days after the end of their UTC day.
export function counterTtl(now) {
  return startOfNextUtcDay(now) + 2 * DAY
}

export function toIso(epochSeconds) {
  return new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}
