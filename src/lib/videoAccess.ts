/**
 * Asks the site for a signed pass to watch the lesson videos (see infra/video-access.yaml). The pass is three
 * cookies for the path /videos that the server sets; the video, caption and poster URLs do not change.
 * Only a signed-in learner who is enrolled gets one. The ID token is read from the tab's session storage and is
 * sent only as the Authorization header of this one call.
 */
import { asset } from '@/lib/asset'
import { readIdToken } from '@/lib/labToken'

/** 'checking' while the request runs; 'sign-in' when the sign-in has expired; 'not-enrolled' when the account has no access. */
export type VideoAccess = 'checking' | 'ready' | 'not-enrolled' | 'sign-in' | 'error'

/** True when this build locks the videos (VITE_VIDEO_GATE=true). Otherwise the player loads files as before. */
export function videoGateOn(): boolean {
  return import.meta.env.VITE_VIDEO_GATE === 'true'
}

export async function requestVideoAccess(fetchFn: typeof fetch = fetch, nowMs: number = Date.now()): Promise<VideoAccess> {
  if (!videoGateOn()) return 'ready'
  const saved = readIdToken(nowMs)
  if (!saved) return 'sign-in'
  try {
    const res = await fetchFn(asset('/video-access') ?? '/video-access', {
      method: 'POST',
      headers: { Authorization: `Bearer ${saved.token}` },
      credentials: 'same-origin',
    })
    if (res.status === 401) return 'sign-in'
    const type = res.headers.get('content-type') ?? ''
    // Until the server side is switched on this path answers with the site's own page, and nothing is locked yet.
    if (!type.includes('application/json')) return res.ok ? 'ready' : 'error'
    const body: unknown = await res.json()
    const { ok, code } = (typeof body === 'object' && body !== null ? body : {}) as { ok?: unknown; code?: unknown }
    if (ok === true) return 'ready'
    return code === 'not_enrolled' ? 'not-enrolled' : 'error'
  } catch {
    return 'error'
  }
}
