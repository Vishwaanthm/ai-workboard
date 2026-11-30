# Sign-in with Amazon Cognito

The site's Log in and Create account pages can use real OAuth sign-in: Google, Microsoft, or email and
password, all handled by Amazon Cognito's hosted pages. The site never sees a password. It uses the
authorization code flow with PKCE straight from the browser, so there is no backend and no client secret.

It is **off until two build settings are given**. Without them the site keeps its browser-only demo login.

## What you need

- An AWS account (any Region; the examples use `us-east-1`).
- For Google: a Google Cloud project. For Microsoft: a Microsoft Entra app registration. Both are optional:
  leave their parameters empty and that button simply is not offered by Cognito (email still works).

## 1. Pick the sign-in address

Cognito gives the sign-in pages an address like `https://<prefix>.auth.<region>.amazoncognito.com`. Choose a
unique `<prefix>` now (for example `ai-workboard-vishwaanth`), because Google and Microsoft need the return
address `https://<prefix>.auth.<region>.amazoncognito.com/oauth2/idpresponse` before you deploy.

## 2. Google (optional)

1. Google Cloud console, **APIs and Services**, **OAuth consent screen**: set the app name and your email.
2. **Credentials**, **Create credentials**, **OAuth client ID**, type **Web application**.
3. Under **Authorised redirect URIs** add the return address from step 1.
4. Keep the **client ID** and **client secret**.

## 3. Microsoft (optional)

1. Microsoft Entra admin centre, **App registrations**, **New registration**.
2. **Supported account types**: personal Microsoft accounts only works with the default issuer below. For
   your own organisation, choose single tenant and use the tenant issuer (see the parameter).
3. **Redirect URI**: platform **Web**, the return address from step 1.
4. **Certificates and secrets**, **New client secret**. Copy the secret **Value** at once.
5. Keep the **Application (client) ID** and the secret value.

## 4. Deploy the stack

```bash
aws cloudformation deploy \
  --template-file infra/cognito.yaml \
  --stack-name ai-workboard-auth \
  --parameter-overrides \
    DomainPrefix=ai-workboard-vishwaanth \
    SiteUrl=https://vishwaanthm.github.io/ai-workboard/ \
    GoogleClientId=... GoogleClientSecret=... \
    MicrosoftClientId=... MicrosoftClientSecret=... \
    MicrosoftIssuer=https://login.microsoftonline.com/consumers/v2.0

aws cloudformation describe-stacks --stack-name ai-workboard-auth --query "Stacks[0].Outputs"
```

`SiteUrl` ends with a slash and is where the live site runs. When the site moves (for example to
CloudFront), deploy again with the new `SiteUrl`; the old return address stops working.

## 5. Turn it on in the site

The two outputs are public values, not secrets. Add them as GitHub repository **variables**:

```bash
gh variable set COGNITO_DOMAIN --body "<CognitoDomain output>"
gh variable set COGNITO_CLIENT_ID --body "<ClientId output>"
```

When Google or Microsoft is connected (steps 2 to 4), also show its button, then push or re-run the deploy:

```bash
gh variable set COGNITO_PROVIDERS --body "google,microsoft"   # or just one of them
```

Until then only the email button is shown, so no button leads to an error. The next push to `main` rebuilds
the site with real sign-in. To try it locally, copy `.env.example` to
`.env.local`, fill in the same two values, and run `npm run dev` (the dev address `http://localhost:5173/`
is already allowed).

## Site hosting on AWS (S3 and CloudFront)

The site itself is also hosted on AWS, in account `679289940597` (an AWS Organization account):

- **Address:** https://d2bc5nqm701msc.cloudfront.net/ (CloudFront distribution `E1T9FKL7QEKJ35`, price class 200,
  HTTP/2 and HTTP/3, redirect to HTTPS, compression, `403`/`404` answered with `index.html` and status 200 so direct
  links such as `/learn/1` work).
- **Files:** the private S3 bucket `ai-workboard-679289940597-apse2` (Sydney). Only this distribution may read it
  (origin access control); the bucket is not public.
- **Build for it:** `BASE_PATH` is not set (the site sits at the root), with the Cognito values baked in:
  `VITE_COGNITO_DOMAIN=<CognitoDomain> VITE_COGNITO_CLIENT_ID=<ClientId> VITE_LAB_API_URL=<ApiUrl output of the Bedrock labs stack> npx vite build --outDir <folder> --emptyOutDir`.
  Leave `VITE_LAB_API_URL` out (or empty) until the Bedrock labs stack below is deployed: the lab panel then says
  console labs are not switched on yet.
  Leave out `.vite/manifest.json`. The E01 video there is the 1080p version (128 MB); GitHub Pages keeps the 720p one
  because GitHub rejects files over 100 MB.
- **Upload only what changed.** Compare each file's MD5 with the bucket's ETag. Cache headers:
  `assets/*` `public,max-age=31536000,immutable`; `index.html` `no-cache`; videos `public,max-age=86400`. Upload
  `index.html` last, then invalidate `/*`, then remove old hashed files from `assets/`.
- **Sign-in:** the Cognito stack lists this address (`SiteUrl`) and GitHub Pages (`ExtraSiteUrl`) as return addresses.
  Moving the site means updating those parameters first, or sign-in fails with a redirect mismatch.

## Good to know

- **The login decides what the page shows; it does not lock files.** The site is static, so the video and
  caption files stay reachable by anyone who has their address. To truly protect videos, serve them from
  CloudFront with signed cookies (part of the AWS hosting plan, not done yet).
