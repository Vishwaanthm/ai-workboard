import { describe, expect, it } from 'vitest'
import { courseCounts, courseData, placeholderFiles } from '@/data'
import { validateCourseData } from '@/data/validate'
import { cloneData } from './helpers'

const dataFiles = import.meta.glob('/src/data/{course,labs,quizzes,site,home,balance}.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

// File names under public/videos (the values are lazy loaders we never call; only the keys matter).
const publicFiles = Object.keys(import.meta.glob('/public/videos/**/*'))

describe('course data', () => {
  it('ships valid placeholder data', () => {
    expect(validateCourseData(courseData)).toEqual([])
  })

  it('points only at video, caption and poster files that exist in public/', () => {
    const paths = courseData.episodes.flatMap((e) => [
      ...Object.values(e.videos),
      ...Object.values(e.captions),
      ...(e.poster ? [e.poster] : []),
    ])
    expect(paths.length).toBeGreaterThan(0)
    for (const p of paths) {
      if (!p.startsWith('/')) continue // full https:// URLs live on another host
      expect(publicFiles, `missing public${p}`).toContain(`/public${p}`)
    }
  })

  it('marks every data file that still holds placeholder content', () => {
    expect(Object.keys(dataFiles)).toHaveLength(6)
    for (const [path, raw] of Object.entries(dataFiles)) {
      const text = raw.replace(/\r\n/g, '\n')
      if (path === '/src/data/labs.ts' || path === '/src/data/quizzes.ts') {
        // Real labs (written 2026-11-03 from the reviewed lab draft) and real quizzes (written 2026-11-24 from the
        // episode narration).
        expect(text, path).toContain('export const IS_PLACEHOLDER = false')
        continue
      }
      expect(text.trimStart().startsWith('/*\n * TODO(content)'), path).toBe(true)
      expect(text, path).toContain('export const IS_PLACEHOLDER = true')
    }
    expect(placeholderFiles).toHaveLength(4)
  })

  it('covers every state the pages need', () => {
    // The v2 catalog: 5 required episodes, each with its catalog theme, 4 chapters, outcomes and a check.
    expect(courseData.episodes.map((e) => e.title)).toEqual([
      'Welcome to Amazon Bedrock',
      'Talking to a model',
      'Pictures and video',
      'Guardrails',
      "From console to code, and what's next",
    ])
    expect(courseData.episodes.filter((e) => e.optional)).toHaveLength(0)
    expect(courseData.episodes.map((e) => e.theme)).toEqual(['glass', 'midnight', 'sunrise', 'slate', 'forest'])
    for (const e of courseData.episodes) {
      expect(e.chapters).toHaveLength(4)
      expect(e.outcomes.length).toBeGreaterThan(0)
      expect(e.check?.question).toMatch(/\?$/)
      expect(e.check?.answer).toBeTruthy()
      expect(e.services?.length).toBeGreaterThan(0)
    }
    // E01 is finished: real chapter names with start times from the video's timeline.
    const [e01, ...rest] = courseData.episodes
    expect(e01!.chapters!.map((c) => c.label)).toEqual([
      'What Bedrock is',
      'Paying and getting in',
      'The console map',
      'The model menu',
    ])
    expect(e01!.chapters!.map((c) => c.t)).toEqual([0, 228, 452, 601])
    expect(e01!.videos).toEqual({ en: '/videos/e01/en.mp4' })
    expect(e01!.captions).toEqual({ en: '/videos/e01/en.vtt' })
    expect(e01!.poster).toBe('/videos/e01/poster.jpg')
    // E02 is finished too: real chapter names, with the start of each "Chapter N" title card.
    const [e02, e03, e04, e05] = rest
    expect(e02!.chapters!.map((c) => c.label)).toEqual([
      'The chat playground',
      'Tokens and cost',
      'The dials',
      'Compare and prompt habits',
    ])
    expect(e02!.chapters!.map((c) => c.t)).toEqual([0, 212, 468, 713])
    expect(e02!.videos).toEqual({ en: '/videos/e02/en.mp4' })
    expect(e02!.captions).toEqual({ en: '/videos/e02/en.vtt' })
    expect(e02!.poster).toBe('/videos/e02/poster.jpg')
    // E03 is finished too (rebuilt on Stability AI and Luma Ray 2, because Nova Canvas and Reel reached end of life).
    expect(e03!.chapters!.map((c) => c.label)).toEqual([
      'Pictures from words',
      'A good image prompt',
      'Choosing the right edit',
      'Video is a job',
    ])
    expect(e03!.chapters!.map((c) => c.t)).toEqual([0, 239, 366, 589])
    expect(e03!.videos).toEqual({ en: '/videos/e03/en.mp4' })
    expect(e03!.captions).toEqual({ en: '/videos/e03/en.vtt' })
    expect(e03!.poster).toBe('/videos/e03/poster.jpg')
    expect(e03!.check?.answer).toBe('Outpainting.')
    // E04 is finished too.
    expect(e04!.chapters!.map((c) => c.t)).toEqual([0, 174, 383, 631])
    expect(e04!.videos).toEqual({ en: '/videos/e04/en.mp4' })
    expect(e04!.captions).toEqual({ en: '/videos/e04/en.vtt' })
    expect(e04!.poster).toBe('/videos/e04/poster.jpg')
    // E05 is the last episode, and finished too.
    expect(e05!.chapters!.map((c) => c.label)).toEqual([
      'From console to code',
      'A small Lambda app',
      'Streaming, logs and cost',
      "What's next",
    ])
    expect(e05!.chapters!.map((c) => c.t)).toEqual([0, 228, 429, 641])
    expect(e05!.videos).toEqual({ en: '/videos/e05/en.mp4' })
    expect(e05!.captions).toEqual({ en: '/videos/e05/en.vtt' })
    expect(e05!.poster).toBe('/videos/e05/poster.jpg')
    // One lab for the whole course: no episode carries a labId, and the lab belongs to no single episode.
    expect(courseData.episodes.filter((m) => m.labId)).toHaveLength(0)
    expect(courseData.labs.every((l) => l.episodeId === undefined)).toBe(true)
    expect(courseData.labs.some((l) => (l.parts ?? []).some((p) => p.untested) && l.steps.some((s) => s.code))).toBe(
      true,
    )
    // Step text is plain text: prompts and code belong in step.code, cautions in step.caution.
    expect(
      courseData.labs.every((l) => l.steps.every((s) => !s.detail.includes('`') && !s.detail.includes('**'))),
    ).toBe(true)
    // 5 questions per episode quiz and 10 in the final (2 per episode), so the 80% pass mark means 4 of 5 and 8 of 10.
    for (const q of courseData.quizzes) expect(q.questions).toHaveLength(q.episodeId === 'final' ? 10 : 5)
    // One quiz per episode, plus the final.
    expect(courseData.quizzes.filter((q) => q.episodeId !== 'final').map((q) => q.episodeId)).toEqual([1, 2, 3, 4, 5])
    // Every episode has a length and a video file.
    for (const e of courseData.episodes) {
      expect(Object.keys(e.videos)).toHaveLength(1)
      expect(e.durationSec).toBeGreaterThan(0)
    }
    // All five episodes have their measured lengths (16:16, 16:58, 14:14, 15:16, 14:52): none is a catalog target.
    expect(courseData.episodes[0]!.durationSec).toBe(976)
    expect(courseData.episodes[1]!.durationSec).toBe(1018)
    expect(courseData.episodes[2]!.durationSec).toBe(854)
    expect(courseData.episodes[3]!.durationSec).toBe(916)
    expect(courseData.episodes[4]!.durationSec).toBe(892)
    expect(courseData.episodes.map((e) => Boolean(e.durationApprox))).toEqual([false, false, false, false, false])
  })

  it('rejects a dangling lab reference', () => {
    const data = cloneData()
    data.episodes[0]!.labId = 'missing-lab'
    expect(validateCourseData(data).join('\n')).toMatch(/unknown lab "missing-lab"/)
  })

  it('checks the parts of a lab', () => {
    const data = cloneData()
    const lab = data.labs[0]!
    expect(lab.parts).toHaveLength(4)
    expect(validateCourseData(data)).toEqual([])

    lab.steps[0]!.part = 'ghost-part'
    expect(validateCourseData(data).join('\n')).toMatch(/must name one of its parts/)
    lab.steps[0]!.part = lab.parts![0]!.id

    lab.parts![1]!.episodeId = 999
    expect(validateCourseData(data).join('\n')).toMatch(/unknown episode 999/)
    lab.parts![1]!.episodeId = 2

    lab.parts!.push({ ...lab.parts![0]!, id: 'empty-part' })
    expect(validateCourseData(data).join('\n')).toMatch(/Part "empty-part".*has no steps/)
    lab.parts!.pop()

    delete lab.parts
    expect(validateCourseData(data).join('\n')).toMatch(/names a part but the lab has none/)
  })

  it('rejects a lab that names an episode which does not list it', () => {
    const data = cloneData()
    data.labs[0]!.episodeId = 1
    expect(validateCourseData(data).join('\n')).toMatch(/Episode 1 does not list lab "bedrock-lab"/)
  })

  it('rejects duplicate ids', () => {
    const data = cloneData()
    data.episodes[1]!.id = data.episodes[0]!.id
    expect(validateCourseData(data).join('\n')).toMatch(/Duplicate episode id/)
  })

  it('allows an episode without a quiz, but rejects two quizzes for one episode and a second final', () => {
    const data = cloneData()
    data.quizzes = data.quizzes.filter((q) => q.episodeId !== 1)
    expect(validateCourseData(data)).toEqual([])
    const twoForEpisode = cloneData()
    twoForEpisode.quizzes.push({ ...twoForEpisode.quizzes[0]!, id: 'episode-1b' })
    expect(validateCourseData(twoForEpisode).join('\n')).toMatch(/Episode 1 has 2 quizzes/)
    const unknown = cloneData()
    unknown.quizzes[0] = { ...unknown.quizzes[0]!, episodeId: 99 }
    expect(validateCourseData(unknown).join('\n')).toMatch(/unknown episode 99/)
    const twoFinals = cloneData()
    twoFinals.quizzes.push({ ...twoFinals.quizzes.at(-1)!, id: 'final-2' })
    expect(validateCourseData(twoFinals).join('\n')).toMatch(/at most one final quiz, found 2/)
  })

  it('accepts chapters without times, and checks times only when given', () => {
    const data = cloneData()
    const e = data.episodes[0]!
    // All untimed (shipped) is valid; all timed inside the episode is valid.
    expect(validateCourseData(data)).toEqual([])
    e.chapters = e.chapters!.map((c, i) => ({ ...c, t: i * 120 }))
    expect(validateCourseData(data)).toEqual([])
    // A time past the end, or times for only some chapters, are errors.
    e.chapters[3] = { ...e.chapters[3]!, t: e.durationSec + 1 }
    expect(validateCourseData(data).join('\n')).toMatch(/chapter "The model menu" is outside the episode/)
    e.chapters[3] = { label: 'The model menu' }
    expect(validateCourseData(data).join('\n')).toMatch(/start times for some chapters only/)
  })

  it('rejects an episode with no outcomes or a half-written check', () => {
    const data = cloneData()
    data.episodes[1]!.outcomes = []
    data.episodes[2]!.check = { question: 'A question?', answer: ' ' }
    const errors = validateCourseData(data).join('\n')
    expect(errors).toMatch(/Episode 2 needs at least one outcome/)
    expect(errors).toMatch(/Episode 3 check needs a question and an answer/)
  })

  it('rejects an out-of-range answerIndex and passMark', () => {
    const data = cloneData()
    data.quizzes[0]!.questions[0]!.answerIndex = 9
    data.quizzes[0]!.passMark = 1.5
    const errors = validateCourseData(data).join('\n')
    expect(errors).toMatch(/answerIndex is out of range/)
    expect(errors).toMatch(/passMark must be in/)
  })

  it('computes counts from the data', () => {
    const data = cloneData()
    expect(courseCounts(data)).toMatchObject({ episodes: 5, chapters: 20, labs: 1, episodeQuizzes: 5, hasFinal: true })
    data.labs.pop()
    expect(courseCounts(data).labs).toBe(0)
  })
})
