/**
 * Client for the console lab API: POST {VITE_LAB_API_URL}/lab/session with the Cognito ID token. The API starts
 * (or renews the link of) a time-limited AWS Console session and answers with a one-time sign-in link.
 *
 * Rules kept here:
 * - The link, the token and any credential are never written to storage, the address bar or a log. Only the
 *   session id and its end time are stored (localStorage, so a reload can show the countdown again).
 * - The browser chooses nothing: no model, role, region or duration is sent. The body is empty.
 * - Loaded only with the lab panel, so it stays out of the entry bundle.
 */
import { readJSON, removeKey, storageKeys, writeJSON } from './storage'

export const LAB_ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'email_not_verified',
  'not_enrolled',
  'duplicate_request',
  'session_ending',
  'daily_limit',
  'capacity',
  'too_many_links',
  'internal_error',
  'lab_unavailable',
  'labs_disabled',
  'throttled',
  'network',
] as const

export type LabErrorCode = (typeof LAB_ERROR_CODES)[number]

export interface LabError {
  code: LabErrorCode
  /** Seconds until a retry can work (daily cap, capacity, link limits). */
  retryAfterSeconds?: number
  /** End of the live session, when the API says it is about to end. */
  expiresAt?: string
  remainingSeconds?: number
}

export type ModelSet = 'nova' | 'nova-haiku'

export interface LabSession {
  /** SECRET one-time console link. Keep it in component state only. */
  url: string
  /** Logical end of the lab session, ISO 8601 UTC. Re-issued links never move it. */
  expiresAt: string
  remainingSeconds: number
  /** How long the link works after it is issued. */
  linkValidSeconds: number
  sessionId: string
  /** True when a live session got a fresh link. */
  reused: boolean
  modelSet: ModelSet
  region: string
  /** The learner's own code (32 hex). Lambda functions of the lab must be named bedrock-demo-<code>-<anything>. */
  learnerCode?: string
}

/** What the API calls a learner's code: 32 lower-case hex characters. Anything else is ignored. */
export const LEARNER_CODE_PATTERN = /^[0-9a-f]{32}$/

/** The name every Lambda function of the lab must start with for this learner. */
export const functionNamePrefix = (learnerCode: string): string => `bedrock-demo-${learnerCode}-`

const validCode = (v: unknown): string | undefined => (typeof v === 'string' && LEARNER_CODE_PATTERN.test(v) ? v : undefined)

export type StartResult = { ok: true; session: LabSession } | { ok: false; error: LabError }

const DEFAULT_LINK_SECONDS = 900
const REQUEST_TIMEOUT_MS = 25_000
const SIGNIN_HOST = 'signin.aws.amazon.com'
export const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** The API address from the build. Empty or invalid means the console lab is off and no request is ever made. */
export function readLabApiUrl(): string | null {
  const env = import.meta.env as Record<string, string | undefined>
  const base = (env.VITE_LAB_API_URL ?? '').trim().replace(/\/+$/, '')
  // The learner's ID token travels to this address, so it must be https. Plain http is allowed only for a local
  // development API (localhost or 127.0.0.1).
  return /^https:\/\/[^\s/]+/i.test(base) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(base) ? base : null
}

/** A fresh version 4 UUID for the Idempotency-Key header (one per click). */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto
  if (typeof c?.randomUUID === 'function') return c.randomUUID()
  const bytes = c.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  return id
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function isErrorCode(v: unknown): v is LabErrorCode {
  return typeof v === 'string' && (LAB_ERROR_CODES as readonly string[]).includes(v)
}

/** Error code by the API's own code first, then by the HTTP status (gateway answers have no code). */
export function mapError(status: number, body: unknown): LabError {
  const b = isRecord(body) ? body : {}
  let code: LabErrorCode
  if (isErrorCode(b.error) && b.error !== 'network') code = b.error
  else if (status === 401 || status === 403) code = 'unauthorized'
  else if (status === 429) code = 'throttled'
  else if (status >= 500) code = 'lab_unavailable'
  else code = 'internal_error'
  const error: LabError = { code }
  if (typeof b.retryAfterSeconds === 'number' && b.retryAfterSeconds >= 0) error.retryAfterSeconds = b.retryAfterSeconds
  if (typeof b.expiresAt === 'string') error.expiresAt = b.expiresAt
  if (typeof b.remainingSeconds === 'number' && b.remainingSeconds >= 0) error.remainingSeconds = b.remainingSeconds
  return error
}

function parseSession(body: unknown): LabSession | null {
  if (!isRecord(body)) return null
  const { url, expiresAt, remainingSeconds, linkValidSeconds, sessionId, reused, modelSet, region } = body
  if (typeof url !== 'string' || typeof expiresAt !== 'string' || typeof sessionId !== 'string') return null
  if (typeof remainingSeconds !== 'number' || !Number.isFinite(remainingSeconds) || remainingSeconds < 0) return null
  if (Number.isNaN(Date.parse(expiresAt))) return null
  try {
    // The link must be an https AWS sign-in address. Anything else is never opened.
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.hostname !== SIGNIN_HOST) return null
  } catch {
    return null
  }
  return {
    url,
    expiresAt,
    remainingSeconds,
    linkValidSeconds:
      typeof linkValidSeconds === 'number' && linkValidSeconds > 0 ? linkValidSeconds : DEFAULT_LINK_SECONDS,
    sessionId,
    reused: reused === true,
    modelSet: modelSet === 'nova-haiku' ? 'nova-haiku' : 'nova',
    region: typeof region === 'string' ? region : 'ap-southeast-2',
    ...(validCode(body.learnerCode) ? { learnerCode: validCode(body.learnerCode) } : {}),
  }
}

