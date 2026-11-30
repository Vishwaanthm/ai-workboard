# Releasing the AI Workboard site

How the live site at https://www.fdeinaws.com is changed, safely and repeatably. Everything here was used for real
releases; nothing needs the old scratch folders any more.

## What is live

| Piece | Where |
|---|---|
| Site files | S3 bucket `ai-workboard-423479235237-apse2` (Sydney, account 423479235237), private, read only through CloudFront |
| CDN | CloudFront distribution `E3FCB3KTJKB9C6` (alias www.fdeinaws.com), stack `ai-workboard-site`, template `infra/site.yaml` |
| Sign-in | Cognito, stack `ai-workboard-auth` (`infra/cognito.yaml`) |
| Labs | stack `ai-workboard-labs` (`infra/bedrock-labs.yaml`, code in `backend/lab-session`) |
| Video lock | stack `ai-workboard-video` (`infra/video-access.yaml`, code in `backend/video-access`); the signing key is the secret `ai-workboard/video-signing-key` in Secrets Manager |
| Uptime alarm | stack `ai-workboard-site-monitor` (`infra/site-monitor.yaml`) |

How files are cached: everything in `assets/` has a content hash in its name and is cached for a year ("immutable"),
so a changed file always gets a **new name**; `index.html` is `no-cache` and is the one file that points at the
current names. That is why `index.html` is always uploaded last. The lesson videos live under `videos/`, are locked
behind a signed pass, and are never touched by a normal release.

You need: the AWS CLI signed in (`aws login`), Node, Python 3 with `playwright` and `Pillow` for the checks.

## Release from the source (the normal way)

The source now reproduces the live site exactly (checked page by page and pixel by pixel, 2026-11-25), so a release
is: change the source, test it, build it, prove the build, upload it.

```
npm run typecheck && npx eslint . && npx vitest run          # 1. the tests must pass
bash scripts/release/build_live.sh  ../build-NEXT            # 2. build with the live settings (read from the stacks)
npx vite preview --outDir ../build-NEXT --port 4500 --strictPort   # 3. serve it (in another terminal)
python scripts/e2e/compare_with_live.py http://127.0.0.1:4500            # 4a. page text vs live: only the changes you MEANT may differ
python scripts/e2e/compare_with_live.py http://127.0.0.1:4500 --pixels   # 4b. pictures vs live
python scripts/release/verify_bundle.py ../build-NEXT                    # 5. every reference resolves, every script parses
python scripts/release/pull_live.py ../live-before                       # 6. what is live right now (also your rollback copy)
python scripts/release/upload_site.py ../build-NEXT --base ../live-before --dry-run    # 7. see exactly what would upload
python scripts/release/upload_site.py ../build-NEXT --base ../live-before --invalidate E3FCB3KTJKB9C6   # 8. upload, clear the cache
```

Then run the live checks (`scripts/e2e/README.md`). Step 7 should list only changed code files (`assets/…`),
`index.html`, and any public file you changed on purpose. Videos and the build manifest are skipped automatically.

Keep `public/downloads/ghost-cursor-aws.zip` equal to the extension build you released, or the download changes with
the release.

## Patch the live bundle (when the source is not ready)

Used for the quick fixes of 2026-11 (transcript, descriptions, quizzes, video lock). Edits the minified files that are
live, without a build.

```
python scripts/release/pull_live.py ../live-before
python scripts/release/patch_bundle.py ../live-before ../live-patched path/to/spec.py
python scripts/release/verify_bundle.py ../live-patched --contains "text you added" --absent "text you removed"
python scripts/release/upload_site.py ../live-patched --base ../live-before --dry-run
python scripts/release/upload_site.py ../live-patched --base ../live-before --invalidate E3FCB3KTJKB9C6
```

`patch_bundle.py` applies your edits, then renames every file that changed **and every file that imports one**
(names come from the new contents, so the same edits always give the same names) and rewrites all references and
`index.html`. A spec is a small Python file:

```python
EDITS = {                                  # file name prefix + extension -> list of (old text, new text, how many times old occurs)
    ("LessonPage-", "js"): [("old code", "new code", 1)],
}
INDEX_EDITS = [("old head text", "new head text", 1)]      # optional: edits to index.html
ADD_FILES = {"downloads/x.zip": "C:/path/to/file.zip"}     # optional: files to add (site path -> local file)
```

`EDITS` may also be a function that takes the dict of file texts and returns the dict (for data computed from a
file). The tool refuses to run if a prefix matches zero or several files, or an `old` text occurs a different number
of times than you said, so a change in the live code is noticed instead of silently mis-patched. A worked example,
with its two code snippets, is in `specs/2026-11-25-video-hardening/`. It reproduces that release **byte for byte**
(checked: 109 of 109 files identical), which is how the tool itself was tested.

## Changing the AWS setup (CloudFormation)

Always through a change set: preview, read it, then run it.

```
aws cloudformation create-change-set --stack-name ai-workboard-site --change-set-name NAME --change-set-type UPDATE \
  --template-body file://infra/site.yaml --parameters ParameterKey=DomainName,UsePreviousValue=true ... --region ap-southeast-2
aws cloudformation describe-change-set --stack-name ai-workboard-site --change-set-name NAME --region ap-southeast-2 \
  --query "Changes[].ResourceChange.[Action,LogicalResourceId,ResourceType,Replacement]" --output text
aws cloudformation execute-change-set --stack-name ai-workboard-site --change-set-name NAME --region ap-southeast-2
```

Things learned the hard way:
- **Template rules are checked when the update runs, not when you preview it.** The `VideoLock` rule in `site.yaml`
  refuses an update that empties the key group or API address while the lock is enabled; the preview can still look
  fine. The refusal rolls back and leaves the lock in place (proved on a scratch stack). To unlock on purpose, set
  `VideoLock=disabled`.
