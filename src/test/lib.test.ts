import { afterEach, describe, expect, it, vi } from 'vitest'
import { courseData, episodeQuizzes, finalQuiz } from '@/data'
import * as auth from '@/lib/auth'
import { readIdToken, saveIdToken } from '@/lib/labToken'
import { base32Of40Bits, CERTIFICATE_ID_PATTERN, certificateId } from '@/lib/hash'
import { linkKind } from '@/components/SmartLink'
import {
  certificateEligibility,
  hasAnyProgress,
  isEligible,
  nextStep,
  recordQuiz,
  resetLab,
  setEpisodeComplete,
  setStepDone,
  visibleCertificate,
} from '@/lib/progress'
import { safeNext } from '@/lib/redirect'
import { emptyProgress, validateProgress } from '@/lib/schema'
import { loadProgress } from '@/context/AppState'
import { migrateLegacyKeys, readJSON, storageKeys, writeJSON } from '@/lib/storage'
import { partSpans } from '@/lib/utils'
import { parseTimestamp, parseVtt } from '@/lib/vtt'
import {
  continueWatching,
  courseDuration,
  durationLabel,
  formatDuration,
  recordWatch,
  resumePosition,
  spokenDuration,
  spokenDurationLabel,
  totalDurationLabel,
  watchState,
} from '@/lib/watch'
import { certificateFor, cloneData, completeProgress, LEARNER } from './helpers'

const ctx = { email: LEARNER.email, data: courseData }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('storage', () => {
  it('falls back on malformed JSON', () => {
    window.localStorage.setItem('awb:v1:test', '{not json')
    expect(readJSON('awb:v1:test', 'fallback', (v) => (typeof v === 'string' ? v : null))).toBe('fallback')
  })

  it('falls back when the validator rejects the value', () => {
    window.localStorage.setItem('awb:v1:test', '42')
    expect(readJSON('awb:v1:test', 'fallback', (v) => (typeof v === 'string' ? v : null))).toBe('fallback')
  })

  it('falls back when localStorage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(readJSON('awb:v1:test', 'fallback', () => 'never')).toBe('fallback')
  })

  it('reports a failed write (quota exceeded)', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(writeJSON('awb:v1:test', { a: 1 })).toBe(false)
  })
})

describe('schema', () => {
  it('drops unknown ids and out-of-range scores, and recomputes passed', () => {
    const cleaned = validateProgress(
      {
        completedEpisodes: [1, 1, 999, 'x'],
        labSteps: { 'bedrock-lab': ['p1-step-1', 'nope'], 'ghost-lab': ['p1-step-1'] },
        quizzes: {
          'episode-1': { best: 5, last: 5, attempts: 2, passed: false },
          'episode-2': { best: 99, last: 1, attempts: 1, passed: true },
          'ghost-quiz': { best: 1, last: 1, attempts: 1, passed: true },
          final: { best: 1, last: 1, attempts: 1, passed: true },
        },
        certificate: null,
      },
      ctx,
    )
    expect(cleaned).toEqual({
      completedEpisodes: [1],
      labSteps: { 'bedrock-lab': ['p1-step-1'] },
      quizzes: {
        'episode-1': { best: 5, last: 5, attempts: 2, passed: true },
        final: { best: 1, last: 1, attempts: 1, passed: false },
      },
      certificate: null,
      watch: {},
    })
  })

  it('keeps a certificate bound to this learner and course', () => {
    const cert = certificateFor()
    expect(validateProgress({ ...completeProgress(), certificate: cert }, ctx)?.certificate).toEqual(cert)
  })

  it('discards forged certificates: wrong id, other learner, other course', () => {
    const cert = certificateFor()
    const variants = [
      { ...cert, id: 'AWB-AAAA-BBBB' },
      { ...cert, email: 'someone@example.com' },
      { ...cert, course: 'Another course' },
      { ...cert, issuedAt: 'not a date' },
    ]
    for (const certificate of variants) {
      expect(validateProgress({ ...completeProgress(), certificate }, ctx)?.certificate).toBeNull()
    }
  })

  it('hides a stored certificate while requirements are unmet', () => {
    const progress = { ...emptyProgress(), certificate: certificateFor() }
    expect(visibleCertificate(progress, courseData)).toBeNull()
  })
})

