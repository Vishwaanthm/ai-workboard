import { ArrowRight, Check, RotateCcw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button, buttonVariants } from '@/components/ui/button'
import { balance } from '@/data/balance'
import { cn, plural } from '@/lib/utils'

/** Wrong choices it takes to knock the agent off the beam. */
const MAX_MISSES = 2

type Phase = 'intro' | 'asking' | 'feedback' | 'won' | 'lost'

function statusText(misses: number): string {
  if (misses <= 0) return 'Balance: steady'
  if (misses < MAX_MISSES) {
    return `Balance: leaning. ${plural(MAX_MISSES - misses, 'more wrong choice')} and the agent falls`
  }
  return 'The agent fell off the beam'
}

/**
 * The beam, the pivot and the agent. It is drawn, not animated on its own: the beam turns and the agent
 * moves only after a choice (a short transition, switched off for visitors who ask for reduced motion).
 * The text under the picture says the same thing, so nothing depends on seeing the animation.
 */
function Scene({ misses }: { misses: number }) {
  const fell = misses >= MAX_MISSES
  const leaning = misses > 0 && !fell
  const beamDegrees = fell ? 22 : leaning ? 12 : 0
  // When it falls the agent rolls off the low end and lands on the ground (the beam is turned 22 degrees).
  const agentShift = fell ? 'translate(114px, 10px) rotate(340deg)' : leaning ? 'translate(70px, 0px)' : 'translate(0px, 0px)'
  return (
    <svg aria-hidden="true" viewBox="0 0 320 170" className="mx-auto w-full max-w-sm">
      <line x1="20" y1="150" x2="300" y2="150" className="stroke-border" strokeWidth="2" strokeLinecap="round" />
      <path d="M160 102 L138 150 L182 150 Z" className="fill-ink" />
      <g
        className="transition-transform duration-500 ease-out motion-reduce:transition-none"
        style={{ transform: `rotate(${beamDegrees}deg)`, transformOrigin: '160px 100px' }}
      >
        <rect x="40" y="96" width="240" height="8" rx="4" className="fill-ink" />
        <g
          className="origin-center transition-transform duration-500 ease-in [transform-box:fill-box] motion-reduce:transition-none"
          style={{ transform: agentShift }}
        >
          <line x1="160" y1="60" x2="160" y2="51" className="stroke-ink" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="160" cy="48" r="3.5" className="fill-ink" />
          <circle cx="160" cy="78" r="18" className="fill-volt stroke-ink" strokeWidth="2.5" />
          {fell ? (
            <g className="stroke-ink" strokeWidth="2" strokeLinecap="round">
              <path d="M151 71 L157 77 M157 71 L151 77 M163 71 L169 77 M169 71 L163 77" />
              <path d="M153 86 L167 86" />
            </g>
          ) : (
            <g>
              <circle cx="153" cy="74" r="2.6" className="fill-ink" />
              <circle cx="167" cy="74" r="2.6" className="fill-ink" />
              <path
                d={leaning ? 'M152 87 Q160 82 168 87' : 'M152 83 Q160 91 168 83'}
                className="stroke-ink"
                fill="none"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </g>
          )}
        </g>
      </g>
    </svg>
  )
}

/**
 * "Keep the agent balanced": a turn-based game. Each round asks one question. A right choice keeps the agent
 * steady; the first wrong choice tilts the beam and the second knocks the agent off (MAX_MISSES). There is no
 * timer and nothing moves by itself, so it works with a mouse, a finger or a keyboard. The rounds are
 * prototype text in src/data/balance.ts.
 */
