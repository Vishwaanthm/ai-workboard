import { useEffect, useRef, useState, type ReactNode } from 'react'
import { coverFor, COURSE_COVER } from '@/components/media/covers'
import { useAppState } from '@/context/useAppState'
import { cn, plural } from '@/lib/utils'
import { durationLabel, episodeLabel, hasVideo, totalDurationLabel } from '@/lib/watch'

/**
 * Split layout for Log in and Create account: on large screens an ink panel with the course image,
 * title and episode list sits beside the form; on small screens the form stands alone under the ink header.
 *
 * The panel reacts to the visitor: a soft glow follows the pointer (skipped when the visitor asks for
 * reduced motion), and pointing at or choosing an episode opens a preview of it. Nothing plays by itself.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  const { data } = useAppState()
  const [picked, setPicked] = useState(0)
  const panel = useRef<HTMLElement>(null)
  const episode = data.episodes[picked] ?? data.episodes[0]

  useEffect(() => {
    const el = panel.current
    if (!el || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    const move = (event: PointerEvent) => {
      const box = el.getBoundingClientRect()
      el.style.setProperty('--mx', `${event.clientX - box.left}px`)
      el.style.setProperty('--my', `${event.clientY - box.top}px`)
      el.style.setProperty('--glow', '1')
    }
    const leave = () => el.style.setProperty('--glow', '0')
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
    }
  }, [])

  return (
    <div className="grid lg:min-h-[calc(100dvh-4rem)] lg:grid-cols-[1.05fr_1fr]">
      <aside
        ref={panel}
        aria-label="About the course"
        className="ink-scope on-ink relative isolate hidden overflow-hidden bg-ink lg:flex lg:flex-col lg:justify-end"
      >
        <img src={COURSE_COVER.src} srcSet={COURSE_COVER.srcSet} sizes="55vw" alt="" decoding="async" className="absolute inset-0 -z-20 size-full object-cover" />
        <div aria-hidden="true" className="band-scrim absolute inset-0 -z-10" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 -z-[5] opacity-[var(--glow,0)] transition-opacity duration-500 motion-reduce:hidden"
          style={{ background: 'radial-gradient(460px circle at var(--mx, 50%) var(--my, 50%), rgb(197 240 74 / 0.16), transparent 65%)' }}
        />
        <div className="max-w-xl p-12 xl:p-16">
          <p className="font-mono text-sm font-semibold text-volt">{data.course.level} course</p>
          <p className="mt-4 font-display text-[44px] leading-[1.02] font-extrabold tracking-[-0.03em]">
            {data.course.title}
          </p>
          <p className="mt-4 text-lg text-on-ink-muted">{data.course.summary}</p>
          <ul aria-label="Episodes" className="-mx-3 mt-6 flex flex-col gap-0.5">
            {data.episodes.map((item, i) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={i === picked}
                  onClick={() => setPicked(i)}
                  onFocus={() => setPicked(i)}
                  onPointerEnter={(event) => {
                    if (event.pointerType === 'mouse') setPicked(i)
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 rounded-control px-3 py-2 text-left text-on-ink transition-colors hover:bg-on-ink/10 focus-visible:bg-on-ink/10',
                    i === picked && 'bg-on-ink/10',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'h-1 shrink-0 rounded-full transition-[width] duration-200 motion-reduce:transition-none',
                      i === picked ? 'w-12' : 'w-8',
                      coverFor(item).accent,
                    )}
                  />
                  <span className="font-mono text-sm text-on-ink-muted">{episodeLabel(item.number)}</span>
                  <span className="font-medium">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {episode ? (
            <div
              aria-live="polite"
              aria-label="Episode preview"
              role="region"
              className="mt-4 min-h-60 rounded-control border border-on-ink-muted/30 bg-on-ink/5 p-5"
            >
              <p className="font-mono text-xs font-semibold text-volt">
                {episodeLabel(episode.number)} · {durationLabel(episode.durationSec, episode.durationApprox)} ·{' '}
                {hasVideo(episode) ? 'Video ready' : 'Video coming soon'}
              </p>
              <p className="mt-2 font-display text-xl leading-tight font-bold">{episode.title}</p>
              <p className="mt-1 text-sm text-on-ink-muted">{episode.summary}</p>
              <ul className="mt-3 flex flex-col gap-1 text-sm">
                {episode.outcomes.slice(0, 3).map((outcome) => (
                  <li key={outcome} className="flex gap-2">
                    <span aria-hidden="true" className="text-volt">
                      ✓
                    </span>
                    <span>{outcome}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="mt-6 text-sm text-on-ink-muted">{plural(data.episodes.length, 'video episode')}, {totalDurationLabel(data.episodes)} in total, with labs, quizzes and a certificate.</p>
        </div>
      </aside>
      <div className="flex items-center px-4 py-12 sm:px-6 md:py-16 lg:px-12">
        <div className="mx-auto w-full max-w-md">{children}</div>
      </div>
    </div>
  )
}