describe('certificate id', () => {
  it('has the fixed format and alphabet', () => {
    const id = certificateId(LEARNER.email, courseData.course.title)
    expect(id).toMatch(CERTIFICATE_ID_PATTERN)
    expect(id).toHaveLength(13)
  })

  it('is deterministic and normalises the email', () => {
    expect(certificateId(' ASHA@example.com ', 'T')).toBe(certificateId('asha@example.com', 'T'))
  })

  it('differs between learners and courses', () => {
    const ids = new Set([
      certificateId('a@example.com', 'T'),
      certificateId('b@example.com', 'T'),
      certificateId('a@example.com', 'U'),
    ])
    expect(ids.size).toBe(3)
  })

  it('encodes the 40-bit boundaries', () => {
    expect(base32Of40Bits(0)).toBe('AAAAAAAA')
    expect(base32Of40Bits(2 ** 40 - 1)).toBe('77777777')
  })
})

describe('auth', () => {
  it('logout also removes the lab ID token from sessionStorage', () => {
    saveIdToken('id.token.value', Math.floor(Date.now() / 1000) + 3600, 'a@example.com')
    expect(readIdToken()).not.toBeNull()
    auth.logout()
    expect(readIdToken()).toBeNull()
    expect(window.sessionStorage.getItem('awb:oauth:idToken')).toBeNull()
  })

  it('registers, rejects duplicates, logs in and out', async () => {
    const created = await auth.register({ ...LEARNER, email: ' Asha@Example.com ' })
    expect(created.ok).toBe(true)
    expect(auth.readSessionAccount()?.email).toBe('asha@example.com')

    const dup = await auth.register(LEARNER)
    expect(dup).toEqual({ ok: false, reason: 'exists' })

    auth.logout()
    expect(auth.readSessionAccount()).toBeNull()

    expect(await auth.login('asha@example.com', 'wrong-password')).toEqual({ ok: false, reason: 'credentials' })
    expect(await auth.login('nobody@example.com', LEARNER.password)).toEqual({ ok: false, reason: 'credentials' })
    const ok = await auth.login('ASHA@example.com', LEARNER.password)
    expect(ok.ok).toBe(true)
    expect(auth.readSessionAccount()?.name).toBe(LEARNER.name)
  })

  it('validates registration fields', async () => {
    const result = await auth.register({ name: ' ', email: 'not-an-email', password: 'short' })
    expect(result.ok).toBe(false)
    if (!result.ok && result.reason === 'invalid') {
      expect(Object.keys(result.errors).sort()).toEqual(['email', 'name', 'password'])
    }
    expect(window.localStorage.getItem(storageKeys.accounts)).toBeNull()
  })
})

