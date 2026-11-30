// @vitest-environment node
// Offline checks of the learner-Lambda guard in infra/bedrock-labs.yaml. The function's real code runs here against a
// fake AWS SDK; nothing calls AWS.
import { describe, expect, it, vi } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const template = loadTemplate(new URL('../bedrock-labs.yaml', import.meta.url))
const R = template.Resources
const code = R.LabGuardFunction.Properties.Code.ZipFile

/** Loads the guard with a fake SDK. `functions` maps a name to its current settings; calls are recorded in `calls`. */
function load({ functions, putConcurrencyFails = false, limits = { MAX_MEMORY_MB: '512', MAX_TIMEOUT_SEC: '30', MAX_CONCURRENCY: '2' } }) {
  const calls = []
  class Command {
    constructor(input) {
      this.input = input
    }
  }
  const sdk = {
    LambdaClient: class {
      async send(command) {
        const kind = command.constructor.name
        calls.push([kind, command.input])
        const fn = functions[command.input.FunctionName]
        if (kind === 'GetFunctionConfigurationCommand') return { ...fn }
        if (kind === 'UpdateFunctionConfigurationCommand') {
          Object.assign(fn, command.input)
          return {}
        }
        if (kind === 'GetFunctionConcurrencyCommand') return fn.reserved === undefined ? {} : { ReservedConcurrentExecutions: fn.reserved }
        if (kind === 'PutFunctionConcurrencyCommand') {
          if (putConcurrencyFails) throw Object.assign(new Error('x'), { name: 'InvalidParameterValueException' })
          fn.reserved = command.input.ReservedConcurrentExecutions
          return {}
        }
        throw new Error(`unexpected ${kind}`)
      }
    },
  }
  for (const name of ['GetFunctionConfiguration', 'UpdateFunctionConfiguration', 'GetFunctionConcurrency', 'PutFunctionConcurrency']) {
    sdk[`${name}Command`] = { [`${name}Command`]: class extends Command {} }[`${name}Command`]
  }
  const exports = {}
  const env = { ...limits }
  new Function('require', 'exports', 'process', 'console', code)(() => sdk, exports, { env }, { log: vi.fn(), warn: vi.fn() })
  return { handler: exports.handler, calls }
}

const created = (name) => ({ detail: { eventName: 'CreateFunction20150331', responseElements: { functionName: name } } })

describe('guard behaviour', () => {
  it('puts a large, slow, unlimited function back inside the limits', async () => {
    const functions = { 'bedrock-demo-big': { MemorySize: 3008, Timeout: 900, EphemeralStorage: { Size: 10240 } } }
    const { handler } = load({ functions })
    const result = await handler(created('bedrock-demo-big'))
    expect(functions['bedrock-demo-big']).toMatchObject({
      MemorySize: 512,
      Timeout: 30,
      EphemeralStorage: { Size: 512 },
      reserved: 2,
    })
    expect(result.changes).toHaveLength(2)
  })

  it('changes nothing for a function that is already inside the limits (so its own update does not loop)', async () => {
    const functions = { 'bedrock-demo-ok': { MemorySize: 256, Timeout: 10, EphemeralStorage: { Size: 512 }, reserved: 1 } }
    const { handler, calls } = load({ functions })
    const result = await handler(created('bedrock-demo-ok'))
    expect(result.changes).toEqual([])
    expect(calls.map(([kind]) => kind)).toEqual(['GetFunctionConfigurationCommand', 'GetFunctionConcurrencyCommand'])
  })

  it('lowers a concurrency above the cap and sets one where there is none', async () => {
    const functions = { 'bedrock-demo-a': { MemorySize: 128, Timeout: 3, reserved: 50 }, 'bedrock-demo-b': { MemorySize: 128, Timeout: 3 } }
    const { handler } = load({ functions })
    await handler(created('bedrock-demo-a'))
    await handler(created('bedrock-demo-b'))
    expect(functions['bedrock-demo-a'].reserved).toBe(2)
    expect(functions['bedrock-demo-b'].reserved).toBe(2)
  })

  it('still limits memory and timeout when the account cannot spare reserved concurrency', async () => {
    const functions = { 'bedrock-demo-big': { MemorySize: 2048, Timeout: 300 } }
    const { handler } = load({ functions, putConcurrencyFails: true })
    const result = await handler(created('bedrock-demo-big'))
    expect(functions['bedrock-demo-big']).toMatchObject({ MemorySize: 512, Timeout: 30 })
    expect(result.changes).toHaveLength(1)
  })

  it('never touches a function that is not a learner function, or an event with no function name', async () => {
    const functions = { 'ai-workboard-lab-session': { MemorySize: 3008, Timeout: 900 } }
    const { handler, calls } = load({ functions })
    expect(await handler(created('ai-workboard-lab-session'))).toEqual({ skipped: true })
    expect(await handler({ detail: {} })).toEqual({ skipped: true })
    expect(await handler({})).toEqual({ skipped: true })
    expect(calls).toEqual([])
  })

  it('uses the limits it is given', async () => {
    const functions = { 'bedrock-demo-x': { MemorySize: 1024, Timeout: 60, reserved: 3 } }
    const { handler } = load({ functions, limits: { MAX_MEMORY_MB: '1024', MAX_TIMEOUT_SEC: '60', MAX_CONCURRENCY: '3' } })
    expect((await handler(created('bedrock-demo-x'))).changes).toEqual([])
  })
})

