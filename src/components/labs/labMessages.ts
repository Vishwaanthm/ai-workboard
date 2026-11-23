import type { LabError } from '@/lib/labSession'

/** Limits are a normal "not now" (caution tone); everything else is a fault (error tone). */
export type ErrorKind = 'limited' | 'unavailable'

export interface ErrorText {
  kind: ErrorKind
  title: string
  text: string
}

/** "about 3 hours", "about 5 minutes", "a few seconds". */
export function formatWait(seconds: number | undefined): string {
  if (seconds === undefined) return 'a little later'
  if (seconds < 60) return 'a few seconds'
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`
  const hours = Math.round(seconds / 3600)
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

/** A countdown such as "59:03", or "1:00:00" for a full hour. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(s / 3600)
  const minutes = Math.floor((s % 3600) / 60)
  const seconds = s % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

/** The words shown for each stable error code. They say what happened and what to do, with no internals. */
export function describeError(error: LabError): ErrorText {
  const wait = formatWait(error.retryAfterSeconds)
  switch (error.code) {
    case 'daily_limit':
      return {
        kind: 'limited',
        title: 'Lab limit reached for today',
        text: `You have used all of today's lab sessions. Please try again in ${wait}.`,
      }
    case 'capacity':
      return {
        kind: 'limited',
        title: 'Labs are full for today',
        text: `Every lab place for today is taken. Please try again in ${wait}.`,
      }
    case 'too_many_links':
      return {
        kind: 'limited',
        title: 'Too many links requested',
        text: `You asked for console links too quickly. Please try again in ${wait}.`,
      }
    case 'throttled':
      return {
        kind: 'limited',
        title: 'Please slow down',
        text: 'Many people are starting labs right now. Please try again in a moment.',
      }
    case 'session_ending':
      return {
        kind: 'limited',
        title: 'Your lab session is about to end',
        text: 'There are fewer than 5 minutes left, so no new link is given. Please start a new lab after it ends.',
      }
    case 'email_not_verified':
      return {
        kind: 'unavailable',
        title: 'Verify your email first',
        text: 'Labs need a verified email address. Verify it with your sign-in provider, sign in again, then try again.',
      }
    case 'not_enrolled':
      return {
        kind: 'unavailable',
        title: 'Your account is not enrolled yet',
        text: 'Console labs are for enrolled learners. Ask your course admin to add you, then sign in again.',
      }
    case 'labs_disabled':
      return {
        kind: 'unavailable',
        title: 'Labs are switched off for now',
        text: 'The console labs are paused. Please try again later.',
      }
    case 'network':
      return {
        kind: 'unavailable',
        title: 'Could not reach the lab service',
        text: 'Check your connection. Please try again.',
      }
    case 'duplicate_request':
    case 'bad_request':
      return {
        kind: 'unavailable',
        title: 'The request was not accepted',
        text: 'Please try again. A new request is sent each time you press the button.',
      }
    case 'unauthorized':
      return {
        kind: 'unavailable',
        title: 'Please sign in again',
        text: 'Your sign-in is no longer valid for labs. Sign in again, then try again.',
      }
    case 'lab_unavailable':
      return {
        kind: 'unavailable',
        title: 'The lab could not start',
        text: 'Nothing was created and nothing was used. Please try again in a minute.',
      }
    case 'internal_error':
      return {
        kind: 'unavailable',
        title: 'Something went wrong',
        text: 'This is a problem on our side. Please try again in a minute.',
      }
  }
}
