// The only allowed log fields. One JSON line per request. Every value is checked against a strict shape,
// so even a careless caller cannot put an email, a token, a URL or a credential in a log line.

const DECISIONS = new Set([
  'issued',
  'ended',
  'status',
  'labs_disabled',
  'bad_request',
  'unauthorized',
  'email_not_verified',
  'not_enrolled',
  'duplicate_request',
  'session_ending',
  'daily_limit',
  'capacity',
  'too_many_links',
  'lab_unavailable',
  'internal_error',
])

const MODES = new Set(['new', 'remint', 'end', 'status'])
const REQUEST_ID = /^[A-Za-z0-9_=-]{1,64}$/
const HEX8 = /^[0-9a-f]{8}$/
const ERROR_NAME = /^[A-Za-z]{1,64}$/

export const LOG_FIELDS = Object.freeze([
  'decision',
  'status',
  'mode',
  'requestId',
  'learnerPrefix',
  'sessionId',
  'tokenUtilization',
  'errorName',
  'rollbackFailed',
])

function pick(value, test) {
  return test(value) ? value : null
}

export function buildLogRecord(fields) {
  const f = fields ?? {}
  return {
    decision: pick(f.decision, (v) => DECISIONS.has(v)) ?? 'internal_error',
    status: pick(f.status, (v) => Number.isInteger(v) && v >= 100 && v <= 599),
    mode: pick(f.mode, (v) => MODES.has(v)),
    requestId: pick(f.requestId, (v) => typeof v === 'string' && REQUEST_ID.test(v)),
    learnerPrefix: pick(f.learnerPrefix, (v) => typeof v === 'string' && HEX8.test(v)),
    sessionId: pick(f.sessionId, (v) => typeof v === 'string' && HEX8.test(v)),
    tokenUtilization: pick(f.tokenUtilization, (v) => typeof v === 'number' && Number.isFinite(v)),
    // Class name of an unexpected error only (never the message).
    errorName: pick(f.errorName, (v) => typeof v === 'string' && ERROR_NAME.test(v)),
    // true only when an undo after a failed issue did not work (a counter or mint stayed charged).
    rollbackFailed: f.rollbackFailed === true ? true : null,
  }
}

// `sink(line)` receives one JSON string.
export function createLogger(sink) {
  return (fields) => {
    try {
      sink(JSON.stringify(buildLogRecord(fields)))
    } catch {
      // Logging must never break a request.
    }
  }
}
