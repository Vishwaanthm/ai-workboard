// @vitest-environment node
// index.mjs is the only file that knows the real AWS SDK. Importing it must be safe (SDK loads lazily),
// and with no environment it must fail closed without touching AWS.
import { describe, expect, it } from 'vitest'
import { defaultDeps, handler } from '../index.mjs'
import { makeEvent } from './helpers.mjs'

describe('Lambda entry', () => {
  it('exports an async handler', () => {
    expect(typeof handler).toBe('function')
  })

  it('wires the dependencies the handler needs', () => {
    const deps = defaultDeps({})
    expect(Object.keys(deps).sort()).toEqual(['config', 'ddb', 'fetch', 'log', 'now', 'random', 'sts'])
    expect(Object.keys(deps.ddb).sort()).toEqual(['deleteItem', 'getItem', 'putItem', 'transactWriteItems', 'updateItem'])
    expect(deps.random(4)).toHaveLength(4)
    expect(Number.isInteger(deps.now())).toBe(true)
  })

  it('answers 500 internal_error for an empty environment, without any AWS call', async () => {
    const lines = []
    const original = console.log
    console.log = (line) => lines.push(line)
    try {
      const res = await handler(makeEvent())
      expect(res.statusCode).toBe(500)
      expect(JSON.parse(res.body).error).toBe('internal_error')
    } finally {
      console.log = original
    }
    // An object, not a string: the metric filters read $.message.decision (see infra template test).
    expect(typeof lines[0]).toBe('object')
    expect(lines[0]).toMatchObject({ decision: 'internal_error', status: 500, errorName: 'ConfigError' })
  })

  it('logs an object, so the Lambda JSON log format nests it under message', () => {
    const lines = []
    const original = console.log
    console.log = (...args) => lines.push(args)
    try {
      defaultDeps({}).log('{"decision":"capacity","status":429,"tokenUtilization":12}')
    } finally {
      console.log = original
    }
    expect(lines).toEqual([[{ decision: 'capacity', status: 429, tokenUtilization: 12 }]])
  })
})
