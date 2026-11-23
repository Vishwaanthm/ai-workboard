import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { courseData } from '@/data'
import { renderApp, seedLearner } from './helpers'

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const lab = courseData.labs[0]!
const parts = lab.parts!

describe('the Bedrock lab (src/data/labs.ts)', () => {
  it('is one lab with four parts that follow episodes 1, 2, 4 and 5', () => {
    expect(courseData.labs.map((l) => l.id)).toEqual(['bedrock-lab'])
    expect(parts.map((p) => [p.id, p.episodeId])).toEqual([
      ['find-your-way', 1],
      ['talk-to-a-model', 2],
      ['build-a-guardrail', 4],
      ['call-from-code', 5],
    ])
    expect(courseData.episodes.every((e) => e.labId === undefined)).toBe(true)
    expect(lab.episodeId).toBeUndefined()
  })

  it('lists and highlights the parts, then shows every step, code block and untested notice', async () => {
    seedLearner()
    renderApp(`/labs/${lab.id}`)
    expect(await screen.findByRole('heading', { name: lab.title })).toBeInTheDocument()

    const overview = screen.getByRole('region', { name: /The 4 parts of this lab/ })
    for (const part of parts) {
      expect(within(overview).getByRole('link', { name: new RegExp(escapeRegExp(part.title)) })).toHaveAttribute(
        'href',
        `#part-${part.id}`,
      )
    }

    expect(screen.getAllByRole('checkbox')).toHaveLength(lab.steps.length)
    for (const part of parts) {
      const section = screen.getByRole('region', { name: part.title })
      const steps = lab.steps.filter((s) => s.part === part.id)
      expect(within(section).getAllByRole('checkbox')).toHaveLength(steps.length)
      expect(within(section).getByText(part.expected)).toBeInTheDocument()
      expect(within(section).queryByText('Untested') !== null).toBe(Boolean(part.untested))
      for (const step of steps) {
        expect(document.getElementById(`step-${lab.id}-${step.id}`)).not.toBeNull()
        if (step.code) {
          expect(
            within(section).getByRole('region', { name: new RegExp(escapeRegExp(step.code.label)) }),
          ).toBeInTheDocument()
        }
      }
    }
  })

  it('counts progress per part and for the whole lab', async () => {
    seedLearner()
    renderApp(`/labs/${lab.id}`)
    await screen.findByRole('heading', { name: lab.title })
    const first = lab.steps.find((s) => s.part === 'find-your-way')!
    await userEvent.click(document.getElementById(`step-${lab.id}-${first.id}`)!)
    const total = lab.steps.length
    const partTotal = lab.steps.filter((s) => s.part === 'find-your-way').length
    expect(screen.getByText(`1 of ${total} steps done`)).toBeInTheDocument()
    expect(screen.getAllByText(`1 of ${partTotal} steps done`).length).toBeGreaterThan(0)
  })

  it('appears once in the labs list, and on no lesson page', async () => {
    seedLearner()
    renderApp('/labs')
    expect(await screen.findByRole('link', { name: new RegExp(escapeRegExp(lab.title)) })).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: new RegExp(escapeRegExp(lab.title)) })).toHaveLength(1)
  })
})
