// Response helpers and the stable error table. Messages are short English text with no internals, so
// nothing sensitive can leak through them. CORS headers are NOT added here: the HTTP API CORS setting in
// the template adds them and answers the preflight.

export const RESPONSE_HEADERS = Object.freeze({
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
})

export const ERRORS = Object.freeze({
  bad_request: { status: 400, message: 'The request was not valid. Please try again.' },
  unauthorized: { status: 401, message: 'Please sign in again.' },
  email_not_verified: { status: 403, message: 'Please verify your email address, then try again.' },
  not_enrolled: { status: 403, message: 'Your account is not enrolled in the labs yet. Please ask your course admin.' },
  duplicate_request: { status: 409, message: 'That request was already received. Please try again.' },
  session_ending: { status: 409, message: 'Your lab session is about to end. Please start a new one after it ends.' },
  daily_limit: { status: 429, message: 'You have used all lab sessions for today. Please try again tomorrow.' },
  capacity: { status: 429, message: 'The lab is full for today. Please try again tomorrow.' },
  too_many_links: { status: 429, message: 'Too many links requested. Please wait a moment and try again.' },
  internal_error: { status: 500, message: 'Something went wrong. Please try again.' },
  lab_unavailable: { status: 502, message: 'The lab is not available right now. Please try again.' },
  labs_disabled: { status: 503, message: 'Console labs are switched off right now.' },
})

export function jsonResponse(statusCode, body) {
  return { statusCode, headers: { ...RESPONSE_HEADERS }, body: JSON.stringify(body) }
}

// Error carrying a stable code. `extra` is copied to the body (retryAfterSeconds, expiresAt,
// remainingSeconds only).
export class LabError extends Error {
  constructor(code, extra = {}) {
    super(code)
    this.name = 'LabError'
    this.code = code
    this.extra = extra
  }
}

const EXTRA_FIELDS = ['retryAfterSeconds', 'expiresAt', 'remainingSeconds']

export function errorResponse(code, extra = {}) {
  const known = ERRORS[code] ? code : 'internal_error'
  const { status, message } = ERRORS[known]
  const body = { error: known, message }
  for (const field of EXTRA_FIELDS) {
    if (extra[field] !== undefined) body[field] = extra[field]
  }
  return jsonResponse(status, body)
}
