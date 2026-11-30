/**
 * The only episode that touches window.localStorage. Every call is wrapped so that disabled
 * storage, quota errors and malformed JSON fall back safely instead of crashing the app.
 */
import { cyrb53 } from './hash'

export const STORAGE_PREFIX = 'awb:v1:'

/**
 * An opaque, stable name for one learner's per-account keys, so the email address is not written into key names
 * (anyone who opens the browser's dev tools on a shared computer sees key names at a glance). It is a name, not a
 * secret: the same email always gives the same id.
 */
export function ownerId(email: string): string {
  const e = email.trim().toLowerCase()
  return cyrb53(e, 1).toString(16).padStart(14, '0') + cyrb53(e, 2).toString(16).padStart(14, '0')
}

export const storageKeys = {
  accounts: `${STORAGE_PREFIX}accounts`,
  session: `${STORAGE_PREFIX}session`,
  progress: (email: string) => `${STORAGE_PREFIX}progress:${ownerId(email)}`,
  /** The console lab session this browser remembers for a learner. */
  labSession: (email: string) => `${STORAGE_PREFIX}labsession:${ownerId(email)}`,
  /** Player preferences (language, speed); not tied to an account. */
  prefs: `${STORAGE_PREFIX}prefs`,
} as const

function getStore(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function isStorageAvailable(): boolean {
  const store = getStore()
  if (!store) return false
  const probe = `${STORAGE_PREFIX}probe`
  try {
    store.setItem(probe, '1')
    store.removeItem(probe)
    return true
  } catch {
    return false
  }
}

/** Reads and validates a JSON value. `validate` returns the cleaned value, or null to reject it. */
export function readJSON<T>(key: string, fallback: T, validate: (value: unknown) => T | null): T {
  const store = getStore()
  if (!store) return fallback
  let raw: string | null
  try {
    raw = store.getItem(key)
  } catch (error) {
    console.warn(`[storage] could not read ${key}`, error)
    return fallback
  }
  if (raw === null) return fallback
  try {
    const cleaned = validate(JSON.parse(raw))
    return cleaned === null ? fallback : cleaned
  } catch (error) {
    console.warn(`[storage] ignoring malformed value in ${key}`, error)
    return fallback
  }
}

/** Returns false when the value could not be saved (storage disabled or full). */
export function writeJSON(key: string, value: unknown): boolean {
  const store = getStore()
  if (!store) return false
  try {
    store.setItem(key, JSON.stringify(value))
    return true
  } catch (error) {
    console.warn(`[storage] could not write ${key}`, error)
    return false
  }
}

/**
 * Older versions named a learner's keys after their email address (awb:v1:progress:<email>, awb:v1:labsession:<email>).
 * Moves them to the opaque names, once: the value is copied first and the old key removed only after the copy is saved,
 * so a full or blocked store loses nothing and the move is simply tried again next time.
 */
export function migrateLegacyKeys(email: string): void {
  const store = getStore()
  if (!store) return
  const e = email.trim().toLowerCase()
  const pairs: [string, string][] = [
    [`${STORAGE_PREFIX}progress:${e}`, storageKeys.progress(e)],
    [`${STORAGE_PREFIX}labsession:${e}`, storageKeys.labSession(e)],
  ]
  for (const [oldKey, newKey] of pairs) {
    try {
      const old = store.getItem(oldKey)
      if (old === null) continue
      if (store.getItem(newKey) === null) store.setItem(newKey, old)
      store.removeItem(oldKey)
    } catch (error) {
      console.warn(`[storage] could not move ${oldKey}`, error)
    }
  }
}

export function removeKey(key: string): boolean {
  const store = getStore()
  if (!store) return false
  try {
    store.removeItem(key)
    return true
  } catch (error) {
    console.warn(`[storage] could not remove ${key}`, error)
    return false
  }
}
