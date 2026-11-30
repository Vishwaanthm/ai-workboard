#!/usr/bin/env bash
# Creates the site firewall (the same web ACL as infra/site-waf.yaml) with the AWS CLI, for when CloudFormation is not
# allowed in us-east-1. A CloudFront web ACL always lives in us-east-1. The rules come from infra/site-waf-rules.json,
# which a test keeps identical to the template.
#
#   ./create_site_waf.sh              # create it (or say it already exists) and print its ARN
#   ./create_site_waf.sh --dry-run    # print the command without running it
#
# Then pass the printed ARN as the WebAclArn parameter of infra/site.yaml.
# Needs the AWS CLI signed in to the account that holds the site. Settings: AWS_CLI.
set -euo pipefail
cd "$(dirname "$0")/../.."
AWS="${AWS_CLI:-$(command -v aws || echo '/c/Program Files/Amazon/AWSCLIV2/aws.exe')}"
REGION=us-east-1
RULES="infra/site-waf-rules.json"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

ACCOUNT="$("$AWS" sts get-caller-identity --query Account --output text)"
NAME="ai-workboard-${ACCOUNT}-site"

existing="$("$AWS" wafv2 list-web-acls --scope CLOUDFRONT --region "$REGION" --query "WebACLs[?Name=='${NAME}'].ARN | [0]" --output text)"
if [ -n "$existing" ] && [ "$existing" != "None" ]; then
  echo "The web ACL already exists. Use this as WebAclArn:"
  echo "$existing"
  exit 0
fi

cmd=("$AWS" wafv2 create-web-acl --scope CLOUDFRONT --region "$REGION" --name "$NAME"
  --description "Per-IP rate limits for the AI Workboard site, its video pass API and its lab API"
  --default-action 'Allow={}'
  --visibility-config 'SampledRequestsEnabled=true,CloudWatchMetricsEnabled=true,MetricName=ai-workboard-site'
  --rules "file://${RULES}"
  --tags 'Key=Project,Value=ai-workboard'
  --query 'Summary.ARN' --output text)

if [ "$DRY" = 1 ]; then
  printf '%q ' "${cmd[@]}"; echo
  exit 0
fi
arn="$("${cmd[@]}")"
echo "Created. Use this as WebAclArn:"
echo "$arn"
