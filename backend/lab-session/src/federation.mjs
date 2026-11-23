// AWS sign-in federation: exchange the temporary credentials for a one-time console link.
// The host is fixed in code (no SSRF surface). The credentials, the sign-in token and the URL are never
// logged and never placed in an error message.

import { FEDERATION_ENDPOINT, FEDERATION_TIMEOUT_MS } from './config.mjs'
import { LabError } from './http.mjs'

// `fetch` is injected. method is "POST" (default) or "GET". SessionDuration is never sent: it fails
// with chained (role-assumed) credentials.
export async function getSigninToken({ fetch, credentials, method = 'POST', timeoutMs = FEDERATION_TIMEOUT_MS }) {
  const session = JSON.stringify({
    sessionId: credentials.accessKeyId,
    sessionKey: credentials.secretAccessKey,
    sessionToken: credentials.sessionToken,
  })
  const query = `Action=getSigninToken&Session=${encodeURIComponent(session)}`
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const res =
      method === 'GET'
        ? await fetch(`${FEDERATION_ENDPOINT}?${query}`, { method: 'GET', signal, redirect: 'error' })
        : await fetch(FEDERATION_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: query,
            signal,
            redirect: 'error',
          })
    if (!res || res.ok !== true) throw new Error('federation status')
    const json = await res.json()
    const token = json?.SigninToken
    if (typeof token !== 'string' || token.length === 0) throw new Error('federation body')
    return token
  } catch {
    // Dropped on purpose: a thrown error from the GET form can contain the credentials.
    throw new LabError('lab_unavailable')
  }
}

export function buildLoginUrl({ signinToken, issuer, destination }) {
  return (
    `${FEDERATION_ENDPOINT}?Action=login` +
    `&Issuer=${encodeURIComponent(issuer)}` +
    `&Destination=${encodeURIComponent(destination)}` +
    `&SigninToken=${encodeURIComponent(signinToken)}`
  )
}
