import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Container } from '@/components/misc'
import { Reveal } from '@/components/motion/Reveal'
import { balance } from '@/data/balance'

const BalanceGame = lazy(() => import('./BalanceGame'))

/**
 * The "Keep the agent balanced" section of the home page. The game's code loads when the section nears the
 * screen, so it adds nothing to the first paint. Where IntersectionObserver is missing it loads at once.
 */
export function BalanceSection({ startHref }: { startHref: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    const el = host.current
    if (near || !el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: '400px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [near])

  return (
    <section aria-labelledby="balance-heading" className="border-t border-border py-16 md:py-24">
      <Container>
        <Reveal className="max-w-[56ch]">
          <p className="font-mono text-sm font-semibold text-link">A quick game</p>
          <h2 id="balance-heading" className="mt-3 text-[34px] leading-[1.02] md:text-[52px]">
            {balance.title}
          </h2>
          <p className="mt-4 text-lg text-muted-foreground">
            Make a few choices from the course and keep one agent steady on the beam. No timer, no sign-in.
          </p>
        </Reveal>
        <div ref={host} className="mt-10 min-h-[26rem]">
          {near ? (
            <Suspense fallback={<p className="text-muted-foreground">Loading the game...</p>}>
              <BalanceGame startHref={startHref} />
            </Suspense>
          ) : null}
        </div>
      </Container>
    </section>
  )
}
