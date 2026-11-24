import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { courseData } from '@/data'
import { LEARNER, renderApp, seedLearner } from './helpers'

/** Regression: axe "landmark-unique" flagged two regions that shared one name on the dashboard and on the lab page. */
describe('landmark names', () => {
  it('the dashboard has exactly one region called "Quiz scores"', async () => {
    seedLearner()
    renderApp('/dashboard')
    await screen.findByRole('heading', { name: `Welcome back, ${LEARNER.name}` })
    expect(screen.getAllByRole('region', { name: 'Quiz scores' })).toHaveLength(1)
  })

  it('no two code blocks in a lab carry the same label', () => {
    for (const lab of courseData.labs) {
      const labels = lab.steps.flatMap((step) => (step.code ? [step.code.label] : []))
      const repeated = labels.filter((label, i) => labels.indexOf(label) !== i)
      expect(repeated, `${lab.id} repeats ${repeated.join(', ')}`).toEqual([])
    }
  })
})
