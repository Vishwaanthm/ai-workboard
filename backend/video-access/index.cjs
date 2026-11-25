// Hands a signed-in, enrolled learner a CloudFront signed-cookie pass for the lesson videos (/videos/*).
// POST /video-access behind an API Gateway JWT authorizer (Cognito ID token). Plain CommonJS with no
// dependencies, so the same text runs inline in infra/video-access.yaml (a test keeps the two identical).
// POST /video-access/clear needs no sign-in: it only expires the caller's own pass cookies (used by Log out).
// A denial is HTTP 200 {ok:false}: CloudFront turns 403 and 404 into index.html for the single-page site.
const { createSign } = require('node:crypto')
const b64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/=/g, '_').replace(/\//g, '~')
const groupsOf = (c) => {
  const g = c['cognito:groups']
  if (Array.isArray(g)) return g
  return typeof g === 'string' ? g.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean) : []
}
const reply = (statusCode, body, cookies) => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  cookies,
  body: JSON.stringify(body),
})
let cachedKey
const loadKey = async () => {
  if (cachedKey) return cachedKey
  const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager')
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: process.env.SECRET_ARN }))
  return (cachedKey = out.SecretString)
}
const COOKIES = ['CloudFront-Policy', 'CloudFront-Signature', 'CloudFront-Key-Pair-Id']
exports.makeHandler = (deps) => async (event) => {
  const env = deps.env
  if ((event?.rawPath || '').endsWith('/clear')) {
    return reply(200, { ok: true }, COOKIES.map((n) => `${n}=; Path=/videos; Secure; HttpOnly; SameSite=Lax; Max-Age=0`))
  }
  const c = event?.requestContext?.authorizer?.jwt?.claims
  if (!c || c.token_use !== 'id' || !c.sub) return reply(401, { ok: false, code: 'unauthorized' })
  if (env.REQUIRED_GROUP && !groupsOf(c).includes(env.REQUIRED_GROUP)) return reply(200, { ok: false, code: 'not_enrolled' })
  const ttl = Number(env.TTL_SECONDS) || 3600
  const policy = JSON.stringify({
    Statement: [
      {
        Resource: `https://${env.SITE_HOST}/videos/*`,
        Condition: { DateLessThan: { 'AWS:EpochTime': Math.floor(deps.now() / 1000) + ttl } },
      },
    ],
  })
  const sig = createSign('RSA-SHA1').update(policy).sign(await deps.key())
  const attrs = `; Path=/videos; Secure; HttpOnly; SameSite=Lax; Max-Age=${ttl}`
  return reply(
    200,
    { ok: true, expiresIn: ttl },
    [
      `CloudFront-Policy=${b64(policy)}${attrs}`,
      `CloudFront-Signature=${b64(sig)}${attrs}`,
      `CloudFront-Key-Pair-Id=${env.KEY_PAIR_ID}${attrs}`,
    ],
  )
}
exports.handler = exports.makeHandler({ env: process.env, now: Date.now, key: loadKey })
