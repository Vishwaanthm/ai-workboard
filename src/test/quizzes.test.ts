import { describe, expect, it } from 'vitest'
import { courseData } from '@/data'

const quizzes = courseData.quizzes
const episodeQuizzes = quizzes.filter((q) => q.episodeId !== 'final')
const final = quizzes.find((q) => q.episodeId === 'final')!

describe('quiz content', () => {
  it('has a full set: 5 questions per episode and 10 in the final', () => {
    expect(episodeQuizzes.map((q) => q.questions.length)).toEqual([5, 5, 5, 5, 5])
    expect(final.questions).toHaveLength(10)
  })

  it('every question has four distinct options, a valid answer and a real explanation', () => {
    for (const quiz of quizzes) {
      for (const q of quiz.questions) {
        const where = `${quiz.id} ${q.id}`
        expect(q.options, where).toHaveLength(4)
        expect(new Set(q.options).size, `${where} repeats an option`).toBe(4)
        expect(q.options[q.answerIndex], where).toBeTruthy()
        expect(q.prompt.trim().endsWith('?') || q.prompt.includes(':'), `${where} should read as a question`).toBe(true)
        expect(q.explanation.length, `${where} explanation`).toBeGreaterThanOrEqual(30)
      }
    }
  })

  it('does not always put the right answer in the same place', () => {
    for (const quiz of quizzes) {
      expect(new Set(quiz.questions.map((q) => q.answerIndex)).size, quiz.id).toBeGreaterThanOrEqual(2)
    }
    // Across the whole course every position is used.
    const used = new Set(quizzes.flatMap((quiz) => quiz.questions.map((q) => q.answerIndex)))
    expect([...used].sort()).toEqual([0, 1, 2, 3])
  })

  it('never asks the same question twice', () => {
    const prompts = quizzes.flatMap((quiz) => quiz.questions.map((q) => q.prompt.trim().toLowerCase()))
    expect(new Set(prompts).size).toBe(prompts.length)
  })

  it('every episode quiz question belongs to its own episode, and the final covers each episode twice', () => {
    for (const quiz of episodeQuizzes) {
      for (const q of quiz.questions) expect(q.episodeId, `${quiz.id} ${q.id}`).toBe(quiz.episodeId)
    }
    for (const episode of courseData.episodes) {
      expect(final.questions.filter((q) => q.episodeId === episode.id), `final, episode ${episode.id}`).toHaveLength(2)
    }
  })
})
