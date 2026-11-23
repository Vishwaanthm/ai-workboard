import type { CourseData, Lab } from '@/data/types'
import { cloneData } from './helpers'

/**
 * Two small labs with stable ids and titles, so the lab UI tests (ticking steps, the untested callout,
 * copy buttons, the console panel) do not depend on the wording of the real labs in src/data/labs.ts.
 */
const fixtureLabs: Lab[] = [
  {
    id: 'lab-1',
    episodeId: 1,
    title: 'Lab 1 title',
    tags: ['Tag 1', 'Tag 2'],
    services: ['bedrock'],
    objectives: ['Objective 1 goes here.', 'Objective 2 goes here.'],
    prerequisites: ['Prerequisite 1 goes here.'],
    costNote: 'Cost note goes here.',
    steps: [
      { id: 'step-1', title: 'Step 1', detail: 'Step 1 instructions go here.' },
      { id: 'step-2', title: 'Step 2', detail: 'Step 2 instructions go here.' },
      { id: 'step-3', title: 'Step 3', detail: 'Step 3 instructions go here.' },
    ],
    expected: 'Expected outcome goes here.',
  },
  {
    id: 'lab-2',
    episodeId: 5,
    title: 'Lab 2 title',
    tags: ['Tag 1'],
    services: ['lambda', 'iam', 'bedrock'],
    objectives: ['Objective 1 goes here.'],
    prerequisites: ['Prerequisite 1 goes here.', 'Prerequisite 2 goes here.'],
    costNote: 'Cost note goes here.',
    untested: true,
    steps: [
      { id: 'step-1', title: 'Step 1', detail: 'Step 1 instructions go here.' },
      {
        id: 'step-2',
        title: 'Step 2',
        detail: 'Step 2 instructions go here. This step has a command to copy.',
        code: { lang: 'bash', label: 'Command for step 2', code: 'echo "Command goes here"' },
      },
      {
        id: 'step-3',
        title: 'Step 3',
        detail: 'Step 3 instructions go here. This step has a code file to copy.',
        code: { lang: 'python', label: 'Code for step 3', code: '# Code goes here.\nprint("Placeholder")' },
      },
    ],
    expected: 'Expected outcome goes here.',
  },
]

/** Course data whose labs are the fixtures above: lab-1 belongs to episode 1, lab-2 to episode 5. */
export function fixtureData(data: CourseData = cloneData()): CourseData {
  data.labs = structuredClone(fixtureLabs)
  data.episodes = data.episodes.map((e) => ({
    ...e,
    labId: e.id === 1 ? 'lab-1' : e.id === 5 ? 'lab-2' : undefined,
  }))
  return data
}
