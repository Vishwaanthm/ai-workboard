#!/usr/bin/env node
// Writes quizzes.json from src/data/quizzes.ts, so the journey tests answer the real questions with the real answers.
//   node scripts/e2e/export_quizzes.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(resolve(here, '../../src/data/quizzes.ts'), 'utf8')
// quizzes.ts is plain data: drop the type import and annotations, then evaluate it.
const js = source
  .replace(/^import type[^\n]*\n/m, '')
  .replace(/export const IS_PLACEHOLDER = (true|false)/, '')
  .replace('export const quizzes: Quiz[] =', 'const quizzes =')
const quizzes = new Function(`${js}; return quizzes;`)()
if (!Array.isArray(quizzes) || quizzes.length === 0) throw new Error('could not read the quizzes from src/data/quizzes.ts')
writeFileSync(resolve(here, 'quizzes.json'), JSON.stringify(quizzes))
console.log(`quizzes.json: ${quizzes.length} quizzes, ${quizzes.reduce((n, q) => n + q.questions.length, 0)} questions`)