- **Progress stays in this browser**, keyed by the learner's email. A new device starts with no progress.
- **Sessions last up to 24 hours** (the ID token's life), then the learner signs in again, usually in one
  click. A tab left open past that moment signs out on its next reload.
- **One email through two routes makes two Cognito users** (for example Google and email/password). Cognito
  only links them with an extra Lambda trigger, which this setup does not include. In the site both map to the
  same email, so progress is shared.
- **Microsoft accounts:** Cognito checks the issuer, so one app can allow personal accounts (`consumers`) or one
  organisation (its tenant ID), not both at once.
- **Deployed 2026-11-02** as the stack `ai-workboard-auth` in `ap-southeast-2` (Sydney), with email sign-in
  only. The AWS Organization that owns that account allows Cognito only in Sydney, so use that Region. Email
  sign-up, sign-in and sign-out were tested end to end. Google and Microsoft are not added yet: create their
  apps (steps 2 and 3) and update the stack with their parameters. That path is untested until then.
- The template is checked by CloudFormation itself: a `DependsOn` on a switched-off provider is rejected, so
  the app client reads each provider's name from the provider resource instead.

# Bedrock labs (console lab behind a Lambda)

> **NOT EXECUTED.** Everything in this section is written and tested on a laptop only. Nothing has been created in
> AWS, no stack has been deployed, no Lambda zip has been uploaded and no Bedrock model has been called. Every
> command below needs the owner's go-ahead first.

**Verification status (2026-11-03).** Treat the feature as unproven until the owner-approved smoke test has run.

| What | Status |
| --- | --- |
| Template structure, references, parameters, capability | Passed CloudFormation `ValidateTemplate` (read only). 25 parameters, needs `CAPABILITY_NAMED_IAM`. |
| Resource property values (`Events::Rule` State, `Logs::ResourcePolicy`, Budgets subscribers, `ApiGatewayV2::Stage` RouteSettings, ...) | Passed `cfn-lint` 1.59.0: no errors, 3 harmless warnings (explained below). |
| Role policy and session policy (intersection) | 78 cases through IAM `SimulateCustomPolicy`, all as intended. |
| Lambda lab (episode 5): execution role, new role and session policy statements | **NOT DEPLOYED, NOT SIMULATED.** Offline tests only. See [Lambda lab](#lambda-lab-episode-5-not-deployed-not-simulated). |
| Trust policy (Lambda role assumes LearnerLab with SourceIdentity, session name and tags) | **Not proven.** Needs a real AssumeRole. |
| Session token size (4096 byte limit), federation POST, Lambda JSON log nesting, console Guardrails flow | **Not proven.** First smoke test. |
| AccessDenied email, Haiku 5.5 under the Sydney-only Organization policy | **Not proven.** Rule and policy are checked offline only. |

Details and how to repeat the checks are in [Validation evidence](#validation-evidence).

A signed-in learner clicks **Start lab**. A Lambda behind an API Gateway HTTP API assumes the restricted IAM role
`ai-workboard-lab-learner` through STS (with a session policy), swaps the credentials at the AWS sign-in endpoint for
a one-time console link, and returns the link and the expiry. The learner opens the real AWS Console as that role for
about one hour and uses the Amazon Bedrock playground, Converse API and Guardrails. No IAM user is created, nothing
paid is created per learner, and the credentials expire by themselves.

Files: `infra/bedrock-labs.yaml` (the stack), `infra/policies/*.json` (the reviewed role, trust and session policy
documents), `backend/lab-session/` (the Lambda), `infra/test/` (offline tests).

**The `infra/policies/*.json` files are reference copies, not something to apply by hand.** They carry the account ID
`679289940597` (the account the policies were first reviewed in), which is not the account the live site runs in. The
tests check that the stack template produces exactly these documents once the account ID is filled in, so they stay in
step with `infra/bedrock-labs.yaml`. The template, which uses the real `AWS::AccountId`, is what you deploy. Pasting a
file into IAM yourself would point at the wrong account's ARNs and be refused (it fails closed).

## What the stack creates

| Resource | Purpose |
| --- | --- |
| `ai-workboard-lab-learner` role | What learners work as in the console. Sydney only. Trust: only the Lambda role, with a fixed SourceIdentity, a `lab-` session name and exactly two tags. Inline policy from `infra/policies/learner-lab-role-policy.json` plus the managed policy `ai-workboard-lab-learner-lambda` (`infra/policies/learner-lab-lambda-policy.json`, Lambda lab). |
| `ai-workboard-lab-lambda-exec` role | The one execution role learners may pick for their own `bedrock-demo-*` Lambda functions (episode 5). Logs for those functions and the three Nova models, nothing else. See [Lambda lab](#lambda-lab-episode-5-not-deployed-not-simulated). |
| `ai-workboard-lab-session-fn` role | The Lambda's role: assume the learner role, use the usage table, write its own logs. Nothing else. |
| `ai-workboard-lab-auditor` role | Read only. Assumable by the principal in `AuditorPrincipalArn`. |
| Lambda `<stack>-lab-session` | Node.js 22, arm64, 256 MB, 15 s, code from your S3 bucket. |
| HTTP API `<stack>-lab-api` | One route, `POST /lab/session`, Cognito JWT authorizer (ID token), CORS for the site origins only, throttle 5 per second and burst 10. No WAF (WAF cannot attach to an HTTP API). |
| DynamoDB `<stack>-usage` | Usage log, daily counters, the live session per learner. TTL on `ttl`. Retained when the stack is deleted. |
| SNS topic `<stack>-alerts` | Email for alarms and for AccessDenied alerts. |
| EventBridge rules | One mails AccessDenied by a LearnerLab session for the services in `AlertEventSources`. One keeps every AccessDenied in the log group `/aws/events/<stack>-lab-access-denied` (30 days) with no email. |
| CloudWatch alarms and metric filters | Lambda errors and throttles, API 5xx and 4xx, table throttling, global cap reached, many limit hits, token size above 60. |
| Budget `<stack>-monthly` | Monthly cost, mail at 50, 80 and 100 percent actual and 100 percent forecast. At 100 percent actual it also stops new lab sessions: a budget action attaches `ai-workboard-lab-stop-new-sessions` (a deny on assuming the learner role) to the lab-session function role. Running labs end within the hour. Detach that policy to start labs again. Turn the stop off with `StopLabsAtBudget=false`; switch the whole budget off with `CreateBudget=false`. **Shared accounts:** with `BudgetService` empty the budget counts the whole account, so in an account other projects also use, their spending could stop the labs. Set `BudgetService` (for example `Amazon Bedrock`) to count only that service. The live stack does this: `CreateBudget=true`, `MonthlyBudgetUsd=50`, `BudgetService=Amazon Bedrock` (2026-11-30). No other project used Bedrock that month; if one starts, the budget will count its spend too. Third-party models billed under their own service names are not counted until that name is added. |
| Lab cleanup `<stack>-lab-cleanup` | Every 15 minutes, deletes the Lambda functions (and their log groups) and the guardrails of any learner with no live session (no ACTIVE row in the usage table, or an expired one). It only touches functions named `bedrock-demo-<32 hex code>-*` tagged `lab=bedrock-lab`, and guardrails tagged `lab=bedrock-lab` and `learner=<32 hex code>`; IAM repeats the tag check. Switch off with `CleanupEndedLabs=false`. Tested in the live account on 2026-11-30: an ended learner's function and guardrail were deleted, a learner with a live session kept theirs. |
| Trail and log bucket | Only with `CreateTrail=true` (default off, the Organization may already have a trail). |

The stack refuses any Region other than `ap-southeast-2`. Prompts are never stored anywhere, and Bedrock model
invocation logging is not turned on. CloudTrail Event History (90 days) shows who called which model; it does not
contain prompt text.

## Lambda lab (episode 5): NOT DEPLOYED, NOT SIMULATED

> **NOT DEPLOYED, NOT SIMULATED.** Written and unit tested on a laptop only. The new role policy statements, the
> execution role, the managed policy and the session policy statement have not been deployed, and the 72 new cases in
> `infra/test/simulation-cases.json` have intended answers but no recorded AWS answers yet. The recorded simulation
> and its policy fingerprint (`run` in that file) still describe the policy from 2026-11-03, so
> `infra/test/simulation.test.mjs` fails on purpose until a read only `SimulateCustomPolicy` run is approved and
> recorded.

Episode 5 asks a learner to call Bedrock from a Lambda function. In a shared account that normally needs IAM write
rights (to create an execution role), which learners must never have. Instead the stack creates one locked down
execution role and learners only pick it ("Use an existing role" in the Lambda console).

**The execution role `ai-workboard-lab-lambda-exec`** (`LabLambdaExecRole`):

- Trust: only `lambda.amazonaws.com`, with `aws:SourceAccount` equal to this account.
- Permissions: `logs:CreateLogGroup`, `logs:CreateLogStream` and `logs:PutLogEvents` on the log groups
  `/aws/lambda/bedrock-demo-*` only, and `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` on the
  three Nova foundation model ARNs in Sydney (Micro, Lite, Pro) only. No Haiku, whatever `ModelSet` is. Nothing else.
- Output `LabLambdaExecRoleArn`.

**Where the statements live.** The inline policy of the learner role would be 11,469 characters with the Lambda
statements for `ModelSet=nova-haiku`, over IAM's hard 10,240 character limit for inline role policies. So the Lambda lab
permissions are a separate customer managed policy, `ai-workboard-lab-learner-lambda` (`LearnerLambdaPolicy` in the
YAML, document `infra/policies/learner-lab-lambda-policy.json`, mirrored statement by statement and checked by test),
attached to the learner role through `ManagedPolicyArns`. A learner gets the union of the two. Sizes: inline policy
8,808 characters (full set) and 6,115 (`ModelSet=nova`), managed policy 3,056 of 6,144 allowed.

- **Managed policy:** the nine Lambda lab Allows and the Lambda specific Denies (`DenyLambdaVpc`, `DenyLambdaLayers`,
  `DenyRetagForeignLambda`, `DenyLambdaUntag`), so one document explains the whole feature.
- **Inline policy:** everything that existed before, plus the two guard denies that do not depend on Lambda
  (`DenyIamWrite`, `DenyPassRoleOtherThanLabExec`), and `DenyEverythingElse` last. Those two stay inline so that "no IAM
  write, one passable role" holds even if the managed policy were edited or replaced.
- **`DenyEverythingElse`** is a `NotAction` deny, and an explicit Deny in one attached policy overrides an Allow in
  another. Its `NotAction` list therefore still names every action the managed policy allows (tested for both model
  sets). If you add an Allow to the managed policy, add the action there too.
- The managed policy is the same for both `ModelSet` values. IAM allows 10 managed policies per role by default; this
  uses one.

**What the learner role gains** (managed policy statements; Sydney only except IAM, which is global):

| Statement | Allows |
| --- | --- |
| `LambdaConsoleRead` | `lambda:ListFunctions`, `lambda:GetAccountSettings` (Lambda console pages) |
| `LambdaCreateTagged` | `lambda:CreateFunction` and `lambda:TagResource` on `function:bedrock-demo-*` only with the tag `lab=bedrock-lab` and no other tag key |
| `LambdaUseTagged` | Get, update code, update configuration, invoke, delete, list tags and get policy on `bedrock-demo-*` functions that carry `lab=bedrock-lab` |
| `PassLabLambdaRole` | `iam:PassRole` on the one execution role, only when passed to `lambda.amazonaws.com` |
| `ReadLabLambdaRole` | `iam:GetRole`, `iam:ListRolePolicies`, `iam:GetRolePolicy`, `iam:ListAttachedRolePolicies` on that role only |
| `ListRolesForPicker` | `iam:ListRoles` on `*` (the Lambda console role picker needs it; kept in its own statement so it is easy to review) |
| `LogsDescribeGroups` | `logs:DescribeLogGroups` on `*` (split from the next statement because it cannot be scoped to a resource) |
| `LogsLabFunctions` | `logs:DescribeLogStreams`, `GetLogEvents`, `FilterLogEvents`, `DeleteLogGroup` on `/aws/lambda/bedrock-demo-*` log groups only |
| `MetricsRead` | `cloudwatch:GetMetricData`, `GetMetricStatistics`, `ListMetrics` (Lambda Monitor tab) |

New explicit denies (the first four in the managed policy, the last two in the inline policy before
`DenyEverythingElse`, which stays last and now also lists the new actions in its `NotAction`):

- `DenyLambdaVpc` and `DenyLambdaLayers`: deny `lambda:CreateFunction` and `lambda:UpdateFunctionConfiguration` when
  the key `lambda:VpcIds` (respectively `lambda:Layer`) is present. They are two statements because conditions inside
  one statement are ANDed, and each check must deny on its own.
- `DenyRetagForeignLambda`: denies `lambda:TagResource` on `bedrock-demo-*` functions that already carry a `lab` tag
  whose value is not `bedrock-lab` (same idea as `DenyRetagForeignGuardrail`), so a function an admin tagged
  `lab=admin` cannot be claimed.
- `DenyLambdaUntag`: denies `lambda:UntagResource` outright. It is not allowed anywhere anyway; the explicit deny makes
  it stay that way, and it is safe because a learner never needs to remove a tag (removing the lab tag from their own
  function would only lock them out of it).
- `DenyIamWrite`: denies `iam:Create*`, `Put*`, `Attach*`, `Update*`, `Delete*`, `Detach*`, `Tag*`, `Untag*`, `Add*`,
  `Remove*` and `Set*`. `iam:Pass*` is deliberately not in it, because `iam:PassRole` must stay allowed for the one role.
- `DenyPassRoleOtherThanLabExec`: denies `iam:PassRole` with `NotResource` set to the execution role, so passing any
  other role is refused explicitly even if an Allow is added by mistake later.

The session policy gets one extra compact Allow (`lambda:*`, `iam:PassRole`, the IAM read actions, `logs:*`, the two
CloudWatch read patterns, on `*`). It only narrows the role policy (intersection), so the wildcards grant nothing the
role policy does not. The expiry Deny is unchanged. The plain text of the session policy is about 1,150 characters,
under the 1,600 character cap of the backend and the 2,048 character STS limit.

**Why this is safe enough** (the reasoning behind the design):

- No IAM write exists anywhere in the allow list, and `DenyIamWrite` makes that explicit. A learner cannot create a
  role, attach or edit a policy, or change the execution role's trust or permissions.
- Only one role can be passed, only to Lambda. The execution role can do no more than write logs for `bedrock-demo-*`
  and call three Nova models in Sydney, so even a malicious function cannot read S3, DynamoDB or secrets, nor touch IAM,
  through it.
- Functions are isolated by both name prefix and tag: a learner can create only `bedrock-demo-*` functions and only
  with the lab tag, and can use only functions that have both. No VPC and no layers, so no private network access and no
  third party code layers.
- Logs are limited to the `/aws/lambda/bedrock-demo-*` log groups. The session function's own log group (which holds
  learner hashes) and every other log group are out of reach.

**Accepted residual risks** (review before deploying):

1. **Learners share the namespace.** Isolation is by tag and name prefix, not per learner. Any learner can see, run,
   change and delete another learner's `bedrock-demo-*` function, and read or delete its log group. Function code and
   environment variables are readable by the others, so tell learners never to put a secret in either.
2. **Account-wide reads.** `ListFunctions`, `ListRoles`, `DescribeLogGroups` and the CloudWatch metric reads cannot be
   scoped to a resource, so learners see names (functions, roles, log groups) and metrics of the whole shared account.
   Contents stay protected.
3. **Anyone can run code as the execution role.** The role can call only Nova Micro, Lite and Pro in Sydney, so the
   exposure is Bedrock spend on those models and writing logs under `bedrock-demo-*`. There is no cross region
   inference profile access.
4. **No cost caps in IAM.** IAM cannot limit a function's timeout, memory or concurrency, or how often it is invoked.
   The controls are the budget (alerts, and at 100 percent actual a stop on new lab sessions), the per-learner and
   global daily session caps and the emergency stop (revoke the learner role's sessions). A lab already running can
   still use memory and time until it ends within the hour.
5. **An untagged function named `bedrock-demo-*`** that someone else creates could be tagged `lab=bedrock-lab` and taken
   over by a learner, the same limit as untagged guardrails (see the guardrail tag check above). IAM cannot close this
   without breaking creation: when a function is created with tags, Lambda authorises `lambda:TagResource` while the
   function carries no tag yet, so a deny on "resource has no `lab` tag" would block every create that sends tags.
   `DenyRetagForeignLambda` therefore only protects functions that already carry another `lab` value. Do not create
   admin functions named `bedrock-demo-*`, and tag any existing one `lab=admin`.
6. **Functions and log groups outlive the session.** Nothing deletes them when a lab ends. Clean up `bedrock-demo-*`
   functions and log groups by hand or on a schedule (not built).

**Assumptions to settle in the first smoke test** (not provable offline, do not rely on them yet):

- That the Lambda console create flow sends the tag `lab=bedrock-lab` at creation time (Additional configurations,
  Tags). If it cannot, `CreateFunction` is denied until the learner is told to add the tag, or another flow is chosen.
  This is the same kind of unknown as the guardrail console flow.
- That `lambda:VpcIds` and `lambda:Layer` are absent from the request context when a function has no VPC and no layer,
  and present when it has. If the console sends an empty VPC config, the two denies could block every create or update.
- That `aws:ResourceTag/lab` is honoured for every action in `LambdaUseTagged` (including `InvokeFunction`,
  `GetPolicy` and `ListTags`). An action that does not support it would be refused for learners.
- That the Lambda console needs no action beyond this list on its pages (it may also call, for example,
  `lambda:ListEventSourceMappings`, `lambda:GetFunctionConcurrency` or `lambda:ListVersionsByFunction`). Missing ones
  show as AccessDenied in the audit log group and the alert mail; add them one by one, never with a wildcard.
- That `aws:SourceAccount` in the execution role's trust policy is evaluated for Lambda as expected.
- That the Nova ARNs, which the existing role policy already uses, are enough for a function (a direct model id in
  Sydney, not the `apac.` inference profile).

**Policy size.** Inline policy 8,808 characters (full set) and 6,115 (`ModelSet=nova`), both under the 10,240 limit;
managed policy 3,056 under 6,144. Tests pin all three limits.

**Backend.** `backend/lab-session/src/sessionPolicy.mjs` now builds the same session policy as the template in
`infra/policies` (three Allows, the expiry Deny last). `buildSessionPolicy` finds the Deny as the last statement and
throws if the layout is not three Allows plus that Deny, instead of writing into the wrong statement. The packaged zip in
`backend/lab-session/dist` was not rebuilt (run `npm run package:lab-session` before any deploy).

**Simulation.** `node infra/test/simulation.mjs show` now prints three policy documents (`nova`, `nova-haiku`, `lambda`)
plus the session policy. Send every case with a `PolicyInputList` of the case's model set document AND `lambda`, and the
session policy as `PermissionsBoundaryPolicyInputList` (when the case uses it). The recording fingerprint now covers the
managed policy too.

**To finish (all need the owner's approval):** run the read only simulation (`iam:SimulateCustomPolicy` for every case,
then `apply`); rebuild the zip and deploy the stack (the deploying principal needs IAM managed policy rights, and the
managed policy name is fixed); run the smoke test above.

## Parameters

No default means you must choose a value.

| Parameter | Default | Meaning |
| --- | --- | --- |
| `UserPoolId` | none | `ai-workboard-auth` pool, `ap-southeast-2_...` |
| `UserPoolClientId` | none | `ClientId` output of `ai-workboard-auth` |
| `SiteUrl` | none | Live site with trailing slash. Also the `Issuer` of console links and a CORS origin. |
| `DevUrl` | `http://localhost:5173/` | Dev origin allowed by CORS |
| `ExtraSiteUrl` | empty | Optional second live address (CORS) |
| `AlertEmail` | none | Receives alerts and budget mail |
| `AuditorPrincipalArn` | none | IAM user or role that may assume the auditor role |
| `LambdaCodeBucket`, `LambdaCodeKey` | none | Private S3 bucket (not the website bucket) and key of the zip |
| `MonthlyBudgetUsd` | none | Budget amount in US dollars |
| `ModelSet` | `nova` | `nova` = Nova Micro, Lite, Pro. `nova-haiku` adds Claude Haiku 5.5. Drives the role policy and the Lambda together. |
| `LabsEnabled` | `true` | Kill switch. `false` refuses every request before any AWS call. |
| `MaxNewSessionsPerDay` | 0 | Per learner, per UTC day. 0 means no per-learner limit (only the all-learners cap of `GlobalMaxSessionsPerDay` applies) |
| `GlobalMaxSessionsPerDay` | 150 | All learners, per UTC day. The real ceiling. |
| `MaxMintsPerSession` | 10 | Links per session |
| `MinSecondsBetweenMints` | 10 | Gap between two links of one session |
| `RequireEmailVerified` | `true` | Refuse pool (email and password) users whose email is not verified. Google and Microsoft users are exempt, because the pool does not map `email_verified` for them and the identity provider has already vouched for the account. |
| `RequiredLearnerGroup` | `lab-learners` | Cognito group a learner must belong to (403 `not_enrolled` otherwise). Open sign-up cannot grant it, so strangers cannot use the daily caps. Empty turns the check off. |
| `ConsoleDestination` | Bedrock home in Sydney | Where the link lands. Must be on `console.aws.amazon.com`. |
| `FederationMethod` | `POST` | How the Lambda calls the sign-in endpoint. Use `GET` if POST is ever refused. |
| `AlertEventSources` | bedrock, iam, sts, s3, kms, ec2, lambda, dynamodb, cloudformation, organizations, secretsmanager, ssm | Event sources (full names such as `bedrock.amazonaws.com`, comma separated, no spaces) that send an email. The console makes many denied calls to other services on every page load, so only this list mails. |
| `CreateTrail` | `false` | Create a trail and bucket |
| `CreateBudget` | `true` | Create the budget |
| `StopLabsAtBudget` | `true` | At 100 percent of the budget, stop new lab sessions (needs `CreateBudget`) |
| `BudgetService` | empty | Count only this AWS service in the budget (for example `Amazon Bedrock`); empty counts the whole account |
| `CleanupEndedLabs` | `true` | Every 15 minutes, delete what ended labs left behind (functions, their logs, tagged guardrails) |
| `LambdaReservedConcurrency` | `-1` | `-1` = none. A new account may have no spare concurrency. |
| `LogRetentionDays` | 90 | Lambda and API access logs |

## Before you deploy (NOT EXECUTED)

1. The `ai-workboard-auth` stack exists, and sign-in works. Create the Cognito group named in `RequiredLearnerGroup`
   (default `lab-learners`) in that user pool, and add each enrolled learner to it. The pool allows open sign-up, so
   without this step anyone with a throwaway email could use the shared daily caps. Learners added to the group must
   sign in again, because the group is part of the ID token. Residual bound if you set the parameter empty: the
   global daily cap, the route throttle (5 per second for the whole route, not per user) and the budget.
   **Guardrail tag check (required, do it before the first deploy and after any admin guardrail work).** A policy
   cannot protect an untagged guardrail: the lab role may tag a guardrail that has no `lab` tag (tagging has to be
   allowed for the create flow), and `lab=bedrock-lab` then unlocks update, delete and apply on it. A guardrail with
   any other `lab` value is protected by the `DenyRetagForeignGuardrail` statement. So no guardrail in the account
   may be left without a `lab` tag:

   ```bash
   # List every guardrail, then look at the tags of each one. Each must show a lab tag that is NOT bedrock-lab.
   aws bedrock list-guardrails --region ap-southeast-2 --query "guardrails[].arn" --output text
   aws bedrock list-tags-for-resource --resource-arn <guardrail-arn> --region ap-southeast-2
   # Fix an untagged one:
   aws bedrock tag-resource --resource-arn <guardrail-arn> --tags key=lab,value=admin --region ap-southeast-2
   ```

   Create every future admin guardrail with the tag `lab=admin`. If the account cannot guarantee that, use the shared
   pre-created guardrail variant (spec section 6.1) instead: learners then get read and apply only, with no tagging.
2. Choose a **private artifacts bucket** in `ap-southeast-2` for the zip. Do not use the website bucket: CloudFront
   could serve the zip.
3. Check the Organization allows Lambda, API Gateway, DynamoDB, SNS, EventBridge, CloudWatch Logs, Budgets and IAM
   in `ap-southeast-2`. The Haiku models need more (see below).

## Package, upload, deploy (NOT EXECUTED)

```bash
# 1. Build the zip (no dependencies, no build step). Output: backend/lab-session/dist/lab-session.zip
npm run package:lab-session

# 2. Upload it. Use a new key for each version, because CloudFormation only updates the code when the key changes.
aws s3 cp backend/lab-session/dist/lab-session.zip \
  s3://<artifacts-bucket>/lab-session/lab-session-2026-11-03.zip --region ap-southeast-2

# 3. Deploy. CAPABILITY_NAMED_IAM is needed because the four roles have fixed names.
aws cloudformation deploy \
  --template-file infra/bedrock-labs.yaml \
  --stack-name ai-workboard-labs \
  --region ap-southeast-2 \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    UserPoolId=<ap-southeast-2_...> \
    UserPoolClientId=<ClientId> \
    SiteUrl=https://d2bc5nqm701msc.cloudfront.net/ \
    AlertEmail=<your email> \
    AuditorPrincipalArn=<arn of your IAM user or role> \
    LambdaCodeBucket=<artifacts-bucket> \
    LambdaCodeKey=lab-session/lab-session-2026-11-03.zip \
    MonthlyBudgetUsd=<amount>

aws cloudformation describe-stacks --stack-name ai-workboard-labs --region ap-southeast-2 --query "Stacks[0].Outputs"
```

The template is about 63 KB (63,052 bytes with the Lambda lab), over CloudFormation's 51,200 byte limit for a template passed inline, so deploy it from S3 (`--s3-bucket`, or a `TemplateURL`). The limit then is 1 MB.
With the AWS CLI, add `--s3-bucket <artifacts-bucket>` to `deploy` so the CLI uploads the template first.

Two things learned on the first real deploy (2026-11-03):

- **Do not pass `--tags` or `Tags` to the stack.** IAM treats tag keys as case-insensitive, and the template already tags
  every resource (`Project`, `ManagedBy`, `Component`). A stack tag such as `project` makes the IAM roles fail with
  "Duplicate tag keys".
- **A failed first create leaves the usage table behind.** `UsageTable` has `DeletionPolicy: Retain` and a fixed name, so
  after a rollback the empty table `ai-workboard-labs-usage` stays and blocks the next create. Check that it is empty,
  delete it and the `ROLLBACK_COMPLETE` stack, then deploy again. Once the stack has data, never delete the table.

After the first deploy:

1. **Confirm the SNS email.** SNS mails `AlertEmail` once; until the link is clicked, no alert arrives.
2. **Make learners eligible, or every start fails with 403 `not_enrolled`.** The stack's `RequiredLearnerGroup`
   defaults to `lab-learners`. Create that group in the `ai-workboard-auth` user pool, add the learners (and the
   person doing the smoke test), and have them sign in again, because the group is part of the ID token. This group
   check goes beyond a plain valid-Cognito-token rule: it is there because sign-up is open. To match a
   "valid sign-in is enough" rule, deploy with `RequiredLearnerGroup=` (empty) and accept the residual limits
   described under "Before you deploy".
3. **Turn it on in the site (two settings, both needed).**
   - Build with `VITE_LAB_API_URL=<ApiUrl>` (`ApiUrl` is public, not a secret; see the build command under "Site
     hosting on AWS"), or put it in `.env.local` to try it locally.
   - In `src/data/labs.ts`, lab 1 already carries `consoleLab: 'bedrock'`, switched on by `VITE_LAB_API_URL` at build
     time, so it needs no edit. When the real labs replace the placeholders, put that flag on the Bedrock lab. Without
     it the Start lab panel is never rendered, even when the API address is set.
4. **The first smoke test needs the owner's approval.** It means a real sign-in, a real STS AssumeRole and a real
   console session in the account. Opening the Bedrock playground and sending a prompt calls a model, so do not do
   that part without a go-ahead.
5. If the console link opens but a page says access denied, look in the audit log group
   `/aws/events/ai-workboard-labs-lab-access-denied` and the alert mail to see which call was denied.

## Things the first smoke test must settle

These assumptions cannot be proven offline:

- The **trust policy** can only be proven by a real AssumeRole (Lambda role to LearnerLab with the fixed
  `SourceIdentity`, a `lab-` session name and exactly the two tags). IAM policy simulation covered the permission
  policy and the session-policy intersection (the session policy passed as a permissions boundary, which has the
  same intersection rule), not the trust policy. AWS's documentation confirms the trust policy must allow
  `sts:SetSourceIdentity` (it does).
- **Assembled token size.** STS packs the session policy and tags into the credentials. The limit cannot be proven
  offline: the session policy is under 1,600 characters (tested) and the Lambda logs `tokenUtilization`. Expect it
  well below 60 in the first log line; the alarm fires above 60.
- **AccessDenied email.** The rule's event pattern is only checked offline. Cause one harmless denial in the
  console (for example open Knowledge Bases) and confirm the mail and the audit log entry arrive.
- `FederationMethod`: POST is supported by the sign-in endpoint but AWS only documents GET. Use `GET` if POST fails.
- Lambda **JSON log format**: the Lambda logs an object per request (`console.log(record)`), which the JSON log format
  nests under `message`. The metric filters therefore read `$.message.decision`, `$.message.tokenUtilization` and
  `$.message.rollbackFailed`. A test ties the filter paths to the logger fields. Confirm in the first log lines that the
  record sits under `message`; if not, change the filter patterns together with `index.mjs`.
- Guardrails: the console must be able to create a guardrail with the tag `lab` = `bedrock-lab`. If it cannot, use
  the shared pre-created guardrail variant described in the spec (section 6.1). Not shipped by default.
- Nova: choose **On-demand** in the playground, not the `apac.` profile.
- Read-only denials (List, Get, Describe) reach the audit log group through the
  `ENABLED_WITH_ALL_CLOUDTRAIL_MANAGEMENT_EVENTS` rule state. The email rule uses plain `ENABLED`, so it skips them
  (changed 2026-11-14 after one lab run sent about ten emails for harmless console background reads) and mails only
  denied writes and uses. Two console background calls still mailed after that (`s3:ListBuckets` and `kms:Decrypt`,
  seen 2026-11-14), so the email rule also ignores those two event names; the audit log keeps them. No trail is needed for that. `CreateTrail` only adds long
  retention.

## Claude Haiku 5.5 (off by default)

Haiku 5.5 has no in-region endpoint in Sydney. It is reached only through the `au.` profile (Sydney and Melbourne) or
the `global.` profile. An Organization policy that allows only `ap-southeast-2` will most likely block both, and that
cannot be proven from here. Turn it on only in this order:

1. An Organization admin amends the policy: allow `ap-southeast-4` for the `au.` profile, and allow
   `aws:RequestedRegion = unspecified` (or exempt calls carrying `bedrock:InferenceProfileArn`) for the `au.` and
   `global.` profiles.
2. An admin completes the Anthropic first-time-use form and the Marketplace subscription, and makes one first
   invocation (a model call, so it needs a go-ahead). Learner roles have no `aws-marketplace:Subscribe` on purpose.
3. Update the stack with `ModelSet=nova-haiku`.

If Haiku fails anyway, learners see AccessDenied in the console and the AccessDenied rule should send an email for
`bedrock.amazonaws.com` (not yet seen firing; see the smoke test list). Set `ModelSet=nova` again. Until the stack
reports its model set, the lab panel says Haiku is only available if the course admin has switched it on; after a
start it says plainly whether it is.

## Emergency stop and day-to-day runbook (NOT EXECUTED)

| Need | Do this |
| --- | --- |
| Stop new sessions at once | Update the stack with `LabsEnabled=false` (or set the Lambda variable `LABS_ENABLED=false` in the console for a faster, temporary stop). The API then refuses before any AWS call. |
| End every live console session now | IAM console, role `ai-workboard-lab-learner`, **Revoke active sessions**. Credentials cannot be revoked one by one; this denies every session started before now. |
| Who started labs, and when | Read the DynamoDB table `ai-workboard-labs-usage` with the auditor role (`learnerHash`, `startTime`, `sessionId`, `expiresAt`). To find the person, recompute `SHA-256("ai-workboard:labs:v1:" + userPoolId + ":" + sub)` from the Cognito user list (the first 32 hex characters are stored). The hash counts as personal data. |
| Which models were called | CloudTrail Event History: `InvokeModel`, `Converse` and streaming calls show `modelId` and the `lab-...` session name. Prompt text is never there. |
| What was denied | The audit log group, and the alert mail. |
| Change a limit | Update the stack with new `Max...` values. |

## Rollback (NOT EXECUTED)

- **Bad update:** CloudFormation rolls a failed update back by itself. For a working but wrong update, deploy the
  previous template with the previous parameter values (the old zip key still exists).
- **Remove the feature:** set `LabsEnabled=false`, revoke active sessions on the learner role, then
  `aws cloudformation delete-stack --stack-name ai-workboard-labs --region ap-southeast-2`. The usage table (and the
  trail bucket, if created) are retained on purpose; delete them by hand when the audit period is over.
- **Site:** rebuild without `VITE_LAB_API_URL`. The lab panel then shows "Console labs are not switched on yet".

## Validation evidence

Run on 2026-11-03. Every call was read only: nothing was created in AWS and no Bedrock model was called.

1. **CloudFormation `ValidateTemplate`** (ap-southeast-2, through the AWS MCP server). The YAML is 51,196 bytes, just
   under the 51,200 byte inline limit, so the call used the equivalent compact JSON (42,198 bytes, produced with the
   same `js-yaml` schema the tests use). Result: accepted, 25 parameters, `CAPABILITY_NAMED_IAM` required. This check
   covers structure, parameters and `Ref`/`GetAtt` targets. It does not check property values.
2. **`cfn-lint` 1.59.0** (`pip install cfn-lint`, then `cfn-lint infra/bedrock-labs.yaml infra/cognito.yaml`). No
   errors. Three W3037 warnings on `bedrock:CreateImportedModel`, `bedrock:StartAsyncInvoke` and
   `bedrock:InvokeModelWithBidirectionalStream`: cfn-lint's list of Bedrock actions does not contain them. They sit
   only in the `DenyBedrockOffLimits` statement, and `DenyEverythingElse` (a `NotAction` deny) blocks them anyway, so an
   unknown or stale name there weakens nothing (simulation case `off-limits-async-invoke` is an explicit deny).
3. **IAM `SimulateCustomPolicy`**, 170 cases in `infra/test/simulation-cases.json` (re-recorded on 2026-11-30 after the learner isolation change below; the older text in this paragraph says 78, from the first run): both model sets, the allowed Nova
   and Haiku paths, the Guardrail tag rules, every off-limits Bedrock action, other services, and the session policy
   (valid and expired). All 78 matched the intended answer. To repeat it, run
   `node infra/test/simulation.mjs show`, send each case through `iam:SimulateCustomPolicy` (the role policy as the
   policy, the session policy as `PermissionsBoundaryPolicyInputList`), save the decisions as
   `{"ranAt": "...", "results": {"<case id>": {"decision": "..."}}}` and run
   `node infra/test/simulation.mjs apply <file>`. `npx vitest run infra` then fails if a policy file changes without a
   new recording.

Not covered by any of this: the items marked "Not proven" in the status table above.

## Checks that run on a laptop

```bash
npx vitest run infra          # template and policy consistency, recorded simulation, offline
```

They parse the template with `js-yaml` (the single devDependency added for this; it was already installed as a
dependency of ESLint), evaluate `!Sub`, `!If`, `!Join` and friends with sample parameters, and compare the result with
`infra/policies/*.json` for both `ModelSet` values. They also check the region rule, tags, outputs, that no Allow
leaves Sydney, that the only services allowed are Bedrock, the SageMaker hub list, Marketplace view and the Lambda lab services
(Lambda, IAM read plus one PassRole, CloudWatch Logs and metrics) with no IAM write, that the Lambda roles have no
wildcard action, the CORS origins, the budget, the optional trail, and that the session policy built by the backend
only uses ARNs the role policy allows.

## Hardening options added on 2026-11-30 (none are deployed yet)

Each one is off or harmless until you pass its setting. All are covered by offline tests in `infra/test/`.

| Option | Where | What it does | How to turn it on |
|---|---|---|---|
| Learner Lambda limits | `bedrock-labs.yaml`, `LimitLabFunctions` (on by default) | When a learner creates or changes a `bedrock-demo-*` function, a guard Lambda puts memory (512 MB), timeout (30 s), ephemeral storage (512 MB) and reserved concurrency (2) back inside the limits within seconds. IAM cannot enforce these. If the account cannot spare reserved concurrency, that one cap is skipped and logged; memory and timeout still apply. | Deploy the stack. Change the limits with `LabFunctionMaxMemoryMb`, `LabFunctionMaxTimeoutSec`, `LabFunctionMaxConcurrency`. Off: `LimitLabFunctions=false`. |
| Bare-domain redirect | `site.yaml`, `ApexDomainName` | Adds the bare domain (for example `fdeinaws.com`) as a second alias and redirects it to `DomainName` over https with a 301, so a visitor never makes a plain-http request. | 1. Move the domain's DNS to Route 53 (hosted zone, about $0.50 a month) and point the registrar's nameservers at it. 2. Request one ACM certificate in us-east-1 covering both names. 3. Create alias A and AAAA records for both names that point at the distribution. 4. Update `site.yaml` with `CertificateArn` and `ApexDomainName`. |
| Firewall | `site-waf.yaml`, then `site.yaml` `WebAclArn` | A per-IP rate limit in front of the site (5000 requests per 5 minutes), the video pass API (100) and the lab API (100), answering 429. About $8 a month. The lab rule only sees traffic once the lab API is reached through CloudFront (next row). | Deploy `site-waf.yaml` in **us-east-1**, then pass its `WebAclArn` output to `site.yaml`. The Organization policy in this account has denied CloudFormation in us-east-1 before; if it still does, run `scripts/release/create_site_waf.sh` instead (same rules, from `infra/site-waf-rules.json`; use `--dry-run` first). |
| Cognito email through SES | `cognito.yaml`, `SesSourceArn` and `SesFromAddress` | Cognito's built-in sender allows only a few dozen emails a day, which open sign-up can use up. SES removes that limit (about $0.10 per 1,000 emails). | Verify a sender in SES and move the account out of the SES sandbox, then pass the identity ARN and a From address. |
| Lab API behind CloudFront | `bedrock-labs.yaml` (`ApiDomainName`, `ApiCertificateArn`, `DisableDefaultApiEndpoint`) and `site.yaml` (`LabApiDomain`) | Gives the lab API its own host name and forwards `/lab/*` to it through the site's CloudFront, so the firewall covers it. With `DisableDefaultApiEndpoint=true` the public `execute-api` address stops working, so nothing can skip the firewall. | In this order: 1. ACM certificate in **ap-southeast-2** for the API host (for example `lab-api.fdeinaws.com`). 2. Deploy `bedrock-labs.yaml` with `ApiDomainName` and `ApiCertificateArn`. 3. DNS: point the API host at the `ApiDomainTarget` output. 4. Deploy `site.yaml` with `LabApiDomain` (and `WebAclArn`). 5. Rebuild the site with `VITE_LAB_API_URL` set to the site's own address (for example `https://www.fdeinaws.com`) and release it. 6. Start a lab to check it works. 7. Only then set `DisableDefaultApiEndpoint=true`. Doing step 7 earlier would break labs for learners on the old build. |

## Learner isolation for Lambda functions and their logs (2026-11-30, not deployed)

Before, every learner could read, change, run or delete every other learner's `bedrock-demo-*` function and read their
logs. Now the Lambda policy only allows functions and log groups named `bedrock-demo-<learner code>-<anything>`, where the
learner code is the learner's own `learner` session tag (32 hex characters, a one-way hash of their sign-in id).

- **Proven:** all 182 simulation cases (including 32 new ones: another learner's function, logs and guardrail, the old
  `bedrock-demo-x` naming, create, tag, read, update, run, delete) match the intended answers against real IAM, recorded
  in `infra/test/simulation-cases.json`.
- **What learners see:** the lab API returns `learnerCode` when a lab starts or its status is read. The lab panel shows
  the prefix `bedrock-demo-<code>-` with a Copy button, and lab step 3 of the Lambda lab tells them to use it.
- **Guardrails too:** a guardrail must be created with two tags, `lab=bedrock-lab` and `learner=<the learner's own code>`
  (the same code), and only its owner can read, change, run or delete it. A new deny stops anyone putting their own code
  on a guardrail that already carries someone else's. The role policy stays under IAM's 10,240-character limit (9,285
  used). All 182 simulation cases were re-run on real IAM on 2026-11-30 and match. A guardrail created the old way (only
  the `lab` tag) can no longer be used by learners, and an untagged guardrail can still be claimed by whoever tags it first
  (a policy cannot close that; the tag check in this README still applies).
- **Not tested for real:** the live AWS console. Create a function with and without the prefix in a real lab before
  releasing (a function named without it is refused with an access-denied message, which the lab step explains).
- **The voiced guide extension** (`ghost-cursor-aws`) is a separate project and still names functions the old way. Update
  its Lambda steps before relying on it for this lab.
- **Existing functions** named the old way (for example `bedrock-demo-sm42`) become unusable by learners after the
  deploy. Delete them first, or let them expire with the lab account's clean-up.


### Known limit: the role picker lists every role in the account

The Lambda console's "choose an existing role" list calls `iam:ListRoles`, which IAM cannot narrow: the action takes no resource or condition limit. A learner can therefore see the names (only the names) of every role in the account. Removing `iam:ListRoles` would empty the picker and break the Lambda lab. The fix is a lab-only AWS account; until then the role names are the only thing exposed, and the learner role can read and pass only the one lab role.
