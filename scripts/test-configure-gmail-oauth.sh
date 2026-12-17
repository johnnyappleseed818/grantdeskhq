#!/usr/bin/env bash
# Regression tests for the interactive Gmail OAuth bootstrap.  All gcloud and
# HTTP calls are mocked; no credentials, cloud resources, or secrets are used.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="$repo_root/scripts/configure-gmail-oauth.sh"
mock_dir="$(mktemp -d)"
output_file="$(mktemp)"
log_file="$(mktemp)"
input_file="$(mktemp)"
cleanup() { rm -rf "$mock_dir" "$output_file" "$log_file" "$input_file"; }
trap cleanup EXIT HUP INT TERM

cat >"$mock_dir/gcloud" <<'MOCK_GCLOUD'
#!/usr/bin/env bash
set -euo pipefail
printf '%q ' "$@" >>"$MOCK_LOG"
printf '\n' >>"$MOCK_LOG"
for argument in "$@"; do
  if [[ "$argument" == --update-env-vars=* ]]; then
    printf 'UPDATE_ENV=%s\n' "${argument#--update-env-vars=}" >>"$MOCK_LOG"
  fi
done
if [[ "$1" == "auth" && "$2" == "list" ]]; then
  if [[ "${MOCK_MODE:-}" == "service_account" ]]; then
    printf '%s\n' 'vm-runner@grantdeskhq-proto-ek-2026.iam.gserviceaccount.com'
  else
    printf '%s\n' 'eli.katz@zenllm.io'
  fi
  exit 0
fi
if [[ "$1" == "auth" && "$2" == "print-access-token" ]]; then
  printf '%s\n' 'test-access-token'
  exit 0
fi
if [[ "$1" == "services" && "$2" == "list" ]]; then
  printf '%s\n' 'gmail.googleapis.com'
  exit 0
fi
if [[ "$1" == "services" && "$2" == "enable" ]]; then
  echo 'Gmail API should already be enabled in this test.' >&2
  exit 98
fi
if [[ "$1" == "run" && "$2" == "services" ]]; then
  if [[ "$*" == *'serviceAccountName'* ]]; then
    printf '%s\n' 'runtime@grantdeskhq-proto-ek-2026.iam.gserviceaccount.com'
  elif [[ "$*" == *'latestReadyRevisionName'* ]]; then
    printf '%s\n' 'grantdeskhq-prototype-gmailoauth-test'
  else
    printf '%s\n' 'GMAIL_OUTBOUND_ENABLED;OTHER_ENV'
  fi
  exit 0
fi
if [[ "$1" == "secrets" && "$2" == "describe" ]]; then
  exit 1
fi
if [[ "$1" == "secrets" && ( "$2" == "create" || "$2" == "add-iam-policy-binding" || "$2" == "versions" ) ]]; then
  exit 0
fi
echo "unexpected gcloud call: $*" >&2
exit 99
MOCK_GCLOUD

cat >"$mock_dir/curl" <<'MOCK_CURL'
#!/usr/bin/env bash
set -euo pipefail
printf '%q ' "$@" >>"$MOCK_LOG"
printf '\n' >>"$MOCK_LOG"
for argument in "$@"; do
  if [[ "$argument" == 'X-Goog-User-Project: '* ]]; then
    printf 'USER_PROJECT_HEADER=%s\n' "$argument" >>"$MOCK_LOG"
  fi
  if [[ "$argument" == --update-env-vars=* ]]; then
    printf 'UPDATE_ENV=%s\n' "${argument#--update-env-vars=}" >>"$MOCK_LOG"
  fi
done
output_file=''
url=''
request_body=''
while (( $# > 0 )); do
  case "$1" in
    --output) output_file="$2"; shift 2 ;;
    --data) request_body="$2"; shift 2 ;;
    *) url="$1"; shift ;;
  esac
done
[[ -n "$output_file" ]] || exit 97
printf 'IAM_REQUEST_URL=%s\n' "$url" >>"$MOCK_LOG"
printf 'IAM_REQUEST_BODY=%s\n' "$request_body" >>"$MOCK_LOG"
case "${MOCK_MODE}:${url}" in
  success:*cloudresourcemanager*) body='{"permissions":["serviceusage.services.list","secretmanager.secrets.get","secretmanager.secrets.create","secretmanager.versions.add","secretmanager.secrets.setIamPolicy"]}'; status=200 ;;
  success:*run.googleapis*) body='{"permissions":["run.services.get","run.services.update"]}'; status=200 ;;
  partial:*cloudresourcemanager*) body='{"permissions":["serviceusage.services.list","secretmanager.secrets.get","secretmanager.secrets.create","secretmanager.secrets.setIamPolicy"]}'; status=200 ;;
  partial:*run.googleapis*) body='{"permissions":["run.services.get","run.services.update"]}'; status=200 ;;
  partial_service:*cloudresourcemanager*) body='{"permissions":["serviceusage.services.list","secretmanager.secrets.get","secretmanager.secrets.create","secretmanager.versions.add","secretmanager.secrets.setIamPolicy"]}'; status=200 ;;
  partial_service:*run.googleapis*) body='{"permissions":["run.services.get"]}'; status=200 ;;
  http_error:*) body='{"error":{"code":403,"message":"permission denied"}}'; status=403 ;;
  malformed:*) body='not json'; status=200 ;;
  *) echo "unexpected curl request: ${MOCK_MODE}:${url}" >&2; exit 96 ;;