describe('progress rules', () => {
  it('toggles episodes and lab steps, and resets a lab', () => {
    let p = setEpisodeComplete(emptyProgress(), 1, true)
    expect(p.completedEpisodes).toEqual([1])
    p = setEpisodeComplete(p, 1, false)
    expect(p.completedEpisodes).toEqual([])
    p = setStepDone(p, 'lab-1', 'step-1', true)
    p = setStepDone(p, 'lab-1', 'step-2', true)
    expect(p.labSteps['lab-1']).toEqual(['step-1', 'step-2'])
    p = resetLab(p, 'lab-1')
    expect(p.labSteps).toEqual({})
  })

  it('uses the default pass mark of 0.8 and honours an override', () => {
    const quiz = courseData.quizzes[0]!
    // An episode quiz has 5 questions: 3 is 60% (fails), 4 is 80% (passes).
    expect(quiz.questions).toHaveLength(5)
    expect(recordQuiz(emptyProgress(), quiz, 3).quizzes[quiz.id]?.passed).toBe(false)
    expect(recordQuiz(emptyProgress(), quiz, 4).quizzes[quiz.id]?.passed).toBe(true)
    const lenient = { ...quiz, passMark: 0.6 }
    expect(recordQuiz(emptyProgress(), lenient, 3).quizzes[quiz.id]?.passed).toBe(true)
  })

  it('keeps the best score across attempts', () => {
    const quiz = courseData.quizzes[0]!
    const p = recordQuiz(recordQuiz(emptyProgress(), quiz, 4), quiz, 1)
    expect(p.quizzes[quiz.id]).toEqual({ best: 4, last: 1, attempts: 2, passed: true })
  })

  it('orders next steps: each episode, then its quiz, then the final and the certificate', () => {
    let p = emptyProgress()
    expect(nextStep(p, courseData)).toMatchObject({ kind: 'episode', episode: { id: 1 } })
    p = setEpisodeComplete(p, 1, true)
    expect(nextStep(p, courseData)).toMatchObject({ kind: 'quiz', quiz: { id: 'episode-1' } })
    p = recordQuiz(p, courseData.quizzes[0]!, courseData.quizzes[0]!.questions.length)
    expect(nextStep(p, courseData)).toMatchObject({ kind: 'episode', episode: { id: 2 } })
    for (const id of [2, 3, 4, 5]) p = setEpisodeComplete(p, id, true)
    // Watching ahead does not skip a quiz: the earliest unpassed episode quiz comes first.
    expect(nextStep(p, courseData)).toMatchObject({ kind: 'quiz', quiz: { id: 'episode-2' } })
    for (const quiz of episodeQuizzes(courseData)) p = recordQuiz(p, quiz, quiz.questions.length)
    expect(nextStep(p, courseData)).toMatchObject({ kind: 'final' })
    p = recordQuiz(p, finalQuiz(courseData)!, finalQuiz(courseData)!.questions.length)
    expect(nextStep(p, courseData)).toEqual({ kind: 'certificate' })
  })

  it('offers a quiz on an optional episode before the final, since it still unlocks the final', () => {
    const data = cloneData()
    data.episodes[4] = { ...data.episodes[4]!, optional: true }
    let p = emptyProgress()
    for (const id of [1, 2, 3, 4]) p = setEpisodeComplete(p, id, true)
    for (const quiz of episodeQuizzes(data).filter((q) => q.episodeId !== 5)) p = recordQuiz(p, quiz, quiz.questions.length)
    expect(nextStep(p, data)).toMatchObject({ kind: 'quiz', quiz: { id: 'episode-5' } })
  })

  it('lists unmet certificate requirements; optional episodes are not required', () => {
    expect(certificateEligibility(emptyProgress(), courseData)).toHaveLength(5 + episodeQuizzes(courseData).length + 1)
    const p = completeProgress()
    p.completedEpisodes = p.completedEpisodes.filter((id) => id !== 5)
    expect(isEligible(p, courseData)).toBe(false)
    // Mark episode 5 optional: then watching it is no longer needed.
    const data = cloneData()
    data.episodes[4] = { ...data.episodes[4]!, optional: true }
    expect(certificateEligibility(emptyProgress(), data)).toHaveLength(4 + episodeQuizzes(data).length + 1)
    expect(isEligible(p, data)).toBe(true)
  })
})

describe('safeNext', () => {
  it('rejects anything but a same-origin path', () => {
    for (const bad of ['//evil.example', '/\\evil.example', 'https://x.example', '', null, undefined, 'learn/1']) {
      expect(safeNext(bad)).toBe('/dashboard')
    }
    expect(safeNext('/learn/1')).toBe('/learn/1')
    expect(safeNext('/labs/lab-1?x=1')).toBe('/labs/lab-1?x=1')
  })
})

describe('partSpans', () => {
  it('never leaves an empty cell in a 3-column grid', () => {
    for (let n = 1; n <= 8; n++) {
      const spans = partSpans(n)
      expect(spans).toHaveLength(n)
      expect(spans.reduce((a, b) => a + b, 0) % 3).toBe(0)
    }
  })
})

describe('vtt parser', () => {
  it('reads cues, skips headers, ids and notes, and strips tags', () => {
    const vtt = [
      'WEBVTT',
      '',
      'NOTE produced by the pipeline',
      '',
      '1',
      '00:00:01.000 --> 00:00:03.500 align:start',
      '<v Narrator>Hello &amp; welcome</v>',
      '',
      '00:01:02.250 --> 00:01:04.000',
      'Second line',
      'continues here',
      '',
    ].join('\r\n')
    expect(parseVtt(vtt)).toEqual([
      { start: 1, end: 3.5, text: 'Hello & welcome' },
      { start: 62.25, end: 64, text: 'Second line continues here' },
    ])
    expect(parseTimestamp('01:02.5')).toBeCloseTo(62.5)
    expect(parseTimestamp('bad')).toBeNull()
  })
})

