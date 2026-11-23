// Single source of the model ids and ARNs the Bedrock lab may use. The IAM role policy, the session
// policy and the API all derive from this file, so they cannot drift apart.

export const REGION = 'ap-southeast-2'
export const HAIKU_HOME_REGION = 'ap-southeast-2'
export const HAIKU_MELBOURNE_REGION = 'ap-southeast-4'

export const NOVA_MODEL_IDS = Object.freeze([
  'amazon.nova-micro-v1:0',
  'amazon.nova-lite-v1:0',
  'amazon.nova-pro-v1:0',
])

export const HAIKU_FOUNDATION_MODEL_ID = 'anthropic.claude-haiku-5-5'
// System inference profiles. The au. profile routes to ap-southeast-2 and ap-southeast-4, the global.
// profile to any commercial region.
export const HAIKU_PROFILE_IDS = Object.freeze([
  'au.anthropic.claude-haiku-5-5',
  'global.anthropic.claude-haiku-5-5',
])

export const MODEL_SETS = Object.freeze(['nova', 'nova-haiku'])

export function isModelSet(value) {
  return typeof value === 'string' && MODEL_SETS.includes(value)
}

function assertAccountId(accountId) {
  if (typeof accountId !== 'string' || !/^\d{12}$/.test(accountId)) {
    throw new Error('accountId must be a 12 digit string')
  }
}

function assertModelSet(modelSet) {
  if (!isModelSet(modelSet)) throw new Error('modelSet must be "nova" or "nova-haiku"')
}

export function novaArns() {
  return NOVA_MODEL_IDS.map((id) => `arn:aws:bedrock:${REGION}::foundation-model/${id}`)
}

export function haikuProfileArns(accountId) {
  assertAccountId(accountId)
  return HAIKU_PROFILE_IDS.map((id) => `arn:aws:bedrock:${REGION}:${accountId}:inference-profile/${id}`)
}

// The three foundation-model ARNs that sit behind the Haiku profiles: the home region, Melbourne (au.
// profile) and the region-less form the global. profile evaluates against.
export function haikuBackingArns() {
  return [
    `arn:aws:bedrock:${HAIKU_HOME_REGION}::foundation-model/${HAIKU_FOUNDATION_MODEL_ID}`,
    `arn:aws:bedrock:${HAIKU_MELBOURNE_REGION}::foundation-model/${HAIKU_FOUNDATION_MODEL_ID}`,
    `arn:aws:bedrock:::foundation-model/${HAIKU_FOUNDATION_MODEL_ID}`,
  ]
}

// Every ARN the role policy lets the learner invoke (equals the NotResource list of the
// DenyInvokeNotOnList statement).
export function allowedInvokeArns({ accountId, modelSet }) {
  assertAccountId(accountId)
  assertModelSet(modelSet)
  if (modelSet === 'nova') return novaArns()
  return [...novaArns(), ...haikuProfileArns(accountId), ...haikuBackingArns()]
}

// The invoke resources of the session policy. The Haiku wildcard also covers the region-less ARN.
export function sessionInvokeResources({ accountId, modelSet }) {
  assertAccountId(accountId)
  assertModelSet(modelSet)
  if (modelSet === 'nova') return novaArns()
  return [
    ...novaArns(),
    ...haikuProfileArns(accountId),
    `arn:aws:bedrock:*::foundation-model/${HAIKU_FOUNDATION_MODEL_ID}`,
  ]
}