export default function BalanceGame({ startHref }: { startHref: string }) {
  const rounds = balance.rounds
  const total = rounds.length
  const [phase, setPhase] = useState<Phase>('intro')
  const [index, setIndex] = useState(0)
  const [misses, setMisses] = useState(0)
  const [right, setRight] = useState(0)
  const [picked, setPicked] = useState<number | null>(null)
  const round = rounds[index]

  // After a click, move keyboard focus to the new content. Never on load, so the page does not jump.
  const focusTarget = useRef<HTMLElement | null>(null)
  const moveFocus = useRef(false)
  const setFocus = (el: HTMLElement | null) => {
    focusTarget.current = el
  }
  useEffect(() => {
    if (!moveFocus.current) return
    moveFocus.current = false
    focusTarget.current?.focus()
  }, [phase, index])

  if (!round) return null

  const fell = misses >= MAX_MISSES
  const lastRound = index + 1 >= total

  const reset = () => {
    setPhase('intro')
    setIndex(0)
    setMisses(0)
    setRight(0)
    setPicked(null)
  }
  const start = () => {
    moveFocus.current = true
    reset()
    setPhase('asking')
  }
  const choose = (i: number) => {
    if (phase !== 'asking') return
    moveFocus.current = true
    setPicked(i)
    if (i === round.answerIndex) setRight((n) => n + 1)
    else setMisses((n) => n + 1)
    setPhase('feedback')
  }
  const next = () => {
    moveFocus.current = true
    if (fell) setPhase('lost')
    else if (lastRound) setPhase('won')
    else {
      setIndex(index + 1)
      setPicked(null)
      setPhase('asking')
    }
  }

  return (
    <div className="grid items-center gap-8 md:grid-cols-[1fr_1.1fr]">
      <div>
        <Scene misses={misses} />
        <p role="status" className="mt-4 text-center font-medium">
          {statusText(misses)}
        </p>
        <p className="mt-1 text-center text-sm text-muted-foreground">
          Wrong choices: {misses} of {MAX_MISSES}
        </p>
      </div>

      <div className="rounded-panel border border-border bg-card p-6 md:p-8">
        {phase === 'intro' ? (
          <>
            <h3 className="font-display text-2xl font-bold">Can you keep the agent steady?</h3>
            <p className="mt-3 text-muted-foreground">
              Make {plural(total, 'quick choice')}. Pick the right answer to keep the agent balanced. After {MAX_MISSES} wrong
              choices it falls off the beam.
            </p>
            <button
              type="button"
              ref={setFocus}
              onClick={start}
              className={cn(buttonVariants({ size: 'lg' }), 'mt-6')}
            >
              Start
              <ArrowRight aria-hidden="true" strokeWidth={1.75} />
            </button>
          </>
        ) : phase === 'won' || phase === 'lost' ? (
          <>
            <h3 ref={setFocus} tabIndex={-1} className="font-display text-2xl font-bold outline-none">
              {phase === 'won' ? 'Agent saved' : 'The agent fell'}
            </h3>
            <p className="mt-3 text-muted-foreground">
              {phase === 'lost'
                ? `You got ${right} of ${total} right before it fell.`
                : right === total
                  ? 'You got every round right.'
                  : `You got ${right} of ${total} right and still kept it balanced.`}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button size="lg" asChild>
                <Link to={startHref}>
                  Start the course
                  <ArrowRight aria-hidden="true" strokeWidth={1.75} />
                </Link>
              </Button>
              <button type="button" onClick={start} className={buttonVariants({ variant: 'secondary', size: 'lg' })}>
                <RotateCcw aria-hidden="true" strokeWidth={1.75} />
                {phase === 'won' ? 'Play again' : 'Try again'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="font-mono text-sm font-semibold text-muted-foreground">
              Round {index + 1} of {total}
            </p>
            <ol aria-hidden="true" className="mt-2 flex gap-1.5">
              {rounds.map((r, i) => (
                <li key={r.id} className={cn('h-1.5 w-8 rounded-full', i <= index ? 'bg-primary' : 'bg-border')} />
              ))}
            </ol>
            <p
              ref={phase === 'asking' ? setFocus : undefined}
              tabIndex={-1}
              className="mt-4 text-xl leading-snug font-semibold outline-none"
            >
              {round.situation}
            </p>
            <ul className="mt-5 flex flex-col gap-3">
              {round.options.map((option, i) => {
                const isAnswer = i === round.answerIndex
                const isPicked = picked === i
                const showing = phase === 'feedback'
                return (
                  <li key={option}>
                    <button
                      type="button"
                      disabled={showing}
                      onClick={() => choose(i)}
                      className={cn(
                        'flex min-h-12 w-full items-center justify-between gap-3 rounded-control border px-4 py-3 text-left font-medium transition-colors',
                        !showing && 'cursor-pointer border-input bg-card hover:bg-primary-soft',
                        showing && isAnswer && 'border-progress bg-primary-soft',
                        showing && isPicked && !isAnswer && 'border-destructive',
                        showing && !isAnswer && !isPicked && 'border-border opacity-60',
                      )}
                    >
                      <span>{option}</span>
                      {showing && isAnswer ? (
                        <span className="flex shrink-0 items-center gap-1 text-sm font-semibold">
                          <Check aria-hidden="true" strokeWidth={2} className="size-4" />
                          Right answer
                        </span>
                      ) : null}
                      {showing && isPicked && !isAnswer ? (
                        <span className="flex shrink-0 items-center gap-1 text-sm font-semibold">
                          <X aria-hidden="true" strokeWidth={2} className="size-4" />
                          Your choice
                        </span>
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
            {phase === 'feedback' ? (
              <div className="mt-5">
                <p className="font-semibold">
                  {picked === round.answerIndex
                    ? 'Right. The agent stays steady.'
                    : fell
                      ? 'Not quite. That was the last wrong choice the beam could take.'
                      : 'Not quite. The beam tilts.'}
                </p>
                <p className="mt-1 text-muted-foreground">{round.why}</p>
                <button
                  type="button"
                  ref={setFocus}
                  onClick={next}
                  className={cn(buttonVariants({ size: 'lg' }), 'mt-5')}
                >
                  {fell || lastRound ? 'See the result' : 'Next round'}
                  <ArrowRight aria-hidden="true" strokeWidth={1.75} />
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
