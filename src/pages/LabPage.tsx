import { ArrowLeft, CheckCircle2, Clock, RotateCcw } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { toast } from 'sonner'
import { LabServiceIcons } from '@/components/art/LabServiceIcons'
import { CodeBlock } from '@/components/CodeBlock'
import { LabPanelBoundary } from '@/components/labs/LabPanelBoundary'
import { coverFor, LABS_COVER } from '@/components/media/covers'
import { Container, NotFound } from '@/components/misc'
import { PageBand } from '@/components/PageBand'
import { ConfirmDialog } from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Progress } from '@/components/ui/progress'
import { getLab, getEpisode } from '@/data'
import { useAppState } from '@/context/useAppState'
import { isStepDone, labStepCount } from '@/lib/progress'
import { usePrefersReducedMotion } from '@/lib/motion'
import { cn, plural } from '@/lib/utils'
import { episodeLabel } from '@/lib/watch'

// Loaded only for console labs, so the lab page and the entry bundle stay as small as before.
const BedrockLabLauncher = lazy(() => import('@/components/labs/BedrockLabLauncher'))

export default function LabPage() {
  const { labId } = useParams()
  const { data, user, logout, progress, setStepDone, resetLab } = useAppState()
  const reduced = usePrefersReducedMotion()
  const { pathname } = useLocation()
  const [justTicked, setJustTicked] = useState<string | null>(null)
  const lab = labId ? getLab(data, labId) : undefined
  if (!lab) return <NotFound />

  // A Cognito learner is still signed in to the site; only the lab token is missing (new tab, reopened browser,
  // expired). Start a fresh Cognito sign-in that returns here. A full logout would end on the home page.
  const signInAgain = () => {
    if (user?.provider !== 'cognito') {
      logout()
      return
    }
    void import('@/lib/oauth')
      .then(({ startSignIn }) => startSignIn('email', pathname))
      .catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : 'Sign-in could not be started. Please try again.'),
      )
  }

  const episode = lab.episodeId === undefined ? undefined : getEpisode(data, lab.episodeId)
  const cover = episode ? coverFor(episode) : LABS_COVER
  const total = lab.steps.length
  const doneCount = labStepCount(progress, lab.id)
  const parts = lab.parts ?? []
  // A lab without parts is one plain list of steps; a lab with parts is one highlighted group per part.
  const groups =
    parts.length > 0
      ? parts.map((part) => ({ part, steps: lab.steps.filter((s) => s.part === part.id) }))
      : [{ part: undefined, steps: lab.steps }]
  const partEpisodes = parts.flatMap((part) => {
    const owner = part.episodeId === undefined ? undefined : getEpisode(data, part.episodeId)
    return owner ? [owner] : []
  })

  const goToPart = (partId: string) => {
    const target = document.getElementById(`part-${partId}`)
    if (!target) return
    target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
    target.focus({ preventScroll: true })
  }

  const toggleStep = (stepId: string, checked: boolean) => {
    setStepDone(lab.id, stepId, checked)
    setJustTicked(checked ? stepId : null)
    const after = doneCount + (checked ? 1 : -1)
    if (checked && after === total) toast.success(`Lab complete: ${lab.title}`)
  }

  return (
    <>
      <PageBand
        title={lab.title}
        cover={cover}
        accent={cover.accent}
        figure={cover}
        eyebrow={episode ? `Lab, ${episodeLabel(episode.number)}: ${episode.title}` : 'Lab'}
        top={
          <Link to="/labs" className="link mb-4 inline-flex min-h-11 items-center gap-2">
            <ArrowLeft aria-hidden="true" strokeWidth={1.75} className="size-5" />
            All labs
          </Link>
        }
        lede={
          episode ? (
            <>
              Lab for{' '}
              <Link to={`/learn/${episode.id}`} className="link">
                {episode.title}
              </Link>
            </>
          ) : parts.length > 0 ? (
            <>
              One lab in {plural(parts.length, 'part')}. Each part follows an episode:{' '}
              {partEpisodes.map((owner, i) => (
                <span key={owner.id}>
                  {i > 0 ? ', ' : null}
                  <Link to={`/learn/${owner.id}`} className="link">
                    {episodeLabel(owner.number)}
                  </Link>
                </span>
              ))}
              .
            </>
          ) : undefined
        }
      >
        <LabServiceIcons services={lab.services} size="lg" withLabels className="mt-6" />
        <ul aria-label="Topics" className="mt-4 flex flex-wrap gap-2">
          {lab.tags.map((tag) => (
            <li key={tag}>
              <Badge tone="neutral">{tag}</Badge>
            </li>
          ))}
        </ul>
      </PageBand>

      <Container className="py-10 md:py-14">
        <div className="max-w-3xl">
          {lab.untested ? (
            <Callout tone="caution" title="Untested">
              <p>
                This lab has not been run end to end yet. If a step fails, check the error message before moving on.
              </p>
            </Callout>
          ) : null}

          <div className="mt-8 grid gap-4 first:mt-0 sm:grid-cols-2">
            <section
              aria-labelledby="objectives-heading"
              className="rounded-panel border border-border bg-card p-5 shadow-raised"
            >
              <h2 id="objectives-heading" className="text-[22px]">
                What you will do
              </h2>
              <ul className="mt-3 flex list-disc flex-col gap-2 pl-6 marker:text-progress">
                {lab.objectives.map((o) => (
                  <li key={o}>{o}</li>
                ))}
              </ul>
            </section>
            <section
              aria-labelledby="prereq-heading"
              className="rounded-panel border border-border bg-card p-5 shadow-raised"
            >
              <h2 id="prereq-heading" className="text-[22px]">
                Before you start
              </h2>
              <ul className="mt-3 flex list-disc flex-col gap-2 pl-6 marker:text-progress">
                {lab.prerequisites.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </section>
          </div>

          <Callout title="Cost" className="mt-6">
            <p>{lab.costNote}</p>
          </Callout>

          {parts.length > 0 ? (
            <section aria-labelledby="parts-heading" className="mt-10">
              <h2 id="parts-heading" className="text-[22px]">
                The {parts.length} parts of this lab
              </h2>
              <ol className="mt-4 grid gap-3 sm:grid-cols-2">
                {groups.map(({ part, steps }, i) => {
                  if (!part) return null
                  const done = steps.filter((s) => isStepDone(progress, lab.id, s.id)).length
                  const owner = part.episodeId === undefined ? undefined : getEpisode(data, part.episodeId)
                  return (
                    <li key={part.id}>
                      <a
                        href={`#part-${part.id}`}
                        onClick={(e) => {
                          e.preventDefault()
                          goToPart(part.id)
                        }}
                        className="card-lift flex h-full gap-4 rounded-panel border border-l-4 border-border border-l-progress bg-primary-soft p-4 hover:border-foreground hover:border-l-progress"
                      >
                        <span
                          aria-hidden="true"
                          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-progress font-mono text-sm font-bold text-white"
                        >
                          {i + 1}
                        </span>
                        <span className="flex flex-col gap-2">
                          <span className="font-display text-lg font-bold">
                            <span className="sr-only">Part {i + 1}: </span>
                            {part.title}
                          </span>
                          <span className="text-sm">{part.summary}</span>
                          <span className="flex flex-wrap gap-2">
                            {owner ? <Badge tone="outline">{episodeLabel(owner.number)}</Badge> : null}
                            <Badge tone="outline">
                              <Clock aria-hidden="true" strokeWidth={1.75} />
                              {part.minutes} min
                            </Badge>
                            <Badge tone={part.where === 'own-account' ? 'caution' : 'outline'}>
                              {part.where === 'own-account' ? 'Your own AWS account' : 'Training account, free'}
                            </Badge>
                            <Badge tone="neutral">
                              {done} of {steps.length} done
                            </Badge>
                          </span>
                        </span>
                      </a>
                    </li>
                  )
                })}
              </ol>
            </section>
          ) : null}

          {lab.consoleLab === 'bedrock' ? (
            <LabPanelBoundary>
              <Suspense fallback={<p className="mt-6 text-muted-foreground">Loading the console lab...</p>}>
                <BedrockLabLauncher key={user?.email ?? ''} email={user?.email ?? ''} onSignInAgain={signInAgain} />
              </Suspense>
            </LabPanelBoundary>
          ) : null}

          <section aria-labelledby="steps-heading" className="mt-10">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 id="steps-heading" className="text-[28px] leading-[1.05] md:text-[36px]">
                Steps
              </h2>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {doneCount} of {total} steps done
              </p>
            </div>
            <Progress value={doneCount} max={total} label="Lab steps done" className="mt-3" />
            {groups.map(({ part, steps }, groupIndex) => {
              const partDone = steps.filter((s) => isStepDone(progress, lab.id, s.id)).length
              const owner = part?.episodeId === undefined ? undefined : getEpisode(data, part.episodeId)
              return (
                <section
                  key={part?.id ?? 'steps'}
                  id={part ? `part-${part.id}` : undefined}
                  tabIndex={part ? -1 : undefined}
                  aria-labelledby={part ? `part-${part.id}-heading` : undefined}
                  className={cn('scroll-mt-24 outline-none', part ? 'mt-10' : 'mt-6')}
                >
                  {part ? (
                    <header className="rounded-panel border border-l-4 border-border border-l-progress bg-primary-soft p-5">
                      <p className="font-mono text-sm font-semibold text-muted-foreground">
                        Part {groupIndex + 1} of {parts.length}
                      </p>
                      <h3 id={`part-${part.id}-heading`} className="mt-1 text-[22px] md:text-[26px]">
                        {part.title}
                      </h3>
                      <p className="mt-2 flex flex-wrap items-center gap-2">
                        {owner ? (
                          <Link to={`/learn/${owner.id}`} className="link">
                            After {episodeLabel(owner.number)}: {owner.title}
                          </Link>
                        ) : null}
                        <Badge tone="outline">
                          <Clock aria-hidden="true" strokeWidth={1.75} />
                          {part.minutes} min
                        </Badge>
                        <Badge tone={part.where === 'own-account' ? 'caution' : 'outline'}>
                          {part.where === 'own-account' ? 'Your own AWS account, you pay' : 'Training account, free'}
                        </Badge>
                        <Badge tone="neutral">
                          {partDone} of {steps.length} steps done
                        </Badge>
                      </p>
                      <ul className="mt-3 flex list-disc flex-col gap-1.5 pl-6 marker:text-progress">
                        {part.objectives.map((o) => (
                          <li key={o}>{o}</li>
                        ))}
                      </ul>
                      {part.untested ? (
                        <Callout tone="caution" title="Untested" className="mt-4">
                          <p>
                            This part has not been run end to end yet. If a step fails, check the error message before
                            moving on.
                          </p>
                        </Callout>
                      ) : null}
                    </header>
                  ) : null}
                  <ol className="mt-6 flex flex-col gap-4">
                    {steps.map((step, index) => {
                      const checked = isStepDone(progress, lab.id, step.id)
                      const inputId = `step-${lab.id}-${step.id}`
                      return (
                        <li
                          key={step.id}
                          className={cn(
                            'rounded-panel border bg-card p-4 shadow-raised transition-colors duration-[120ms] sm:p-5',
                            checked ? 'border-progress' : 'border-border',
                          )}
                        >
                          {step.caution ? (
                            <Callout tone="caution" title="Before you continue" className="mb-4">
                              <p>{step.caution}</p>
                            </Callout>
                          ) : null}
                          <label htmlFor={inputId} className="flex min-h-11 cursor-pointer items-start gap-3">
                            <input
                              id={inputId}
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => toggleStep(step.id, e.target.checked)}
                              className="mt-0.5 size-6 shrink-0 cursor-pointer rounded-checkbox accent-primary"
                            />
                            <span>
                              <span className="flex items-center gap-2 font-semibold">
                                <span>
                                  <span className="font-mono text-muted-foreground">{index + 1}.</span> {step.title}
                                </span>
                                {checked ? (
                                  <CheckCircle2
                                    aria-hidden="true"
                                    strokeWidth={1.75}
                                    data-testid="step-badge"
                                    className={cn(
                                      'size-5 shrink-0 text-progress',
                                      !reduced && justTicked === step.id && 'step-badge--pop',
                                    )}
                                  />
                                ) : null}
                              </span>
                              <span className={cn('mt-1 block', checked ? 'text-muted-foreground' : '')}>
                                {step.detail}
                              </span>
                            </span>
                          </label>
                          {step.code ? (
                            <div className="mt-4 sm:pl-9">
                              <CodeBlock label={step.code.label} lang={step.code.lang} code={step.code.code} />
                            </div>
                          ) : null}
                        </li>
                      )
                    })}
                  </ol>
                  {part ? (
                    <p className="mt-4 max-w-[62ch] border-l-4 border-progress pl-4">
                      <span className="font-semibold">When this part is done: </span>
                      {part.expected}
                    </p>
                  ) : null}
                </section>
              )
            })}
          </section>

          <section aria-labelledby="expected-heading" className="mt-10">
            <h2 id="expected-heading" className="text-[22px]">
              Expected outcome
            </h2>
            <p className="mt-3 max-w-[62ch]">{lab.expected}</p>
          </section>

          <div className="mt-10 flex flex-wrap gap-3 border-t border-border pt-6">
            {episode ? (
              <Button variant="secondary" asChild>
                <Link to={`/learn/${episode.id}`}>Back to the lesson</Link>
              </Button>
            ) : null}
            <ConfirmDialog
              trigger={
                <Button variant="ghost" disabled={doneCount === 0}>
                  <RotateCcw aria-hidden="true" strokeWidth={1.75} />
                  Reset lab
                </Button>
              }
              title="Reset this lab?"
              description="All ticked steps in this lab will be cleared. Your other progress stays."
              confirmLabel="Reset lab"
              onConfirm={() => {
                resetLab(lab.id)
                toast.success('Lab reset')
              }}
            />
          </div>
        </div>
      </Container>
    </>
  )
}
