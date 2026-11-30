// @vitest-environment node
// Offline checks of the sign-in template (infra/cognito.yaml). Nothing here calls AWS.
import { describe, expect, it } from 'vitest'
import { loadTemplate } from './cfn-schema.mjs'

const cognito = loadTemplate(new URL('../cognito.yaml', import.meta.url))
const client = cognito.Resources.WebClient.Properties

describe('cognito.yaml', () => {
  it('keeps the ID token short, because the lab and video services trust its group until it expires', () => {
    expect(client.TokenValidityUnits.IdToken).toBe('hours')
    expect(client.IdTokenValidity).toBeGreaterThanOrEqual(1)
    expect(client.IdTokenValidity).toBeLessThanOrEqual(2)
  })

  it('does not trust localhost as a return address unless a development address is passed', () => {
    const dev = cognito.Parameters.DevUrl
    expect(dev.Default).toBe('')
    const allowed = new RegExp(dev.AllowedPattern)
    expect(allowed.test('')).toBe(true)
    expect(allowed.test('http://localhost:5173/')).toBe(true)
    expect(allowed.test('http://evil.example/')).toBe(false)
    expect(allowed.test('https://localhost:5173/')).toBe(false)
    expect(cognito.Conditions.HasDevUrl).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'DevUrl' }, ''] }] })
    // Both lists add the development address only under that condition.
    for (const list of [client.CallbackURLs, client.LogoutURLs]) {
      const devItems = list.filter((item) => JSON.stringify(item).includes('DevUrl'))
      expect(devItems).toHaveLength(1)
      expect(devItems[0]['Fn::If'][0]).toBe('HasDevUrl')
      expect(devItems[0]['Fn::If'][2]).toEqual({ Ref: 'AWS::NoValue' })
    }
  })

  it('can send its emails through SES, and uses Cognito\'s own sender until that is set up', () => {
    const pool = cognito.Resources.UserPool.Properties
    expect(cognito.Parameters.SesSourceArn.Default).toBe('')
    expect(cognito.Parameters.SesFromAddress.Default).toBe('')
    expect(cognito.Conditions.UseSes).toEqual({
      'Fn::And': [
        { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'SesSourceArn' }, ''] }] },
        { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'SesFromAddress' }, ''] }] },
      ],
    })
    expect(pool.EmailConfiguration['Fn::If']).toEqual([
      'UseSes',
      { EmailSendingAccount: 'DEVELOPER', SourceArn: { Ref: 'SesSourceArn' }, From: { Ref: 'SesFromAddress' } },
      { Ref: 'AWS::NoValue' },
    ])
    const arn = new RegExp(cognito.Parameters.SesSourceArn.AllowedPattern)
    expect(arn.test('')).toBe(true)
    expect(arn.test('arn:aws:ses:ap-southeast-2:123456789012:identity/no-reply@example.com')).toBe(true)
    expect(arn.test('arn:aws:s3:::bucket')).toBe(false)
    const from = new RegExp(cognito.Parameters.SesFromAddress.AllowedPattern)
    for (const ok of ['', 'no-reply@example.com', 'AI Workboard <no-reply@example.com>']) expect(from.test(ok), ok).toBe(true)
    for (const bad of ['not an address', 'a@b', 'x <y>']) expect(from.test(bad), bad).toBe(false)
    expect(cognito.Rules.SesNeedsAFromAddress.RuleCondition).toEqual({ 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'SesSourceArn' }, ''] }] })
  })

  it('uses the authorization code flow with no client secret', () => {
    expect(client.AllowedOAuthFlows).toEqual(['code'])
    expect(client.GenerateSecret).toBe(false)
  })
})
