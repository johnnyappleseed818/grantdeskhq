#!/usr/bin/env bash
# Configure Gmail OAuth credentials without placing a client secret in shell
# history, Cloud Run environment variables, logs, or the repository.
set -euo pipefail
set +x

PROJECT="grantdeskhq-proto-ek-2026"
REGION="us-central1"
SERVICE="grantdeskhq-prototype"
CLIENT_SECRET_NAME="grantdeskhq-gmail-oauth-client-secret"
TOKEN_KEY_SECRET_NAME="grantdeskhq-gmail-token-encryption-key"
REDIRECT_URI="https://grantdeskhq.com/api/gtm/gmail/oauth/callback"

if [[ ! -t 0 || ! -t 1 ]]; then
  echo "Run this command from an interactive private terminal; it will never accept the OAuth secret through an argument or environment variable." >&2
  exit 2
fi
command -v gcloud >/dev/null || { echo "gcloud is required." >&2; exit 2; }
command -v openssl >/dev/null || { echo "openssl is required to create the token-encryption key." >&2; exit 2; }
command -v curl >/dev/null || { echo "curl is required for the permission preflight." >&2; exit 2; }
command -v python3 >/dev/null || { echo "python3 is required for the permission preflight." >&2; exit 2; }

# This must be an interactive Cloud Shell user identity, never the restricted
# development-VM service account. It prevents secret entry before a known IAM
# failure and intentionally does not change VM permissions.
active_account="$(gcloud auth list --project="$PROJECT" --filter='status:ACTIVE' --format='value(account)' 2>/dev/null | head -n1)"
if [[ -z "$active_account" ]]; then
  echo "No active gcloud identity is configured. Run this from an authenticated Cloud Shell terminal." >&2
  exit 2
fi
if [[ "$active_account" == *@*.iam.gserviceaccount.com ]]; then
  echo "Refusing to run as service account $active_account. Run this from Cloud Shell as your authenticated user; VM service-account permissions are intentionally not used." >&2
  exit 2
fi

# Determine whether activation is needed before asking for any secret. Gmail is
# normally already enabled, which skips serviceusage.services.enable entirely.
if ! gmail_api_name="$(gcloud services list --enabled --project="$PROJECT" --filter='config.name=gmail.googleapis.com' --format='value(config.name)' 2>/dev/null | head -n1)"; then
  echo "Unable to read Gmail API status. No OAuth secret was requested." >&2
  exit 3
fi
if [[ "$gmail_api_name" == "gmail.googleapis.com" ]]; then
  gmail_api_enabled="true"
else
  gmail_api_enabled="false"
fi

# Verify the exact project-scoped permissions required by this script before
# showing a hidden-input prompt. The bearer token remains in process memory,
# is never printed, and is unset immediately after the preflight request.
required_permissions=(
  "serviceusage.services.list"
  "run.services.get"
  "run.services.update"
  "secretmanager.secrets.get"
  "secretmanager.secrets.create"
  "secretmanager.versions.add"
  "secretmanager.secrets.setIamPolicy"
)
if [[ "$gmail_api_enabled" == "false" ]]; then
  required_permissions+=("serviceusage.services.enable")
fi
permission_payload="$(python3 - "${required_permissions[@]}" <<'PYTHON'
import json
import sys
print(json.dumps({"permissions": sys.argv[1:]}))
PYTHON
)"
access_token="$(gcloud auth print-access-token --project="$PROJECT")"
if ! permission_response="$(curl --fail --silent --show-error \
  --request POST \
  --header "Authorization: Bearer ${access_token}" \
  --header 'Content-Type: application/json' \
  --data "$permission_payload" \
  "https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}:testIamPermissions")"; then
  unset access_token
  echo "Unable to complete the project permission preflight. Confirm that this Cloud Shell user can test IAM permissions on project ${PROJECT}; no OAuth secret was requested." >&2
  exit 3