describe('guard resources', () => {
  it('fits in the 4096 characters CloudFormation allows for inline function code', () => {
    expect(code.length).toBeLessThan(4096)
  })

  it('is on by default, behind one switch, with the limits as parameters', () => {
    expect(template.Parameters.LimitLabFunctions.Default).toBe('true')
    expect(template.Conditions.LimitFunctions).toEqual({ 'Fn::Equals': [{ Ref: 'LimitLabFunctions' }, 'true'] })
    for (const name of ['LabGuardLogGroup', 'LabGuardRole', 'LabGuardFunction', 'LabGuardRule', 'LabGuardPermission']) {
      expect(R[name].Condition, name).toBe('LimitFunctions')
    }
    expect(template.Parameters.LabFunctionMaxMemoryMb.Default).toBe(512)
    expect(template.Parameters.LabFunctionMaxTimeoutSec.Default).toBe(30)
    expect(template.Parameters.LabFunctionMaxConcurrency.Default).toBe(2)
    expect(R.LabGuardFunction.Properties.Environment.Variables).toEqual({
      MAX_MEMORY_MB: { Ref: 'LabFunctionMaxMemoryMb' },
      MAX_TIMEOUT_SEC: { Ref: 'LabFunctionMaxTimeoutSec' },
      MAX_CONCURRENCY: { Ref: 'LabFunctionMaxConcurrency' },
    })
  })

  it('watches successful create and update calls for bedrock-demo-* functions only', () => {
    const pattern = R.LabGuardRule.Properties.EventPattern
    expect(pattern.detail.eventName).toEqual(['CreateFunction20150331', 'UpdateFunctionConfiguration20150331v2'])
    expect(pattern.detail.errorCode).toEqual([{ exists: false }])
    expect(pattern.detail.responseElements.functionName).toEqual([{ prefix: 'bedrock-demo-' }])
    expect(R.LabGuardRule.Properties.Targets[0].Arn).toEqual({ 'Fn::GetAtt': ['LabGuardFunction', 'Arn'] })
    expect(R.LabGuardPermission.Properties).toMatchObject({
      Action: 'lambda:InvokeFunction',
      Principal: 'events.amazonaws.com',
      SourceArn: { 'Fn::GetAtt': ['LabGuardRule', 'Arn'] },
    })
  })

  it('may only read and limit tagged learner functions, and write its own log', () => {
    const statements = R.LabGuardRole.Properties.Policies[0].PolicyDocument.Statement
    const limit = statements.find((s) => s.Sid === 'LimitTaggedLearnerFunctions')
    expect(limit.Action.sort()).toEqual([
      'lambda:GetFunctionConcurrency',
      'lambda:GetFunctionConfiguration',
      'lambda:PutFunctionConcurrency',
      'lambda:UpdateFunctionConfiguration',
    ])
    expect(JSON.stringify(limit.Resource)).toContain('function:bedrock-demo-*')
    expect(limit.Condition).toEqual({ StringEquals: { 'aws:ResourceTag/lab': 'bedrock-lab' } })
    for (const s of statements) {
      expect(JSON.stringify(s.Action)).not.toMatch(/\*/)
      expect(s.Effect).toBe('Allow')
    }
  })

  it('cannot be undone by a learner: the learner role has no right to change concurrency', () => {
    const learnerLambda = JSON.stringify(R.LearnerLambdaPolicy.Properties.PolicyDocument)
    expect(learnerLambda).not.toContain('PutFunctionConcurrency')
    expect(learnerLambda).not.toContain('DeleteFunctionConcurrency')
  })
})
