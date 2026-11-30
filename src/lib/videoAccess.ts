/**
 * Asks the site for a signed pass to watch the lesson videos (see infra/video-access.yaml). The pass is three
 * cookies for the path /videos that the server sets; the video, caption and poster URLs do not change.
 * Only a signed-in learner who is enrolled gets one. The ID token is read from the tab's session storage and is
 * sent only as the Authorization header of this one call.
 */
import { asset } from '@/lib/asset'
import { clearIdToken, readIdToken } from '@/lib/labToken'

/** 'checking' while the request runs; 'sign-in' when the sign-in has expired; 'not-enrolled' when the account has no access. */
export type VideoAccess = 'checking' | 'ready' | 'not-enrolled' | 'sign-in' | 'error'

/** True when this build locks the videos (VITE_VIDEO_GATE=true). Otherwise the player loads files as before. */
export function videoGateOn(): boolean {
  return import.meta.env.VITE_VIDEO_GATE === 'true'
}

/** The answer to a pass request, and (when granted) how many seconds the pass lasts. */
export interface VideoPass {
  state: VideoAccess
  expiresInSec: number
}

/**
 * `signedInEmail` is the learner the site shows as signed in. The tab's token must belong to that learner: a token
 * left in session storage by someone else (a restored tab, another account signed in meanwhile) is dropped and the
 * learner is asked to sign in again, so a pass is never issued on another learner's enrolment.
 */
export async function requestVideoAccess(
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
  signedInEmail?: string | null,
): Promise<VideoPass> {
  const answer = (state: VideoAccess, expiresInSec = 0): VideoPass => ({ state, expiresInSec })
  if (!videoGateOn()) return answer('ready')
  const saved = readIdToken(nowMs)
  if (!saved) return answer('sign-in')
  if (signedInEmail !== undefined && saved.email !== (signedInEmail ?? '').trim().toLowerCase()) {
    clearIdToken()
    return answer('sign-in')
  }
  try {
    const res = await fetchFn(asset('/video-access') ?? '/video-access', {
      method: 'POST',
      headers: { Authorization: `Bearer ${saved.token}` },
      credentials: 'same-origin',
    })
    if (res.status === 401) return answer('sign-in')
    // Anything but the pass service's own JSON answer (for example the site's page) is a failure, never a pass.
    if (!(res.headers.get('content-type') ?? '').includes('application/json')) return answer('error')
    const body: unknown = await res.json()
    const { ok, code, expiresIn } = (typeof body === 'object' && body !== null ? body : {}) as {
      ok?: unknown
      code?: unknown
      expiresIn?: unknown
    }
    if (ok === true) return answer('ready', typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn : 0)
    return answer(code === 'not_enrolled' ? 'not-enrolled' : 'error')
  } catch {
    return answer('error')
  }
}

/**
 * Best effort: asks the server to expire this browser's pass cookies. Log out calls it, so the next person on a
 * shared computer cannot watch on the previous learner's pass. keepalive lets it finish while the page leaves.
 */
export function clearVideoPass(fetchFn: typeof fetch = fetch): void {
  if (!videoGateOn()) return
  try {
    void fetchFn(asset('/video-access/clear') ?? '/video-access/clear', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => undefined)
  } catch {
    // Nothing more to do: the pass also expires on its own.
  }
}
