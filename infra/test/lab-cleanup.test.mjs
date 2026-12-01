// @vitest-environment node
// Offline checks of the ended-lab cleanup in infra/bedrock-labs.yaml. The function's real code runs here against a
// fake AWS SDK; nothing calls AWS.
import { describe, expect, it, vi } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const template = loadTemplate(new URL('../bedrock-labs.yaml', import.meta.url))
const R = template.Resources
const code = R.LabCleanupFunction.Properties.Code.ZipFile

const KEY_A = 'a'.repeat(32) // a learner with a live session
const KEY_B = 'b'.repeat(32) // a learner whose lab ended
const NOW = Date.now() / 1000

/**
 * Loads the cleanup with a fake SDK. `functions` = [{ name, tags }], `guardrails` = [{ id, name, tags }],
 * `active` maps a learner key to its ACTIVE row's expiresAt (a number, or null for a row with no readable expiry).
 */
function load({ functions = [], guardrails = [], active = {}, failDelete = [] }) {
  const calls = []
  class Command {
    constructor(input) {
      this.input = input
    }
  }
  const named = (n) => ({ [n]: class extends Command {} })[n]
  const handlers = {
    ListFunctionsCommand: () => ({
      Functions: functions.map((f) => ({ FunctionName: f.name, FunctionArn: `arn:fn:${f.name}` })),
    }),
    ListTagsCommand: (i) => ({ Tags: functions.find((f) => `arn:fn:${f.name}` === i.Resource)?.tags ?? {} }),
    DeleteFunctionCommand: (i) => {
      if (failDelete.includes(i.FunctionName)) throw Object.assign(new Error('x'), { name: 'ResourceConflictException' })
      return {}
    },
    DeleteLogGroupCommand: () => {
      throw Object.assign(new Error('x'), { name: 'ResourceNotFoundException' })
    },
    ListGuardrailsCommand: () => ({ guardrails: guardrails.map((g) => ({ id: g.id, name: g.name, arn: `arn:gr:${g.id}` })) }),
    ListTagsForResourceCommand: (i) => ({
      tags: Object.entries(guardrails.find((g) => `arn:gr:${g.id}` === i.resourceARN)?.tags ?? {}).map(([key, value]) => ({ key, value })),
    }),
    DeleteGuardrailCommand: () => ({}),
    GetItemCommand: (i) => {
      const key = i.Key.pk.S.slice(2)
      if (!(key in active)) return {}
      return { Item: { pk: i.Key.pk, expiresAt: active[key] === null ? {} : { N: String(active[key]) } } }
    },
  }
  const send = async (command) => {
    const kind = command.constructor.name
    calls.push([kind, command.input])
    return handlers[kind](command.input)
  }
  const client = class {
    send = send
  }
  const sdk = {}
  for (const name of Object.keys(handlers)) sdk[name] = named(name)
  for (const name of ['LambdaClient', 'CloudWatchLogsClient', 'BedrockClient', 'DynamoDBClient']) sdk[name] = client
  const exports = {}
  const warn = vi.fn()
  new Function('require', 'exports', 'process', 'console', code)(() => sdk, exports, { env: { TABLE_NAME: 'usage' } }, { log: vi.fn(), warn })
  return { handler: exports.handler, calls, warn }
}

const ok = { lab: 'bedrock-lab' }
const deletedNames = (calls, kind, field) => calls.filter(([k]) => k === kind).map(([, i]) => i[field])

describe('cleanup behaviour', () => {
  it("deletes an ended learner's tagged function, its log group and its tagged guardrail", async () => {
    const { handler, calls } = load({
      functions: [{ name: `bedrock-demo-${KEY_B}-hello`, tags: ok }],
      guardrails: [{ id: 'g1', name: 'mine', tags: { ...ok, learner: KEY_B } }],
    })
    const result = await handler()
    expect(result).toEqual({ functions: [`bedrock-demo-${KEY_B}-hello`], guardrails: ['mine'] })
    expect(deletedNames(calls, 'DeleteFunctionCommand', 'FunctionName')).toEqual([`bedrock-demo-${KEY_B}-hello`])
    expect(deletedNames(calls, 'DeleteLogGroupCommand', 'logGroupName')).toEqual([`/aws/lambda/bedrock-demo-${KEY_B}-hello`])
    expect(deletedNames(calls, 'DeleteGuardrailCommand', 'guardrailIdentifier')).toEqual(['g1'])
  })

  it('keeps everything of a learner whose session is still live', async () => {
    const { handler, calls } = load({
      functions: [{ name: `bedrock-demo-${KEY_A}-hello`, tags: ok }],
      guardrails: [{ id: 'g1', name: 'mine', tags: { ...ok, learner: KEY_A } }],
      active: { [KEY_A]: NOW + 1800 },
    })
    expect(await handler()).toEqual({ functions: [], guardrails: [] })
    expect(calls.some(([k]) => k.startsWith('Delete'))).toBe(false)
  })

  it('treats an expired ACTIVE row as ended, and a row with no readable expiry as live', async () => {
    const expired = load({ functions: [{ name: `bedrock-demo-${KEY_B}-x`, tags: ok }], active: { [KEY_B]: NOW - 10 } })
    expect((await expired.handler()).functions).toHaveLength(1)
    const unsure = load({ functions: [{ name: `bedrock-demo-${KEY_B}-x`, tags: ok }], active: { [KEY_B]: null } })
    expect((await unsure.handler()).functions).toHaveLength(0)
  })

  it('never touches what is not a tagged lab resource', async () => {
    const { handler, calls } = load({
      functions: [
        { name: 'ai-workboard-video-pass', tags: ok }, // not a learner name
        { name: 'bedrock-demo-123', tags: ok }, // no 32-hex learner code
        { name: `bedrock-demo-${KEY_B}-untagged`, tags: {} }, // right name, no lab tag
        { name: `bedrock-demo-${KEY_B}-wrongtag`, tags: { lab: 'other' } },
      ],
      guardrails: [
        { id: 'g1', name: 'other-project', tags: {} },
        { id: 'g2', name: 'no-learner', tags: ok },
        { id: 'g3', name: 'bad-learner', tags: { ...ok, learner: 'not-a-code' } },
        { id: 'g4', name: 'no-lab-tag', tags: { learner: KEY_B } },
      ],
    })
    expect(await handler()).toEqual({ functions: [], guardrails: [] })
    expect(calls.some(([k]) => k.startsWith('Delete'))).toBe(false)
  })

  it('carries on after one deletion fails and logs it', async () => {
    const { handler, warn } = load({
      functions: [
        { name: `bedrock-demo-${KEY_B}-one`, tags: ok },
        { name: `bedrock-demo-${KEY_B}-two`, tags: ok },
      ],
      failDelete: [`bedrock-demo-${KEY_B}-one`],
    })
    expect((await handler()).functions).toEqual([`bedrock-demo-${KEY_B}-two`])
    expect(warn).toHaveBeenCalledOnce()
  })
})

