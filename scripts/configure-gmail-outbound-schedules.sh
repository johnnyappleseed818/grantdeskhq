#!/usr/bin/env bash
# Idempotently switch durable GTM scheduler ownership from retired Instantly
# endpoints to Gmail. This script never enables Gmail outbound itself.
set -euo pipefail
project="grantdeskhq-proto-ek-2026"
region="us-central1"
origin="${GRANTDESK_GTM_ORIGIN:-}"
service_account="${GTM_SCHEDULER_SERVICE_ACCOUNT:-grantdeskhq-gtm-scheduler@${project}.iam.gserviceaccount.com}"
if [[ -z "${origin}" ]]; then echo "GRANTDESK_GTM_ORIGIN is required." >&2; exit 2; fi
if [[ "${GRANTDESK_GTM_INFRA_CONFIRM:-}" != "${project}" ]]; then echo "Set GRANTDESK_GTM_INFRA_CONFIRM=${project}." >&2; exit 2; fi
upsert() {
  local job="$1" schedule="$2" uri="$3" body="$4"
  local common=(--project="${project}" --location="${region}" --schedule="${schedule}" --time-zone="America/Detroit" --uri="${origin%/}${uri}" --http-method=POST --message-body="${body}" --oidc-service-account-email="${service_account}" --oidc-token-audience="${origin%/}" --attempt-deadline=10m --max-retry-attempts=1 --min-backoff=60s --max-backoff=300s)
  if gcloud scheduler jobs describe "${job}" --project="${project}" --location="${region}" >/dev/null 2>&1; then
    gcloud scheduler jobs update http "${job}" "${common[@]}" --update-headers="Content-Type=application/json,x-grantdesk-gtm-scheduler=1"
  else
    gcloud scheduler jobs create http "${job}" "${common[@]}" --headers="Content-Type=application/json,x-grantdesk-gtm-scheduler=1"
  fi
}
pause_if_present() {
  local job="$1"
  if gcloud scheduler jobs describe "${job}" --project="${project}" --location="${region}" >/dev/null 2>&1; then
    gcloud scheduler jobs pause "${job}" --project="${project}" --location="${region}"
  fi
}
# Reconciliation always runs before dispatch. It processes only replies to
# known Gmail first touches, so unrelated inbox mail never affects prospects.
upsert "grantdeskhq-gmail-reconciliation" "*/15 9-16 * * 1-5" "/api/gtm/gmail/reconcile" '{}'
upsert "grantdeskhq-gmail-dispatch-direct" "*/15 9-16 * * 1-5" "/api/gtm/gmail/dispatch" '{"mode":"auto","segment":"DIRECT"}'
upsert "grantdeskhq-gmail-dispatch-partner" "*/15 9-16 * * 1-5" "/api/gtm/gmail/dispatch" '{"mode":"auto","segment":"PARTNER"}'
# These endpoints invoked the permanently retired provider. Historical records
# remain in Firestore for suppression and audit, but no scheduler can retry it.
pause_if_present "grantdeskhq-instantly-reconciliation"
pause_if_present "grantdeskhq-hunter-enrichment"
pause_if_present "grantdeskhq-direct-controlled-dispatch"
pause_if_present "grantdeskhq-partner-live-reconcile"
pause_if_present "grantdeskhq-partner-live-reconciliation"
for job in grantdeskhq-gmail-reconciliation grantdeskhq-gmail-dispatch-direct grantdeskhq-gmail-dispatch-partner; do
  gcloud scheduler jobs describe "${job}" --project="${project}" --location="${region}"
done
