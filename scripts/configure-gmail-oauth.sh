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

gcloud services enable gmail.googleapis.com --project="$PROJECT" >/dev/null
runtime_service_account="$(gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format="value(spec.template.spec.serviceAccountName)")"
if [[ ! "$runtime_service_account" =~ ^[^[:space:]@]+@[^[:space:]@]+\.iam\.gserviceaccount\.com$ ]]; then
  echo "The Cloud Run service does not expose a valid runtime service account." >&2
  exit 1
fi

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
  --update-env-vars="GMAIL_OAUTH_CLIENT_ID=$client_id,GMAIL_OAUTH_REDIRECT_URI=$REDIRECT_URI,GMAIL_OUTBOUND_ENABLED=false,GMAIL_BUSINESS_POSTAL_ADDRESS=$postal_address,GMAIL_DAILY_FIRST_TOUCH_LIMIT=$daily_limit" \
  --remove-env-vars="INSTANTLY_INTEGRATION_ENABLED,INSTANTLY_OUTBOUND_ENABLED,INSTANTLY_OUTBOUND_EMAIL_ENABLED,INSTANTLY_AUTO_HANDOFF_ENABLED,INSTANTLY_DIRECT_ENABLED,INSTANTLY_PARTNER_ENABLED,INSTANTLY_DIRECT_CAMPAIGN_ID,INSTANTLY_PARTNER_CAMPAIGN_ID" \
  --remove-secrets="INSTANTLY_API_KEY,HUNTER_API_KEY" \
  --update-secrets="GMAIL_OAUTH_CLIENT_SECRET=$CLIENT_SECRET_NAME:latest,GMAIL_TOKEN_ENCRYPTION_KEY=$TOKEN_KEY_SECRET_NAME:latest" >/dev/null

revision="$(gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format="value(status.latestReadyRevisionName)")"
printf "Configured zero-traffic Gmail OAuth candidate: %s\n" "$revision"
printf "After its release gate passes, sign in as the designated owner at https://grantdeskhq.com/gtm/gmail and select Connect Gmail.\n"
