import { ExternalLink } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import {
  AWS_SIGN_OUT_URL,
  clearStoredSession,
  endLabSession,
  fetchLabStatus,
  functionNamePrefix,
  readLabApiUrl,
  readStoredSession,
  startLabSession,
  storeSession,
  type LabError,
  type ModelSet,
} from '@/lib/labSession'
import { GUIDED_PARTS, armGuide, extensionVersion } from '@/lib/guide'
import { clearIdToken, readIdToken } from '@/lib/labToken'
import { describeError, formatClock } from './labMessages'

/**
 * "Start lab" panel for labs that run in the real AWS Console. It asks the lab API for a one-time console link
 * (see labSession.ts), opens it on the learner's click, and shows how long the session has left.
 *
 * Kept in component state only: the console link (never stored, cleared after its 15 minutes and on unmount).
 * Kept in localStorage: the session id and its end time, so a reload can show the countdown again.
 */

interface ActiveSession {
  sessionId: string
  /** Milliseconds since the epoch, on this browser's clock. */
  endsAt: number
  /** The learner's code, for the Lambda function name prefix. Missing when an older API did not send it. */
  learnerCode?: string
}

/**
 * The Lambda lab only lets a learner create and use functions named bedrock-demo-<their code>-<anything>, so the
 * panel shows that prefix with a button to copy it.
 */
function CopyRow({ label, value, buttonLabel }: { label: string; value: string; buttonLabel: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => setCopied(true))
      .catch(() => setCopied(false))
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <code className="break-all rounded-control bg-muted px-2 py-1 text-[13px]" aria-label={label}>
        {value}
      </code>
      <Button variant="secondary" onClick={copy} aria-label={copied ? `${buttonLabel}: copied` : buttonLabel}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  )
}

function FunctionNameHint({ learnerCode }: { learnerCode: string }) {
  return (
    <div className="mt-4 max-w-[62ch] rounded-panel border border-border bg-card p-4 text-sm" data-testid="function-name-hint">
      <p className="font-semibold">Your lab code</p>
      <p className="mt-1 text-muted-foreground">
        The lab account is shared, so everything you create is tied to your own code and nobody else can open it. Lambda
        lab: start every function name with the prefix below, then add what you like, for example <code>hello</code>.
        Guardrail lab: add a second tag, <code>learner</code>, with the code as its value.
      </p>
      <CopyRow label="Your function name prefix" value={functionNamePrefix(learnerCode)} buttonLabel="Copy function name prefix" />
      <CopyRow label="Your learner code" value={learnerCode} buttonLabel="Copy learner code" />
    </div>
  )
}

interface ConsoleLink {
  url: string
  /** Milliseconds since the epoch when the link stops working. */
  until: number
  /** window.open gave a window back. False means the browser blocked the pop-up, so the button is shown. */
  opened: boolean
}

interface SessionState {
  active: ActiveSession | null
  /** A saved session was found, or a running one ran out, and no new one has started. */
  expired: boolean
}

function restoreSession(email: string, enabled: boolean): SessionState {
  const stored = enabled ? readStoredSession(email) : null
  if (!stored) return { active: null, expired: false }
  // Prefer the end time worked out on this clock when the session started: the same basis as the fresh countdown.
  const endsAt = stored.endsAt ?? Date.parse(stored.expiresAt)
  return endsAt > Date.now()
    ? { active: { sessionId: stored.sessionId, endsAt, ...(stored.learnerCode ? { learnerCode: stored.learnerCode } : {}) }, expired: false }
    : { active: null, expired: true }
}

const tokenIsUsable = (email: string): boolean => readIdToken()?.email === email

interface LauncherProps {
  /** The signed-in learner's email (lower case). The lab page keys the panel by it. */
  email: string
  /** Starts a fresh Cognito sign-in that returns to this lab. The learner is not signed out first. */
  onSignInAgain: () => void
}

