#!/usr/bin/env bash
# Throwaway Cognito users for the end-to-end tests. They are named e2e-<random>@example.com, get a random password
# kept only in .creds/ (git-ignored), and are deleted afterwards. Real learners are never touched.
#
#   ./users.sh snapshot            # once, while the pool holds only real learners: remember who they are
#   ./users.sh create enrolled     # a learner in the lab-learners group (also written to .creds/cred.txt)
#   ./users.sh create plain no     # a signed-in learner who is NOT enrolled
#   ./users.sh create cert         # another enrolled learner (the finish-the-course journey)
#   ./users.sh delete-all          # delete every throwaway user, check the pool matches the snapshot, remove .creds
#
# Needs the AWS CLI signed in (aws login) to the account that holds the learner pool.
# Settings: LAB_USER_POOL_ID, LAB_GROUP, AWS_REGION, AWS_CLI.
set -u
cd "$(dirname "$0")"
POOL="${LAB_USER_POOL_ID:-ap-southeast-2_c7KeScqI1}"
GROUP="${LAB_GROUP:-lab-learners}"
REGION="${AWS_REGION:-ap-southeast-2}"
AWS="${AWS_CLI:-$(command -v aws || echo '/c/Program Files/Amazon/AWSCLIV2/aws.exe')}"
SNAP=".creds/real_users_before.json"
mkdir -p .creds

list_users() { "$AWS" cognito-idp list-users --user-pool-id "$POOL" --region "$REGION" --query "Users[].Username" --output json; }

case "${1:-}" in
  snapshot)
    [ -e "$SNAP" ] && { echo "a snapshot already exists ($SNAP). Delete it only if the pool holds just real learners right now."; exit 1; }
    list_users > "$SNAP" || { echo "could not list the pool (is the AWS CLI signed in?)"; rm -f "$SNAP"; exit 1; }
    echo "snapshot saved: $(python -I -c "import json;print(len(json.load(open('$SNAP'))))") users. Check that is exactly your real learners."
    ;;

  create)
    label="${2:-}"; enrol="${3:-yes}"
    [[ "$label" =~ ^[a-z]{2,12}$ ]] || { echo "usage: $0 create <label a-z> [yes|no]   (yes = in the $GROUP group)"; exit 1; }
    [ -e ".creds/cred_$label.txt" ] && { echo "cred_$label.txt already exists; run delete-all first"; exit 1; }
    email="e2e-$(head -c 5 /dev/urandom | od -An -tx1 | tr -d ' \n')@example.com"
    password="$(LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 18)Aa1!"
    printf '%s\n%s\n' "$email" "$password" > ".creds/cred_$label.txt"
    # Create, then CHECK the user exists: a retried request can report "already exists" for a user that was just made.
    "$AWS" cognito-idp admin-create-user --user-pool-id "$POOL" --username "$email" --region "$REGION" \
      --user-attributes Name=email,Value="$email" Name=email_verified,Value=true --message-action SUPPRESS >/dev/null 2>&1
    "$AWS" cognito-idp admin-get-user --user-pool-id "$POOL" --username "$email" --region "$REGION" --query UserStatus --output text >/dev/null 2>&1 \
      || { echo "could not create the user"; rm -f ".creds/cred_$label.txt"; exit 1; }
    "$AWS" cognito-idp admin-set-user-password --user-pool-id "$POOL" --username "$email" --password "$password" --permanent --region "$REGION" \
      || { echo "could not set the password"; exit 1; }
    if [ "$enrol" = "yes" ]; then
      "$AWS" cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username "$email" --group-name "$GROUP" --region "$REGION" \
        || { echo "could not add the user to $GROUP"; exit 1; }
    fi
    [ "$label" = "enrolled" ] && cp ".creds/cred_$label.txt" .creds/cred.txt
    echo "user '$label' ready (in $GROUP: $enrol)"
    ;;

  delete-all)
    ok=1
    for f in .creds/cred_*.txt; do
      [ -e "$f" ] || continue
      email="$(sed -n 1p "$f")"
      if [[ "$email" =~ ^e2e-[0-9a-f]+@example\.com$ ]] && "$AWS" cognito-idp admin-delete-user --user-pool-id "$POOL" --username "$email" --region "$REGION"; then
        echo "deleted $(basename "$f" .txt | sed 's/^cred_//') test user"
      else
        echo "DELETE FAILED for $f (kept)"; ok=0
      fi
    done
    now="$(list_users)" || { echo "could not list the pool afterwards"; exit 1; }
    if [ -e "$SNAP" ]; then
      python -I -c "
import json,sys
a=sorted(json.loads(sys.argv[1])); b=sorted(json.load(open('$SNAP')))
print('users now:', len(a), '| identical to the snapshot of the real learners:', a==b)
sys.exit(0 if a==b else 2)" "$now" || ok=0
    else
      echo "no snapshot taken, so the pool was not compared (users now: $(python -I -c "import json,sys;print(len(json.loads(sys.argv[1])))" "$now"))"
    fi
    # Remove credentials only after every deletion is confirmed, never before.
    if [ "$ok" = 1 ]; then rm -f .creds/cred_*.txt .creds/cred.txt && echo "credential files removed"; else echo "NOT removing credential files: something above failed"; exit 1; fi
    ;;

  *) sed -n 2,12p "$0"; exit 1 ;;
esac