describe('watch progress', () => {
  const episode = courseData.episodes[0]!

  it('formats durations and course totals', () => {
    expect(formatDuration(420)).toBe('7:00')
    expect(formatDuration(4656)).toBe('77:36')
    expect(courseDuration(courseData)).toBe(4656)
    expect(spokenDuration(450)).toBe('7 minutes 30 seconds')
    // Approximate (catalog target) lengths round to whole minutes with a "≈" mark.
    expect(durationLabel(441)).toBe('7:21')
    expect(durationLabel(480, true)).toBe('≈ 8 min')
    expect(spokenDurationLabel(480, true)).toBe('about 8 minutes')
    expect(totalDurationLabel(courseData.episodes)).toBe('77:36')
    expect(totalDurationLabel(courseData.episodes.slice(0, 1))).toBe('16:16')
  })

  it('keeps the furthest point, resumes mid-episode, and counts 90% as watched', () => {
    let p = emptyProgress()
    p = recordWatch(p, episode.id, { positionSec: 200, durationSec: 420, at: '2026-10-28T10:00:00.000Z' })
    p = recordWatch(p, episode.id, { positionSec: 50, durationSec: 420, at: '2026-10-28T10:01:00.000Z' })
    expect(p.watch['1']).toMatchObject({ positionSec: 50, maxSec: 200 })
    expect(watchState(p, episode)).toBe('partly')
    expect(resumePosition(p, episode)).toBe(50)
    expect(continueWatching(p, courseData)?.episode.id).toBe(1)
    p = recordWatch(p, episode.id, { positionSec: 380, durationSec: 420, at: '2026-10-28T10:02:00.000Z' })
    expect(watchState(p, episode)).toBe('watched')
    expect(continueWatching(p, courseData)).toBeNull()
  })

  it('never lets the furthest point pass the real length of a shorter replacement video', () => {
    let p = emptyProgress()
    p = recordWatch(p, episode.id, { positionSec: 400, durationSec: 420, at: '2026-10-28T10:00:00.000Z' })
    expect(p.watch['1']).toMatchObject({ maxSec: 400, durationSec: 420 })
    // The episode file is replaced by one of 300 s and the learner plays it again from the start.
    p = recordWatch(p, episode.id, { positionSec: 10, durationSec: 300, at: '2026-10-29T10:00:00.000Z' })
    expect(p.watch['1']).toMatchObject({ positionSec: 10, maxSec: 300, durationSec: 300 })
    // What was saved reads back whole: it is kept, not dropped, so "Watched" and resume do not vanish on reload.
    const reloaded = validateProgress(JSON.parse(JSON.stringify(p)), ctx)
    expect(reloaded?.watch['1']).toEqual(p.watch['1'])
    expect(watchState(reloaded!, episode)).toBe('watched')
  })

  it('clamps a stale record from a longer earlier video instead of dropping it', () => {
    const cleaned = validateProgress(
      {
        completedEpisodes: [],
        watch: { '1': { positionSec: 400, maxSec: 410, durationSec: 300, updatedAt: '2026-10-28T10:00:00.000Z' } },
      },
      ctx,
    )
    expect(cleaned?.watch['1']).toEqual({
      positionSec: 300,
      maxSec: 300,
      durationSec: 300,
      updatedAt: '2026-10-28T10:00:00.000Z',
    })
  })

  it('drops invalid watch records from storage', () => {
    const cleaned = validateProgress(
      {
        completedEpisodes: [],
        watch: {
          '1': { positionSec: 10, maxSec: 20, durationSec: 420, updatedAt: '2026-10-28T10:00:00.000Z' },
          '2': { positionSec: -1, maxSec: 20, durationSec: 420, updatedAt: '2026-10-28T10:00:00.000Z' },
          '3': { positionSec: 999, maxSec: 999, durationSec: 420, updatedAt: '2026-10-28T10:00:00.000Z' },
          '4': { positionSec: 5, maxSec: 5, durationSec: 420, updatedAt: 'not a date' },
          '99': { positionSec: 1, maxSec: 1, durationSec: 1, updatedAt: '2026-10-28T10:00:00.000Z' },
        },
      },
      ctx,
    )
    // '2' (negative) and '4' (bad date) are dropped, '99' is no episode; '3' is past its length, so it is clamped.
    expect(Object.keys(cleaned?.watch ?? {})).toEqual(['1', '3'])
    expect(cleaned?.watch['3']).toMatchObject({ positionSec: 420, maxSec: 420 })
  })
})

