#!/usr/bin/env bash
# Builds the site from the source exactly the way the live site is configured, into a new folder.
#
#   bash scripts/release/build_live.sh OUT_DIR
#
# The public build settings (sign-in client, Cognito domain, lab API address) are read from the deployed stacks, so
# they can never go stale. They are public values, not secrets. Needs the AWS CLI signed in (aws login).
# After building, compare with the live site (scripts/e2e/compare_with_live.py) before uploading anything.
set -eu
OUT="${1:?usage: build_live.sh OUT_DIR}"
[ -e "$OUT" ] && { echo "$OUT already exists; choose a new folder"; exit 1; }
cd "$(dirname "$0")/../.."
REGION="${AWS_REGION:-ap-southeast-2}"
AWS="${AWS_CLI:-$(command -v aws || echo '/c/Program Files/Amazon/AWSCLIV2/aws.exe')}"
out() { "$AWS" cloudformation describe-stacks --stack-name "$1" --region "$REGION" --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text; }

CLIENT_ID="$(out ai-workboard-auth ClientId)"
COGNITO_DOMAIN="$(out ai-workboard-auth CognitoDomain)"
LAB_API="$(out ai-workboard-labs ApiUrl)"
for v in "$CLIENT_ID" "$COGNITO_DOMAIN" "$LAB_API"; do
  [ -n "$v" ] && [ "$v" != "None" ] || { echo "could not read a stack output (is the AWS CLI signed in?)"; exit 1; }
done

export VITE_COGNITO_DOMAIN="$COGNITO_DOMAIN"
export VITE_COGNITO_CLIENT_ID="$CLIENT_ID"
export VITE_COGNITO_PROVIDERS="${VITE_COGNITO_PROVIDERS:-google}"   # add microsoft here once that sign-in is connected
export VITE_LAB_API_URL="$LAB_API"
export VITE_VIDEO_GATE=true                                          # the lesson page asks for its video pass

echo "building with: Cognito domain $COGNITO_DOMAIN, providers $VITE_COGNITO_PROVIDERS, lab API $LAB_API, video gate on"
npx vite build --outDir "$OUT" --emptyOutDir
echo "built into $OUT"
