// Test helper: small pure functions over IAM policy documents.
import { readFileSync } from 'node:fs'

export const REPO = new URL('../../', import.meta.url)
export const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, REPO), 'utf8'))

/** The statements that exist only when Claude Haiku 5.5 is switched on (spec section 6.1). */
export const HAIKU_SIDS = [
  'InvokeHaikuProfiles',
  'InvokeHaikuAuBacking',
  'InvokeHaikuGlobalBackingHome',
  'InvokeHaikuGlobalBackingAnyRegion',
  'DenyHaikuBackingWithoutProfile',
]

export const toArray = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v])

/** The ModelSet=nova variant of the full role policy, derived exactly as the spec describes. */
export function novaVariant(fullPolicy) {
  const copy = structuredClone(fullPolicy)
  copy.Statement = copy.Statement.filter((s) => !HAIKU_SIDS.includes(s.Sid))
  for (const s of copy.Statement) {
    if (s.Sid === 'DenyInvokeNotOnList') {
      s.NotResource = s.NotResource.filter((arn) => !arn.includes('claude-haiku-5-5'))
    }
  }
  return copy
}

export function statementBySid(policy, sid) {
  return policy.Statement.find((s) => s.Sid === sid)
}

export const allowStatements = (policy) => policy.Statement.filter((s) => s.Effect === 'Allow')

/** Union of every action named in an Allow statement. */
export function allowActions(policy) {
  return new Set(allowStatements(policy).flatMap((s) => toArray(s.Action)))
}

/** Minified length the way IAM counts it: no whitespace outside strings. */
export const minifiedLength = (doc) => JSON.stringify(doc).length
