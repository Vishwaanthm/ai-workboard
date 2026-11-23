/**
 * The Cognito ID token for the console lab API, kept in sessionStorage only (it is gone when the tab closes).
 * oauth.ts saves it after a sign-in is validated; the lab launcher reads it to call the lab session API.
 * Every storage call is wrapped, because storage can be blocked or full.
 */
const KEY = 'awb:oauth:idToken'

export interface LabToken {
  /** The raw ID token. Sent only as the Authorization header of the lab session call. Never logged or shown. */
  token: string
  /** Unix seconds when the token expires. */
  exp: number
  /** Lower-case email from the token, so a token from another learner on the same browser is never used. */
  email: string
}

/** Remembers the ID token for this tab. Returns false when the browser would not store it. */
export function saveIdToken(token: string, exp: number, email: string): boolean {
  try {
    const value: LabToken = { token, exp, email: email.trim().toLowerCase() }
    window.sessionStorage.setItem(KEY, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

/** The saved token, or null when there is none, it is malformed, or it has expired. */
export function readIdToken(nowMs: number = Date.now()): LabToken | null {
  try {
    const raw = window.sessionStorage.getItem(KEY)
    const value: unknown = raw ? JSON.parse(raw) : null
    if (typeof value !== 'object' || value === null) return null
    const { token, exp, email } = value as Record<string, unknown>
    if (typeof token !== 'string' || token === '' || typeof email !== 'string') return null
    if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= nowMs) return null
    return { token, exp, email }
  } catch {
    return null
  }
}

export function clearIdToken(): void {
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Nothing to clear when storage is blocked.
  }
}