describe('has the learner started', () => {
  it('counts a lesson that was only partly watched', () => {
    expect(hasAnyProgress(emptyProgress())).toBe(false)
    const watched = recordWatch(emptyProgress(), 1, { positionSec: 180, durationSec: 900, at: '2026-10-28T10:00:00.000Z' })
    expect(hasAnyProgress(watched)).toBe(true)
    expect(hasAnyProgress(setEpisodeComplete(emptyProgress(), 1, true))).toBe(true)
  })
})

describe('site links', () => {
  it('treats only a real site path as in-app (a slash then a backslash is "//host" to a browser)', () => {
    expect(linkKind('/course')).toBe('in-app')
    expect(linkKind('/learn/2?t=5')).toBe('in-app')
    expect(linkKind('//evil.example')).toBeNull()
    expect(linkKind('/\\evil.example')).toBeNull()
    expect(linkKind('https://example.com/x')).toBe('external')
    expect(linkKind('javascript:alert(1)')).toBeNull()
  })
})

describe('storage key names', () => {
  const EMAIL = 'asha@example.com'
  const progressJson = JSON.stringify({ completedEpisodes: [1], labSteps: {}, quizzes: {}, certificate: null, watch: {} })

  it('do not contain the email address, and are the same for the same learner in any letter case', () => {
    for (const key of [storageKeys.progress(EMAIL), storageKeys.labSession(EMAIL)]) {
      expect(key).not.toContain('asha')
      expect(key).not.toContain('@')
    }
    expect(storageKeys.progress(' Asha@Example.com ')).toBe(storageKeys.progress(EMAIL))
    expect(storageKeys.progress(EMAIL)).not.toBe(storageKeys.progress('ben@example.com'))
    expect(storageKeys.progress(EMAIL)).not.toBe(storageKeys.labSession(EMAIL))
  })

  it('move the progress and lab session an older version saved under the email, once', () => {
    window.localStorage.clear()
    window.localStorage.setItem(`awb:v1:progress:${EMAIL}`, progressJson)
    window.localStorage.setItem(`awb:v1:labsession:${EMAIL}`, '{"sessionId":"lab-1"}')
    migrateLegacyKeys(EMAIL)
    expect(window.localStorage.getItem(storageKeys.progress(EMAIL))).toBe(progressJson)
    expect(window.localStorage.getItem(storageKeys.labSession(EMAIL))).toBe('{"sessionId":"lab-1"}')
    expect(window.localStorage.getItem(`awb:v1:progress:${EMAIL}`)).toBeNull()
    expect(window.localStorage.getItem(`awb:v1:labsession:${EMAIL}`)).toBeNull()
    // Nothing is left carrying the address in a key name, and a second run changes nothing.
    expect(Object.keys(window.localStorage).some((k) => k.includes('@'))).toBe(false)
    migrateLegacyKeys(EMAIL)
    expect(window.localStorage.getItem(storageKeys.progress(EMAIL))).toBe(progressJson)
  })

  it('keep the newer record when both exist, and lose nothing when the copy cannot be saved', () => {
    window.localStorage.clear()
    window.localStorage.setItem(storageKeys.progress(EMAIL), '"newer"')
    window.localStorage.setItem(`awb:v1:progress:${EMAIL}`, '"older"')
    migrateLegacyKeys(EMAIL)
    expect(window.localStorage.getItem(storageKeys.progress(EMAIL))).toBe('"newer"')
    expect(window.localStorage.getItem(`awb:v1:progress:${EMAIL}`)).toBeNull()

    window.localStorage.clear()
    window.localStorage.setItem(`awb:v1:progress:${EMAIL}`, progressJson)
    const realSet = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('awb:v1:progress:')) throw new DOMException('full', 'QuotaExceededError')
      realSet.call(this, key, value)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    migrateLegacyKeys(EMAIL)
    expect(window.localStorage.getItem(`awb:v1:progress:${EMAIL}`)).toBe(progressJson) // still there to retry
  })

  it('reach a learner whose progress was saved under the old name, through the app', () => {
    window.localStorage.clear()
    window.localStorage.setItem(`awb:v1:progress:${EMAIL}`, progressJson)
    const loaded = loadProgress(EMAIL, courseData)
    expect(loaded.completedEpisodes).toEqual([1])
  })
})

describe('progress migration', () => {
  it('keeps completions saved under the pre-episode field name', () => {
    const cleaned = validateProgress({ completedModules: [1, 2, 999], labSteps: {}, quizzes: {} }, ctx)
    expect(cleaned?.completedEpisodes).toEqual([1, 2])
    expect(cleaned?.watch).toEqual({})
  })
})
