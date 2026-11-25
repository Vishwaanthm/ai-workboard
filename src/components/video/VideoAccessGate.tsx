import { Lock } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useAppState } from '@/context/useAppState'
import { requestVideoAccess, videoGateOn, type VideoAccess } from '@/lib/videoAccess'

const MESSAGES: Record<Exclude<VideoAccess, 'ready'>, { title: string; text: string }> = {
  checking: { title: 'Getting your video ready', text: 'One moment.' },
  'not-enrolled': {
    title: 'Your account is not enrolled yet',
    text: 'Lesson videos are for enrolled learners. If you were just added, log out, log in again and open this lesson once more. Otherwise ask your course admin.',
  },
  'sign-in': {
    title: 'Please log in again to watch',
    text: 'Your sign-in has expired. Log out, then log in again to open the lesson video.',
  },
  error: { title: 'The video could not be prepared', text: 'Check your connection and try again.' },
}

/** Ask for a fresh pass once this share of the current pass has gone, and retry a failed renewal after this long. */
const RENEW_AT = 0.6
const RETRY_MS = 60_000

/**
 * Shows its children (the video player) only once the site has given this browser a pass for /videos, and keeps
 * the pass fresh while the lesson stays open. When the build does not lock the videos (no VITE_VIDEO_GATE) it
 * renders the children straight away.
 */
export function VideoAccessGate({ children }: { children: ReactNode }) {
  const { logout } = useAppState()
  const [state, setState] = useState<VideoAccess>(() => (videoGateOn() ? 'checking' : 'ready'))
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!videoGateOn()) return
    let cancelled = false
    let timer: number | undefined
    let passEndsAt = 0
    const ask = async () => {
      const pass = await requestVideoAccess()
      if (cancelled) return
      if (pass.state === 'ready') {
        setState('ready')
        if (pass.expiresInSec > 0) {
          passEndsAt = Date.now() + pass.expiresInSec * 1000
          timer = window.setTimeout(() => void ask(), pass.expiresInSec * 1000 * RENEW_AT)
        }
        return
      }
      // A renewal that fails must not cut off a video that still has pass time left: wait for the pass to run out
      // (and try again in the meantime when it was only a hiccup).
      const left = passEndsAt - Date.now()
      if (left <= 0) {
        setState(pass.state)
      } else if (pass.state === 'error') {
        timer = window.setTimeout(() => void ask(), Math.min(RETRY_MS, left))
      } else {
        timer = window.setTimeout(() => setState(pass.state), left)
      }
    }
    void ask()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [attempt])

  if (state === 'ready') return <>{children}</>
  const message = MESSAGES[state]
  return (
    <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-panel border border-ink-line bg-ink p-6 text-center text-on-ink shadow-lift">
      <span className="flex size-14 items-center justify-center rounded-full border border-volt/60">
        <Lock aria-hidden="true" strokeWidth={1.75} className="size-7 text-volt" />
      </span>
      <p className="font-display text-xl font-bold md:text-2xl" role={state === 'checking' ? 'status' : 'alert'}>
        {message.title}
      </p>
      <p className="max-w-md text-sm text-on-ink-muted">{message.text}</p>
      {state === 'sign-in' ? (
        <Button variant="volt" onClick={logout}>
          Log out
        </Button>
      ) : null}
      {state === 'error' ? (
        <Button
          variant="volt"
          onClick={() => {
            setState('checking')
            setAttempt((n) => n + 1)
          }}
        >
          Try again
        </Button>
      ) : null}
    </div>
  )
}
