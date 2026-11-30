// @vitest-environment node
// Guards the recorded IAM policy simulation (infra/test/simulation-cases.json). The simulation itself ran against
// AWS with SimulateCustomPolicy (read only). These tests are offline: they check that what AWS answered matches
// what the policy author intended, that the recording belongs to the policy files as they are now, and that the
// case list covers the rules that matter. If you edit infra/policies/*.json, run the simulation again.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CASES_PATH, buildRequest, isAllowed, policiesFor, policyFingerprint } from './simulation.mjs'

const data = JSON.parse(readFileSync(new URL(`../../${CASES_PATH}`, import.meta.url), 'utf8'))
const byId = (id) => data.cases.find((c) => c.id === id)

describe('recorded policy simulation', () => {
  it('has at least 49 cases with unique ids', () => {
    expect(data.cases.length).toBeGreaterThanOrEqual(49)
    expect(new Set(data.cases.map((c) => c.id)).size).toBe(data.cases.length)
  })

  it('has an AWS answer for every case, and every answer is the intended one', () => {
    for (const c of data.cases) {
      expect(c.aws?.decision, `${c.id} has no recorded answer`).toBeTruthy()
      expect(isAllowed(c.aws.decision), `${c.id}: AWS said ${c.aws.decision}, intended ${c.expect}`).toBe(
        c.expect === 'allowed',
      )
    }
  })

  it('was recorded against the policy files as they are now', () => {
    expect(data.run?.ranAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(
      {
        rolePolicySha256: data.run.rolePolicySha256,
        lambdaPolicySha256: data.run.lambdaPolicySha256,
        sessionTemplateSha256: data.run.sessionTemplateSha256,
      },
      'a policy file changed after the simulation: run it again and record it (infra/README.md, Validation evidence)',
    ).toEqual(policyFingerprint())
  })

  it('covers allows, implicit denies and explicit denies, for both model sets and the session policy', () => {
    const decisions = new Set(data.cases.map((c) => c.aws.decision))
    expect(decisions).toEqual(new Set(['allowed', 'implicitDeny', 'explicitDeny']))
    expect(new Set(data.cases.map((c) => c.set))).toEqual(new Set(['nova', 'nova-haiku']))
    expect(new Set(data.cases.map((c) => c.session))).toEqual(new Set(['none', 'valid', 'expired']))
  })

  it('covers the rules the lab depends on', () => {
    const must = {
      'nova-micro-invoke': 'allowed',
      'nova-premier-not-listed': 'explicitDeny',
      'nova-set-no-haiku-profile': 'explicitDeny',
      'haiku-au-profile': 'allowed',
      'haiku-backing-direct-no-profile': 'explicitDeny',
      'guardrail-create-tagged': 'allowed',
      'guardrail-create-untagged': 'implicitDeny',
      'guardrail-retag-admin-guardrail': 'explicitDeny',
      'guardrail-untag': 'explicitDeny',
      'off-limits-create-agent': 'explicitDeny',
      'off-limits-create-knowledge-base': 'explicitDeny',
      'off-limits-provisioned-throughput': 'explicitDeny',
      'off-limits-customization-job': 'explicitDeny',
      'off-limits-model-import': 'explicitDeny',
      'off-limits-invocation-logging': 'explicitDeny',
      'other-service-iam': 'explicitDeny',
      'other-service-sts': 'explicitDeny',
      'session-nova-micro': 'allowed',
      'session-nova-micro-expired': 'explicitDeny',
      'session-create-agent': 'explicitDeny',
    }
    for (const [id, decision] of Object.entries(must)) expect(byId(id)?.aws.decision, id).toBe(decision)
  })
})

describe('simulation request builder', () => {
  const policies = policiesFor(data)

  it('builds a valid request for every case', () => {
    for (const c of data.cases) {
      const r = buildRequest(c, data, policies)
      expect(r.ActionNames).toEqual([c.action])
      expect(r.ResourceArns).toHaveLength(1)
      expect(r.PolicyInputList).toHaveLength(2)
      for (const doc of r.PolicyInputList) expect(JSON.parse(doc).Version).toBe('2012-10-17')
      expect(Boolean(r.PermissionsBoundaryPolicyInputList), c.id).toBe(c.session !== 'none')
    }
  })

  it('always passes the Lambda lab managed policy with the inline policy, whichever model set', () => {
    for (const c of data.cases) {
      const r = buildRequest(c, data, policies)
      expect(r.PolicyInputList[1], c.id).toBe(policies.lambda)
    }
    expect(policies.lambda).toMatch(/DenyRetagForeignLambda/)
  })

  it('runs the nova set without any Haiku statement and the full set with them', () => {
    expect(policies.nova).not.toMatch(/claude-haiku/)
    expect(policies['nova-haiku']).toMatch(/claude-haiku/)
  })

  it('puts the logical expiry into the session policy and the clock into the context', () => {
    expect(policies.session).toContain(data.sessionTimes.expiresAt)
    expect(policies.session).not.toContain('__EXPIRES_AT__')
    const valid = buildRequest(byId('session-nova-micro'), data, policies)
    const expired = buildRequest(byId('session-nova-micro-expired'), data, policies)
    const time = (r) => r.ContextEntries.find((e) => e.ContextKeyName === 'aws:CurrentTime')
    expect(time(valid)).toMatchObject({ ContextKeyType: 'date', ContextKeyValues: [data.sessionTimes.valid] })
    expect(time(expired).ContextKeyValues).toEqual([data.sessionTimes.expired])
  })

  it('sends tag keys as a string list and rejects unknown aliases', () => {
    const r = buildRequest(byId('guardrail-create-tagged'), data, policies)
    expect(r.ContextEntries.find((e) => e.ContextKeyName === 'aws:TagKeys')).toMatchObject({
      ContextKeyType: 'stringList',
      ContextKeyValues: ['lab', 'learner'], // a guardrail is created with the lab tag AND the learner's own code
    })
    expect(() => buildRequest({ ...byId('nova-micro-invoke'), res: 'nope' }, data, policies)).toThrow(/unknown resource/)
    expect(() => buildRequest({ ...byId('nova-micro-invoke'), ctx: ['nope'] }, data, policies)).toThrow(/unknown context/)
  })
})