- Delete a change set you will not run (`delete-change-set`), so nobody runs it by mistake.
- The stack parameters `VideoKeyGroupId` and `VideoApiDomain` come from the outputs of `ai-workboard-video`.
- A small CloudFront Function (`RouteFunction` in `infra/site.yaml`) serves `index.html` for the app's known pages and
  answers any other address with a real 404. CloudFront turns a 403 or 404 from the origin (a missing file, a denied
  video) into a real 404 with `/404.html`. That rule covers every origin, including the pass service, which is why the
  pass service answers a denial with HTTP 200 and `{"ok":false}`. When you add a page route to `src/routes.tsx`, add its
  first path part to `PAGES` in that function too (a test fails until you do).
- Service Control Policy: most services are Sydney-only; CloudFormation and SNS are denied in us-east-1.

## Video lock: how the pass works, and key rotation

A signed-in learner who is in the Cognito group `lab-learners` gets three cookies from `POST /video-access` (valid 1
hour, renewed by the lesson page at 60%, cleared by `POST /video-access/clear` on Log out). CloudFront serves
`/videos/*` only with them. New learners must be enrolled: `node scripts/lab-enrollment.mjs enroll <email>` (see
`backend/lab-session/README.md`).

### Rotating the signing key (proved live on 2026-11-26, no learner cut off)

**A CloudFront public key can never be edited, only added or removed** (the first version of this runbook said to change
the reference in the template; CloudFormation refuses that: "Invalid request provided: AWS::CloudFront::PublicKey", the
update rolls back). So `infra/video-access.yaml` has two key **slots**, A and B. Each slot is a public key plus a secret
that holds its private key (parameters `PublicKeyPem` + `SigningKeySecretArn` for A, `NextPublicKeyPem` +
`NextSigningKeySecretArn` for B). Both public keys sit in the key group, so a pass signed by either is accepted.
`ActiveSlot` (A or B) says which one signs new passes. A slot is empty when its two parameters are empty. Each change
below is a normal change set (preview, read, execute); pass every other parameter as `UsePreviousValue=true`.

Rotating from the active slot X to the empty slot Y (`openssl` and the AWS CLI; the private key never goes in chat or git):

1. **New key pair and secret.** `openssl genrsa -out new.pem 2048`, `openssl rsa -in new.pem -pubout -out new_pub.pem`,
   then `aws secretsmanager create-secret --name ai-workboard/video-signing-key-<new name> --secret-string file://new.pem
   --tags Key=Project,Value=ai-workboard`, and delete `new.pem` afterwards. Note the secret's ARN.
2. **Add Y.** Change set: Y's public key parameter = contents of `new_pub.pem`, Y's secret parameter = the ARN, `ActiveSlot`
   unchanged. The preview shows `Add` of the new key and `Modify` of the key group, nothing replaced. Nothing signs with
   the new key yet. Check CloudFront accepts it (it took under a minute on 2026-11-26) before the next step: sign a test
   pass with `new.pem` by hand (RSA-SHA1 over a custom policy, as `backend/video-access/index.cjs` does) and request a video.
3. **Switch.** Change set: `ActiveSlot` = Y. Only the function's settings change. New passes are signed by the new key;
   passes already issued (signed by X) keep working until they expire, so nobody is cut off mid-lesson.
4. **Retire X, one pass lifetime later (1 hour, plus a few minutes).** Change set: X's two parameters = empty. The old
   key is deleted and the key group holds only Y. Then `aws secretsmanager delete-secret` the old secret (7-day recovery).
5. **Next time**, the new key goes into the now empty slot X. A key name and reference can only be used once, so give that
   slot a **new label** the first time it is refilled: `KeyLabelA` or `KeyLabelB` = `-2` (then `-3` ...).

Verify with `python scripts/e2e/t_rotation.py` (before, and after the switch) and `python scripts/e2e/t_rotation.py retired`
(after step 4): the old pass still works in the overlap, a reload gets a pass with the new key id, and once the old key is
retired the old pass fetches nothing. The template's rules fail the update, when it runs, if the active slot lacks its
key or secret or a slot is half set. **Rollback** of a step: run the same change set with the previous parameter values.
Rotating on a suspected leak is the exception: do steps 2, 3 and 4 back to back, accepting that learners with an old pass
must reload the lesson once.

## Housekeeping

- `python scripts/release/stale_assets.py ../live-before` lists code files left over from older releases. Each release
  leaves its old files on purpose (an old browser tab may still need them). They were 5.4 MB in 2026-11; deleting them
  is optional and best done weeks after a release, on the bucket itself.
- The bucket is versioned (old versions kept 30 days), so a wrongly uploaded file can be restored from S3 versions.
- **Rollback** of a release: upload the previous `index.html` (from your `../live-before` pull) with
  `upload_site.py` against the new state, or restore the previous version of `index.html` in S3. The old code files are
  still there, so the old page works immediately after the cache is cleared.

## Known differences between source and live (as of 2026-11-25)

- The live home page data carries a dormant `hub` section (a "Start learning" link plus empty lists) that the source
  does not have. It shows nothing, so the pages are identical.
- `index.html` is written on several lines in the source and one line in the live copy: the same tags.
- `consoleLab` and the video gate come from build settings (`build_live.sh` sets them); a plain `npm run dev` has
  neither, so labs and the video lock are off locally by design.
- The text blanks in `src/data/home.ts`, `site.ts` and `course.ts` ("no announcement", empty subtitle, instructor
  bio and labs blurb) are intentional: the owner has not written those words yet, and the interface hides empty ones.