esac
printf '%s' "$body" >"$output_file"
printf '%s' "$status"
MOCK_CURL
chmod 700 "$mock_dir/gcloud" "$mock_dir/curl"

script_payload="$(base64 --wrap=0 "$target")"
run_case() {
  local mode="$1" expected_status="$2" expected_text="$3" input="$4"
  : >"$log_file"
  printf '%s' "$input" >"$input_file"
  local command
  command="env PATH=${mock_dir}:\$PATH MOCK_MODE=${mode} MOCK_LOG=${log_file} bash -c \"\$(printf '%s' '${script_payload}' | base64 -d)\""
  set +e
  script -qec "$command" /dev/null <"$input_file" >"$output_file" 2>&1
  local actual_status=$?
  set -e
  if [[ "$actual_status" -ne "$expected_status" ]]; then
    echo "${mode}: expected exit ${expected_status}, got ${actual_status}" >&2
    cat "$output_file" >&2
    exit 1
  fi
  if ! grep -Fq "$expected_text" "$output_file"; then
    echo "${mode}: expected output missing: ${expected_text}" >&2
    cat "$output_file" >&2
    exit 1
  fi
  if [[ "$mode" != success ]] && grep -Fq 'Google OAuth client ID' "$output_file"; then
    echo "${mode}: prompted for OAuth input after a failed preflight" >&2
    exit 1
  fi
}

run_case success 0 'Configured zero-traffic Gmail OAuth candidate' $'12345-test.apps.googleusercontent.com\nnot-a-real-secret\n'
# Input arrives through a pseudo-terminal in bulk, so its terminal echo is not
# representative of an operator typing after `read -s` disables echo.  The
# durable safety property here is that the secret never reaches a cloud command
# or its command log.
if grep -Fq 'not-a-real-secret' "$log_file"; then
  echo 'success: OAuth client secret appeared in a cloud command log' >&2; exit 1
fi
if ! grep -Fq 'X-Goog-User-Project: grantdeskhq-proto-ek-2026' "$log_file"; then
  echo 'success: missing X-Goog-User-Project header' >&2; exit 1
fi
if ! grep -Fq 'cloudresourcemanager.googleapis.com' "$log_file" || ! grep -Fq 'run.googleapis.com' "$log_file"; then
  echo 'success: project and Cloud Run IAM endpoints were not both checked' >&2; exit 1
fi
if ! grep -Fq 'IAM_REQUEST_URL=https://cloudresourcemanager.googleapis.com/v1/projects/grantdeskhq-proto-ek-2026:testIamPermissions' "$log_file" || \
  ! grep -Fq 'IAM_REQUEST_BODY={"permissions": ["serviceusage.services.list", "secretmanager.secrets.get", "secretmanager.secrets.create", "secretmanager.versions.add", "secretmanager.secrets.setIamPolicy"]}' "$log_file"; then
  echo 'success: project IAM request did not contain the exact required permissions' >&2; exit 1
fi
if ! grep -Fq 'IAM_REQUEST_URL=https://run.googleapis.com/v2/projects/grantdeskhq-proto-ek-2026/locations/us-central1/services/grantdeskhq-prototype:testIamPermissions' "$log_file" || \
  ! grep -Fq 'IAM_REQUEST_BODY={"permissions": ["run.services.get", "run.services.update"]}' "$log_file"; then
  echo 'success: Cloud Run IAM request did not contain the exact required permissions' >&2; exit 1
fi
if grep -Fq 'services enable' "$log_file"; then
  echo 'success: enabled Gmail API despite enabled status' >&2; exit 1
fi
if ! grep -Fq 'GMAIL_BUSINESS_POSTAL_ADDRESS=GrantDeskHQ, 1021 East Lincolnway, Cheyenne, WY 82001' "$log_file" || ! grep -Fq 'GMAIL_OUTBOUND_ENABLED=false' "$log_file" || ! grep -Fq -- '--no-traffic' "$log_file"; then
  echo 'success: expected comma-safe zero-traffic, outbound-disabled update is missing' >&2; exit 1
fi

run_case service_account 2 'Refusing to run as service account' ''
run_case partial 3 'Missing required project permission(s): secretmanager.versions.add' ''
run_case partial_service 3 'Missing required Cloud Run service grantdeskhq-prototype permission(s): run.services.update' ''
run_case http_error 3 'Permission preflight API failure for project: HTTP 403: permission denied.' ''
run_case malformed 3 'Permission preflight returned malformed JSON for project' ''
printf 'configure-gmail-oauth tests: PASS\n'