// The scheduled runs reuse one warm container, so state kept between runs would carry a stale "live or ended" answer.
// Each test loads the handler ONCE and runs it twice, changing the world in between.
describe('cleanup in a warm container (state is per run)', () => {
  it("does not delete a learner's new lab work because an earlier run saw them as ended", async () => {
    const name = `bedrock-demo-${KEY_B}-again`
    const functions = [{ name, tags: ok }]
    const active = {}
    const { handler, calls } = load({ functions, active })
    expect((await handler()).functions).toEqual([name]) // run 1: no session, leftovers are removed
    calls.length = 0
    active[KEY_B] = NOW + 1800 // the learner starts a new lab and creates the function again
    expect(await handler()).toEqual({ functions: [], guardrails: [] }) // run 2 must read the new session
    expect(calls.some(([k]) => k.startsWith('Delete'))).toBe(false)
  })

  it("removes an ended learner's leftovers although an earlier run saw them as live", async () => {
    const name = `bedrock-demo-${KEY_B}-old`
    const functions = [{ name, tags: ok }]
    const active = { [KEY_B]: NOW + 1800 }
    const { handler } = load({ functions, active })
    expect((await handler()).functions).toEqual([]) // run 1: live, kept
    active[KEY_B] = NOW - 10 // the session has ended since
    expect((await handler()).functions).toEqual([name])
  })

  it('still reads each learner only once within one run', async () => {
    const { handler, calls } = load({
      functions: [
        { name: `bedrock-demo-${KEY_A}-one`, tags: ok },
        { name: `bedrock-demo-${KEY_A}-two`, tags: ok },
      ],
      guardrails: [{ id: 'g1', name: 'mine', tags: { ...ok, learner: KEY_A } }],
      active: { [KEY_A]: NOW + 1800 },
    })
    await handler()
    expect(calls.filter(([k]) => k === 'GetItemCommand')).toHaveLength(1)
  })
})

describe('cleanup wiring', () => {
  it('fits the 4096-byte inline limit', () => {
    expect(Buffer.byteLength(code)).toBeLessThan(4096)
  })

  it('runs every 15 minutes, and only when CleanupEndedLabs is true', () => {
    expect(R.LabCleanupRule.Properties.ScheduleExpression).toBe('rate(15 minutes)')
    expect(template.Parameters.CleanupEndedLabs.Default).toBe('true')
    for (const id of ['LabCleanupLogGroup', 'LabCleanupRole', 'LabCleanupFunction', 'LabCleanupRule', 'LabCleanupPermission']) {
      expect(R[id].Condition).toBe('CleanupLabs')
    }
  })

  it('may delete only tagged lab functions and guardrails, never with a wildcard action', () => {
    const statements = R.LabCleanupRole.Properties.Policies[0].PolicyDocument.Statement
    for (const s of statements) {
      for (const action of [].concat(s.Action)) expect(action).not.toMatch(/\*/)
      expect(s.Effect).toBe('Allow')
    }
    const byAction = (action) => statements.find((s) => [].concat(s.Action).includes(action))
    for (const action of ['lambda:DeleteFunction', 'bedrock:DeleteGuardrail']) {
      expect(byAction(action).Condition).toEqual({ StringEquals: { 'aws:ResourceTag/lab': 'bedrock-lab' } })
    }
    expect(JSON.stringify(byAction('lambda:DeleteFunction').Resource)).toContain('function:bedrock-demo-*')
    expect(JSON.stringify(byAction('logs:DeleteLogGroup').Resource)).toContain('/aws/lambda/bedrock-demo-*')
    // The only wildcard resources are the two list calls, which IAM cannot narrow.
    const wide = statements.filter((s) => s.Resource === '*').map((s) => s.Action)
    expect(wide).toEqual(['lambda:ListFunctions', 'bedrock:ListGuardrails'])
  })
})

describe('lab-only budget', () => {
  it('counts only BudgetService when it is set, and the whole account when it is empty', () => {
    expect(template.Parameters.BudgetService.Default).toBe('')
    const filters = R.MonthlyBudget.Properties.Budget.CostFilters
    expect(filters).toEqual({
      'Fn::If': ['HasBudgetService', { Service: [{ Ref: 'BudgetService' }] }, { Ref: 'AWS::NoValue' }],
    })
    expect(template.Conditions.HasBudgetService).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'BudgetService' }, ''] }] })
  })
})