fi
unset access_token
granted_permissions="$(python3 -c 'import json,sys; print("\\n".join(json.load(sys.stdin).get("permissions", [])))' <<<"$permission_response")"
missing_permissions=()
for permission in "${required_permissions[@]}"; do
  if ! grep -Fxq "$permission" <<<"$granted_permissions"; then
    missing_permissions+=("$permission")
  fi
done
if (( ${#missing_permissions[@]} > 0 )); then
  printf 'Missing required project permission(s): %s\n' "${missing_permissions[*]}" >&2
  echo "No OAuth secret was requested or stored." >&2
  exit 3
fi

runtime_service_account="$(gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format="value(spec.template.spec.serviceAccountName)")"
if [[ ! "$runtime_service_account" =~ ^[^[:space:]@]+@[^[:space:]@]+\.iam\.gserviceaccount\.com$ ]]; then
  echo "The Cloud Run service does not expose a valid runtime service account." >&2
  exit 1
fi

# Inspect only names and existence metadata from a prior attempt. No secret
# version or environment value is read or displayed.
configured_env_names="$(gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format="value(spec.template.spec.containers[0].env.name)")"
prior_gmail_envs="$(tr ';,' '\n' <<<"$configured_env_names" | grep -E '^GMAIL_' || true)"
if gcloud secrets describe "$CLIENT_SECRET_NAME" --project="$PROJECT" >/dev/null 2>&1; then
  prior_client_secret="present"
else
  prior_client_secret="absent"
fi
if gcloud secrets describe "$TOKEN_KEY_SECRET_NAME" --project="$PROJECT" >/dev/null 2>&1; then
  prior_token_key="present"
else
  prior_token_key="absent"
fi
printf 'Active Cloud Shell identity: %s\n' "$active_account"
printf 'Gmail API enabled: %s\n' "$gmail_api_enabled"
printf 'Previous Gmail configuration: env_names=%s; oauth_client_secret=%s; token_encryption_key=%s\n' \
  "${prior_gmail_envs//$'\n'/ }" "$prior_client_secret" "$prior_token_key"

if [[ "$gmail_api_enabled" == "false" ]]; then
  gcloud services enable gmail.googleapis.com --project="$PROJECT" >/dev/null
  printf 'Enabled Gmail API for %s.\n' "$PROJECT"
fi

umask 077
secret_file="$(mktemp)"
key_file="$(mktemp)"
cleanup() { rm -f "$secret_file" "$key_file"; }
trap cleanup EXIT HUP INT TERM

printf "Google OAuth client ID (Web application): " >&2
IFS= read -r client_id
printf "Google OAuth client secret (input hidden): " >&2
IFS= read -r -s client_secret
printf "\n" >&2
printf "Accurate business postal address for every outreach message: " >&2
IFS= read -r postal_address
printf "Approved Gmail first-touch limit per business day (1-500): " >&2
IFS= read -r daily_limit

if [[ ! "$client_id" =~ ^[0-9A-Za-z._-]+\.apps\.googleusercontent\.com$ ]]; then
  echo "The client ID does not have the expected Google Web OAuth format." >&2
  exit 2
fi
if [[ -z "$client_secret" ]]; then
  echo "A non-empty OAuth client secret is required." >&2
  exit 2
fi
if [[ -z "${postal_address//[[:space:]]/}" ]]; then
  echo "An accurate business postal address is required for compliant outreach." >&2
  exit 2
fi
if [[ ! "$daily_limit" =~ ^[1-9][0-9]{0,2}$ ]] || (( daily_limit > 500 )); then
  echo "The approved daily first-touch limit must be an integer from 1 through 500." >&2
  exit 2
fi

printf "%s" "$client_secret" > "$secret_file"
unset client_secret

# gcloud uses commas to separate ordinary --update-env-vars values. Supply a
# custom delimiter absent from the entered values so a normal address such as
# "123 Main St, Cleveland, OH 44114" stays a single environment value.
postal_address="$(tr '\r\n' '  ' <<<"$postal_address")"
update_delimiter=""
for candidate_delimiter in '|' '@' '%' '~' ';' ':'; do
  if [[ "$client_id$postal_address$daily_limit" != *"$candidate_delimiter"* ]]; then
    update_delimiter="$candidate_delimiter"
    break
  fi
done
if [[ -z "$update_delimiter" ]]; then
  echo "Postal address contains every supported gcloud delimiter; use a standard one-line mailing address." >&2
  exit 2
fi
update_env_vars="^${update_delimiter}^GMAIL_OAUTH_CLIENT_ID=${client_id}${update_delimiter}GMAIL_OAUTH_REDIRECT_URI=${REDIRECT_URI}${update_delimiter}GMAIL_OUTBOUND_ENABLED=false${update_delimiter}GMAIL_BUSINESS_POSTAL_ADDRESS=${postal_address}${update_delimiter}GMAIL_DAILY_FIRST_TOUCH_LIMIT=${daily_limit}"

if gcloud secrets describe "$CLIENT_SECRET_NAME" --project="$PROJECT" >/dev/null 2>&1; then
  gcloud secrets versions add "$CLIENT_SECRET_NAME" --project="$PROJECT" --data-file="$secret_file" >/dev/null
else
  gcloud secrets create "$CLIENT_SECRET_NAME" --project="$PROJECT" --replication-policy=automatic --data-file="$secret_file" >/dev/null
fi

# This independent key lets the OAuth client secret rotate without making an
# already connected mailbox unreadable. It is created once and never printed.
if ! gcloud secrets describe "$TOKEN_KEY_SECRET_NAME" --project="$PROJECT" >/dev/null 2>&1; then
  openssl rand -base64 48 > "$key_file"
  gcloud secrets create "$TOKEN_KEY_SECRET_NAME" --project="$PROJECT" --replication-policy=automatic --data-file="$key_file" >/dev/null
fi

for secret_name in "$CLIENT_SECRET_NAME" "$TOKEN_KEY_SECRET_NAME"; do
  gcloud secrets add-iam-policy-binding "$secret_name" --project="$PROJECT" \
    --member="serviceAccount:$runtime_service_account" --role="roles/secretmanager.secretAccessor" >/dev/null
done

# --no-traffic preserves the current serving revision. The resulting revision
# is a configuration candidate and must pass the normal release gate before
# promotion. Outbound remains explicitly disabled. Instantly is retired: its
# credential binding is removed here, while Firestore history and suppressions
# remain untouched for reconciliation and duplicate prevention.
gcloud run services update "$SERVICE" --project="$PROJECT" --region="$REGION" --no-traffic \
  --update-env-vars="$update_env_vars" \
  --remove-env-vars="INSTANTLY_INTEGRATION_ENABLED,INSTANTLY_OUTBOUND_ENABLED,INSTANTLY_OUTBOUND_EMAIL_ENABLED,INSTANTLY_AUTO_HANDOFF_ENABLED,INSTANTLY_DIRECT_ENABLED,INSTANTLY_PARTNER_ENABLED,INSTANTLY_DIRECT_CAMPAIGN_ID,INSTANTLY_PARTNER_CAMPAIGN_ID" \
  --remove-secrets="INSTANTLY_API_KEY,HUNTER_API_KEY" \
  --update-secrets="GMAIL_OAUTH_CLIENT_SECRET=$CLIENT_SECRET_NAME:latest,GMAIL_TOKEN_ENCRYPTION_KEY=$TOKEN_KEY_SECRET_NAME:latest" >/dev/null

revision="$(gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format="value(status.latestReadyRevisionName)")"
printf "Configured zero-traffic Gmail OAuth candidate: %s\n" "$revision"
printf "Outbound remains disabled. After its release gate passes, sign in as the designated owner at https://grantdeskhq.com/gtm/gmail and select Connect Gmail.\n"