/**
 * The panel. The lab page passes the learner in instead of this file reading the app state itself: a second
 * lazy chunk importing the state hook makes the bundler pull a large shared chunk into the entry bundle.
 */
export default function BedrockLabLauncher({ email, onSignInAgain }: LauncherProps) {
  const apiBase = readLabApiUrl()
  const headingId = useId()
  const statusId = useId()
  const [session, setSession] = useState<SessionState>(() => restoreSession(email, apiBase !== null))
  const [consoleLink, setConsoleLink] = useState<ConsoleLink | null>(null)
  const [signedIn, setSignedIn] = useState(() => tokenIsUsable(email))
  // The optional guide extension (prototype): its page marker is there from the start when it is installed.
  const [guideInstalled] = useState(() => extensionVersion() !== null)
  // Which lab part the guide walks through (the guide id the extension uses).
  const [guideId, setGuideId] = useState<string>(GUIDED_PARTS[0].guide)
  const [pending, setPending] = useState(false)
  // The learner ended their own lab: shows the closing note and the console sign-out link until a new lab starts.
  const [ended, setEnded] = useState(false)
  const [error, setError] = useState<LabError | null>(null)
  const [modelSet, setModelSet] = useState<ModelSet | null>(null)
  const [announce, setAnnounce] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)
  const resultRef = useRef<HTMLDivElement>(null)
  const focusResult = useRef(false)
  // Set at once on click, before React re-renders, so a fast double click cannot send two requests.
  const inFlight = useRef(false)
  // Counts Start/End clicks. A status reply that was asked for before the latest click is out of date (for example
  // "your lab is running" arriving after End lab finished) and must not bring the countdown back.
  const lifecycle = useRef(0)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // One tick per second while there is a countdown to show.
  const ticking = session.active !== null || consoleLink !== null
  useEffect(() => {
    if (!ticking) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])

  const active = session.active && now < session.active.endsAt ? session.active : null
  const linkLive = consoleLink !== null && now < consoleLink.until ? consoleLink : null

  // Time ran out: forget the saved session and the link.
  useEffect(() => {
    if (session.active && now >= session.active.endsAt) {
      clearStoredSession(email)
      setSession({ active: null, expired: true })
      // The console link is useless once the session is over (its credentials stop working), so drop it too.
      setConsoleLink(null)
      setAnnounce('Your lab session has ended.')
    }
  }, [now, session.active, email])
  useEffect(() => {
    if (session.expired) clearStoredSession(email)
  }, [session.expired, email])
  // A lab started in another browser, or after this one's storage was cleared, is not remembered here. Ask the server
  // once when the panel opens, so the countdown and End lab show up too. Failures stay quiet: Start lab still works.
  const askedServer = useRef(false)
  useEffect(() => {
    if (askedServer.current || !apiBase || !signedIn || session.active || session.expired) return
    const saved = readIdToken()
    if (!saved || saved.email !== email) return
    askedServer.current = true
    const ticket = lifecycle.current
    void fetchLabStatus(saved.token, apiBase).then((result) => {
      if (!mounted.current || !result.ok || !result.active || inFlight.current || ticket !== lifecycle.current) return
      const endsAt = Date.now() + result.active.remainingSeconds * 1000
      storeSession(email, result.active, endsAt)
      setSession({
        active: {
          sessionId: result.active.sessionId,
          endsAt,
          ...(result.active.learnerCode ? { learnerCode: result.active.learnerCode } : {}),
        },
        expired: false,
      })
      setEnded(false)
      setNow(Date.now())
    })
  }, [apiBase, signedIn, session.active, session.expired, email])

  // The link is a secret: drop it when its 15 minutes are over, and with the panel (state goes on unmount).
  useEffect(() => {
    if (consoleLink && now >= consoleLink.until) setConsoleLink(null)
  }, [now, consoleLink])

  // After a start finishes, move focus to the result so keyboard and screen reader users land on it.
  useEffect(() => {
    if (!pending && focusResult.current) {
      focusResult.current = false
      resultRef.current?.focus()
    }
  }, [pending, error, session])

  const start = useCallback(async (guided: boolean) => {
    if (inFlight.current || !apiBase) return
    const saved = readIdToken()
    if (!saved || saved.email !== email) {
      setSignedIn(false)
      setError(null)
      return
    }
    inFlight.current = true
    lifecycle.current += 1
    setPending(true)
    setError(null)
    setAnnounce('Starting your lab. This takes a few seconds.')
    focusResult.current = true
    const result = await startLabSession(saved.token, apiBase)
    inFlight.current = false
    if (!mounted.current) return
    setPending(false)
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        clearIdToken()
        setSignedIn(false)
      }
      setError(result.error)
      // The error shows in its own role="alert" block, so it is not repeated in the status region.
      setAnnounce('')
      return
    }
    const { session: got } = result
    const received = Date.now()
    const sessionEnd = received + got.remainingSeconds * 1000
    setNow(received)
    setSession({
      active: { sessionId: got.sessionId, endsAt: sessionEnd, ...(got.learnerCode ? { learnerCode: got.learnerCode } : {}) },
      expired: false,
    })
    storeSession(email, got, sessionEnd)
    setEnded(false)
    setModelSet(got.modelSet)
    // The link opens only because the learner pressed the button. The "noopener" feature is left out on purpose:
    // with it browsers return null even when the tab opened, so a blocked pop-up could not be told from success.
    // The opener is cut right after, which is what "noopener" does. A null answer here means it was blocked.
    // Switch the guide on or off just before the console tab opens, so the tab already knows when it loads.
    if (guideInstalled) armGuide(guided, window, guideId)
    const tab = window.open(got.url, '_blank')
    if (tab) tab.opener = null
    const opened = tab !== null
    // A link issued near the end of a session (the API allows it from 5 minutes left) must not outlive the session.
    setConsoleLink({ url: got.url, until: Math.min(received + got.linkValidSeconds * 1000, sessionEnd), opened })
    setAnnounce(
      opened
        ? 'Your lab is ready. The console opens in a new tab.'
        : 'Your lab is ready. Your browser blocked the new tab, so use the Open the AWS Console button.',
    )
  }, [apiBase, email, guideInstalled, guideId])

  // Ends the learner's own lab on the server (the lab slot is freed at once), forgets it here, and switches the guide
  // off. The temporary access already issued runs out by itself; the sign-out link takes it out of this browser.
  const endLab = useCallback(async () => {
    if (inFlight.current || !apiBase) return
    const saved = readIdToken()
    if (!saved || saved.email !== email) {
      setSignedIn(false)
      setError(null)
      return
    }
    inFlight.current = true
    lifecycle.current += 1
    setPending(true)
    setError(null)
    setAnnounce('Ending your lab.')
    focusResult.current = true
    const result = await endLabSession(saved.token, apiBase)
    inFlight.current = false
    if (!mounted.current) return
    setPending(false)
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        clearIdToken()
        setSignedIn(false)
      }
      setError(result.error)
      setAnnounce('')
      return
    }
    clearStoredSession(email)
    setSession({ active: null, expired: false })
    setConsoleLink(null)
    if (guideInstalled) armGuide(false)
    setEnded(true)
    setAnnounce('Your lab has ended.')
  }, [apiBase, email, guideInstalled])

  const body = (() => {
    if (!apiBase) {
      return (
        <Callout title="Console labs are not switched on yet" className="mt-4">
          <p>This site is not connected to the lab service yet. Nothing here starts until it is.</p>
        </Callout>
      )
    }
    const remaining = active ? Math.max(0, Math.ceil((active.endsAt - now) / 1000)) : 0
    const linkSeconds = linkLive ? Math.max(0, Math.ceil((linkLive.until - now) / 1000)) : 0
    const needsSignIn = !signedIn
    const title = pending && !active
      ? 'Starting your lab'
      : active
        ? 'Your lab is running'
        : ended
          ? 'Your lab has ended'
          : session.expired
            ? 'Your lab session has ended'
            : needsSignIn
            ? 'Sign in to start a lab'
            : 'Ready to start'
    const shown = error ? describeError(error) : null
    return (
      <div
        ref={resultRef}
        tabIndex={-1}
        role="group"
        aria-labelledby={statusId}
        aria-busy={pending}
        className="mt-5 rounded-control outline-offset-4 focus-visible:outline-2 focus-visible:outline-primary"
      >
        <h3 id={statusId} className="font-semibold">
          {title}
        </h3>

        {active ? (
          <p className="mt-2">
            Time left: <span className="font-mono text-lg font-semibold">{formatClock(remaining)}</span>
            <span className="text-muted-foreground">
              {' '}
              (ends at {new Date(active.endsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})
            </span>
          </p>
        ) : null}
        {pending && !active ? <p className="mt-2">This takes a few seconds. Please keep this page open.</p> : null}
        {ended && !active && !pending ? (
          <div className="mt-2">
            <p>
              Your lab is closed, and you can start a new one whenever you are ready. The AWS Console may still be open
              in its own tab. Use the button below to sign out of it in this browser. The temporary access also stops by
              itself within the hour.
            </p>
            <Button asChild variant="secondary" className="mt-3">
              <a href={AWS_SIGN_OUT_URL} target="_blank" rel="noopener noreferrer">
                Sign out of the AWS Console
                <ExternalLink aria-hidden="true" strokeWidth={1.75} />
              </a>
            </Button>
          </div>
        ) : null}
        {session.expired && !active && !pending ? (
          <div className="mt-2">
            <p>
              Your last lab session is over. Start a new one when you are ready. An old console tab from that session may
              still be open. Its sign-in has run out, and it can sign you out of the new console tab too (the console then
              says "Session is invalid"). Close that old console tab, or use the button below to sign out of the AWS
              Console in this browser, and then start the new lab.
            </p>
            <Button asChild variant="secondary" className="mt-3">
              <a href={AWS_SIGN_OUT_URL} target="_blank" rel="noopener noreferrer">
                Sign out of the AWS Console
                <ExternalLink aria-hidden="true" strokeWidth={1.75} />
              </a>
            </Button>
          </div>
        ) : null}
        {needsSignIn && !shown ? (
          <p className="mt-2">
            {active
              ? 'Sign in again to end this lab or to open the console again. Your progress is kept.'
              : 'Console labs need a sign-in with Google, Microsoft or email. Sign in again to start. Your progress is kept.'}
          </p>
        ) : null}

        {linkLive ? (
          <div className="mt-3">
            <p>
              {linkLive.opened
                ? 'The console opened in a new tab.'
                : 'If the console tab did not open, use the button below.'}{' '}
              The link works once and for {formatClock(linkSeconds)} more. After that, get a new link.
            </p>
            {!linkLive.opened ? (
              <Button asChild variant="secondary" className="mt-3">
                <a href={linkLive.url} target="_blank" rel="noopener noreferrer">
                  Open the AWS Console
                  <ExternalLink aria-hidden="true" strokeWidth={1.75} />
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}

        {shown ? (
          <div role="alert" className="mt-4">
            <Callout tone={shown.kind === 'limited' ? 'caution' : 'error'} title={shown.title}>
              <p>{shown.text}</p>
            </Callout>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-3">
          {needsSignIn ? (
            <Button onClick={onSignInAgain}>Sign in again</Button>
          ) : (
            <>
              <Button onClick={() => void start(false)} disabled={pending}>
                {pending ? 'Starting...' : active ? 'Open console again' : 'Start lab'}
              </Button>
              {guideInstalled ? (
                <>
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <span className="font-medium">Guide me through</span>
                    <select
                      value={guideId}
                      onChange={(e) => setGuideId(e.target.value)}
                      className="min-h-11 rounded-control border border-border bg-card px-3"
                    >
                      {GUIDED_PARTS.map((p) => (
                        <option key={p.guide} value={p.guide}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button variant="secondary" onClick={() => void start(true)} disabled={pending}>
                    {active ? 'Open console again with the guide' : 'Start guided lab'}
                  </Button>
                </>
              ) : null}
              {active ? (
                <Button variant="secondary" onClick={() => void endLab()} disabled={pending}>
                  End lab
                </Button>
              ) : null}
            </>
          )}
        </div>
        {!needsSignIn && active?.learnerCode ? <FunctionNameHint learnerCode={active.learnerCode} /> : null}
        {!needsSignIn && !guideInstalled ? (
          <div className="mt-4 max-w-[62ch] rounded-panel border border-border bg-card p-4 text-sm">
            <p className="font-semibold">Want the voiced guide? Add the browser extension</p>
            <p className="mt-1 text-muted-foreground">
              Prototype: it points at each click in the AWS Console and speaks the steps. It works in Chrome and Edge on
              a computer. It is optional, and Start lab works without it.
            </p>
            <ol className="mt-3 flex list-decimal flex-col gap-1.5 pl-5">
              <li>
                <a href={`${import.meta.env.BASE_URL}downloads/ghost-cursor-aws.zip`} download className="link">
                  Download the extension (zip)
                </a>{' '}
                and unzip it.
              </li>
              <li>Open chrome://extensions (or edge://extensions) and switch on Developer mode.</li>
              <li>Choose Load unpacked and pick the unzipped ghost-cursor-aws folder.</li>
              <li>Reload this page. A Start guided lab button then appears next to Start lab.</li>
            </ol>
          </div>
        ) : null}
      </div>
    )
  })()

  return (
    <section aria-labelledby={headingId} className="mt-6 rounded-panel border border-border bg-card p-5 shadow-raised">
      <h2 id={headingId} className="text-[22px]">
        Try it in the real AWS Console
      </h2>
      <p className="mt-2 max-w-[62ch]">
        This lab runs in the AWS Console, as a temporary lab role. Press Start lab and the console opens in a new tab.
      </p>
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      {body}
      {apiBase ? (
        <div className="mt-6 border-t border-border pt-4">
          <h3 className="font-semibold">Good to know</h3>
          <ul className="mt-2 flex list-disc flex-col gap-2 pl-6 marker:text-progress">
            <li>
              The lab lasts about 1 hour. Then the session stops by itself. Getting a new link does not add time. You can
              end it earlier with End lab.
            </li>
            <li>Open the console link within 15 minutes of getting it. After that, get a new link.</li>
            <li>
              Close any AWS Console tab left over from an earlier lab before you start a new one. Its sign-in has run out,
              and it can sign you out of the new tab as well.
            </li>
            <li>Nothing is billed to you for the lab. All learners together can start a limited number of labs each day.</li>
            <li>
              Your actions in the console are recorded by who and when. The text of your prompts is not stored, and
              neither are credentials.
            </li>
            <li>
              Models in this lab: Amazon Nova Micro, Lite and Pro. For Nova, choose On-demand, not the{' '}
              <code className="font-mono">apac.</code> profile.
            </li>
            {modelSet === 'nova-haiku' ? <li>Claude Haiku 5.5 is available in this lab.</li> : null}
            {modelSet === 'nova' ? <li>Claude Haiku 5.5 is not available in this lab yet.</li> : null}
            {modelSet === null ? (
              <li>
                Claude Haiku 5.5 is only available if your course admin has switched it on. Start the lab and this
                list will say whether it is.
              </li>
            ) : null}
            <li>
              For Guardrails, choose the Classic tier. When you create one, add the tag{' '}
              <code className="font-mono">lab</code> with the value <code className="font-mono">bedrock-lab</code>.
            </li>
          </ul>
        </div>
      ) : null}
    </section>
  )
}
