# lab-session Lambda

`POST /lab/session` for the Bedrock console lab. A signed-in learner clicks Start lab. The Lambda assumes the
restricted LearnerLab role through STS (with a session policy), trades the credentials at the AWS sign-in
federation endpoint for a one-time console link, and returns the link plus the session end time.

Local only for now: nothing here has been deployed, and the tests never call AWS or Bedrock.

Turning the feature on needs three things besides deploying the stack (details in `infra/README.md`, "After the first
deploy"): the Cognito group named in `REQUIRED_GROUP` (default `lab-learners`) must exist and contain the learner,
who then signs in again, or every start answers 403 `not_enrolled`; the site must be built with
`VITE_LAB_API_URL=<ApiUrl>`; and the Bedrock lab in `src/data/labs.ts` must set `consoleLab: 'bedrock'`, or the Start
lab panel is never shown.

## Layout

| File | What it does |
|---|---|
| `index.mjs` | Lambda entry. The only file that knows the real AWS SDK (loaded lazily on first use). |
| `src/handler.mjs` | `createHandler({ sts, ddb, fetch, now, random, config, log })`. The whole request flow. |
| `src/config.mjs` | Constants and the environment reader (fails closed on a bad value). |
| `src/models.mjs` | Single source of model ids and ARNs. |
| `src/sessionPolicy.mjs` | Builds the inline session policy (whitelist plus a time Deny). |
| `src/sessionRules.mjs` | Pure decisions: new, re-mint or session ending; DurationSeconds; UTC day maths. |
| `src/identity.mjs` | Claims check, learner hash, role session name, session tags. |
| `src/sts.mjs` | AssumeRole input and result handling. |
| `src/federation.mjs` | `getSigninToken` (POST or GET) and the login URL. Fixed host. |
| `src/store.mjs` | Every DynamoDB operation. |
| `src/http.mjs` | Response helpers and the stable error table. |
| `src/logger.mjs` | The only allowed log fields. |

No npm dependencies. The AWS SDK v3 clients (`@aws-sdk/client-sts`, `@aws-sdk/client-dynamodb`) come with the
`nodejs22.x` runtime.

## Request and response

Request headers: `Authorization: Bearer <Cognito ID token>` (checked by the API Gateway JWT authorizer, and the
Lambda also requires `token_use = id`) and `Idempotency-Key: <UUID v4>`, new for every click. The body is ignored
(at most 1 KB). The client cannot choose a model, role, region, duration, tags or destination.

Success (200): `url` (secret, valid 15 minutes), `expiresAt` (logical session end, never extended),
`remainingSeconds`, `linkValidSeconds` (900), `sessionId` (the role session name), `reused`, `modelSet`, `region`.

Errors: `{ "error": "<code>", "message": "...", "retryAfterSeconds"?, "expiresAt"?, "remainingSeconds"? }`

| HTTP | error | When |
|---|---|---|
| 400 | `bad_request` | Missing or invalid `Idempotency-Key`, body over 1 KB, wrong method |
| 401 | `unauthorized` | Claims missing, not an ID token, or a bad `sub` |
| 403 | `email_not_verified` | `email_verified` is not true on a pool user (when `REQUIRE_EMAIL_VERIFIED=true`). Federated Google and Microsoft tokens carry an `identities` claim and are exempt |
| 403 | `not_enrolled` | The token has no `cognito:groups` entry equal to `REQUIRED_GROUP` |
| 409 | `duplicate_request` | Same `Idempotency-Key` seen in the last 15 minutes. No link is ever returned for a replay |
| 409 | `session_ending` | Live session has under 300 s left |
| 429 | `daily_limit` | Per-learner new-session cap for the UTC day |
| 429 | `capacity` | Global new-session cap for the UTC day |
| 429 | `too_many_links` | Re-mint cap per session or the 10 s minimum gap |
| 500 | `internal_error` | Anything unexpected, including a bad environment |
| 502 | `lab_unavailable` | STS, DynamoDB or federation failed. The reservation is rolled back, no link |
| 503 | `labs_disabled` | `LABS_ENABLED` is not exactly `true` |

Every Lambda response carries `Content-Type: application/json`, `Cache-Control: no-store` and
`Referrer-Policy: no-referrer`. The Lambda adds no CORS headers: the HTTP API CORS setting in the stack does that
and answers the preflight.

## Enrolling learners

Only learners in the `REQUIRED_GROUP` group (default `lab-learners`) can start a lab. The group is the admin's
decision, because a lab gives the learner a temporary role in the AWS account, and open sign-up cannot grant it.
With the AWS CLI signed in to the account that holds the learner pool:

```
node scripts/lab-enrollment.mjs enroll learner@example.com   # the learner must have signed in once
node scripts/lab-enrollment.mjs list                         # who is enrolled
node scripts/lab-enrollment.mjs remove learner@example.com   # stops new sessions; a running one ends on time
```

The script looks the email up in the pool first and enrols the Cognito username it finds, so it works for email
and password, Google and Microsoft learners alike (a Google learner's username is `Google_<id>`, not their email).
If no user has that email, nothing changes. If several do (for example a password account and a Google account),
`enroll` stops and lists them: pick one with `--username Google_1234`, or enrol every one with `--all`. `remove`
always removes and signs out every user that has the email. Add `--dry-run` to print the AWS commands instead of
running them. After enrolment the learner must **sign in
again**, because the group travels in the sign-in token. To let every signed-in learner start labs instead, set the
stack parameter `RequiredLearnerGroup` to empty; that removes the gate for anyone who can register.

## Session rules

- One logical session is 3600 s per learner. A repeat click inside the live window mints a fresh link and never
  extends the expiry.
- NEW: `DurationSeconds = 3600`. RE-MINT: `min(3600, remaining)` when 900 s or more remain, `900` when 300 to 899 s
  remain (the STS minimum; the time Deny in the session policy ends the credentials at the logical expiry), and
  `409 session_ending` below 300 s. `SessionDuration` is never sent to the federation endpoint.
- Role session name: `lab-<first 16 hex of learnerKey>-<8 hex session id>`. `SourceIdentity` is always
  `ai-workboard-bedrock-lab`. Tags: `lab=bedrock-lab` and `learner=<learnerKey>`, never transitive.
- `learnerHash = hex(SHA-256("ai-workboard:labs:v1:" + userPoolId + ":" + sub))`, `learnerKey` = first 32 hex.
  No secret is needed, so an admin can recompute it from the Cognito user list during an audit. It is still a
  pseudonym and counts as personal data.
- Caps (new sessions only): `MAX_NEW_SESSIONS_PER_DAY` per learner and `GLOBAL_MAX_SESSIONS_PER_DAY` overall, per
  UTC day. Re-mints are limited by `MAX_MINTS_PER_SESSION` and `MIN_SECONDS_BETWEEN_MINTS`.

## Environment variables

| Variable | Notes |
|---|---|
| `ROLE_ARN` | LearnerLab role ARN, must be in `ACCOUNT_ID` |
| `TABLE_NAME` | Usage table |
| `USER_POOL_ID` | `ap-southeast-2_...` |
| `ACCOUNT_ID` | 12 digits |
| `SITE_URL` | `https://.../` (used as the federation `Issuer`) |
| `CONSOLE_DESTINATION` | Optional. Must match `^https://[a-z0-9-]+\.console\.aws\.amazon\.com/`. Default is the Bedrock console home in ap-southeast-2 |
| `LAB_MODEL_SET` | `nova` (default) or `nova-haiku` |
| `LABS_ENABLED` | Kill switch. Only the exact text `true` switches labs on |
| `MAX_NEW_SESSIONS_PER_DAY` | Default 3 |
| `GLOBAL_MAX_SESSIONS_PER_DAY` | Default 150 |
| `MAX_MINTS_PER_SESSION` | Default 10 (the first link counts as one) |
| `MIN_SECONDS_BETWEEN_MINTS` | Default 10 |
| `REQUIRE_EMAIL_VERIFIED` | Default `true` |
| `REQUIRED_GROUP` | Cognito group a learner must be in. Default `lab-learners`. Set it to an empty value to switch the check off |
| `FEDERATION_METHOD` | `POST` (default) or `GET` fallback |
| `POLICY_VERSION` | Free label stored on the usage record, default `v1` |

No secrets in the environment.

## DynamoDB items

Table keys `pk` and `sk`, TTL attribute `ttl`.

| Item | pk | sk | Attributes |
|---|---|---|---|
| Active session | `L#<learnerKey>` | `ACTIVE` | sessionId, startedAt, expiresAt, mintCount, lastMintAt |
| Daily counter | `L#<learnerKey>` | `DAY#yyyymmdd` | n |
| Global counter | `G` | `DAY#yyyymmdd` | n |
| Idempotency | `L#<learnerKey>` | `REQ#<uuid>` | none |
| Usage log | `L#<learnerKey>` | `S#<startIso>#<sessionId>` | learnerHash, startTime, sessionId, roleSessionName, expiresAt, durationSeconds, modelSet, policyVersion |

Never stored: credentials, sign-in token, console URL, ID token, email, name, `sub`, prompts. Liveness is decided
from `expiresAt`, never from DynamoDB TTL.

## Logging

One record per request with only: `decision`, `status`, `mode`, `requestId`, `learnerPrefix` (8 hex),
`sessionId`, `tokenUtilization`, `errorName` (class name of an unexpected error, never its message) and
`rollbackFailed` (`true` only when undoing a failed start or re-mint did not work; the RollbackFailed alarm reads it).
The logger checks each value against a strict shape, so nothing else can get through. `index.mjs` logs the record as an
object, so the Lambda JSON log format nests it under `message` (the metric filters read `$.message.<field>`).

## Retries and undo

DynamoDB transaction conflicts (every new session touches the hot `G` counter) and throttling are retried up to 3 times
with a short jittered delay, for the start transaction, the re-mint bump and the rollbacks. A real condition failure
(daily cap, global cap, live session) is never retried. When STS or federation fails after a re-mint bump, the bump is
undone (`undoRemint`) so a flaky call does not use up the learner's link allowance.

## Tests and packaging

```
npx vitest run backend
npm run package:lab-session      # or: node scripts/package-lab-session.mjs
```

The zip goes to `backend/lab-session/dist/lab-session.zip` (git-ignored). It holds `index.mjs`, `package.json` and
`src/*.mjs` with forward-slash names, and no tests. The build is deterministic. Upload and deploy are described in
`infra/README.md` and need the owner's go-ahead.