/** Asks the API for a console link. Never throws: every failure comes back as an error code. */
export async function startLabSession(token: string, base: string | null = readLabApiUrl()): Promise<StartResult> {
  if (!base) return { ok: false, error: { code: 'internal_error' } }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(`${base}/lab/session`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': newIdempotencyKey(),
        'Content-Type': 'application/json',
      },
      body: '{}',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    })
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) return { ok: false, error: mapError(response.status, body) }
    const session = parseSession(body)
    return session ? { ok: true, session } : { ok: false, error: { code: 'lab_unavailable' } }
  } catch {
    return { ok: false, error: { code: 'network' } }
  } finally {
    clearTimeout(timer)
  }
}

export type EndResult = { ok: true; ended: boolean } | { ok: false; error: LabError }

/**
 * AWS's sign-out address for the console session in this browser. The lab's temporary access cannot be recalled,
 * but signing out removes it from this browser; it stops by itself within the hour either way.
 */
export const AWS_SIGN_OUT_URL = `https://signin.aws.amazon.com/oauth?Action=logout&redirect_uri=${encodeURIComponent('https://aws.amazon.com/')}`

/** Ends the learner's own live lab on the server. Never throws; safe to repeat (ended is false when none was live). */
export async function endLabSession(token: string, base: string | null = readLabApiUrl()): Promise<EndResult> {
  if (!base) return { ok: false, error: { code: 'internal_error' } }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(`${base}/lab/session`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    })
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) return { ok: false, error: mapError(response.status, body) }
    return { ok: true, ended: isRecord(body) && body.ended === true }
  } catch {
    return { ok: false, error: { code: 'network' } }
  } finally {
    clearTimeout(timer)
  }
}

export type StatusResult =
  | { ok: true; active: { sessionId: string; expiresAt: string; remainingSeconds: number; learnerCode?: string } | null }
  | { ok: false; error: LabError }

/**
 * Asks the server whether this learner has a live lab, so a browser that does not remember one (another browser,
 * cleared storage) can still show the countdown and End lab. Read only; the reply never holds a console link.
 */
export async function fetchLabStatus(token: string, base: string | null = readLabApiUrl()): Promise<StatusResult> {
  if (!base) return { ok: false, error: { code: 'internal_error' } }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(`${base}/lab/session`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    })
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) return { ok: false, error: mapError(response.status, body) }
    if (!isRecord(body) || body.active !== true) return { ok: true, active: null }
    const { sessionId, expiresAt, remainingSeconds } = body
    if (
      typeof sessionId !== 'string' ||
      !/^[\w-]{1,64}$/.test(sessionId) ||
      typeof expiresAt !== 'string' ||
      Number.isNaN(Date.parse(expiresAt)) ||
      typeof remainingSeconds !== 'number' ||
      !Number.isFinite(remainingSeconds) ||
      remainingSeconds <= 0
    ) {
      return { ok: true, active: null }
    }
    const learnerCode = validCode(body.learnerCode)
    return { ok: true, active: { sessionId, expiresAt, remainingSeconds, ...(learnerCode ? { learnerCode } : {}) } }
  } catch {
    return { ok: false, error: { code: 'network' } }
  } finally {
    clearTimeout(timer)
  }
}

/* ---- What may be remembered across a reload: the session id and when it ends. Nothing else. ---- */

export interface StoredSession {
  sessionId: string
  /** ISO 8601 UTC end of the session. */
  expiresAt: string
  /**
   * End of the session on THIS browser's clock (milliseconds), worked out when the session started as the time
   * received plus the seconds left the API reported. A reload restores from this, so the countdown does not jump
   * when the learner's clock is wrong. Older records without it fall back to the server's expiresAt.
   */
  endsAt?: number
  /** The learner's code, kept so the panel can show the function name prefix after a reload. */
  learnerCode?: string
}

const storedKey = (email: string) => storageKeys.labSession(email)

function validateStored(v: unknown): StoredSession | null {
  if (!isRecord(v)) return null
  if (typeof v.sessionId !== 'string' || !/^[\w-]{1,64}$/.test(v.sessionId)) return null
  if (typeof v.expiresAt !== 'string' || Number.isNaN(Date.parse(v.expiresAt))) return null
  const endsAt = typeof v.endsAt === 'number' && Number.isFinite(v.endsAt) && v.endsAt > 0 ? v.endsAt : undefined
  const learnerCode = validCode(v.learnerCode)
  return {
    sessionId: v.sessionId,
    expiresAt: v.expiresAt,
    ...(endsAt === undefined ? {} : { endsAt }),
    ...(learnerCode ? { learnerCode } : {}),
  }
}

export function readStoredSession(email: string): StoredSession | null {
  return readJSON<StoredSession | null>(storedKey(email), null, validateStored)
}

export function storeSession(
  email: string,
  session: Pick<LabSession, 'sessionId' | 'expiresAt' | 'learnerCode'>,
  endsAt?: number,
): void {
  const value: StoredSession = { sessionId: session.sessionId, expiresAt: session.expiresAt }
  if (endsAt !== undefined && Number.isFinite(endsAt)) value.endsAt = endsAt
  if (session.learnerCode) value.learnerCode = session.learnerCode
  writeJSON(storedKey(email), value)
}

export function clearStoredSession(email: string): void {
  removeKey(storedKey(email))
}
