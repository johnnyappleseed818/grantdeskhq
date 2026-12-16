import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_EVIDENCE_FILE_BYTES, MAX_EVIDENCE_FILES, MAX_EVIDENCE_TOTAL_BYTES, validateCompilationPreflightRequest, validateCompilationRequest, validateReadinessRequest } from "../src/lib/prototype.ts";
import type { CompilationPreflightRequest, CompilationRequest, CompilerFile, ReadinessRequest } from "../src/types/prototype.ts";
import { compileGrantReport } from "./reportCompiler.ts";
import { preflightGrantSetup } from "./preflightCompiler.ts";
import { compileReadinessAudit } from "./readinessCompiler.ts";
import { HttpError, requireGtmAdmin, requireUser } from "./auth.ts";
import { addSupportingEvidence, beginFreeFirstAward, checkReliabilityDependencies, confirmEvidenceMatch, deleteReport, finalizeCompilationAnalysisCache, importGtmChannelSeeds, listGtmChannelSeeds, readBillingAttribution, readBillingStatus, readCompilationAnalysisCache, readCompilationById, readCompilationByRequest, readFreeFirstAwardStatus, readGtmAwardScan, readGtmContactSuppression, readGtmContentEngineState, readGtmControlPlaneReconciliation, readGtmDailyScan, readGtmDirectDiscoveryScan, readGtmEnrichmentUsage, readGtmInventoryAutopilot, readGtmOpportunityEngineState, readGtmOutcomeEvents, readGtmPartnerDiscoveryScan, readGtmShadowStatus, readInstantlyRecords, readInstantlyStatus, readSearchConsoleState, readLatestReliabilityCanary, readReliabilityDashboard, listFeedbackPage, summarizeFeedbackHistory, listReports, recordGtmContactSuppression, reconcileLifecycleNurture, removeSupportingEvidence, saveBillingEvent, saveFeedback, saveFunnelPreferences, saveGtmContentEngineState, saveGtmDailyScan, saveGtmDirectDiscoveryScan, saveGtmInventoryAutopilot, saveGtmOpportunityEngineState, saveGtmOutcomeEvent, saveGtmPartnerDiscoveryScan, saveInstantlyRecord, saveInstantlyStatus, saveInstantlyWebhookEvent, saveLifecycleEvent, saveCompilation, saveGtmAwardScan, saveGtmControlPlaneReconciliation, saveGtmShadowStatus, saveSearchConsoleState, saveReview, updateGtmDailySocialItem } from "./persistence.ts";
import { validateFeedbackInput, type FeedbackSubmission } from "../src/lib/feedback.ts";
import { validateFeedbackReviewInput } from "../src/lib/feedback.ts";
import { confirmedHumanOutreach, summarizeOutreach } from "../src/lib/gtmOutreach.ts";
import { reconcileGtmOutreachLedger, updateFeedbackReview } from "./persistence.ts";
import { hasActiveInstantlyHandoffReservation, listInstantlyHandoffReservations } from "./persistence.ts";
import { assertOutboundCircuitClosed, completeInstantlyHandoff, failInstantlyHandoff, gcpToken, outboundCircuitEventId, outboundCircuitTelemetry, readOutboundCircuitBreaker, reserveInstantlyHandoff, tripOutboundCircuitBreaker } from "./persistence.ts";
import { closeOutboundCircuitIncident, createGtmOutboundTombstone, createUnattributedProviderOutcomeQuarantine, readGtmOutboundTombstone } from "./persistence.ts";
import { closeProviderSafetyIncident } from "./persistence.ts";
import { readGtmDispatchActivation, saveGtmDispatchActivation } from "./persistence.ts";
import { runDailyAwardScan } from "./gtmAwardScanner.ts";
import { runDailySocialScan } from "./gtmDailyScanner.ts";
import { runPartnerPublicDiscovery } from "./gtmPartnerDiscovery.ts";
import { runDirectPublicDiscovery } from "./gtmDirectDiscovery.ts";
import { resolveDirectRecipients } from "./gtmDirectRecipientResolution.ts";
import { buildShadowStatus, shadowLeadFromOpportunity, suggestedTopicsFromLeads } from "../src/lib/gtmShadow.ts";
import { editContentDraft, reconcileContentInventory, updateContentEngineState } from "../src/lib/gtmContentEngine.ts";
import { enrichGtmContactInShadow } from "./contactEnrichment.ts";
import { reconcileStoredContactEnrichmentBatch, runContactEnrichmentBatch, type EnrichmentBatchSegment } from "./contactEnrichmentBatch.ts";
import { reconcileSearchConsole } from "./searchConsole.ts";
import type { EnrichmentTarget } from "../src/lib/contactEnrichment.ts";
import { requireGtmScheduler, requireHealthScheduler } from "./schedulerAuth.ts";
import { BillingError, billingSnapshotFromEvent, changeSubscriptionPlan, createCheckoutSession, createCustomerPortalSession, foundingPricingActive, isBillingConfigured, validateBillingSelection, verifyStripeSignature, type StripeWebhookEvent } from "./billing.ts";
import { normalizeCompilationSources } from "./sourceNormalization.ts";
import { initialOpportunities } from "../src/data/gtmData.ts";
import { reconcileControlPlaneQueue } from "../src/lib/gtmControlPlaneQueue.ts";
import { buildGtmOverview } from "../src/lib/gtmOverview.ts";
import { readCanonicalGtmModel } from "./gtmCanonical.ts";
import type { CanonicalGtmModel } from "../src/lib/gtmCanonical.ts";
import type { GtmOpportunity } from "../src/lib/gtm.ts";
import { canonicalOrganizationId } from "../src/lib/gtmCanonical.ts";
import { GTM_INVENTORY_POLICY, inventoryDecision, socialDiscoveryBreadth, type InventoryAutopilotSnapshot } from "../src/lib/gtmInventoryPolicy.ts";
import { applyOpportunityClusterDecision, buildGtmOpportunityEngineState, type GtmOutcomeEvent, type GtmOutcomeType, type OpportunityClusterStatus } from "../src/lib/gtmOpportunityEngine.ts";
import { runNorthstarReliabilityCanary } from "./northstarCanary.ts";
import { reliabilityCanaryOrigin } from "./reliabilityCanaryOrigin.ts";
import { applicationEnvironment, applicationRevision, deploymentRevision } from "./analysisVersions.ts";
import { applyInstantlyEvent, campaignSenderAddresses, campaignUsesOnlySender, cleanCampaignStatusAllowsAutomaticDispatch, cleanCampaignStatusAllowsCapacityAlignment, cleanInitialOnlyCampaignChecks, cleanInitialOnlyCampaignReady, controlledCampaignSafetySummary, hasProviderConfirmedInitialSendEvidence, InstantlyClient, instantlyConfig, instantlyHealth, instantSafeSummary, instantlyItems, instantlyLeadCampaignId, instantlyLeadTelemetry, instantlyPreviewRecord, instantlyReconciliationRecordChanged, normalizeInstantlyWebhook, reconcileInstantlyEmailEvidence, reconcileInstantlyLead, stagingEligibility, summarizeInstantlyMembershipCapacity, uniqueInstantlyMembershipRecords, verifyInstantlyWebhookSignature, verifyInstantlyWebhookToken, withInstantlyCampaignMembership, type InstantlyIntegrationRecord } from "./instantly.ts";
import { adoptMappedInstantlyLead, canReplaceInstantlyPreview, cleanMembershipEvidenceId, cleanMembershipRebindReason, isCleanMembershipEvidenceRecord, needsCanonicalInitialSendRecovery, rebindMappedInstantlyRecord } from "./instantly.ts";
import { excludeProviderEnrolledCandidates, executeFinalInstantlyHandoff } from "./instantlyHandoff.ts";
import { evaluateIncidentClosureEvidence, findHistoricalClosureCandidate } from "./outboundIncidentClosure.ts";
import { ambiguousProviderOutcomePrerequisites, hasPersistedQuarantineIdentity, hasUnattributedReservationQuarantineIdentity, selectAmbiguousProviderOutcomeReservations } from "./ambiguousHandoffResolution.ts";
import { channelSeedManifest, discoveredAwardToChannelSeed, discoveredOpportunityToChannelSeed, discoveredPartnerToChannelSeed, socialSignalToChannelSeed } from "../src/lib/gtmChannelSeeds.ts";
import { enrichChannelSeedsWithInstantly, reconcileChannelSeedEnrichment, summarizeChannelSeedLifecycle } from "./gtmChannelSeedEnrichment.ts";
import { importScannerDriveBatches, retryScannerDriveReceiptMirrors, scannerReceiptMirrorRetryRequired, scannerReceiptProjection, type ScannerDriveImportFileResult } from "./scannerDriveImport.ts";
import { createOrReadScannerDirectRecoveryCohort, validateScannerSourceSeedsWithScrapeGraph } from "./scannerScrapeGraphValidation.ts";
import { listGtmScannerImportReceipts, listGtmScannerReceiptMirrorStatuses, saveGtmScannerReceiptMirrorStatus } from "./persistence.ts";
import { handleGrantReportingMcp } from "./chatgptGrantReportingMcp.ts";
import { approveGrantReportingMcpAuthorization, exchangeGrantReportingMcpToken, grantReportingMcpAuthorizationMetadata, grantReportingMcpResourceMetadata, grantReportingMcpUserInfo, registerGrantReportingMcpClient } from "./chatgptGrantReportingOAuth.ts";
import { applyManualGmailSuppression, completeGmailOAuthConnection, gmailConnectionStatus, processGmailUnsubscribe, reconcileGmailReplies, startGmailOAuthConnection, verifyGmailConnection } from "./gmailOAuth.ts";
import { dispatchGmailFirstTouches } from "./gmailDispatch.ts";

const port = Number(process.env.PORT || 8080);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
import { advanceDispatchActivationFromProvider, decideControlledDispatch, dispatchActivationHasCriticalFailure, dispatchActivationMatchesCampaign, type DispatchSegment } from "./gtmDispatch.ts";
import { calculateInstantlyProviderCapacity, configuredCleanCampaignIds, describeCampaignResponse, providerBackedCampaignLimit, resolveMappedCampaign } from "./gtmCapacity.ts";
const maxBodyBytes = configuredPositiveInteger("MAX_REQUEST_BODY_BYTES", 24_000_000);

function domainFromUrl(value: string) {
  try { return new URL(value).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}
const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS || "https://grantdeskhq.com,https://www.grantdeskhq.com")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);
const feedbackAttempts = new Map<string, number[]>();
// These React routes require the client bundle after a direct load, but do not
// need separate crawlable HTML. Keep this allowlist narrow so unknown URLs
// remain real 404s.
const clientApplicationRoutes = new Set([
  "/account",
  "/compile",
  "/gtm",
  "/gtm/gmail",
  "/gtm/seo/content",
  "/gtm/feedback",
  "/internal/reliability",
  "/login",
  "/oauth/authorize",
  "/partners",
  "/pilot",
  "/privacy",
  "/readiness",
  "/sample-report",
  "/workspace"
]);
const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' https://www.googletagmanager.com https://www.clarity.ms",
  "connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com https://www.clarity.ms https://*.clarity.ms https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firebaseinstallations.googleapis.com https://firestore.googleapis.com https://storage.googleapis.com",
  "img-src 'self' data: blob: https:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:"
].join("; ");

createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://localhost");
    applySecurityHeaders(response);
    applyCors(request, response);
    // One canonical public URL per page: preserve the root slash, redirect all
    // non-API trailing-slash variants before the React application is served.
    if ((request.method === "GET" || request.method === "HEAD") && url.pathname.length > 1 && url.pathname.endsWith("/") && !url.pathname.startsWith("/api/")) {
      response.statusCode = 301;
      response.setHeader("Location", url.pathname.slice(0, -1) + url.search);
      response.end();
      return;
    }
    if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (url.pathname === "/healthz" || url.pathname === "/api/health") {
      return json(response, 200, {
        status: "ok",
        service: "grantdeskhq-prototype",
        environment: applicationEnvironment(),
        applicationRevision: applicationRevision(),
        deploymentRevision: deploymentRevision(),
        buildSourceRef: process.env.BUILD_SOURCE_REF?.trim() || "unknown",
        buildTimestampUtc: process.env.BUILD_TIMESTAMP_UTC?.trim() || "unknown"
      });
    }
    if (url.pathname === "/.well-known/oauth-protected-resource") return json(response, 200, grantReportingMcpResourceMetadata());
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(response, 200, grantReportingMcpAuthorizationMetadata());
    if (url.pathname === "/oauth/register") return await registerGrantReportingMcpClient(request, response);
    if (url.pathname === "/oauth/token") return await exchangeGrantReportingMcpToken(request, response);
    if (url.pathname === "/oauth/userinfo") return await grantReportingMcpUserInfo(request, response);
    if (url.pathname === "/api/mcp/oauth/authorize/approve") return await approveGrantReportingMcpAuthorization(request, response, url.searchParams);
    if (url.pathname === "/api/config") return handleConfig(request, response);
    if (url.pathname === "/api/billing/checkout") return await handleBillingCheckout(request, response);
    if (url.pathname === "/api/billing/change-plan") return await handleBillingPlanChange(request, response);
    if (url.pathname === "/api/billing/status") return await handleBillingStatus(request, response);
    if (url.pathname === "/api/billing/portal") return await handleBillingPortal(request, response);
    if (url.pathname === "/api/billing/webhook") return await handleBillingWebhook(request, response);
    if (url.pathname === "/api/lifecycle/account-created") return await handleLifecycleEvent(request, response, "account_created");
    if (url.pathname === "/api/lifecycle/first-report-started") return await handleLifecycleEvent(request, response, "first_report_started");
    if (url.pathname === "/api/lifecycle/checkout-started") return await handleLifecycleEvent(request, response, "checkout_started");
    if (url.pathname === "/api/lifecycle/funnel-status") return await handleFunnelStatus(request, response);
    if (url.pathname === "/api/lifecycle/preferences") return await handleFunnelPreferences(request, response);
    if (url.pathname === "/api/lifecycle/nurture/reconcile") return await handleLifecycleNurtureReconcile(request, response);
    if (url.pathname === "/mcp") return await handleGrantReportingMcp(request, response);
    if (url.pathname === "/api/reports/preflight") return await handlePreflight(request, response);
    if (url.pathname === "/api/compile-report" || url.pathname === "/api/reports/compile") return await handleCompiler(request, response);
    if (url.pathname === "/api/gtm/outreach") return await handleGtmOutreach(request, response);
    if (url.pathname === "/api/gtm/outreach/reconcile") return await handleGtmOutreachReconcile(request, response);
    if (url.pathname === "/api/readiness-assessment") return await handleReadiness(request, response);
    if (url.pathname === "/api/feedback") return await handleFeedback(request, response);
    if (url.pathname === "/api/gtm/feedback") return await handleGtmFeedback(request, response);
    if (url.pathname === "/api/gtm/access") return await handleGtmAccess(request, response);
    if (url.pathname === "/api/gtm/gmail/connection") return await handleGmailConnection(request, response);
    if (url.pathname === "/api/gtm/gmail/oauth/start") return await handleGmailOAuthStart(request, response);
    if (url.pathname === "/api/gtm/gmail/oauth/callback") return await handleGmailOAuthCallback(response, url);
    if (url.pathname === "/api/gtm/gmail/verify") return await handleGmailVerify(request, response);
    if (url.pathname === "/api/gtm/gmail/suppression") return await handleGmailManualSuppression(request, response);
    if (url.pathname === "/api/gtm/gmail/unsubscribe") return await handleGmailUnsubscribe(request, response, url);
    if (url.pathname === "/api/gtm/gmail/dispatch") return await handleAutomaticGmailDispatch(request, response);
    if (url.pathname === "/api/gtm/gmail/reconcile") return await handleGmailReconcile(request, response);
    if (url.pathname === "/unsubscribe") return handleGmailUnsubscribePage(request, response, url);
    if (url.pathname === "/api/gtm/opportunities") return await handleGtmOpportunities(request, response);
    if (url.pathname === "/api/gtm/opportunity-clusters") return await handleGtmOpportunityClusters(request, response);
    if (url.pathname === "/api/gtm/opportunity-clusters/reconcile") return await handleGtmOpportunityClustersReconcile(request, response);
    if (url.pathname === "/api/gtm/daily-signals") return await handleGtmDailySignals(request, response);
    if (url.pathname === "/api/gtm/social") return await handleGtmSocial(request, response);
    if (url.pathname === "/api/gtm/award-signals") return await handleGtmAwardSignals(request, response);
    if (url.pathname === "/api/gtm/direct-discovery") return await handleGtmDirectDiscovery(request, response);
    if (url.pathname === "/api/gtm/channel-seeds/import") return await handleGtmChannelSeedImport(request, response);
    if (url.pathname === "/api/gtm/scanner-drive/import") return await handleGtmScannerDriveImport(request, response);
    if (url.pathname === "/api/gtm/scanner-drive/receipts/retry") return await handleGtmScannerDriveReceiptRetry(request, response);
    if (url.pathname === "/api/gtm/scanner-drive/recovery-cohort") return await handleGtmScannerDriveRecoveryCohort(request, response);
    if (url.pathname === "/api/gtm/scanner-drive/validate") return await handleGtmScannerDriveValidation(request, response);
    if (url.pathname === "/api/gtm/scanner-imports") return await handleGtmScannerImportReceipts(request, response);
    if (url.pathname === "/api/gtm/channel-seeds/enrich") return await handleGtmChannelSeedEnrich(request, response);
    if (url.pathname === "/api/gtm/channel-seeds/enrich/reconcile") return await handleGtmChannelSeedEnrichReconcile(request, response);
    if (url.pathname === "/api/gtm/direct-recipient-resolution") return await handleGtmDirectRecipientResolution(request, response);
    if (url.pathname === "/api/gtm/social-discovery/reconcile") return await handleGtmSocialDiscoveryReconcile(request, response);
    if (url.pathname === "/api/gtm/control-plane-queue") return await handleGtmControlPlaneQueue(request, response);
    if (url.pathname === "/api/gtm/overview") return await handleGtmOverview(request, response);
    if (url.pathname === "/api/gtm/canonical") return await handleGtmCanonical(request, response);
    // Instantly is permanently retired. Preserve its Firestore history for
    // suppression and audit, but do not expose any provider call or retry path.
    if (url.pathname === "/api/gtm/instantly" || url.pathname.startsWith("/api/gtm/instantly/")) return retiredInstantlyEndpoint(response);
    if (url.pathname === "/api/gtm/instantly") return await handleGtmInstantly(request, response);
    if (url.pathname === "/api/gtm/instantly/dispatch") return retiredInstantlyEndpoint(response);
    if (url.pathname === "/api/gtm/instantly/capacity-configure") return await handleInstantlyCapacityConfigure(request, response);
    if (url.pathname === "/api/gtm/instantly/stage") return await handleGtmInstantlyStage(request, response);
    if (url.pathname === "/api/gtm/instantly/controlled-batch") return await handleControlledInstantlyBatch(request, response);
    if (url.pathname === "/api/gtm/instantly/incident-remediate") return await handleInstantlyIncidentRemediate(request, response);
    if (url.pathname === "/api/gtm/instantly/circuit-breaker/reset") return await handleOutboundCircuitReset(request, response);
    if (url.pathname === "/api/gtm/instantly/ambiguous-handoff-resolve") return await handleAmbiguousProviderOutcomeResolution(request, response);
    if (url.pathname === "/api/gtm/instantly/reconcile") return retiredInstantlyEndpoint(response);
    if (url.pathname === "/api/gtm/instantly/ensure-lists") return await handleInstantlyEnsureLists(request, response);
    if (url.pathname === "/api/gtm/instantly/webhook") return await handleInstantlyWebhook(request, response);
    if (url.pathname === "/api/gtm/shadow-status") return await handleGtmShadowStatus(request, response);
    if (url.pathname === "/api/gtm/content-engine") return await handleGtmContentEngine(request, response);
    if (url.pathname === "/api/gtm/contact-enrichment") return await handleGtmContactEnrichment(request, response);
    if (url.pathname === "/api/gtm/contact-enrichment/batch") return await handleGtmContactEnrichmentBatch(request, response);
    if (url.pathname === "/api/gtm/contact-enrichment/reconcile") return await handleStoredContactEnrichmentReconcile(request, response);
    if (url.pathname === "/api/gtm/direct-sourcing-reconcile") return await handleStoredDirectDiscoveryReconcile(request, response);
    if (url.pathname === "/api/gtm/partner-reconciliation") return await handleScheduledPartnerHunterReconciliation(request, response);
    if (url.pathname === "/api/gtm/search-console/reconcile" || url.pathname === "/api/gtm/seo-reconciliation") return await handleSearchConsoleReconcile(request, response);
    if (url.pathname === "/api/gtm/search-console") return await handleSearchConsoleState(request, response);
    if (url.pathname === "/api/gtm/daily-scan") return await handleGtmDailyScan(request, response);
    if (url.pathname === "/api/gtm/sourcing-status") return await handleGtmSourcingStatus(request, response);
    if (url.pathname === "/api/gtm/inventory-autopilot/reconcile") return await handleGtmInventoryAutopilotReconcile(request, response);
    if (url.pathname === "/api/internal/reliability/access") return await handleReliabilityAccess(request, response);
    if (url.pathname === "/api/internal/reliability/summary") return await handleReliabilitySummary(request, response);
    if (url.pathname === "/api/internal/reliability/dependencies") return await handleReliabilityDependencies(request, response);
    if (url.pathname === "/api/internal/reliability/canary/latest") return await handleLatestReliabilityCanary(request, response);
    if (url.pathname === "/api/internal/reliability/canary") return await handleReliabilityCanary(request, response);
    if (url.pathname === "/api/reports") return await handleReports(request, response);
    const savedReportMatch = url.pathname.match(/^\/api\/reports\/(report_[a-f0-9]{32})$/);
    if (savedReportMatch) return await handleSavedReport(request, response, savedReportMatch[1]);
    const reviewMatch = url.pathname.match(/^\/api\/reports\/(report_[a-f0-9]{32})\/review$/);
    if (reviewMatch) return await handleReview(request, response, reviewMatch[1]);
    const evidenceCollectionMatch = url.pathname.match(/^\/api\/reports\/(report_[a-f0-9]{32})\/evidence$/);
    if (evidenceCollectionMatch) return await handleEvidenceCollection(request, response, evidenceCollectionMatch[1]);
    const evidenceItemMatch = url.pathname.match(/^\/api\/reports\/(report_[a-f0-9]{32})\/evidence\/(evidence_[a-zA-Z0-9_-]{8,80})$/);
    if (evidenceItemMatch) return await handleEvidenceItem(request, response, evidenceItemMatch[1], evidenceItemMatch[2]);
    const evidenceMatchReview = url.pathname.match(/^\/api\/reports\/(report_[a-f0-9]{32})\/evidence\/(evidence_[a-zA-Z0-9_-]{8,80})\/matches$/);
    if (evidenceMatchReview) return await handleEvidenceMatchReview(request, response, evidenceMatchReview[1], evidenceMatchReview[2]);
    if (request.method !== "GET" && request.method !== "HEAD") return json(response, 405, { error: "Method not allowed." });
    return serveStatic(url.pathname, request.method === "HEAD", response);
  } catch (error) {
    console.error("GrantDeskHQ server error:", error instanceof Error ? error.message : "Unknown error");
    if (error instanceof HttpError) return json(response, error.statusCode, { error: error.message });
    if (error instanceof BillingError) return json(response, error.statusCode, { error: error.message });
    return json(response, 500, { error: "GrantDeskHQ could not complete this request." });
  }
}).listen(port, "0.0.0.0", () => console.log(`GrantDeskHQ prototype listening on ${port}`));

async function handleCompiler(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return json(response, 405, { error: "Method not allowed." });
  }
  const user = await requireUser(request);
  const input = await readJson(request) as CompilationRequest;
  if (!input || !Array.isArray(input.files)) return json(response, 400, { error: "A source package is required." });
  const errors = validateCompilationRequest(input, {
    maxEvidenceFiles: configuredPositiveInteger("EVIDENCE_MAX_FILES", MAX_EVIDENCE_FILES),
    maxEvidenceFileBytes: configuredPositiveInteger("EVIDENCE_MAX_FILE_BYTES", MAX_EVIDENCE_FILE_BYTES),
    maxEvidenceTotalBytes: configuredPositiveInteger("EVIDENCE_MAX_TOTAL_BYTES", MAX_EVIDENCE_TOTAL_BYTES)
  });
  if (errors.length) return json(response, 400, { error: errors.join(" ") });
  try {
    const existing = await readCompilationByRequest(user, input.requestId);
    if (existing) return json(response, 200, existing);
    await beginFreeFirstAward(user, input.requestId, await readBillingAttribution(user));
    const normalized = await normalizeCompilationSources(input);
    const cached = await readCompilationAnalysisCache(normalized.request);
    const result = cached || await finalizeCompilationAnalysisCache(
      normalized.request,
      await compileGrantReport(normalized.request, normalized.ledgerRows, normalized.approvedBudgetLines)
    );
    return json(response, 200, await saveCompilation(user, normalized.request, result));
  } catch (error) {
    console.error("GrantDeskHQ compiler error:", error instanceof Error ? error.message : "Unknown error");
    if (error instanceof BillingError) return json(response, error.statusCode, { error: error.message });
    const timedOut = isTimeoutFailure(error);
    return json(response, timedOut ? 504 : 502, {
      error: timedOut
        ? "Report generation took longer than expected. Your source files were not changed. Please try again."
        : "Report generation was temporarily interrupted. Your source files were not changed. Please try again."
    });
  }
}

function isTimeoutFailure(error: unknown) {
  return error instanceof Error && (error.name === "TimeoutError" || /aborted due to timeout|time limit|timed out|timeout/i.test(error.message));
}

async function handleBillingCheckout(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const user = await requireUser(request);
  const selection = validateBillingSelection(await readJson(request));
  const checkout = await createCheckoutSession(user, selection, requestOrigin(request), await readBillingAttribution(user));
  await saveLifecycleEvent(user, "checkout_started", await readBillingAttribution(user));
  return json(response, 200, checkout);
}

async function handleBillingPlanChange(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const user = await requireUser(request);
  const selection = validateBillingSelection(await readJson(request));
  const billing = await readBillingStatus(user);
  if (!billing?.entitlementActive || !billing.stripeSubscriptionId) throw new BillingError(409, "An active subscription is required before changing plans.");
  if (billing.planKey === selection.plan) return json(response, 200, { billing });
  return json(response, 200, { billing: await changeSubscriptionPlan(billing.stripeSubscriptionId, selection, billing.foundingPricingApplied) });
}

async function handleBillingStatus(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  return json(response, 200, { billing: await readBillingStatus(await requireUser(request)) });
}

async function handleBillingPortal(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const billing = await readBillingStatus(await requireUser(request));
  return json(response, 200, await createCustomerPortalSession(billing?.stripeCustomerId || "", requestOrigin(request)));
}

async function handleLifecycleEvent(request: IncomingMessage, response: ServerResponse, event: "account_created" | "first_report_started" | "checkout_started") {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const input = await readJson(request) as { attribution?: unknown };
  await saveLifecycleEvent(await requireUser(request), event, input?.attribution);
  return json(response, 202, { recorded: true });
}

async function handleFunnelStatus(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  return json(response, 200, { funnel: await readFreeFirstAwardStatus(await requireUser(request)) });
}

async function handleFunnelPreferences(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  return json(response, 200, await saveFunnelPreferences(await requireUser(request), await readJson(request)));
}

async function handleLifecycleNurtureReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  return json(response, 200, await reconcileLifecycleNurture());
}

async function handleBillingWebhook(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const secret = process.env.STRIPE_WEBHOOK_SECRET || "";
  const payload = await readBody(request);
  verifyStripeSignature(payload, request.headers["stripe-signature"] as string | undefined, secret);
  let event: StripeWebhookEvent;
  try { event = JSON.parse(payload.toString("utf8")) as StripeWebhookEvent; }
  catch { throw new BillingError(400, "Stripe webhook body is invalid."); }
  const snapshot = billingSnapshotFromEvent(event);
  if (snapshot) await saveBillingEvent(snapshot);
  return json(response, 200, { received: true });
}

async function handlePreflight(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return json(response, 405, { error: "Method not allowed." });
  }
  await requireUser(request);
  const input = await readJson(request) as CompilationPreflightRequest;
  if (!input?.file) return json(response, 400, { error: "An award agreement or Notice of Award is required." });
  const errors = validateCompilationPreflightRequest(input);
  if (errors.length) return json(response, 400, { error: errors.join(" ") });
  try {
    return json(response, 200, await preflightGrantSetup(input));
  } catch (error) {
    console.error("GrantDeskHQ setup preflight error:", error instanceof Error ? error.message : "Unknown error");
    return json(response, 502, { error: "GrantDeskHQ could not verify the award details. Check the document and try again." });
  }
}

async function handleGtmDailySignals(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { scan: await readGtmDailyScan() });
}

async function handleGtmSocial(request: IncomingMessage, response: ServerResponse) {
  requireGtmAdmin(await requireUser(request));
  if (request.method !== "PATCH") return json(response, 405, { error: "Method not allowed." });
  const body = await readJson(request) as { id?: unknown; status?: unknown };
  const id = String(body.id || "");
  const status = String(body.status || "");
  if (!/^[a-z0-9_-]{3,160}$/i.test(id) || (status !== "RESPONDED" && status !== "SKIPPED")) return json(response, 400, { error: "A valid Social item and review status are required." });
  return json(response, 200, { scan: await updateGtmDailySocialItem(id, status) });
}

async function handleGtmAccess(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { allowed: true });
}

async function handleGmailConnection(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { connection: await gmailConnectionStatus() });
}

async function handleGmailOAuthStart(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const user = requireGtmAdmin(await requireUser(request));
  return json(response, 200, await startGmailOAuthConnection(user));
}

async function handleGmailOAuthCallback(response: ServerResponse, url: URL) {
  try {
    await completeGmailOAuthConnection({ state: String(url.searchParams.get("state") || ""), code: String(url.searchParams.get("code") || ""), error: String(url.searchParams.get("error") || "") });
    response.statusCode = 303;
    response.setHeader("Location", "/gtm/gmail?status=connected");
    response.end();
  } catch (error) {
    const message = error instanceof HttpError ? error.message : "Gmail connection could not be completed.";
    response.statusCode = 303;
    response.setHeader("Location", `/gtm/gmail?status=error&message=${encodeURIComponent(message)}`);
    response.end();
  }
}

async function handleGmailVerify(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { connection: await verifyGmailConnection() });
}

async function handleGmailManualSuppression(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  const input = await readJson(request) as { email?: unknown; organizationDomain?: unknown; organizationWide?: unknown; reason?: unknown };
  const reason = String(input.reason || "");
  if (!(["unsubscribe", "opt_out", "do_not_contact", "complaint", "hard_bounce"] as string[]).includes(reason)) return json(response, 400, { error: "A valid suppression reason is required." });
  return json(response, 200, { suppression: await applyManualGmailSuppression({ email: String(input.email || ""), organizationDomain: String(input.organizationDomain || ""), organizationWide: input.organizationWide === true, reason: reason as "unsubscribe" | "opt_out" | "do_not_contact" | "complaint" | "hard_bounce" }) });
}

async function handleGmailUnsubscribe(request: IncomingMessage, response: ServerResponse, url: URL) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const token = String(url.searchParams.get("token") || "");
  return json(response, 200, await processGmailUnsubscribe(token));
}

function handleGmailUnsubscribePage(request: IncomingMessage, response: ServerResponse, url: URL) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  const token = String(url.searchParams.get("token") || "");
  if (!/^unsub_[a-f0-9]{32}$/i.test(token)) return json(response, 400, { error: "Invalid unsubscribe link." });
  response.statusCode = 200;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Unsubscribe | GrantDeskHQ</title></head><body><main><h1>Stop GrantDeskHQ outreach</h1><p>Confirm below to stop future outreach to this address. Opening this page alone does not change your preferences.</p><form method="post" action="/api/gtm/gmail/unsubscribe?token=${escapeGmailHtml(token)}"><button type="submit">Unsubscribe</button></form></main></body></html>`);
}

function escapeGmailHtml(value: string) {
  return value.replace(/[&<>"\x27]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "\x27": "&#39;" })[character] || character);
}

async function handleFeedback(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const source = request.headers["x-forwarded-for"]?.toString().split(",", 1)[0].trim() || request.socket.remoteAddress || "unknown";
  if (!allowFeedbackAttempt(source)) return json(response, 429, { error: "Too many feedback submissions. Please try again later." });
  const input = validateFeedbackInput(await readJson(request));
  if (input.errors.length) return json(response, 400, { error: input.errors.join(" ") });
  if (input.value.website) return json(response, 202, { submitted: true, notificationStatus: "IN_APP_UNREAD" });
  const user = request.headers.authorization ? await requireUser(request) : null;
  const submission: FeedbackSubmission = { id: `feedback_${randomUUID().replaceAll("-", "")}`, createdAt: new Date().toISOString(), userId: user?.uid || null, name: user?.name.trim() || input.value.name, email: user?.email.trim().toLowerCase() || input.value.email, organization: input.value.organization, category: input.value.category, message: input.value.message, sourcePage: input.value.sourcePage, status: "NEW", disposition: "UNREVIEWED", adminNotes: "", linkedCustomerId: null, notificationStatus: "IN_APP_UNREAD", acknowledgedAt: null };
  await saveFeedback(submission);
  return json(response, 201, { submitted: true, notificationStatus: submission.notificationStatus });
}

async function handleGtmFeedback(request: IncomingMessage, response: ServerResponse) {
  requireGtmAdmin(await requireUser(request));
  if (request.method === "GET") {
    const url = new URL(request.url || "/api/gtm/feedback", "http://localhost"); const requestedLimit = Number(url.searchParams.get("limit") || "50");
    const page = await listFeedbackPage(Number.isFinite(requestedLimit) ? requestedLimit : 50, url.searchParams.get("pageToken") || undefined);
    return json(response, 200, { ...page, summary: await summarizeFeedbackHistory() });
  }
  if (request.method !== "PATCH") return json(response, 405, { error: "Method not allowed." });
  const body = await readJson(request) as { id?: unknown; status?: unknown; disposition?: unknown; adminNotes?: unknown; acknowledge?: unknown };
  const review = validateFeedbackReviewInput(body);
  if (review.errors.length) return json(response, 400, { error: review.errors.join(" ") });
  return json(response, 200, { feedback: await updateFeedbackReview(String(body.id || ""), review.value) });
}

async function handleGtmOutreach(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  try { return json(response, 200, { outreach: await reconcileGtmOutreachLedger(confirmedHumanOutreach), durable: true }); }
  catch { return json(response, 200, { outreach: confirmedHumanOutreach, durable: false }); }
}

/** Scheduler-protected, human-confirmed ledger reconciliation. It sends no email. */
async function handleGtmOutreachReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const [outreach, model, gmail] = await Promise.all([reconcileGtmOutreachLedger(confirmedHumanOutreach), readCanonicalGtmModel(), reconcileGmailReplies()]);
  return json(response, 200, {
    durable: true,
    outreach: summarizeOutreach(outreach),
    gmail,
    canonical: {
      directReady: model.metrics.directReady,
      partnerReady: model.metrics.partnerReady,
      awaitingReply: model.metrics.awaitingReply,
      followUpsDue: model.metrics.followUpsDue
    }
  });
}

/** Scheduler-owned Gmail initial-touch controller. It accepts no recipients,
 * addresses, copy, or limits from callers; all choices come from canonical
 * eligibility and deployed production configuration. */
async function handleAutomaticGmailDispatch(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { mode?: unknown; segment?: unknown };
  if (input.mode !== "auto" || (input.segment !== "DIRECT" && input.segment !== "PARTNER")) {
    return json(response, 400, { error: "Dispatch requires mode:auto and a valid segment." });
  }
  const result = await dispatchGmailFirstTouches(input.segment, process.env);
  console.info(JSON.stringify({
    event: "GTM_GMAIL_DISPATCH_DECISION",
    segment: result.segment,
    selected: result.selected,
    accepted: result.accepted,
    skippedExistingReservation: result.skippedExistingReservation,
    skippedSuppressed: result.skippedSuppressed,
    skippedPriorContact: result.skippedPriorContact,
    failed: result.failed,
    blocker: result.blocker,
    replyReconciliation: result.replyReconciliation,
    timestamp: result.observedAt
  }));
  return json(response, 200, result);
}

/** The Gmail inbox is reconciled independently of dispatch so explicit removal
 * replies can cancel future automated outreach even when no record is READY. */
async function handleGmailReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const result = await reconcileGmailReplies();
  console.info(JSON.stringify({ event: "GTM_GMAIL_REPLY_RECONCILIATION", state: result.state, checked: result.checked, processed: result.processed, optedOut: result.optedOut, organizationOptedOut: result.organizationOptedOut, autoReplies: result.autoReplies, timestamp: new Date().toISOString() }));
  return json(response, result.state === "FAILED" ? 503 : 200, result);
}

function retiredInstantlyEndpoint(response: ServerResponse) {
  return json(response, 410, { error: "Instantly outbound is retired. Gmail is the only supported production outbound route." });
}

// Legacy handlers remain compiled only for historical audit tooling; no public or scheduler route invokes them.
void handleAutomaticInstantlyDispatch;
void handleInstantlyReconcile;

function allowFeedbackAttempt(source: string) {
  const now = Date.now(); const attempts = (feedbackAttempts.get(source) || []).filter((at) => at >= now - 60 * 60 * 1000);
  if (attempts.length >= 5) return false;
  attempts.push(now); feedbackAttempts.set(source, attempts); return true;
}

async function handleGtmOpportunities(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { opportunities: initialOpportunities });
}

/** The cluster engine is founder-review-only. A decision deliberately cannot
 * create campaign membership, stage a contact, or send through Instantly. */
async function handleGtmOpportunityClusters(request: IncomingMessage, response: ServerResponse) {
  requireGtmAdmin(await requireUser(request));
  if (request.method === "GET") return json(response, 200, { state: await readGtmOpportunityEngineState() });
  if (request.method !== "PATCH") return json(response, 405, { error: "Method not allowed." });
  const body = await readJson(request) as { clusterId?: unknown; status?: unknown };
  const clusterId = String(body.clusterId || "");
  const status = String(body.status || "") as OpportunityClusterStatus;
  if (!/^cluster:[a-z0-9:-]{3,220}$/i.test(clusterId) || !["REVIEW", "APPROVED", "SNOOZED", "REJECTED"].includes(status)) return json(response, 400, { error: "A valid opportunity cluster and founder decision are required." });
  const current = await readGtmOpportunityEngineState();
  if (!current) return json(response, 404, { error: "No opportunity-cluster state is available yet." });
  return json(response, 200, { state: await saveGtmOpportunityEngineState(applyOpportunityClusterDecision(current, clusterId, status)) });
}

async function handleGtmOpportunityClustersReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  return json(response, 200, { state: await reconcileGtmOpportunityEngine() });
}

async function handleGtmAwardSignals(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { scan: await readGtmAwardScan() });
}

async function handleGtmDirectDiscovery(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { scan: await readGtmDirectDiscoveryScan() });
}

/** Scheduler-only, idempotent organization seed import. It never enriches, stages, or sends. */
async function handleGtmChannelSeedImport(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const result = await importGtmChannelSeeds(channelSeedManifest());
  console.info(JSON.stringify({ event: "GTM_CHANNEL_SEED_IMPORT", source: "chatgpt_channel_scan_2026_08_28", imported: result.imported, duplicate: result.duplicate, total: result.total, timestamp: new Date().toISOString() }));
  return json(response, 200, { ...result, lifecycle: "DISCOVERED", providerCalls: 0, sends: 0 });
}

async function handleGtmChannelSeedEnrich(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { segment?: unknown; canonicalRecordId?: unknown; verificationCreditCap?: unknown };
  if (input.segment !== "DIRECT" && input.segment !== "PARTNER") return json(response, 400, { error: "segment must be DIRECT or PARTNER." });
  const scopedRecordId = typeof input.canonicalRecordId === "string" ? input.canonicalRecordId : null;
  const scopedCreditCap = Number(input.verificationCreditCap);
  const scoped = input.canonicalRecordId !== undefined || input.verificationCreditCap !== undefined;
  if (scoped && (!scopedRecordId || !/^channel_seed_[a-f0-9]{24}$/.test(scopedRecordId) || input.segment !== "DIRECT" || scopedCreditCap !== 0.25)) {
    return json(response, 400, { error: "Scoped verification requires one DIRECT canonicalRecordId and an exact 0.25 credit cap." });
  }
  const result = await enrichChannelSeedsWithInstantly(input.segment, process.env, scoped ? { onlyCanonicalRecordId: scopedRecordId!, verificationCreditCap: scopedCreditCap } : undefined);
  const provider = result.providerStatus === "OFFICIAL_PUBLISHED_CONTACT" ? "official_public_source" : "public_source_validation";
  console.info(JSON.stringify({ event: "GTM_CHANNEL_SEED_ENRICHMENT", provider, segment: result.segment, selected: result.selected, previewCount: result.previewCount, verifiedContacts: 0, pendingVerification: "pendingVerification" in result ? result.pendingVerification : null, noPublishedContact: "noPublishedContact" in result ? result.noPublishedContact : null, submitted: result.submitted, resourceIdPresent: false, blocked: result.blocked, timestamp: new Date().toISOString() }));
  return json(response, 200, result);
}
async function persistScannerReceiptMirrorStatuses(items: readonly ScannerDriveImportFileResult[]) {
  const attemptedAt = new Date().toISOString();
  const settled = await Promise.allSettled(items.map(({ receipt, mirror }) => saveGtmScannerReceiptMirrorStatus({
    receiptId: receipt.id,
    batchId: receipt.batchId,
    sourceFileId: receipt.sourceFileId,
    contentHash: receipt.contentHash,
    state: mirror.state,
    fileId: mirror.fileId,
    error: mirror.error,
    attemptedAt
  })));
  const failed = settled.filter((result) => result.status === "rejected").length;
  if (failed) console.error(JSON.stringify({ event: "GTM_SCANNER_DRIVE_RECEIPT_MIRROR_STATUS_PERSISTENCE_FAILED", attempted: items.length, failed, timestamp: attemptedAt }));
  return { attemptedAt, failed };
}


/** Scheduler-only Drive transport consumer. Imported scanner rows remain DISCOVERED. */
async function handleGtmScannerDriveImport(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const result = await importScannerDriveBatches();
  const receiptMirrorPending = scannerReceiptMirrorRetryRequired(result.receipts);
  const mirrorStatusPersistence = await persistScannerReceiptMirrorStatuses(result.receipts);
  // Emit one bounded receipt event per committed import rather than relying on
  // Cloud Logging to render a large receipt array. IDs are canonical opaque
  // record IDs; organization/contact fields and source content stay private.
  for (const item of result.receipts) {
    const receipt = item.receipt;
    console.info(JSON.stringify({
      event: "GTM_SCANNER_DRIVE_RECEIPT",
      receipt: {
        id: receipt.id,
        batchId: receipt.batchId,
        sourceFileId: receipt.sourceFileId,
        contentHash: receipt.contentHash,
        processedAt: receipt.processedAt,
        rowsSeen: receipt.rowsSeen || null,
        accepted: receipt.accepted,
        duplicate: receipt.duplicate,
        rejected: receipt.rejected,
        pending: receipt.pending,
        canonicalRecordIds: receipt.canonicalRecordIds,
        rejectionReasons: receipt.rejectionReasons || {},
        socialEvidenceAdded: receipt.socialEvidenceAdded || 0,
        socialCandidatesCreated: receipt.socialCandidatesCreated || 0,
        socialCandidateDuplicate: receipt.socialCandidateDuplicate || 0,
        receiptKind: receipt.receiptKind || "IMPORT",
        alreadyImported: Boolean(receipt.alreadyImported),
        quarantined: Boolean(receipt.quarantined)
      },
      importedNow: item.importedNow,
      mirrorState: item.mirror.state,
      mirrorFileId: item.mirror.fileId || "",
      mirrorError: item.mirror.error || ""
    }));
  }
  console.info(JSON.stringify({ event: "GTM_SCANNER_DRIVE_IMPORT", receiptCount: result.receipts.length, importedNow: result.receipts.filter((item) => item.importedNow).length, acceptedNow: result.receipts.filter((item) => item.importedNow).reduce((sum, item) => sum + item.receipt.accepted, 0), reconciledExisting: result.receipts.filter((item) => !item.importedNow).length, receiptMirrorPending, receipts: result.receipts.map((item) => ({ id: item.receipt.id, batchId: item.receipt.batchId, rowsSeen: item.receipt.rowsSeen || null, accepted: item.receipt.accepted, duplicate: item.receipt.duplicate, rejected: item.receipt.rejected, receiptKind: item.receipt.receiptKind || "IMPORT", importedNow: item.importedNow, mirrorState: item.mirror.state, mirrorFileId: item.mirror.fileId || "", mirrorError: item.mirror.error || "" })), timestamp: new Date().toISOString() }));
  const permanentMirrorFailures = result.receipts.filter((item) => item.mirror.state === "PERMANENT_FAILURE").length;
  const receiptMirrorOperationalFailure = receiptMirrorPending || mirrorStatusPersistence.failed > 0;
  if (permanentMirrorFailures) console.error(JSON.stringify({ event: "GTM_SCANNER_DRIVE_RECEIPT_MIRROR_PERMANENT_BLOCKER", permanentMirrorFailures, reason: "DRIVE_STORAGE_QUOTA", statusPersistenceFailures: mirrorStatusPersistence.failed, timestamp: mirrorStatusPersistence.attemptedAt }));
  if (receiptMirrorOperationalFailure) console.error(JSON.stringify({ event: "GTM_SCANNER_DRIVE_RECEIPT_MIRROR_ALERT", retryableFailures: result.receipts.filter((item) => item.mirror.state === "RETRYABLE_FAILURE").length, statusPersistenceFailures: mirrorStatusPersistence.failed, timestamp: mirrorStatusPersistence.attemptedAt }));
  // Receipt export has its own bounded scheduler retry. A committed source
  // batch remains available to validation/enrichment even when Drive has no
  // storage for its human-readable mirror.
  return json(response, receiptMirrorOperationalFailure ? 503 : 200, { lifecycle: "DISCOVERED", providerCalls: 0, sends: 0, receiptMirrorPending, permanentMirrorFailures, receiptMirrorOperationalFailure, mirrorStatusPersistence, ...result });
}

/** Scheduler-only mirror retry. It reads immutable Firestore receipts and
 * uploads only absent deterministic copies; it never imports, enriches,
 * reserves, enrolls, or sends. */
async function handleGtmScannerDriveReceiptRetry(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const result = await retryScannerDriveReceiptMirrors();
  const receiptMirrorRetryRequired = scannerReceiptMirrorRetryRequired(result.receipts) || result.deferred > 0;
  const mirrorStatusPersistence = await persistScannerReceiptMirrorStatuses(result.receipts);
  const receiptMirrorOperationalFailure = receiptMirrorRetryRequired || mirrorStatusPersistence.failed > 0;
  if (result.permanentFailureCount || result.reclassifiedPermanentFailures) console.error(JSON.stringify({ event: "GTM_SCANNER_DRIVE_RECEIPT_MIRROR_PERMANENT_BLOCKER", permanentFailureCount: result.permanentFailureCount, reclassifiedPermanentFailures: result.reclassifiedPermanentFailures, reason: "DRIVE_STORAGE_QUOTA", timestamp: mirrorStatusPersistence.attemptedAt }));
  if (receiptMirrorOperationalFailure) console.error(JSON.stringify({ event: "GTM_SCANNER_DRIVE_RECEIPT_MIRROR_ALERT", retryableFailures: result.receipts.filter((item) => item.mirror.state === "RETRYABLE_FAILURE").length, statusPersistenceFailures: mirrorStatusPersistence.failed, timestamp: mirrorStatusPersistence.attemptedAt }));
  console.info(JSON.stringify({ event: "GTM_SCANNER_DRIVE_RECEIPT_MIRROR", totalReceipts: result.totalReceipts, confirmedMirrors: result.confirmedMirrors, permanentFailureCount: result.permanentFailureCount, pendingReceiptCount: result.pendingReceiptCount, attempted: result.attempted, deferred: result.deferred, reclassifiedPermanentFailures: result.reclassifiedPermanentFailures, receiptMirrorRetryRequired, receipts: result.receipts.map((item) => ({ id: item.receipt.id, mirrorState: item.mirror.state, mirrorError: item.mirror.error || "" })), timestamp: new Date().toISOString() }));
  return json(response, receiptMirrorOperationalFailure ? 503 : 200, { lifecycle: "RECEIPT_MIRROR", providerCalls: 0, sends: 0, receiptMirrorRetryRequired, receiptMirrorOperationalFailure, mirrorStatusPersistence, ...result });
}

/** Scheduler-only creation of an immutable Direct recovery work-order. It is
 * deliberately separate from validation and cannot trigger provider work. */
async function handleGtmScannerDriveRecoveryCohort(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { batchId?: unknown };
  if (typeof input.batchId !== "string") return json(response, 400, { error: "batchId must be an immutable scanner batch identifier." });
  const result = await createOrReadScannerDirectRecoveryCohort(input.batchId);
  console.info(JSON.stringify({ event: "GTM_SCANNER_DIRECT_RECOVERY_COHORT", cohortId: result.cohort.id, batchId: result.cohort.batchId, sourceFileId: result.cohort.sourceFileId, contentHash: result.cohort.contentHash, selected: result.cohort.canonicalRecordIds.length, created: result.created, timestamp: new Date().toISOString() }));
  return json(response, 200, { cohortId: result.cohort.id, batchId: result.cohort.batchId, sourceFileId: result.cohort.sourceFileId, contentHash: result.cohort.contentHash, canonicalRecordIds: result.cohort.canonicalRecordIds, selectedAt: result.cohort.selectedAt, selectionBasis: result.cohort.selectionBasis, created: result.created, providerCalls: 0, sends: 0 });
}

/** Scheduler-only public-source validation. It cannot enrich, stage, or send. */
async function handleGtmScannerDriveValidation(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const query = new URL(request.url || "/", "https://grantdeskhq.local").searchParams;
  const canonicalRecordId = String(query.get("canonicalRecordId") || "").trim();
  if (canonicalRecordId && !/^channel_seed_[a-f0-9]{24}$/.test(canonicalRecordId)) return json(response, 400, { error: "canonicalRecordId must be a canonical channel-seed identifier." });
  const result = await validateScannerSourceSeedsWithScrapeGraph(process.env, { onlyCanonicalRecordIds: canonicalRecordId ? [canonicalRecordId] : undefined, allowPaidFallback: false });
  console.info(JSON.stringify({ event: "GTM_SCANNER_SOURCE_VALIDATE", provider: result.provider, selected: result.selected, independentOfficialEvidenceCandidates: result.independentOfficialEvidenceCandidates, validated: result.validated, deferred: result.deferred, rejected: result.rejected, outcomes: result.outcomes, scrapeGraph: result.scrapeGraph, blocked: result.blocked, timestamp: new Date().toISOString() }));
  return json(response, 200, { lifecycle: "EVIDENCE_VALIDATION", providerCalls: result.validated, sends: 0, ...result });
}

/** Authoritative, read-only receipt lookup. A founder uses normal GTM admin
 * authentication; the production scanner uses the same verified scheduler
 * identity as import and validation. Neither caller can alter a receipt. */
async function handleGtmScannerImportReceipts(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  const schedulerAuthenticated = Boolean(request.headers["x-grantdesk-gtm-scheduler"] || request.headers["x-cloudscheduler"]);
  if (schedulerAuthenticated) await requireGtmScheduler(request);
  else requireGtmAdmin(await requireUser(request));
  const query = new URL(request.url || "/", "https://grantdeskhq.local").searchParams;
  const batchId = String(query.get("batchId") || "").trim();
  if (batchId && !/^[A-Za-z0-9_-]{8,160}$/.test(batchId)) return json(response, 400, { error: "batchId must be a safe immutable scanner batch identifier." });
  const [allReceipts, allMirrorStatuses, channelSeeds, dailySocial] = await Promise.all([listGtmScannerImportReceipts(), listGtmScannerReceiptMirrorStatuses(), listGtmChannelSeeds(), readGtmDailyScan()]);
  const receipts = batchId ? allReceipts.filter((receipt) => receipt.batchId === batchId) : allReceipts;
  const receiptIds = new Set(receipts.map((receipt) => receipt.id));
  const mirrorStatuses = allMirrorStatuses.filter((status) => receiptIds.has(status.receiptId));
  const projected = scannerReceiptProjection(receipts, channelSeeds, dailySocial?.items || [], batchId);
  return json(response, 200, { authority: "FIRESTORE_IMMUTABLE_RECEIPTS", access: schedulerAuthenticated ? "SCHEDULER_READ_ONLY" : "OWNER_READ_ONLY", receipts: schedulerAuthenticated ? projected : receipts, mirrorStatuses });
}

async function handleGtmChannelSeedEnrichReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { segment?: unknown };
  if (input.segment !== "DIRECT" && input.segment !== "PARTNER") return json(response, 400, { error: "segment must be DIRECT or PARTNER." });
  return json(response, 200, await reconcileChannelSeedEnrichment(input.segment));
}

/** Existing-inventory recipient resolution. This path is bounded and never discovers organizations. */
async function handleGtmDirectRecipientResolution(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const scan = await readGtmDirectDiscoveryScan();
  if (!scan) return json(response, 200, { status: "no_existing_inventory", recipients: null, enrichment: null });
  const canonicalBefore = await readCanonicalGtmModel();
  const blocked = new Set(canonicalBefore.records.filter((record) => record.priorContact || record.suppressionStatus === "BLOCKED").map((record) => record.organizationId));
  const eligible = scan.opportunities.filter((opportunity) => !blocked.has(canonicalOrganizationId(opportunity.organization, domainFromUrl(opportunity.organizationUrl))));
  const resolved = await resolveDirectRecipients({ opportunities: eligible });
  const resolvedById = new Map(resolved.opportunities.map((opportunity) => [opportunity.id, opportunity]));
  const merged = scan.opportunities.map((opportunity) => resolvedById.get(opportunity.id) || opportunity);
  const recipientsFound = resolved.resolutions.filter((item) => item.recipientFound).length;
  const officialPublishedEmails = resolved.resolutions.filter((item) => item.contactSource === "OFFICIAL_PUBLISHED").length;
  const executiveFallbackReview = resolved.resolutions.filter((item) => item.contactSource === "EXECUTIVE_FALLBACK_REVIEW").length;
  let saved = await saveGtmDirectDiscoveryScan({ ...scan, generatedAt: resolved.generatedAt, opportunities: merged, recipientResolutions: resolved.resolutions, telemetry: { ...scan.telemetry, lastScan: resolved.generatedAt, recipientsFound, officialPublishedEmails, executiveFallbackReview, mainBottleneck: recipientsFound ? "Authoritative recipient evidence was found; only verified finance or grants owners may proceed." : "No appropriate finance or grants operating owner was found in the existing qualified inventory." } });
  const enrichment = await runContactEnrichmentBatch({ segment: "direct", limit: 10, discoveredDirect: saved.opportunities, directOnly: true });
  const canonicalAfter = await readCanonicalGtmModel();
  const readyCreated = canonicalAfter.records.filter((record) => record.segment === "DIRECT" && record.state === "READY_TO_SEND" && saved.opportunities.some((opportunity) => opportunity.id === record.id)).length;
  const hunterByOrganization = new Map(enrichment.records.map((record) => [record.organization.toLowerCase(), record.hunterUsed]));
  saved = await saveGtmDirectDiscoveryScan({ ...saved, recipientResolutions: saved.recipientResolutions?.map((resolution) => ({ ...resolution, hunterUsed: hunterByOrganization.get(resolution.organization.toLowerCase()) || false })), telemetry: { ...saved.telemetry, hunterFinderCalls: enrichment.providerUsage.hunterLookups, hunterVerifierCalls: enrichment.providerUsage.hunterVerifications, verified: enrichment.verifiedEmails, readyCreated, mainBottleneck: readyCreated ? "Qualified Direct recipients passed the canonical readiness gates." : saved.telemetry.mainBottleneck } });
  return json(response, 200, { status: resolved.errors.length ? "partial" : "completed", recipients: resolved, enrichment, scan: saved });
}

/** Bounded Social-only scan for immediate validation without re-running Direct discovery. */
async function handleGtmSocialDiscoveryReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const scan = await runDailySocialScan().then(saveGtmDailyScan);
  const seeds = scan.items.map((item) => socialSignalToChannelSeed(item)).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const imported = seeds.length ? await importGtmChannelSeeds(seeds) : { imported: 0, duplicate: 0, upgraded: 0, total: 0 };
  return json(response, 200, {
    status: scan.errors.length ? "partial" : "completed",
    scan,
    actionable: scan.items.filter((item) => item.status === "ACTIONABLE"),
    identifiedOrganizationCandidates: imported
  });
}

async function handleGtmControlPlaneQueue(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { reconciliation: await readGtmControlPlaneReconciliation() });
}

async function handleGtmOverview(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  const [model, reconciliation, shadowStatus, usage, inventory] = await Promise.all([readCanonicalGtmModel(), readGtmControlPlaneReconciliation(), readGtmShadowStatus(), readGtmEnrichmentUsage(), readGtmInventoryAutopilot()]);
  return json(response, 200, { overview: buildGtmOverview({ model, reconciliation, shadowStatus, usage, hunterLookupLimit: configuredPositiveInteger("HUNTER_MAX_LOOKUPS_PER_RUN", 2) }), inventory });
}

async function handleGtmCanonical(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { model: await readCanonicalGtmModel() });
}

/** Founder-safe status; it intentionally excludes API keys and raw payloads. */
async function handleGtmInstantly(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  const [records, persisted] = await Promise.all([readInstantlyRecords(), readInstantlyStatus()]);
  return json(response, 200, { health: instantlyHealth(), records, persisted });
}

/** Staging defaults to preview-only and cannot create a campaign membership. */
async function handleGtmInstantlyStage(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  // List staging wrote directly to Instantly outside the durable campaign
  // enrollment guard. It is intentionally disabled while Instantly is the
  // sole prospect-delivery owner.
  return json(response, 409, { error: "Direct list staging is disabled. Use the guarded Instantly enrollment dispatcher." });
  /* c8 ignore start -- retained as historical reference during recovery. */
  const config = instantlyConfig();
  const model = await readCanonicalGtmModel();
  const outreach = await reconcileGtmOutreachLedger(confirmedHumanOutreach);
  const eligible = model.records.filter((record) => stagingEligibility(record, outreach, config).eligible);
  // Never write to Instantly while there is no verified API credential. The
  // returned preview is enough for founder review and produces no side effect.
  if (!config.apiKeyConfigured) return json(response, 200, { mode: "PREVIEW_ONLY", reason: "API_KEY_NOT_CONFIGURED", eligible: eligible.map((record) => ({ id: record.id, organization: record.organization, segment: record.segment })) });
  const staged = await Promise.all(eligible.map(async (record) => {
    const listId = record.segment === "DIRECT" ? config.directListId : config.partnerListId;
    if (!listId) throw new HttpError(409, `No ${record.segment.toLowerCase()} Instantly list mapping is configured.`);
    const [firstName, ...rest] = (record.contact || "").split(/\s+/);
    const result = await new InstantlyClient(config).createLeadInList({
      email: record.email || "", firstName: firstName || "", lastName: rest.join(" "), companyName: record.organization, listId,
      customVariables: { canonical_organization_id: record.organizationId, canonical_contact_id: `${record.organizationId}:${record.email}`, segment: record.segment, source: record.sourceUrl, why_now_or_fit: record.whyNow, message_version: "benefit-led-v1" }
    }) as { id?: string; lead_id?: string };
    const preview = instantlyPreviewRecord(record);
    const persisted = { ...preview, instantlyListId: listId, instantlyLeadId: String(result.id || result.lead_id || ""), instantlySyncStatus: "STAGED" as const, failureReason: "", updatedAt: new Date().toISOString() };
    await saveInstantlyRecord(persisted);
    return persisted;
  }));
  return json(response, 200, { mode: "STAGED_PENDING_APPROVAL", staged: staged.length, records: staged });
  /* c8 ignore stop */
}

/** Retired incident-era exact-cohort path. Autonomous capacity and campaign
 * safety are now derived only by the server-authoritative dispatch controller. */
async function handleControlledInstantlyBatch(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  return json(response, 410, { error: "The legacy controlled-batch endpoint is retired. Use /api/gtm/instantly/dispatch with mode:auto." });
  /* c8 ignore start -- historical incident recovery path, intentionally retired */
  const input = await readJson(request) as { batchId?: string; execute?: boolean; segment?: unknown; limit?: unknown; repairOpeningLines?: boolean; repairPartnerFirstTouches?: boolean };
  const batchId = String(input.batchId || "");
  if (!/^gdh-controlled-batch-\d{8}-\d{2}$/.test(batchId)) return json(response, 400, { error: "A valid controlled batch ID is required." });
  const requestedSegment = input.segment === "DIRECT" || input.segment === "PARTNER" ? input.segment : null;
  const requestedLimit = requestedSegment ? Math.max(1, Math.min(5, Number.isInteger(input.limit) ? Number(input.limit) : 1)) : 5;
  // Reconcile provider membership before calculating canonical eligibility.
  // A persisted staging record without a provider lead must not permanently
  // consume an otherwise valid contact or create a false prior-contact state.
  await reconcileInstantlyPolling();
  const config = instantlyConfig();
  const [model, outreach, existingRecords] = await Promise.all([readCanonicalGtmModel(), reconcileGtmOutreachLedger(confirmedHumanOutreach), readInstantlyRecords()]);
  const client = config.apiKeyConfigured && config.integrationEnabled ? new InstantlyClient(config) : null;
  // The final enrollment boundary checks Instantly directly before any write.
  // Preflight must use the same provider fact; otherwise it can report a
  // record as eligible and then trip the duplicate circuit breaker when the
  // final boundary discovers an unrecorded legacy enrollment.
  const existingEmails = new Set(existingRecords.filter((record) => ["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus) && Boolean(record.instantlyLeadId)).map((record) => record.email.toLowerCase()).filter(Boolean));
  const locallyEligible = model.records.filter((record) => {
    const gate = record.state === "READY_TO_SEND" && Boolean(record.email && record.contact) && !record.priorContact && record.suppressionStatus === "CLEAR" && !existingEmails.has(String(record.email).toLowerCase());
    if (!gate) return false;
    return stagingEligibility(record, outreach, { ...config, directEnabled: true, partnerEnabled: true }).eligible;
  });
  const suppressionChecks = await Promise.all(locallyEligible.map(async (record) => [record.id, await readGtmContactSuppression(record.email || "", record.organizationDomain)] as const));
  const suppressionByRecord = new Map(suppressionChecks);
  const eligible = await excludeProviderEnrolledCandidates(
    locallyEligible.filter((record) => suppressionByRecord.get(record.id)?.status === "CLEAR"),
    async (email) => client ? client.findLeadByEmail(email, "") : null
  );
  const directEligible = eligible.filter((record) => record.segment === "DIRECT");
  const partnerEligible = eligible.filter((record) => record.segment === "PARTNER");
  // Each segment owns its own readiness and canary. A Direct shortage must
  // never block an otherwise valid Partner canary (and vice versa).
  const direct = requestedSegment === "PARTNER" ? [] : directEligible.slice(0, requestedSegment === "DIRECT" ? requestedLimit : 5);
  const partner = requestedSegment === "DIRECT" ? [] : partnerEligible.slice(0, requestedSegment === "PARTNER" ? requestedLimit : 5);
  const cohort = [...direct, ...partner];
  const campaignDetails = client ? await Promise.all([config.directCampaignId ? client.getCampaign(config.directCampaignId) : null, config.partnerCampaignId ? client.getCampaign(config.partnerCampaignId) : null]) : [null, null];
  const [leadInventory, approvedAccount, providerEmailEvidence] = client ? await Promise.all([client.listRecentLeads(500), client.getAccount("eli.katz@grantdeskhq.com"), client.listRecentEmailEvidence(100)]) : [{ items: [], truncated: false }, null, []] as const;
  const recentProviderProspectingSends = new Set(instantlyItems(providerEmailEvidence).flatMap((item) => {
    const campaign = String(item.campaign_id || "");
    const timestamp = Date.parse(String(item.timestamp_email || item.timestamp_created || ""));
    const email = String(item.to_address_email_list || item.to_email || item.email || "").trim().toLowerCase();
    return email && [config.directCampaignId, config.partnerCampaignId].includes(campaign) && Number.isFinite(timestamp) && Date.now() - timestamp < 24 * 60 * 60 * 1_000 ? [email] : [];
  }));
  const campaignLeadCount = new Map<string, number>();
  for (const lead of leadInventory.items) {
    const id = instantlyLeadCampaignId(lead);
    if (id) campaignLeadCount.set(id, (campaignLeadCount.get(id) || 0) + 1);
  }
  const approvedSender = "eli.katz@grantdeskhq.com";
  const mailboxReady = Boolean(approvedAccount && Number(approvedAccount.status) === 1 && Number(approvedAccount.warmup_status) === 1 && approvedAccount.setup_pending !== true && !String(approvedAccount.e_message || "").trim());
  const selectedCampaigns = campaignDetails.filter((campaign, index): campaign is Record<string, unknown> => Boolean(campaign && (index === 0 ? direct.length > 0 : partner.length > 0)));
  // A mapped campaign may already be active but empty. That is safe for the
  // exact controlled cohort only after the API lead read confirms zero members
  // for that campaign. Treating every active campaign as unsafe left a healthy
  // empty campaign permanently unable to receive its founder-authorized batch.
  // A paused campaign is the expected starting state after incident recovery.
  // It is eligible only for this explicit canary path, which reads it back and
  // activates it after the final handoff gates have passed.
  const campaignConfigurationAllowed = selectedCampaigns.every((campaign) => [0, 1, 2].includes(Number(campaign.status)) && campaignSenderAddresses(campaign).every((sender) => sender === approvedSender));
  const senderReady = Boolean(client && config.integrationEnabled && config.apiKeyConfigured && mailboxReady && selectedCampaigns.length > 0 && selectedCampaigns.every((campaign) => controlledCampaignReady(campaign, approvedSender, [0, 1, 2])));
  const fullControlledCohort = requestedSegment ? cohort.length === requestedLimit : direct.length === 5 && partner.length === 5;
  const selectedCampaignInventories = client ? await Promise.all([
    ...(direct.length > 0 ? [client.listLeadsInCampaign(config.directCampaignId)] : []),
    ...(partner.length > 0 ? [client.listLeadsInCampaign(config.partnerCampaignId)] : [])
  ]) : [];
  // Existing terminal provider history (bounce, unsubscribe, complete) cannot
  // send again. Any nonterminal member remains a hard stop before activation.
  const knownGuardedProviderLeadIds = new Set(existingRecords.filter((record) => record.instantlyLeadId && (record.segment === "DIRECT" || record.segment === "PARTNER")).map((record) => record.instantlyLeadId));
  const campaignHasUnsafeMember = selectedCampaignInventories.some((inventory) => (inventory.items || []).some((lead) => ![-3, -2, -1, 3].includes(Number(lead.status)) && !knownGuardedProviderLeadIds.has(String(lead.id || ""))));
  const gate = !mailboxReady ? "MAILBOX" : !client ? "API_CLIENT" : !campaignConfigurationAllowed ? "CAMPAIGN_CONFIGURATION" : !config.controlledBatchEnabled || config.controlledBatchId !== batchId ? "BATCH_CONFIGURATION" : !fullControlledCohort ? "COHORT_INCOMPLETE" : "READY";
  const reasonCode = gate === "MAILBOX" ? "SENDER_NOT_READY" : gate === "API_CLIENT" ? "INTEGRATION_OR_KEY_UNAVAILABLE" : gate === "CAMPAIGN_CONFIGURATION" ? "MAPPED_CAMPAIGN_UNSAFE" : gate === "BATCH_CONFIGURATION" ? "EXACT_BATCH_DISABLED" : gate === "COHORT_INCOMPLETE" ? "CANONICAL_READY_INSUFFICIENT" : "OK";
  const preflightTelemetry = { event: "CONTROLLED_BATCH_PREFLIGHT", gate, reasonCode, segment: requestedSegment || "BOTH", requestedLimit, directEligibleCount: directEligible.length, partnerEligibleCount: partnerEligible.length, selectedDirectCount: direct.length, selectedPartnerCount: partner.length, campaignIdPresent: Boolean(config.directCampaignId || config.partnerCampaignId), providerWorkspaceResolved: true, timestamp: new Date().toISOString() };
  // A single JSON line is parsed by Cloud Logging into jsonPayload. Keep this
  // strictly aggregate and non-PII because it is production observability.
  console.info(JSON.stringify(preflightTelemetry));
  const summary = (record: Awaited<typeof model>["records"][number]) => ({ organization: record.organization, person: record.contact, title: record.title, email: record.email, verification: record.verificationStatus, whyNowOrFit: record.whyNow, campaign: record.segment === "DIRECT" ? config.directCampaignId : config.partnerCampaignId, subject: controlledSubject(record), emailBody: controlledEmail(record) });
  if (input.repairOpeningLines === true) {
    if (!client || !config.controlledBatchEnabled || config.controlledBatchId !== batchId) return json(response, 409, { error: "This exact controlled batch is not enabled for copy repair." });
    const byId = new Map(model.records.map((record) => [record.organizationId, record]));
    const batchRecords = existingRecords.filter((record) => record.controlledBatchId === batchId && record.instantlyLeadId && (record.segment === "DIRECT" || record.segment === "PARTNER"));
    if (!batchRecords.length || batchRecords.length > 10) return json(response, 409, { error: "The exact controlled cohort could not be proven for copy repair." });
    const repaired = await Promise.all(batchRecords.map(async (record) => {
      const canonical = byId.get(record.canonicalOrganizationId);
      if (!canonical || canonical.email?.toLowerCase() !== record.email.toLowerCase() || canonical.priorContact || canonical.suppressionStatus !== "CLEAR") throw new HttpError(409, "A controlled cohort member no longer satisfies canonical safety checks.");
      await client.patchControlledLeadVariables(record.instantlyLeadId, { openingLine: controlledOpening(canonical) }, batchId);
      return { organization: record.organization, instantlyLeadId: record.instantlyLeadId };
    }));
    return json(response, 200, { mode: "CONTROLLED_COPY_REPAIRED", batchId, repaired });
  }
  if (input.repairPartnerFirstTouches === true) {
    if (!client || !config.controlledBatchEnabled || config.controlledBatchId !== batchId) return json(response, 409, { error: "This exact controlled batch is not enabled for Partner copy repair." });
    const partnerCampaignId = config.partnerCampaignId;
    const partnerCampaign = campaignDetails[1];
    if (!partnerCampaign || !partnerCampaignId || !campaignUsesOnlySender(partnerCampaign, approvedSender)) return json(response, 409, { error: "The mapped Partner campaign is not safe for this copy repair." });
    const byId = new Map(model.records.map((record) => [record.organizationId, record]));
    const partnerRecords = existingRecords.filter((record) => record.controlledBatchId === batchId && record.segment === "PARTNER" && record.instantlyLeadId && record.instantlyCampaignId === partnerCampaignId);
    if (partnerRecords.length !== 5) return json(response, 409, { error: "The exact five-member Partner cohort could not be proven." });
    const providerLeads = new Map(leadInventory.items.map((lead) => [String(lead.id || ""), lead]));
    const unsent = partnerRecords.filter((record) => !providerFirstCampaignStep(providerLeads.get(record.instantlyLeadId)));
    const alreadySent = partnerRecords.filter((record) => !unsent.includes(record));
    if (!unsent.length) return json(response, 200, { mode: "PARTNER_COPY_UNCHANGED_ALREADY_SENT", batchId, alreadySent: alreadySent.map((record) => ({ organization: record.organization, instantlyLeadId: record.instantlyLeadId })) });
    for (const record of unsent) {
      const canonical = byId.get(record.canonicalOrganizationId);
      if (!canonical || canonical.email?.toLowerCase() !== record.email.toLowerCase() || canonical.priorContact || canonical.suppressionStatus !== "CLEAR") throw new HttpError(409, "A Partner cohort member no longer satisfies canonical safety checks.");
      if (canonical.segment !== "PARTNER") throw new HttpError(409, "A non-Partner record cannot enter the Partner-only copy repair.");
    }
    await client.pauseControlledCampaign(partnerCampaignId, batchId);
    const paused = await client.getCampaign(partnerCampaignId);
    if (Number(paused.status) !== 2) return json(response, 409, { error: "The Partner campaign could not be paused for pre-send repair." });
    await client.configureControlledCampaign(partnerCampaignId, controlledCampaignPatch("PARTNER", 5, approvedSender), batchId);
    const configured = await client.getCampaign(partnerCampaignId);
    if (!controlledCampaignReady(configured, approvedSender, [2])) return json(response, 409, { error: "Partner campaign read-back did not satisfy sender, reply-stop, tracking, CTA, and safety requirements." });
    const repaired = await Promise.all(unsent.map(async (record) => {
      const canonical = byId.get(record.canonicalOrganizationId)!;
      const subjectLine = controlledSubject(canonical);
      const openingLine = controlledOpening(canonical);
      await client.patchControlledLeadVariables(record.instantlyLeadId, { openingLine, subjectLine }, batchId);
      const providerLead = await client.getLead(record.instantlyLeadId);
      const payload = providerLead.payload && typeof providerLead.payload === "object" && !Array.isArray(providerLead.payload) ? providerLead.payload as Record<string, unknown> : {};
      if (String(payload.openingLine || "") !== openingLine || String(payload.subjectLine || "") !== subjectLine) throw new HttpError(409, "Partner lead read-back did not preserve the personalized first-touch copy.");
      return { organization: record.organization, instantlyLeadId: record.instantlyLeadId, subjectLine, emailBody: controlledEmail(canonical) };
    }));
    await client.activateControlledCampaign(partnerCampaignId, batchId);
    const resumed = await client.getCampaign(partnerCampaignId);
    const resumedSummary = controlledCampaignSafetySummary(resumed);
    if (Number(resumed.status) !== 1 || !campaignUsesOnlySender(resumed, approvedSender) || !resumedSummary.stopOnReply || !resumedSummary.bounceProtectionEnabled || resumedSummary.openTracking || resumedSummary.linkTracking || Number(resumedSummary.dailyMaxLeads) !== 5) throw new HttpError(409, "Partner campaign did not resume with required safety controls.");
    return json(response, 200, { mode: "PARTNER_COPY_REPAIRED_BEFORE_SEND", batchId, repaired, alreadySent: alreadySent.map((record) => ({ organization: record.organization, instantlyLeadId: record.instantlyLeadId })), campaign: resumedSummary });
  }
  if (!input.execute) {
    if (gate !== "READY") return json(response, 409, { error: "The controlled batch is not safe to execute.", gate, reasonCode, segment: requestedSegment || "BOTH", requestedLimit, directEligibleCount: directEligible.length, partnerEligibleCount: partnerEligible.length });
    return json(response, 200, { mode: "PREFLIGHT", batchId, segment: requestedSegment || "BOTH", requestedLimit, senderReady, campaignConfigurationAllowed, approvedSender, mailbox: approvedAccount ? { email: approvedAccount.email, status: approvedAccount.status, warmupStatus: approvedAccount.warmup_status, setupPending: approvedAccount.setup_pending === true, hasError: Boolean(String(approvedAccount.e_message || "").trim()), dailyLimit: approvedAccount.daily_limit ?? approvedAccount.warmup_limit ?? null } : null, flags: { integrationEnabled: config.integrationEnabled, outboundEnabled: config.outboundEnabled, autoHandoffEnabled: config.autoHandoffEnabled, directEnabled: config.directEnabled, partnerEnabled: config.partnerEnabled, controlledBatchEnabled: config.controlledBatchEnabled }, campaigns: campaignDetails.map((campaign) => campaign ? controlledCampaignSafetySummary(campaign) : null), proposedConfiguration: { direct: controlledCampaignPatch("DIRECT", 5, approvedSender), partner: controlledCampaignPatch("PARTNER", 5, approvedSender) }, campaignLeadCount: Object.fromEntries(campaignLeadCount), direct: direct.map(summary), partner: partner.map(summary), exclusions: { priorContact: model.records.filter((record) => record.priorContact).length, suppressed: model.records.filter((record) => record.suppressionStatus !== "CLEAR").length, existingInstantly: existingEmails.size } });
  }
  if (!mailboxReady || !client || !campaignConfigurationAllowed) return json(response, 409, { error: "Approved mailbox or mapped campaigns are not safe for a controlled batch.", gate, reasonCode });
  if (!config.controlledBatchEnabled || config.controlledBatchId !== batchId) return json(response, 409, { error: "This exact controlled batch is not enabled." });
  if (!fullControlledCohort) return json(response, 409, { error: requestedSegment ? `The requested ${requestedSegment.toLowerCase()} controlled cohort is not available.` : "The exact five-by-five controlled cohort is not available.", gate, reasonCode, segment: requestedSegment || "BOTH", requestedLimit, directEligibleCount: directEligible.length, partnerEligibleCount: partnerEligible.length });
  if (campaignHasUnsafeMember) return json(response, 409, { error: "The selected campaign contains a nonterminal provider lead; refusing to risk an outside-batch send." });
  const selectedCampaignConfigurations = await Promise.all([
    ...(direct.length > 0 ? [client.configureControlledCampaign(config.directCampaignId, controlledCampaignPatch("DIRECT", 5, approvedSender), batchId)] : []),
    ...(partner.length > 0 ? [client.configureControlledCampaign(config.partnerCampaignId, controlledCampaignPatch("PARTNER", 5, approvedSender), batchId)] : [])
  ]);
  void selectedCampaignConfigurations;
  const configuredCampaigns = await Promise.all([
    ...(direct.length > 0 ? [client.getCampaign(config.directCampaignId)] : []),
    ...(partner.length > 0 ? [client.getCampaign(config.partnerCampaignId)] : [])
  ]);
  if (!configuredCampaigns.every((campaign) => controlledCampaignReady(campaign, approvedSender, [0, 1, 2]))) return json(response, 409, { error: "Selected campaign read-back did not satisfy sender, reply-stop, tracking, CTA, and safety requirements." });
  const created = [] as import("./instantly.ts").InstantlyIntegrationRecord[];
  for (const record of cohort) {
    const [firstName, ...rest] = String(record.contact || "").split(/\s+/);
    const campaignId = record.segment === "DIRECT" ? config.directCampaignId : config.partnerCampaignId;
    const subject = controlledSubject(record);
    const body = controlledEmail(record);
    const handoff = await executeFinalInstantlyHandoff({ email: record.email || "", campaignId, subject, body, sequenceId: "initial-v1", source: record.sourceUrl }, {
      reserve: async (input) => {
        const suppression = await readGtmContactSuppression(input.normalizedEmail);
        if (suppression.status !== "CLEAR") throw new Error("Recipient is permanently suppressed before the final Instantly handoff boundary.");
        return reserveInstantlyHandoff(input);
      },
      complete: completeInstantlyHandoff,
      fail: failInstantlyHandoff,
      assertCircuitClosed: assertOutboundCircuitClosed,
      tripCircuitBreaker: tripOutboundCircuitBreaker,
      quarantineDuplicateProviderEnrollment: async (email) => {
        await recordGtmContactSuppression(email, ["duplicate_contact"], "provider_duplicate_preflight");
      },
      findExistingLead: async (email, campaign) => {
        const lead = await client.findLeadByEmail(email, campaign);
        return lead ? { id: String(lead.id || ""), campaignId: instantlyLeadCampaignId(lead) } : null;
      },
      hasRecentProspectingSend: async (email) => recentProviderProspectingSends.has(email.trim().toLowerCase()),
      createLead: () => client.createLeadInControlledCampaign({ email: record.email || "", firstName, lastName: rest.join(" "), companyName: record.organization, jobTitle: record.title || "", campaignId, personalization: body, subject, sequenceId: "initial-v1", segment: record.segment, customVariables: { batch_id: batchId, canonical_organization_id: record.organizationId, canonical_contact_id: `${record.organizationId}:${record.email}`, segment: record.segment, source: record.sourceUrl, why_now_or_fit: record.whyNow, openingLine: controlledOpening(record), message_version: "controlled-benefit-led-v2" } }, batchId)
    });
    const preview = instantlyPreviewRecord(record);
    const duplicateQuarantined = handoff.reason === "DUPLICATE_PROVIDER_ENROLLMENT_QUARANTINED";
    const persisted = { ...preview, instantlyCampaignId: campaignId, instantlyLeadId: handoff.externalLeadId, instantlySyncStatus: duplicateQuarantined ? "QUARANTINED" as const : "IN_CAMPAIGN" as const, messageVersion: "controlled-benefit-led-v2", controlledBatchId: batchId, failureReason: handoff.reason === "HANDOFF_COMPLETE" || handoff.reason === "RECOVERED_EXISTING_PROVIDER_LEAD" ? "" : handoff.reason, updatedAt: new Date().toISOString() };
    await saveInstantlyRecord(persisted);
    created.push(persisted);
  }
  await Promise.all([...new Set(created.map((record) => record.instantlyCampaignId))].map((campaignId) => client.activateControlledCampaign(campaignId, batchId)));
  return json(response, 200, { mode: "HANDOFF_COMPLETE_AWAITING_PROVIDER_SEND", batchId, created: created.map((record) => ({ organization: record.organization, email: record.email, segment: record.segment, campaign: record.instantlyCampaignId, state: record.instantlySyncStatus })) });
  /* c8 ignore stop */
}

async function schedulerJobPaused(name: string) {
  const token = await gcpToken();
  const project = process.env.GOOGLE_CLOUD_PROJECT || "grantdeskhq-proto-ek-2026";
  const response = await fetch(`https://cloudscheduler.googleapis.com/v1/projects/${project}/locations/us-central1/jobs/${name}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Scheduler state could not be verified (${response.status}).`);
  return String((await response.json() as { state?: unknown }).state || "") === "PAUSED";
}

async function handleOutboundCircuitReset(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const identity = await requireGtmScheduler(request);
  const input = await readJson(request) as { expectedEventId?: unknown; expectedVersion?: unknown; reason?: unknown; apply?: unknown; mode?: unknown };
  const circuit = await readOutboundCircuitBreaker();
  if (!circuit?.tripped) return json(response, 409, { error: "No active outbound circuit-breaker event exists." });
  const currentEventId = outboundCircuitEventId(circuit);
  const expectedEventId = String(input.expectedEventId || "").trim();
  const expectedVersion = Number(input.expectedVersion);
  if (expectedEventId !== currentEventId || !Number.isInteger(expectedVersion) || expectedVersion !== circuit.version) return json(response, 409, { error: "Outbound circuit-breaker incident is stale." });
  const apply = input.apply === true;
  const mode = String(input.mode || (apply ? "APPLY_CLOSURE" : "DRY_RUN"));
  const reason = String(input.reason || "").trim();
  if (mode !== "PREPARE_TOMBSTONE" && mode !== "DRY_RUN" && mode !== "APPLY_CLOSURE") return json(response, 400, { error: "A valid incident-closure mode is required." });
  if (mode === "APPLY_CLOSURE" && reason.length < 12) return json(response, 400, { error: "An explicit closure reason is required." });
  const config = instantlyConfig();
  if (!config.apiKeyConfigured || !config.integrationEnabled) return json(response, 409, { error: "Instantly configuration is unavailable." });
  const client = new InstantlyClient(config);
  const [directPaused, partnerPaused, records, reservations, model] = await Promise.all([schedulerJobPaused("grantdeskhq-direct-live-reconcile"), schedulerJobPaused("grantdeskhq-partner-live-reconcile"), readInstantlyRecords(), listInstantlyHandoffReservations(), readCanonicalGtmModel()]);
  const legacy = findHistoricalClosureCandidate(model.records);
  const providerLead = legacy?.email ? await client.findLeadByEmail(legacy.email, "") : null;
  const tombstone = legacy?.email ? await readGtmOutboundTombstone(legacy.email, legacy.organizationId) : null;
  const activeCanonicalOutboundState = Boolean(legacy && records.some((record) => String(record.email || "").trim().toLowerCase() === String(legacy.email || "").trim().toLowerCase() && ["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus)));
  const closureEvidence = evaluateIncidentClosureEvidence({ candidate: legacy, tombstone, providerConflict: Boolean(providerLead), activeCanonicalOutboundState });
  const prerequisites = {
    directSchedulerPaused: directPaused,
    partnerSchedulerPaused: partnerPaused,
    allRequiredFlags: Boolean(config.outboundEmailEnabled && config.outboundEnabled && config.autoHandoffEnabled && config.directEnabled && config.partnerEnabled),
    noActiveReservation: !hasActiveInstantlyHandoffReservation(reservations),
    canonicalHistory: closureEvidence.canonicalHistory,
    providerConflictClear: closureEvidence.providerConflictClear,
    absentFromOutboundStates: closureEvidence.absentFromOutboundStates,
    tombstoneMatches: closureEvidence.tombstoneMatches
  };
  // This records only the closure predicate vector—not recipient, provider, or
  // campaign data—so a scheduler-authenticated dry run can be diagnosed when
  // the response body is not retained by Cloud Scheduler.
  try {
    console.info(JSON.stringify({ event: "OUTBOUND_INCIDENT_CLOSURE_PREREQUISITES", mode, eventId: currentEventId, version: circuit.version, prerequisites, timestamp: new Date().toISOString() }));
  } catch { /* Observability must never change fail-closed behavior. */ }
  if (mode === "PREPARE_TOMBSTONE") {
    if (!legacy || !closureEvidence.canonicalHistory || !closureEvidence.providerConflictClear || !closureEvidence.absentFromOutboundStates || !prerequisites.directSchedulerPaused || !prerequisites.partnerSchedulerPaused || !prerequisites.noActiveReservation) return json(response, 409, { error: "Incident tombstone prerequisites are not satisfied.", prerequisites });
    const historical = records.find((record) => String(record.email || "").trim().toLowerCase() === String(legacy.email || "").trim().toLowerCase());
    const prepared = tombstone ? { tombstone, created: false } : await createGtmOutboundTombstone({ email: legacy.email || "", organizationId: legacy.organizationId, canonicalRecordId: legacy.id, reason: "ALREADY_CONTACTED", priorContactReference: legacy.id, priorContactAt: legacy.lastUpdated || circuit.trippedAt, historicalCampaignId: historical?.instantlyCampaignId || "", historicalProviderLeadId: historical?.instantlyLeadId || "", incidentId: currentEventId, creationSource: "outbound_circuit_incident_closure", creationOperator: identity.email });
    return json(response, 200, { mode, tombstoneId: prepared.tombstone.tombstoneId, created: prepared.created, prerequisites });
  }
  if (!tombstone || !closureEvidence.satisfied) return json(response, 409, { error: "Incident closure prerequisites are not satisfied.", prerequisites });
  const result = await closeOutboundCircuitIncident({ expectedEventId, expectedVersion, reason: apply ? reason : "dry-run", executionIdentity: identity.email, tombstoneId: tombstone.tombstoneId, prerequisites, dryRun: mode !== "APPLY_CLOSURE" });
  console.info(JSON.stringify({ event: "OUTBOUND_INCIDENT_CLOSURE", mode, eventId: result.eventId, auditId: result.auditId, prerequisites, timestamp: new Date().toISOString() }));
  return json(response, 200, { ...result, currentEventId, prerequisites });
}

/** Resolves a bounded, pre-write provider-safety incident. It never retries an
 * enrollment: positive same-campaign evidence is adopted, while every other
 * identity is permanently quarantined before the audited circuit closure. */
async function handleAmbiguousProviderOutcomeResolution(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const identity = await requireGtmScheduler(request);
  const input = await readJson(request) as { expectedEventId?: unknown; expectedVersion?: unknown; reason?: unknown; mode?: unknown };
  const expectedEventId = String(input.expectedEventId || "").trim();
  const expectedVersion = Number(input.expectedVersion);
  const mode = String(input.mode || "DRY_RUN");
  const apply = mode === "APPLY";
  const reason = String(input.reason || (apply ? "" : "dry-run")).trim();
  if (mode !== "DRY_RUN" && mode !== "APPLY") return json(response, 400, { error: "A valid ambiguous-provider resolution mode is required." });
  if (apply && reason.length < 12) return json(response, 400, { error: "An explicit ambiguous-provider resolution reason is required." });

  const circuit = await readOutboundCircuitBreaker();
  if (!circuit) return json(response, 409, { error: "No outbound circuit-breaker event exists." });
  if (!circuit.tripped) {
    if (circuit.resetEventId === expectedEventId) return json(response, 200, { mode, idempotent: true, cleared: true, eventId: expectedEventId, auditId: circuit.resolutionAuditId || "" });
    return json(response, 409, { error: "No active outbound circuit-breaker event exists." });
  }
  const eventMatches = expectedEventId === outboundCircuitEventId(circuit) && Number.isInteger(expectedVersion) && expectedVersion === circuit.version;
  if (!eventMatches) return json(response, 409, { error: "Outbound ambiguous-provider incident is stale." });
  const config = instantlyConfig();
  if (!config.apiKeyConfigured || !config.integrationEnabled) return json(response, 409, { error: "Instantly configuration is unavailable." });

  const client = new InstantlyClient(config);
  const [reservations, model, records, directCampaign, partnerCampaign] = await Promise.all([
    listInstantlyHandoffReservations(),
    readCanonicalGtmModel(),
    readInstantlyRecords(),
    client.getCampaign(config.directCampaignId),
    client.getCampaign(config.partnerCampaignId)
  ]);
  const selection = selectAmbiguousProviderOutcomeReservations(reservations);
  const resolutionItems = await Promise.all(selection.unresolved.map(async (reservation) => {
    const canonical = model.records.find((record) => String(record.email || "").trim().toLowerCase() === reservation.normalizedEmail && Boolean(record.organizationId)) || null;
    const tombstone = await readGtmOutboundTombstone(reservation.normalizedEmail);
    const persisted = records.find((record) => String(record.email || "").trim().toLowerCase() === reservation.normalizedEmail && Boolean(record.canonicalOrganizationId)) || null;
    const workspaceProviderLead = await client.findLeadByEmail(reservation.normalizedEmail, "");
    // Workspace lookup may omit membership metadata. Query each configured
    // campaign for positive membership proof; a bare workspace lead is not a
    // send and becomes a conservative permanent quarantine.
    const scopedProviderMemberships = workspaceProviderLead && !instantlyLeadCampaignId(workspaceProviderLead)
      ? await client.findLeadMembershipsByEmail(reservation.normalizedEmail, [config.directCampaignId, config.partnerCampaignId, config.legacyDirectCampaignId, config.legacyPartnerCampaignId])
      : [];
    const providerLead = scopedProviderMemberships.length === 1 ? scopedProviderMemberships[0] : workspaceProviderLead;
    const providerCampaignId = providerLead ? instantlyLeadCampaignId(providerLead) : "";
    const providerSameCampaign = Boolean(providerLead && providerCampaignId === reservation.campaignId);
    const persistedIdentityPresent = hasPersistedQuarantineIdentity(persisted);
    const unattributedReservationIdentityPresent = hasUnattributedReservationQuarantineIdentity(reservation);
    const identityPresent = Boolean(
      (canonical && canonical.email && canonical.organizationId)
      || persistedIdentityPresent
      || tombstone
      || unattributedReservationIdentityPresent
    );
    return { reservation, canonical, tombstone, persisted, providerLead, providerCampaignId, providerSameCampaign, persistedIdentityPresent, unattributedReservationIdentityPresent, identityPresent, scopedMembershipCount: scopedProviderMemberships.length };
  }));
  // Capacity alignment later requires an explicit provider-paused state. For
  // incident closure, an explicit terminal provider state is equally safe: no
  // delivery can start while status is 0, 2, or 3. Unknown/missing state is
  // never accepted.
  const inactiveStates = new Set([0, 2, 3]);
  const campaignsPaused = [directCampaign, partnerCampaign].every((campaign) => Number.isFinite(Number(campaign.status)) && inactiveStates.has(Number(campaign.status)));
  const allRequiredFlags = Boolean(config.outboundEmailEnabled && config.outboundEnabled && config.autoHandoffEnabled && config.directEnabled && config.partnerEnabled);
  const prerequisites = ambiguousProviderOutcomePrerequisites({
    circuitReason: circuit.reason,
    expectedEventMatches: eventMatches,
    campaignsPaused,
    noActiveReservation: !hasActiveInstantlyHandoffReservation(reservations),
    resolvableUnresolvedReservations: selection.resolvable,
    allResolutionIdentitiesPresent: resolutionItems.length > 0 && resolutionItems.every((item) => item.identityPresent),
    providerLookupsCompleted: resolutionItems.length === selection.unresolved.length,
    // Two positive campaign memberships for the same recipient is a systemic
    // segmentation failure. A single legacy/other membership is quarantined
    // locally and never replayed.
    providerMembershipsUnambiguous: resolutionItems.every((item) => item.scopedMembershipCount <= 1)
  });
  const safe = allRequiredFlags && Object.values(prerequisites).every(Boolean);
  const plannedActions = resolutionItems.map((item) => item.providerSameCampaign ? "ADOPT_EXISTING_MEMBERSHIP" : item.tombstone ? "RETAIN_TOMBSTONE" : item.canonical || item.persisted ? "QUARANTINE_CANONICAL_IDENTITY" : "QUARANTINE_UNATTRIBUTED_RESERVATION");
  try {
    console.info(JSON.stringify({ event: "OUTBOUND_PROVIDER_SAFETY_RESOLUTION", mode, eventId: outboundCircuitEventId(circuit), version: circuit.version, circuitReason: circuit.reason, prerequisites: { ...prerequisites, allRequiredFlags }, campaignStates: { direct: Number(directCampaign.status), partner: Number(partnerCampaign.status) }, unresolvedReservationCount: selection.unresolved.length, selection: selection.reason, plannedActionCounts: plannedActions.reduce<Record<string, number>>((counts, action) => ({ ...counts, [action]: (counts[action] || 0) + 1 }), {}), ambiguousMembershipCount: resolutionItems.filter((item) => item.scopedMembershipCount > 1).length, timestamp: new Date().toISOString() }));
  } catch { /* Protected observability must not alter fail-closed behavior. */ }
  if (!safe) return json(response, 409, { error: "Provider-safety resolution prerequisites are not satisfied.", prerequisites: { ...prerequisites, allRequiredFlags }, unresolvedReservationCount: selection.unresolved.length, selection: selection.reason, plannedActionCounts: plannedActions.reduce<Record<string, number>>((counts, action) => ({ ...counts, [action]: (counts[action] || 0) + 1 }), {}) });
  if (!apply) return json(response, 200, {
    mode,
    eventId: outboundCircuitEventId(circuit),
    version: circuit.version,
    prerequisites: { ...prerequisites, allRequiredFlags },
    resolutionCount: resolutionItems.length,
    plannedActions
  });

  const resolutionRecordIds: string[] = [];
  for (const item of resolutionItems) {
    const { reservation } = item;
    if (item.providerSameCampaign) {
      await completeInstantlyHandoff(reservation.idempotencyKey, reservation.normalizedEmail, String(item.providerLead?.id || item.providerLead?.lead_id || ""));
      resolutionRecordIds.push(`handoff_${createHash("sha256").update(reservation.idempotencyKey).digest("hex").slice(0, 24)}`);
      continue;
    }
    if (item.tombstone) {
      await recordGtmContactSuppression(reservation.normalizedEmail, ["duplicate_contact"], "provider_safety_existing_tombstone");
      resolutionRecordIds.push(item.tombstone.tombstoneId);
      continue;
    }
    if (item.canonical || item.persisted) {
      const now = new Date().toISOString();
      const base = item.canonical ? instantlyPreviewRecord(item.canonical, now) : item.persisted!;
      const quarantined = { ...base, id: `instantly_provider_safety_${createHash("sha256").update(reservation.idempotencyKey).digest("hex").slice(0, 40)}`, instantlyCampaignId: reservation.campaignId, instantlySyncStatus: "QUARANTINED" as const, messageVersion: "provider-safety-quarantine-v1", failureReason: "DUPLICATE_PROVIDER_ENROLLMENT_QUARANTINED", lastInstantlySyncAt: now, updatedAt: now };
      await saveInstantlyRecord(quarantined);
      await recordGtmContactSuppression(reservation.normalizedEmail, ["duplicate_contact"], "provider_safety_resolution");
      resolutionRecordIds.push(quarantined.id);
      continue;
    }
    const quarantined = await createUnattributedProviderOutcomeQuarantine({ email: reservation.normalizedEmail, idempotencyKey: reservation.idempotencyKey, source: reservation.source, campaignId: reservation.campaignId, incidentId: expectedEventId, creationSource: "provider_safety_resolution", creationOperator: identity.email });
    await recordGtmContactSuppression(reservation.normalizedEmail, ["duplicate_contact"], "provider_safety_unattributed_quarantine");
    resolutionRecordIds.push(quarantined.quarantine.quarantineId);
  }
  if (resolutionItems.some((item) => item.providerSameCampaign)) await reconcileInstantlyPolling();
  const result = await closeProviderSafetyIncident({
    expectedEventId,
    expectedVersion,
    reason,
    executionIdentity: identity.email,
    resolutionRecordIds,
    prerequisites: { ...prerequisites, allRequiredFlags },
    dryRun: false
  });
  return json(response, 200, { mode, ...result, resolutionCount: resolutionItems.length, plannedActions });
}

/** One-time incident containment: duplicate recipients in the bounded provider
 * evidence window are quarantined. The incident may predate the last 24 hours,
 * so never silently omit older returned evidence. */
async function handleInstantlyIncidentRemediate(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const config = instantlyConfig();
  if (!config.apiKeyConfigured || !config.integrationEnabled) return json(response, 409, { error: "Instantly is not configured." });
  const client = new InstantlyClient(config);
  const emails = instantlyItems(await client.listRecentEmailEvidence(100));
  const rows = emails.flatMap((item) => {
    const email = String(item.to_address_email_list || "").trim().toLowerCase(); const campaign = String(item.campaign_id || ""); const leadId = String(item.lead_id || "");
    const at = Date.parse(String(item.timestamp_email || item.timestamp_created || ""));
    return email && leadId && [config.directCampaignId, config.partnerCampaignId].includes(campaign) && Number.isFinite(at) ? [{ email, campaign, leadId }] : [];
  });
  const counts = new Map<string, number>(); for (const row of rows) counts.set(row.email, (counts.get(row.email) || 0) + 1);
  const affected = rows.filter((row) => (counts.get(row.email) || 0) > 1);
  const unique = [...new Map(affected.map((row) => [row.email, row])).values()];
  for (const row of unique) await recordGtmContactSuppression(row.email, ["duplicate_contact"], "outbound_incident_20260827");
  // The internal suppression is authoritative for GrantDeskHQ. Mirror it into
  // Instantly's documented workspace block list before any provider movement,
  // so leads outside a stale campaign membership cannot receive another step.
  const providerBlocked = new Set(instantlyItems(await client.listBlockListEntries()).map((item) => String(item.bl_value || "").trim().toLowerCase()).filter(Boolean));
  const createdBlockListEntryIds: string[] = [];
  for (const row of unique) {
    if (providerBlocked.has(row.email)) continue;
    const entry = await client.createBlockListEntry(row.email);
    const entryId = String(entry.id || "").trim();
    if (!entryId) throw new Error("Instantly did not return a block-list entry ID for incident remediation.");
    providerBlocked.add(row.email);
    createdBlockListEntryIds.push(entryId);
  }
  const lists = instantlyItems(await client.listLeadLists()); const name = "GrantDeskHQ — Incident Hold 2026-08-27";
  const list = lists.find((item) => String(item.name || "") === name) || await client.createLeadList(name);
  const listId = String(list.id || ""); if (!listId) throw new Error("Incident hold list could not be resolved.");
  const backgroundJobs: string[] = [];
  const unresolvedLeadIds: string[] = [];
  // Email evidence retains the campaign at send time, which may be stale once
  // a lead has been moved or removed. Resolve membership from the provider for
  // each individual lead before issuing a move; never replay old event data.
  for (const leadId of [...new Set(affected.map((row) => row.leadId))]) {
    const lead = await client.getLead(leadId);
    const currentCampaign = instantlyLeadCampaignId(lead);
    if (!currentCampaign) { unresolvedLeadIds.push(leadId); continue; }
    const job = await client.moveLeadsToList([leadId], currentCampaign, listId);
    const jobId = String(job.id || "").trim();
    if (!jobId) throw new Error("Instantly did not return a background job ID for incident remediation.");
    await client.waitForBackgroundJob(jobId);
    backgroundJobs.push(jobId);
  }
  return json(response, 200, { affectedRecipients: unique.length, affectedLeadEnrollments: new Set(affected.map((row) => row.leadId)).size, holdingListId: listId, createdBlockListEntryIds, backgroundJobs, unresolvedLeadIds, campaignsRemainPaused: true });
}

function controlledSubject(record: Awaited<ReturnType<typeof readCanonicalGtmModel>>["records"][number]) {
  if (record.segment === "DIRECT") return "Less time preparing grant reports";
  return partnerFirstTouchCopy(record).subject;
}

function controlledEmail(record: Awaited<ReturnType<typeof readCanonicalGtmModel>>["records"][number]) {
  const first = String(record.contact || "there").split(/\s+/)[0];
  const context = controlledOpening(record);
  const value = record.segment === "DIRECT" ? "Preparing a funder report can mean pulling together award terms, accounting data, program updates, and supporting evidence from several places." : "GrantDeskHQ helps nonprofit teams pull the grant agreement, accounting data, program updates, and supporting evidence into a source-linked first draft of a funder report. Their team still reviews and submits it.";
  const partnerBridge = record.segment === "PARTNER" ? "\n\nThat can mean less repetitive report-prep work for the nonprofit clients you already support." : "";
  const close = record.segment === "DIRECT"
    ? "We're offering introductory Growth pricing to 25 nonprofit customers at $99/month, normally $199/month. Would you be open to trying it with one award for free? https://grantdeskhq.com/assessment"
    : "If you'd like to see whether it is useful for a client, you can try one real client award for free: https://grantdeskhq.com/assessment";
  const product = record.segment === "DIRECT" ? "\n\nGrantDeskHQ turns those inputs into a source-linked first draft for human review. People remain responsible for the final review and submission." : "";
  return `Hi ${first},\n\n${context}\n\n${value}${partnerBridge}${product}\n\n${close}\n\nBest,\nEli`;
}

function controlledOpening(record: Awaited<ReturnType<typeof readCanonicalGtmModel>>["records"][number]) {
  return record.segment === "DIRECT"
    ? `I came across ${record.organization} and noticed this: ${lowercaseInitial(record.whyNow)} I thought this might be relevant.`
    : partnerFirstTouchCopy(record).opening;
}

function partnerFirstTouchCopy(record: Awaited<ReturnType<typeof readCanonicalGtmModel>>["records"][number]) {
  const copy: Record<string, { subject: string; opening: string }> = {
    "CFO for Good": { subject: "Less manual grant-report prep for clients", opening: "CFO for Good's outsourced finance work with nonprofits caught my attention. I thought GrantDeskHQ might be useful when one of the organizations you support is pulling a funder report together." },
    "Integrant Advisory": { subject: "For your nonprofit CFO clients", opening: "I was looking at Integrant's nonprofit CFO work, especially the finance and compliance side. I thought this might be relevant for a client with grant reporting on the horizon." },
    "Noble Accounting LLC": { subject: "A simpler grant-report workflow for clients", opening: "Noble's mix of nonprofit accounting, fractional CFO work, and audit readiness made me think of the grant-reporting work that can land on a client's finance team." },
    "Beancount.co": { subject: "Less manual work on client grant reports", opening: "I saw that Beancount supports nonprofit and social-sector teams with accounting and CFO work. I thought you might be interested in a lighter way to help a client assemble a grant report." },
    "Future Focused Solutions": { subject: "For nonprofits you support on grants", opening: "Future Focused Solutions' work across nonprofit accounting, fractional CFO support, and grants is close to the teams we built GrantDeskHQ for." }
  };
  return copy[record.organization] || { subject: "A simpler grant-report workflow for nonprofit clients", opening: `I was looking at ${record.organization}'s nonprofit finance work and thought this might be relevant.` };
}

function providerFirstCampaignStep(lead: Record<string, unknown> | undefined) {
  if (!lead) return "";
  const summary = lead.status_summary && typeof lead.status_summary === "object" ? lead.status_summary as Record<string, unknown> : {};
  const lastStep = summary.lastStep && typeof summary.lastStep === "object" ? summary.lastStep as Record<string, unknown> : {};
  const from = String(lead.last_step_from || lastStep.from || "").toLowerCase();
  const at = String(lead.last_step_timestamp_executed || lastStep.timestamp_executed || "");
  return from === "campaign" && at ? at : "";
}

function lowercaseInitial(value: string) { return value ? `${value.slice(0, 1).toLowerCase()}${value.slice(1)}` : "a relevant current signal."; }

function controlledCampaignPatch(segment: "DIRECT" | "PARTNER", maximum: number, sender: string) {
  const direct = segment === "DIRECT";
  const initialBody = direct
    ? "<div>Hi {{firstName}},</div><div><br /></div><div>{{openingLine}}</div><div><br /></div><div>Preparing a funder report can mean pulling together award terms, accounting data, program updates, and supporting evidence from several places.</div><div><br /></div><div>GrantDeskHQ turns those inputs into a source-linked first draft for human review. People remain responsible for the final review and submission.</div><div><br /></div><div>We're offering introductory Growth pricing to 25 nonprofit customers at $99/month, normally $199/month. Would you be open to trying it with one award for free? https://grantdeskhq.com/assessment</div><div><br /></div><div>Best,</div><div>Eli</div>"
    : "<div>Hi {{firstName}},</div><div><br /></div><div>{{openingLine}}</div><div><br /></div><div>GrantDeskHQ helps nonprofit teams pull the grant agreement, accounting data, program updates, and supporting evidence into a source-linked first draft of a funder report. Their team still reviews and submits it.</div><div><br /></div><div>That can mean less repetitive report-prep work for the nonprofit clients you already support.</div><div><br /></div><div>You can try it with one client award for free here: https://grantdeskhq.com/assessment</div><div><br /></div><div>Best,</div><div>Eli</div>";
  return {
    email_list: [sender], stop_on_reply: true, stop_on_auto_reply: true, disable_bounce_protect: false,
    open_tracking: false, link_tracking: false, daily_limit: maximum, daily_max_leads: maximum,
    // All subjects are provider-ready literals. Never rely on a lead variable
    // to render a mandatory subject line. Instantly owns delivery sequencing;
    // Five calendar days on a business-hour schedule is never shorter than the
    // three-business-day minimum for the first follow-up.
    sequences: [{ steps: [{ type: "email", delay: 0, delay_unit: "days", variants: [{ subject: direct ? "Less time preparing grant reports" : "One client grant report, free", body: initialBody, v_disabled: false }] }, { type: "email", delay: 5, delay_unit: "days", variants: [{ subject: direct ? "A simpler way to prep funder reports" : "A simpler way to prep client grant reports", body: "<div>Hi {{firstName}},</div><div><br /></div><div>Just following up in case this is useful. You can try one real award for free here: https://grantdeskhq.com/assessment</div><div><br /></div><div>Best,</div><div>Eli</div>", v_disabled: true }] }, { type: "email", delay: 7, delay_unit: "days", variants: [{ subject: direct ? "Worth trying on one award?" : "Worth trying with one client award?", body: "<div>Hi {{firstName}},</div><div><br /></div><div>One last note: GrantDeskHQ is designed to reduce the repetitive first-pass work of assembling a grant report. If useful, your first award is free: https://grantdeskhq.com/assessment</div><div><br /></div><div>Best,</div><div>Eli</div>", v_disabled: true }] }] }]
  };
}

function controlledCampaignReady(campaign: Record<string, unknown>, sender: string, allowedStatuses = [0, 1]) {
  const summary = controlledCampaignSafetySummary(campaign);
  const first = summary.firstEmailVariants.find((variant) => !variant.disabled);
  const sequence = Array.isArray(campaign.sequences) ? campaign.sequences[0] : null;
  const steps = sequence && typeof sequence === "object" && Array.isArray((sequence as Record<string, unknown>).steps) ? (sequence as Record<string, unknown>).steps as Array<Record<string, unknown>> : [];
  const emailSteps = steps.filter((step) => step.type === "email");
  const contentValid = emailSteps.length >= 3 && emailSteps.every((step) => Array.isArray(step.variants) && (step.variants as Array<Record<string, unknown>>).some((variant) => String(variant.subject || "").trim() && String(variant.body || "").trim()));
  const firstFollowUpDelay = Number(emailSteps[1]?.delay);
  const followUpsDisabled = emailSteps.slice(1).every((step) => Array.isArray(step.variants) && (step.variants as Array<Record<string, unknown>>).every((variant) => variant.v_disabled === true));
  return allowedStatuses.includes(Number(summary.status)) && campaignUsesOnlySender(campaign, sender) && summary.stopOnReply && summary.stopOnAutoReply && summary.bounceProtectionEnabled && !summary.openTracking && !summary.linkTracking && Number(summary.dailyMaxLeads) === 5 && contentValid && followUpsDisabled && firstFollowUpDelay >= 5 && Boolean(first?.subject.trim() && first.body.includes("https://grantdeskhq.com/assessment") && first.body.toLowerCase().includes("free"));
}

function instantlyOutcomeType(type: string): GtmOutcomeType | null {
  if (type === "EMAIL_SENT") return "EMAIL_SENT";
  if (type === "REPLY_RECEIVED") return "REPLY_RECEIVED";
  if (type === "INTERESTED") return "POSITIVE_REPLY";
  if (type === "NOT_INTERESTED") return "NOT_INTERESTED";
  if (type === "BOUNCE") return "BOUNCE";
  if (type === "UNSUBSCRIBE") return "UNSUBSCRIBE";
  return null;
}

function instantlyStopReason(type: string | null) {
  if (["REPLY_RECEIVED", "INTERESTED", "NOT_INTERESTED", "WRONG_PERSON"].includes(String(type || ""))) return "prior_outreach";
  return null;
}

async function saveInstantlyOutcome(record: import("./instantly.ts").InstantlyIntegrationRecord, type: string, sourceEventId: string) {
  const outcomeType = instantlyOutcomeType(type);
  if (!outcomeType) return false;
  const event: GtmOutcomeEvent = {
    id: `INSTANTLY:${sourceEventId}`,
    source: "INSTANTLY",
    sourceEventId,
    type: outcomeType,
    occurredAt: record.lastProviderUpdatedAt || record.updatedAt || new Date().toISOString(),

    organization: record.organization || null,
    canonicalOrganizationId: record.canonicalOrganizationId || null,
    instantlyLeadId: record.instantlyLeadId || null,
    evidence: { source: "Instantly provider event", reference: sourceEventId, confidence: "KNOWN" }
  };
  return saveGtmOutcomeEvent(event);
}
/** Scheduler inputs may request only automatic evaluation. This is the sole
 * autonomous dispatch controller; every send decision is derived from canonical
 * state and current provider evidence, never from execute/limit payloads. */
async function handleAutomaticInstantlyDispatch(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { mode?: unknown; segment?: unknown };
  const segment = input.segment === "DIRECT" || input.segment === "PARTNER" ? input.segment as DispatchSegment : null;
  if (input.mode !== "auto" || !segment) return json(response, 400, { error: "Dispatch requires mode:auto and a valid segment." });
  await reconcileInstantlyPolling();
  const config = instantlyConfig();
  const campaignId = segment === "DIRECT" ? config.directCampaignId : config.partnerCampaignId;
  const client = config.apiKeyConfigured && config.integrationEnabled ? new InstantlyClient(config) : null;
  const [circuit, model, outreach, records, persistedActivation, accounts] = await Promise.all([readOutboundCircuitBreaker(), readCanonicalGtmModel(), reconcileGtmOutreachLedger(confirmedHumanOutreach), readInstantlyRecords(), readGtmDispatchActivation(segment), client ? client.listAccounts().catch(() => null) : Promise.resolve(null)]);
  const campaign = client && campaignId ? await client.getCampaign(campaignId) : null;
  const [directCampaign, partnerCampaign] = client ? await Promise.all([
    config.directCampaignId === campaignId ? Promise.resolve(campaign) : client.getCampaign(config.directCampaignId),
    config.partnerCampaignId === campaignId ? Promise.resolve(campaign) : client.getCampaign(config.partnerCampaignId)
  ]) : [null, null];
  const providerCapacity = calculateInstantlyProviderCapacity({ accounts, directCampaign, partnerCampaign });
  const campaignSummary = campaign ? controlledCampaignSafetySummary(campaign) : null;
  // Provider lifecycle status is deliberately excluded: a completed campaign
  // can be reactivated without changing its safety configuration. Legacy
  // activation fingerprints included status, so they require a new canary
  // rather than being silently treated as equivalent evidence.
  const fingerprintPayload = campaignSummary ? { ...campaignSummary, status: "CONFIGURATION_ONLY" } : null;
  const fingerprint = fingerprintPayload ? createHash("sha256").update(JSON.stringify(fingerprintPayload)).digest("hex") : "";
  const now = new Date();
  const activation = advanceDispatchActivationFromProvider(persistedActivation, records, now.toISOString());
  if (activation && activation !== persistedActivation) await saveGtmDispatchActivation(activation);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const weekday = clock.find((part) => part.type === "weekday")?.value || "";
  const hour = Number(clock.find((part) => part.type === "hour")?.value || "99");
  const withinWindow = !["Sat", "Sun"].includes(weekday) && hour >= 9 && hour < 17;
  const flagsEnabled = config.outboundEmailEnabled && config.outboundEnabled && config.autoHandoffEnabled && (segment === "DIRECT" ? config.directEnabled : config.partnerEnabled);
  const segmentRecords = records.filter((record) => record.segment === segment && record.instantlyCampaignId === campaignId);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit" }).format(now);
  const dateInDetroit = (value: string) => value && new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit" }).format(new Date(value)) === today;
  const unresolvedSameDayEvidence = (record: import("./instantly.ts").InstantlyIntegrationRecord) => record.instantlySyncStatus === "QUARANTINED" && record.failureReason === "UNVERIFIED_MAILBOX_ORIGIN_SEND_EVIDENCE" && dateInDetroit(record.lastSentAt);
  const segmentUsage = summarizeInstantlyMembershipCapacity({
    records: segmentRecords,
    sentToday: (record) => dateInDetroit(record.firstSentAt),
    outstanding: (record) => ["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus) || unresolvedSameDayEvidence(record)
  });
  const outstanding = segmentUsage.outstanding;
  const sentToday = segmentUsage.confirmedToday.length;
  const knownCanary = dispatchActivationMatchesCampaign(activation, campaignId, fingerprint) ? activation : null;
  const segmentDailyLimit = providerCapacity.segments[segment].safeDailyCapacity;
  const relevantCampaignIds = new Set([config.directCampaignId, config.partnerCampaignId, config.legacyDirectCampaignId, config.legacyPartnerCampaignId].filter(Boolean));
  const relevantRecords = records.filter((record) => relevantCampaignIds.has(record.instantlyCampaignId));
  const globalUsage = summarizeInstantlyMembershipCapacity({
    records: relevantRecords,
    sentToday: (record) => dateInDetroit(record.firstSentAt),
    outstanding: (record) => ["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus) || unresolvedSameDayEvidence(record)
  });
  const globalSentToday = globalUsage.confirmedToday.length;
  const globalOutstanding = globalUsage.outstanding.length;
  const globalRemaining = Math.max(0, providerCapacity.providerDailyCapacity - globalSentToday - globalOutstanding);
  const campaignMappedToLegacy = [config.legacyDirectCampaignId, config.legacyPartnerCampaignId].filter(Boolean).includes(campaignId);
  const canary = knownCanary || null;
  const canaryState = canary?.outcome === "SENT" ? "SENT" : canary?.outcome === "ACCEPTED" ? "ACCEPTED" : canary?.outcome === "FAILED" ? "FAILED" : "NONE";
  const localEligible = model.records.filter((record) => record.segment === segment && record.state === "READY_TO_SEND" && Boolean(record.email && record.contact) && !record.priorContact && record.suppressionStatus === "CLEAR" && stagingEligibility(record, outreach, config).eligible);
  const suppression = await Promise.all(localEligible.map(async (record) => [record.id, await readGtmContactSuppression(record.email || "", record.organizationDomain)] as const));
  const eligible = localEligible.filter((record) => new Map(suppression).get(record.id)?.status === "CLEAR" && !segmentRecords.some((existing) => existing.email.toLowerCase() === String(record.email).toLowerCase()));
  const expectedSender = campaign ? campaignSenderAddresses(campaign)[0] || "" : "";
  const campaignStatus = Number(campaignSummary?.status);
  const campaignReadyForEvaluation = Boolean(campaign && !campaignMappedToLegacy && providerCapacity.segments[segment].senderReady && expectedSender && cleanCampaignStatusAllowsAutomaticDispatch(campaignStatus) && cleanInitialOnlyCampaignReady(campaign, expectedSender, segmentDailyLimit, [1, 3]));
  const campaignNeedsActivation = campaignStatus === 3 && campaignReadyForEvaluation;
  // Historic terminal outcomes stay as recipient-level suppression or
  // quarantine facts. Only a failure for the matching canary configuration
  // can stop unrelated, otherwise eligible contacts from normal dispatch.
  const criticalFailure = dispatchActivationHasCriticalFailure(activation, campaignId, fingerprint);
  const decision = decideControlledDispatch({ breakerClosed: Boolean(circuit && !circuit.tripped), flagsEnabled, campaignActive: campaignReadyForEvaluation, withinWindow, pendingProviderActivity: outstanding.length > 0, canaryState, fingerprintMatches: !activation || Boolean(knownCanary), criticalFailure, dailyLimit: segmentDailyLimit, confirmedToday: sentToday, outstanding: outstanding.length, eligible: eligible.length, globalRemaining });
  const base = { mode: "AUTO", segment, decision, campaign: campaignSummary, capacity: providerCapacity, eligible: eligible.length, outstanding: outstanding.length, sentToday, globalSentToday, globalOutstanding, globalRemaining, segmentDailyLimit, membershipEvidenceDuplicatesIgnored: { segment: segmentUsage.duplicatesIgnored, global: globalUsage.duplicatesIgnored } };
  // Durable Cloud Run audit telemetry for scheduled decisions. It intentionally
  // excludes recipient identifiers, copy, and provider credentials while making
  // every fail-closed no-op independently diagnosable.
  console.info(JSON.stringify({
    event: "GTM_AUTOMATIC_DISPATCH_DECISION",
    segment,
    action: decision.action,
    reason: decision.reason,
    count: decision.count,
    campaignStatus,
    campaignNeedsActivation,
    predicates: {
      breakerClosed: Boolean(circuit && !circuit.tripped),
      flagsEnabled,
      campaignReadyForEvaluation,
      withinWindow,
      pendingProviderActivity: outstanding.length > 0,
      canaryState,
      fingerprintMatches: !activation || Boolean(knownCanary),
      criticalFailure
    },
    eligible: eligible.length,
    outstanding: outstanding.length,
    confirmedToday: sentToday,
    globalRemaining,
    timestamp: now.toISOString()
  }));
  if (!client || !campaign || decision.action === "NOOP" || decision.action === "RECONCILE") return json(response, 200, base);
  if (campaignNeedsActivation) {
    await client.activateControlledCampaign(campaignId, config.controlledBatchId);
    const activated = await client.getCampaign(campaignId);
    if (Number(activated.status) !== 1 || !cleanInitialOnlyCampaignReady(activated, expectedSender, segmentDailyLimit, [1])) throw new HttpError(409, "Completed Clean campaign could not be safely reactivated.");
  }
  const selected = eligible.slice(0, decision.count);
  const created: import("./instantly.ts").InstantlyIntegrationRecord[] = [];
  const handoffs: Array<{ canonicalRecordId: string; state: string; created: boolean }> = [];
  for (const record of selected) {
    const [firstName, ...rest] = String(record.contact || "").split(/\s+/);
    const handoff = await executeFinalInstantlyHandoff({ email: record.email || "", campaignId, subject: controlledSubject(record), body: controlledEmail(record), sequenceId: "initial-v1", source: record.sourceUrl }, {
      reserve: async (value) => { const check = await readGtmContactSuppression(value.normalizedEmail); if (check.status !== "CLEAR") throw new Error("Suppression changed before handoff."); return reserveInstantlyHandoff(value); }, complete: completeInstantlyHandoff, fail: failInstantlyHandoff, assertCircuitClosed: assertOutboundCircuitClosed, tripCircuitBreaker: tripOutboundCircuitBreaker,
      quarantineDuplicateProviderEnrollment: async (email) => { await recordGtmContactSuppression(email, ["duplicate_contact"], "provider_duplicate_preflight"); },
      findExistingLead: async (email, providerCampaignId) => { const lead = await client.findLeadByEmail(email, providerCampaignId); return lead ? { id: String(lead.id || ""), campaignId: instantlyLeadCampaignId(lead) } : null; },
      createLead: () => client.createLeadInControlledCampaign({ email: record.email || "", firstName, lastName: rest.join(" "), companyName: record.organization, jobTitle: record.title || "", campaignId, personalization: controlledEmail(record), subject: controlledSubject(record), sequenceId: "initial-v1", segment, customVariables: { batch_id: config.controlledBatchId, canonical_organization_id: record.organizationId, canonical_contact_id: `${record.organizationId}:${record.email}`, segment, source: record.sourceUrl, why_now_or_fit: record.whyNow, openingLine: controlledOpening(record), message_version: "auto-dispatch-v1" } }, config.controlledBatchId)
    });
    const duplicateQuarantined = handoff.reason === "DUPLICATE_PROVIDER_ENROLLMENT_QUARANTINED";
    const persisted = { ...instantlyPreviewRecord(record), instantlyCampaignId: campaignId, instantlyLeadId: handoff.externalLeadId, instantlySyncStatus: duplicateQuarantined ? "QUARANTINED" as const : "IN_CAMPAIGN" as const, messageVersion: "auto-dispatch-v1", controlledBatchId: config.controlledBatchId, failureReason: duplicateQuarantined ? handoff.reason : "", updatedAt: now.toISOString() };
    await saveInstantlyRecord(persisted); created.push(persisted);
    handoffs.push({ canonicalRecordId: record.id, state: persisted.instantlySyncStatus, created: handoff.created });
  }
  const canaryRecord = canary || created[0];
  const nextActivation = canaryRecord ? { segment, campaignId, configurationFingerprint: fingerprint, canaryRecordId: canary ? canary.canaryRecordId : canaryRecord.id, providerLeadId: canary ? canary.providerLeadId : canaryRecord.instantlyLeadId, acceptedAt: canary ? canary.acceptedAt : now.toISOString(), providerSentAt: canary ? canary.providerSentAt : "", outcome: canary ? canary.outcome : "ACCEPTED" as const, dailyCapacity: segmentDailyLimit, lastSuccessfulDispatchAt: now.toISOString(), failureReason: "", stateVersion: (activation?.stateVersion || 0) + 1, updatedAt: now.toISOString() } : null;
  if (nextActivation) await saveGtmDispatchActivation(nextActivation);
  return json(response, 200, { ...base, handoffs, activation: nextActivation ? { outcome: nextActivation.outcome, stateVersion: nextActivation.stateVersion } : null });
}

/** Scheduler-authenticated, provider-backed campaign capacity alignment. It
 * accepts no caller-supplied capacity, never changes copy/schedules/senders,
 * and leaves campaigns paused. Activation remains the dispatch controller's
 * separately gated responsibility. */
async function handleInstantlyCapacityConfigure(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { mode?: unknown };
  if (input.mode !== "preflight" && input.mode !== "apply") return json(response, 400, { error: "Capacity configuration requires mode:preflight or mode:apply." });
  const config = instantlyConfig();
  const ids = configuredCleanCampaignIds(config);
  const circuit = await readOutboundCircuitBreaker();
  const earlyPrerequisites = {
    circuitRecordPresent: Boolean(circuit),
    circuitClosed: Boolean(circuit && !circuit.tripped),
    integrationEnabled: config.integrationEnabled,
    apiKeyConfigured: config.apiKeyConfigured,
    outboundEmailEnabled: config.outboundEmailEnabled,
    outboundEnabled: config.outboundEnabled,
    autoHandoffEnabled: config.autoHandoffEnabled,
    directEnabled: config.directEnabled,
    partnerEnabled: config.partnerEnabled,
    directMappingPresent: Boolean(ids.DIRECT),
    partnerMappingPresent: Boolean(ids.PARTNER),
    mappingsDistinct: Boolean(ids.DIRECT && ids.PARTNER && ids.DIRECT !== ids.PARTNER),
    cleanMappingsNotLegacy: ![config.legacyDirectCampaignId, config.legacyPartnerCampaignId].includes(ids.DIRECT) && ![config.legacyDirectCampaignId, config.legacyPartnerCampaignId].includes(ids.PARTNER)
  };
  if (!earlyPrerequisites.circuitClosed || !earlyPrerequisites.integrationEnabled || !earlyPrerequisites.apiKeyConfigured || !earlyPrerequisites.outboundEmailEnabled || !earlyPrerequisites.outboundEnabled || !earlyPrerequisites.autoHandoffEnabled || !earlyPrerequisites.directEnabled || !earlyPrerequisites.partnerEnabled || !earlyPrerequisites.directMappingPresent || !earlyPrerequisites.partnerMappingPresent || !earlyPrerequisites.mappingsDistinct || !earlyPrerequisites.cleanMappingsNotLegacy) {
    // Scheduler callers need a safe way to correlate a fail-closed circuit
    // with its audited incident.  Keep this deliberately metadata-only: the
    // human-readable detail may contain provider response text and must never
    // be emitted from a production scheduler route.
    const circuitIncident = circuit ? {
      tripped: circuit.tripped,
      incidentId: circuit.incidentId,
      version: circuit.version,
      generation: circuit.generation,
      reasonCode: circuit.reason,
      trippedAt: circuit.trippedAt,
      resolvedIncidentId: circuit.resolvedIncidentId || "",
      resolutionAuditPresent: Boolean(circuit.resolutionAuditId)
    } : { present: false };
    console.info(JSON.stringify({ event: "GTM_INSTANTLY_CAPACITY_PREFLIGHT", outcome: "BLOCKED_EARLY", earlyPrerequisites, circuitIncident, timestamp: new Date().toISOString() }));
    return json(response, 409, { error: "Outbound configuration prerequisites are not all satisfied.", earlyPrerequisites });
  }
  const client = new InstantlyClient(config);
  const [accounts, directCampaign, partnerCampaign] = await Promise.all([client.listAccounts(), client.getCampaign(ids.DIRECT), client.getCampaign(ids.PARTNER)]);
  const capacity = calculateInstantlyProviderCapacity({ accounts, directCampaign, partnerCampaign });
  const limit = providerBackedCampaignLimit(capacity);
  const directSummary = controlledCampaignSafetySummary(directCampaign);
  const partnerSummary = controlledCampaignSafetySummary(partnerCampaign);
  const campaignChecks = ([directCampaign, partnerCampaign] as Record<string, unknown>[]).map((campaign) => {
    const summary = controlledCampaignSafetySummary(campaign);
    const sender = campaignSenderAddresses(campaign)[0] || "";
    return { status: Number(summary.status), senderConfigured: Boolean(sender), checks: cleanInitialOnlyCampaignChecks(campaign, sender, Number(summary.dailyMaxLeads), [2, 3]) };
  });
  const pausedAndSafe = campaignChecks.every((entry) => cleanCampaignStatusAllowsCapacityAlignment(entry.status) && entry.senderConfigured && Object.values(entry.checks).every(Boolean));
  const prerequisites = { circuitClosed: Boolean(circuit && !circuit.tripped), requiredFlags: true, validMapping: true, providerCapacityAvailable: Boolean(limit), directSenderReady: capacity.segments.DIRECT.senderReady, partnerSenderReady: capacity.segments.PARTNER.senderReady, pausedAndSafe };
  if (!limit || !pausedAndSafe || !capacity.segments.DIRECT.senderReady || !capacity.segments.PARTNER.senderReady) {
    console.info(JSON.stringify({ event: "GTM_INSTANTLY_CAPACITY_PREFLIGHT", outcome: "BLOCKED", prerequisites, campaignChecks, providerDailyCapacity: capacity.providerDailyCapacity, timestamp: new Date().toISOString() }));
    return json(response, 409, { error: "Paused Clean campaigns and a healthy configured sender are required before capacity configuration.", prerequisites, campaignChecks, providerDailyCapacity: capacity.providerDailyCapacity });
  }
  const preflight = { mode: "PREFLIGHT", providerDailyCapacity: capacity.providerDailyCapacity, requestedCampaignLimit: limit, sharedMailboxCount: capacity.sharedMailboxCount, readyMailboxCount: capacity.readyMailboxCount, campaignIds: ids, currentLimits: { direct: directSummary.dailyMaxLeads, partner: partnerSummary.dailyMaxLeads }, campaignsPaused: true };
  console.info(JSON.stringify({ event: "GTM_INSTANTLY_CAPACITY_PREFLIGHT", outcome: "PASS", prerequisites, campaignChecks, providerDailyCapacity: capacity.providerDailyCapacity, requestedCampaignLimit: limit, timestamp: new Date().toISOString() }));
  if (input.mode === "preflight") return json(response, 200, preflight);
  if (!config.controlledBatchEnabled || !config.controlledBatchId) return json(response, 409, { error: "The existing guarded provider-write authorization is not enabled." });
  await Promise.all([
    client.configureControlledCampaign(ids.DIRECT, { daily_limit: limit, daily_max_leads: limit }, config.controlledBatchId),
    client.configureControlledCampaign(ids.PARTNER, { daily_limit: limit, daily_max_leads: limit }, config.controlledBatchId)
  ]);
  const [configuredDirect, configuredPartner] = await Promise.all([client.getCampaign(ids.DIRECT), client.getCampaign(ids.PARTNER)]);
  const readBack = { direct: controlledCampaignSafetySummary(configuredDirect), partner: controlledCampaignSafetySummary(configuredPartner) };
  if (!cleanCampaignStatusAllowsCapacityAlignment(Number(readBack.direct.status)) || !cleanCampaignStatusAllowsCapacityAlignment(Number(readBack.partner.status)) || Number(readBack.direct.dailyMaxLeads) !== limit || Number(readBack.partner.dailyMaxLeads) !== limit) throw new HttpError(409, "Instantly campaign capacity read-back did not match the provider-backed limit.");
  console.info(JSON.stringify({ event: "GTM_INSTANTLY_CAPACITY_CONFIGURED", providerDailyCapacity: capacity.providerDailyCapacity, requestedCampaignLimit: limit, sharedMailboxCount: capacity.sharedMailboxCount, campaignIds: ids, timestamp: new Date().toISOString() }));
  return json(response, 200, { ...preflight, mode: "APPLIED", configuredLimits: { direct: readBack.direct.dailyMaxLeads, partner: readBack.partner.dailyMaxLeads } });
}

/** Scheduler-protected reconciliation uses read-only API polling. Webhooks are
 * optional plan-dependent acceleration, not a correctness dependency. */
async function reconcileInstantlyPolling() {
  const config = instantlyConfig();
  const health = instantlyHealth(config);
  const cleanCampaignIds = configuredCleanCampaignIds(config);
  if (!health.apiKeyConfigured || !health.integrationEnabled) {
    await saveInstantlyStatus({ ...health, checkedAt: new Date().toISOString(), reconciliation: "API_KEY_NOT_CONFIGURED" });
    return { mode: "PREVIEW_ONLY", health };
  }
  const client = new InstantlyClient(config);
  const [records, priorStatus] = await Promise.all([readInstantlyRecords(), readInstantlyStatus()]);
  const results = await Promise.allSettled([client.listLeadLists(), client.listCampaigns(), client.listAccounts(), client.listRecentLeads(200), client.listCampaignAnalytics(), client.listRecentEmailEvidence(100)]);
  const [lists, campaigns, accounts, leads, campaignAnalytics, recentEmails] = results.map((result) => result.status === "fulfilled" ? result.value : null);
  const campaignItems = instantlyItems(campaigns).filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object");
  // Workspace campaign listings can be paginated or filtered by provider
  // permissions. Capacity must use the two configured Clean campaigns rather
  // than inferring that an omitted list item has no sender or daily limit.
  const explicitCleanCampaigns = await Promise.allSettled([
    cleanCampaignIds.DIRECT ? client.getCampaign(cleanCampaignIds.DIRECT) : Promise.resolve(null),
    cleanCampaignIds.PARTNER ? client.getCampaign(cleanCampaignIds.PARTNER) : Promise.resolve(null)
  ]);
  const mappedCampaign = (index: number, campaignId: string) => {
    const resolved = explicitCleanCampaigns[index];
    return resolveMappedCampaign(resolved?.status === "fulfilled" ? resolved.value : null, campaignItems, campaignId);
  };
  const safeCampaignReadError = (reason: unknown) => {
    const message = reason instanceof Error ? reason.message : "provider_read_failed";
    const status = message.match(/\((\d{3})\)/)?.[1];
    if (status) return `HTTP_${status}`;
    if (/timed out|timeout/i.test(message)) return "TIMEOUT";
    return "PROVIDER_READ_FAILED";
  };
  const capacityCampaignReads = explicitCleanCampaigns.map((result, index) => {
    const segment = index === 0 ? "DIRECT" : "PARTNER";
    if (result.status === "rejected") return { segment, outcome: "ERROR" as const, error: safeCampaignReadError(result.reason) };
    const expectedCampaignId = index === 0 ? cleanCampaignIds.DIRECT : cleanCampaignIds.PARTNER;
    return { segment, outcome: "READ" as const, ...describeCampaignResponse(result.value, expectedCampaignId) };
  });
  const providerCapacity = calculateInstantlyProviderCapacity({
    accounts,
    directCampaign: mappedCampaign(0, cleanCampaignIds.DIRECT),
    partnerCampaign: mappedCampaign(1, cleanCampaignIds.PARTNER)
  });
  const model = await readCanonicalGtmModel();
  const cleanMemberships = await Promise.allSettled([cleanCampaignIds.DIRECT ? client.listLeadsInCampaign(cleanCampaignIds.DIRECT) : Promise.resolve({ items: [] }), cleanCampaignIds.PARTNER ? client.listLeadsInCampaign(cleanCampaignIds.PARTNER) : Promise.resolve({ items: [] })]);
  const cleanProviderLeads = cleanMemberships.flatMap((result, index) => result.status === "fulfilled"
    ? instantlyItems(result.value).map((lead) => withInstantlyCampaignMembership(lead, index === 0 ? cleanCampaignIds.DIRECT : cleanCampaignIds.PARTNER))
    : []);
  const leadItems = [...new Map([...instantlyItems(leads), ...cleanProviderLeads].map((lead) => [String(lead.id || ""), lead])).values()].filter((lead) => Boolean(String(lead.id || "")));
  // Only a complete provider lead read may invalidate a persisted pre-send
  // membership. This repairs interrupted/stale handoffs without ever clearing
  // actual SENT, bounced, or unsubscribed history.
  let stalePreSendRecords = 0;
  if (leads && !(leads as { truncated?: boolean }).truncated) {
    const providerLeadIds = new Set(leadItems.map((lead) => String(lead.id || "")).filter(Boolean));
    for (const record of records) {
      if (!record.instantlyLeadId || providerLeadIds.has(record.instantlyLeadId) || !["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus)) continue;
      await saveInstantlyRecord({ ...record, instantlySyncStatus: "ERROR", failureReason: "PROVIDER_LEAD_ABSENT_AFTER_COMPLETE_POLL", updatedAt: new Date().toISOString() });
      stalePreSendRecords++;
    }
  }
  const canonicalByEmail = new Map(model.records.flatMap((record) => record.email ? [[record.email.toLowerCase(), record] as const] : []));
  const matched = leadItems.flatMap((lead) => canonicalByEmail.has(String(lead.email || "").toLowerCase()) ? [canonicalByEmail.get(String(lead.email || "").toLowerCase())!] : []);
  const priorContactExcluded = matched.filter((record) => record.priorContact).length;
  const duplicateEmails = leadItems.length - new Set(leadItems.map((lead) => String(lead.email || "").toLowerCase()).filter(Boolean)).size;
  const preferredInstantlyRecord = (current: typeof records[number] | undefined, candidate: typeof records[number]) => {
    if (!current || isCleanMembershipEvidenceRecord(candidate) && !isCleanMembershipEvidenceRecord(current)) return candidate;
    return current;
  };
  const recordsByLead = new Map(records.filter((record) => record.instantlyLeadId).map((record) => [record.instantlyLeadId, record]));
  const recordsByEmail = new Map<string, typeof records[number]>();
  for (const record of records) {
    if (!record.email) continue;
    const email = record.email.toLowerCase();
    recordsByEmail.set(email, preferredInstantlyRecord(recordsByEmail.get(email), record));
  }
  const transitions: Record<string, number> = {};
  let outcomeRecorded = false;
  const cleanMembershipRebindReasons: Record<string, number> = {};
  const cleanCampaignSegments = new Map<string, DispatchSegment>();
  if (cleanCampaignIds.DIRECT) cleanCampaignSegments.set(cleanCampaignIds.DIRECT, "DIRECT");
  if (cleanCampaignIds.PARTNER) cleanCampaignSegments.set(cleanCampaignIds.PARTNER, "PARTNER");
  let adoptedCleanMemberships = 0;
  for (const lead of leadItems) {
    const providerLeadId = String(lead.id || "");
    const providerEmail = String(lead.email || "").trim().toLowerCase();
    const campaignId = instantlyLeadCampaignId(lead);
    const segment = cleanCampaignSegments.get(campaignId);
    if (!segment || !providerLeadId || !providerEmail) continue;
    const canonical = canonicalByEmail.get(providerEmail);
    if (!canonical || canonical.segment !== segment) continue;
    const existing = recordsByEmail.get(providerEmail);
    const adoption = adoptMappedInstantlyLead({ canonical, lead, config });
    if (!adoption) continue;
    const evidenceId = cleanMembershipEvidenceId({ canonical, lead, config });
    if (!evidenceId) continue;
    const existingEvidence = records.find((record) => record.id === evidenceId);
    // A non-preview record can be immutable historical evidence. Preserve it
    // and persist provider-scoped Clean evidence separately instead of letting
    // stale history make a confirmed membership invisible.
    const adopted = existingEvidence
      ? { ...adoption.record, id: existingEvidence.id, createdAt: existingEvidence.createdAt || adoption.record.createdAt }
      : canReplaceInstantlyPreview(existing)
        ? { ...adoption.record, id: existing?.id || adoption.record.id, createdAt: existing?.createdAt || adoption.record.createdAt }
        : { ...adoption.record, id: evidenceId };
    await saveInstantlyRecord(adopted);
    if (existingEvidence) records.splice(records.indexOf(existingEvidence), 1, adopted);
    else if (canReplaceInstantlyPreview(existing) && existing) records.splice(records.indexOf(existing), 1, adopted);
    else records.push(adopted);
    recordsByLead.set(adopted.instantlyLeadId, adopted);
    adoptedCleanMemberships++;
    if (adoption.event) {
      transitions[adoption.event] = (transitions[adoption.event] || 0) + 1;
      outcomeRecorded = await saveInstantlyOutcome(adopted, adoption.event, `poll:${adopted.instantlyLeadId}:${adoption.event}:${adopted.lastProviderUpdatedAt || adopted.updatedAt}`) || outcomeRecorded;
    }
    const suppressionReason = adoption.suppressEmail || instantlyStopReason(adoption.event);
    if (suppressionReason && adopted.email) await recordGtmContactSuppression(adopted.email, [suppressionReason], "instantly_clean_membership_adoption");
  }
  let polledRecords = 0;
  for (const lead of leadItems) {
    const record = recordsByLead.get(String(lead.id || "")) || recordsByEmail.get(String(lead.email || "").toLowerCase());
    if (!record) continue;
    polledRecords++;
    const transition = reconcileInstantlyLead(record, lead);
    const canonical = canonicalByEmail.get(String(lead.email || "").toLowerCase());
    const reconciledRecord = canonical ? rebindMappedInstantlyRecord({ record: transition.record, canonical, lead, config }) || transition.record : transition.record;
    const rebindReason = canonical ? cleanMembershipRebindReason({ record: transition.record, canonical, lead, config }) : null;
    if (rebindReason) cleanMembershipRebindReasons[rebindReason] = (cleanMembershipRebindReasons[rebindReason] || 0) + 1;
    const providerChanged = instantlyReconciliationRecordChanged(record, reconciledRecord);
    if (transition.event || providerChanged) {
      await saveInstantlyRecord(reconciledRecord);
      const recordIndex = records.indexOf(record);
      if (recordIndex >= 0) records[recordIndex] = reconciledRecord;
      recordsByLead.set(reconciledRecord.instantlyLeadId, reconciledRecord);
      recordsByEmail.set(reconciledRecord.email.toLowerCase(), reconciledRecord);
    }
    if (transition.event) {
      transitions[transition.event] = (transitions[transition.event] || 0) + 1;
      outcomeRecorded = await saveInstantlyOutcome(reconciledRecord, transition.event, `poll:${reconciledRecord.instantlyLeadId || reconciledRecord.email}:${transition.event}:${reconciledRecord.lastProviderUpdatedAt || reconciledRecord.updatedAt}`) || outcomeRecorded;
    }
    const suppressionReason = transition.suppressEmail || instantlyStopReason(transition.event);
    if (suppressionReason && reconciledRecord.email) await recordGtmContactSuppression(reconciledRecord.email, [suppressionReason], "instantly_polling");
  }
  // Repair a prior missed canonical outcome only from persisted provider evidence.
  for (const record of records) {
    const canonical = canonicalByEmail.get(record.email.toLowerCase());
    if (!needsCanonicalInitialSendRecovery(record, canonical, config)) continue;
    const recovered = await saveInstantlyOutcome(record, "EMAIL_SENT", `recovery:${record.instantlyLeadId}:${record.firstSentAt}`);
    outcomeRecorded = recovered || outcomeRecorded;
  }
  // when an event exactly matches a durable handoff record; enrollment alone
  // The /emails feed is provider-confirmed delivery evidence. It is used only
  // is never treated as a send.
  for (const record of records) {
    const evidence = instantlyItems(recentEmails).find((item) => String(item.lead_id || "") === record.instantlyLeadId && String(item.campaign_id || "") === record.instantlyCampaignId);
    const transition = evidence ? reconcileInstantlyEmailEvidence(record, evidence) : null;
    if (!transition) continue;
    await saveInstantlyRecord(transition.record);
    transitions[transition.event] = (transitions[transition.event] || 0) + 1;
    outcomeRecorded = await saveInstantlyOutcome(transition.record, transition.event, transition.sourceEventId) || outcomeRecorded;
  }
  const mappedCampaignIds = new Set([cleanCampaignIds.DIRECT, cleanCampaignIds.PARTNER, config.legacyDirectCampaignId, config.legacyPartnerCampaignId].filter(Boolean));
  const analyticsItems = Array.isArray(campaignAnalytics) ? campaignAnalytics.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object") : instantlyItems(campaignAnalytics);
  const mappedAnalytics = analyticsItems.filter((item) => mappedCampaignIds.has(String(item.campaign_id || item.id || "")));
  const requiredErrors = results.slice(0, 5).flatMap((result, index) => result.status === "rejected" ? [`${["lead_lists", "campaigns", "accounts", "leads", "campaign_analytics"][index]}: ${result.reason instanceof Error ? result.reason.message : "request failed"}`] : []);
  const emailReadError = results[5]?.status === "rejected" ? (results[5].reason instanceof Error ? results[5].reason.message : "request failed") : "";
  const lifecycle = instantlyLifecycleSummary(records, cleanCampaignIds);
  const canonicalFunnel = canonicalFunnelSummary(model);
  const snapshot = {
    ...health,
    checkedAt: new Date().toISOString(),
    lastSuccessfulSync: requiredErrors.length ? String(priorStatus?.lastSuccessfulSync || "") : new Date().toISOString(),
    reconciliation: requiredErrors.length ? "PARTIAL" : "PASS",
    eventSync: "POLLING",
    pollingCadence: process.env.INSTANTLY_POLLING_SCHEDULE || "0 * * * *",
    webhookRequirement: "OPTIONAL",
    lists: instantSafeSummary(lists, ["id", "name", "timestamp_created"]),
    campaigns: instantSafeSummary(campaigns, ["id", "name", "status", "daily_limit", "daily_max_leads", "stop_on_reply", "stop_on_auto_reply", "timestamp_created"]),
    accounts: instantSafeSummary(accounts, ["email", "status", "warmup_status", "warmup_limit", "daily_limit", "setup_pending", "timestamp_created"]),
    providerCapacity,
    providerLeadTelemetry: instantlyLeadTelemetry(leadItems),
    leadCount: leadItems.length,
    leadReadTruncated: Boolean(leads && typeof leads === "object" && (leads as { truncated?: boolean }).truncated),
    matchedCanonicalContacts: matched.length,
    previouslyContactedExcluded: priorContactExcluded,
    duplicatesPrevented: duplicateEmails,
    adoptedCleanMemberships,
    cleanMembershipRebindReasons,
    lifecycle,
    canonicalFunnel,
    campaignAnalytics: mappedAnalytics.map((item) => Object.fromEntries(["campaign_id", "campaign_name", "campaign_status", "leads_count", "contacted_count", "emails_sent_count", "reply_count", "reply_count_unique", "reply_count_automatic", "bounced_count", "unsubscribed_count", "completed_count", "total_opportunities"].flatMap((field) => typeof item[field] === "string" || typeof item[field] === "number" || typeof item[field] === "boolean" ? [[field, item[field]]] : []))),
    polledRecords,
    stalePreSendRecords,
    transitions,
    replyContent: recentEmails ? "AVAILABLE" : "OPTIONAL_EMAILS_READ_REQUIRED",
    replyContentError: emailReadError || undefined,
    capacityCampaignLookupErrors: explicitCleanCampaigns.flatMap((result, index) => result.status === "rejected" ? [index === 0 ? "direct" : "partner"] : []),
    errors: requiredErrors
  };
  await saveInstantlyStatus(snapshot);
  console.info(JSON.stringify({ event: "GTM_INSTANTLY_CAPACITY", checkedAt: snapshot.checkedAt, reconciliation: snapshot.reconciliation, providerCapacity, capacityCampaignReads }));
  // Scheduler-safe aggregate outcome evidence. This deliberately contains no
  // recipient, organization, email, copy, or provider credential data. It
  // makes the distinction between a provider-confirmed campaign initial send
  // and an accepted, unresolved, or quarantined membership observable without
  // trusting enrolment acknowledgements as delivery evidence.
  console.info(JSON.stringify({ event: "GTM_INSTANTLY_RECONCILIATION", checkedAt: snapshot.checkedAt, reconciliation: snapshot.reconciliation, lifecycle, canonicalFunnel, transitions, emailEvidence: recentEmails ? "AVAILABLE" : "UNAVAILABLE", emailEvidenceError: emailReadError || undefined, errors: requiredErrors }));
  if (outcomeRecorded) await reconcileGtmOpportunityEngineSafely("instantly_polling");
  return { mode: "READ_ONLY", status: snapshot };
}

function instantlyLifecycleSummary(records: readonly InstantlyIntegrationRecord[], campaigns: { DIRECT: string; PARTNER: string }) {
  const bySegment = Object.fromEntries((["DIRECT", "PARTNER"] as const).map((segment) => [segment, {
    memberships: 0,
    providerConfirmedInitialSends: 0,
    providerConfirmedByDetroitDate: {} as Record<string, number>,
    acceptedOrScheduled: 0,
    unresolved: 0,
    bounced: 0,
    replied: 0,
    positiveReplies: 0,
    unsubscribed: 0,
    terminalProviderErrors: 0,
    quarantinedWeakEvidence: 0
  }])) as Record<DispatchSegment, {
    memberships: number;
    providerConfirmedInitialSends: number;
    providerConfirmedByDetroitDate: Record<string, number>;
    acceptedOrScheduled: number;
    unresolved: number;
    bounced: number;
    replied: number;
    positiveReplies: number;
    unsubscribed: number;
    terminalProviderErrors: number;
    quarantinedWeakEvidence: number;
  }>;
  const campaignSegment = new Map([[campaigns.DIRECT, "DIRECT" as const], [campaigns.PARTNER, "PARTNER" as const]]);
  const detroitDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit" });
  for (const record of uniqueInstantlyMembershipRecords(records)) {
    const segment = campaignSegment.get(record.instantlyCampaignId);
    if (!segment) continue;
    const summary = bySegment[segment];
    summary.memberships++;
    if (hasProviderConfirmedInitialSendEvidence(record)) {
      summary.providerConfirmedInitialSends++;
      const date = detroitDate.format(new Date(record.firstSentAt));
      summary.providerConfirmedByDetroitDate[date] = (summary.providerConfirmedByDetroitDate[date] || 0) + 1;
    }
    if (["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus)) summary.acceptedOrScheduled++;
    if (["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(record.instantlySyncStatus) || (record.instantlySyncStatus === "QUARANTINED" && record.failureReason === "UNVERIFIED_MAILBOX_ORIGIN_SEND_EVIDENCE")) summary.unresolved++;
    if (record.instantlySyncStatus === "BOUNCED") summary.bounced++;
    if (record.instantlySyncStatus === "REPLIED") summary.replied++;
    if (record.instantlySyncStatus === "POSITIVE") summary.positiveReplies++;
    if (record.instantlySyncStatus === "UNSUBSCRIBED") summary.unsubscribed++;
    if (record.instantlySyncStatus === "ERROR") summary.terminalProviderErrors++;
    if (record.instantlySyncStatus === "QUARANTINED" && record.failureReason === "UNVERIFIED_MAILBOX_ORIGIN_SEND_EVIDENCE") summary.quarantinedWeakEvidence++;
  }
  return bySegment;
}

/** Production-safe funnel accounting derived from the canonical model. It is
 * intentionally aggregate-only, so diagnostics expose transition losses and
 * blocker classes without logging prospect identities or contact data. */
function canonicalFunnelSummary(model: CanonicalGtmModel) {
  return Object.fromEntries((["DIRECT", "PARTNER"] as const).map((segment) => {
    const records = model.records.filter((record) => record.segment === segment);
    const states: Record<string, number> = {};
    const blockers: Record<string, number> = {};
    for (const record of records) {
      states[record.state] = (states[record.state] || 0) + 1;
      for (const blocker of record.blockers || []) blockers[blocker] = (blockers[blocker] || 0) + 1;
    }
    const contactFound = records.filter((record) => Boolean(record.contact && record.title)).length;
    const verified = records.filter((record) => String(record.verificationStatus || "").toUpperCase() === "VERIFIED").length;
    const enrolled = records.filter((record) => ["STAGED", "APPROVED_FOR_CAMPAIGN", "IN_CAMPAIGN"].includes(String(record.instantlyStatus || ""))).length;
    return [segment, {
      discovered: records.length,
      qualified: records.filter((record) => record.qualified).length,
      contactFound,
      verified,
      ready: records.filter((record) => record.state === "READY_TO_SEND").length,
      enrolled,
      states,
      blockerCounts: Object.fromEntries(Object.entries(blockers).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, 20))
    }];
  }));
}

async function handleInstantlyReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  return json(response, 200, await reconcileInstantlyPolling());
}

/** Creates only named storage lists—never a campaign, lead, or email. */
async function handleInstantlyEnsureLists(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const config = instantlyConfig();
  if (!config.integrationEnabled || !config.apiKeyConfigured) return json(response, 409, { error: "Instantly API is not configured." });
  const client = new InstantlyClient();
  const existing = instantlyItems(await client.listLeadLists());
  const required = ["DIRECT — QUALIFIED", "PARTNERS — QUALIFIED"];
  const mappings: Record<string, string> = {};
  for (const name of required) {
    const match = existing.find((item) => item.name === name);
    const created = match || await client.createLeadList(name);
    const id = String(created.id || "");
    if (!id) throw new Error(`Instantly did not return an id for ${name}.`);
    mappings[name] = id;
  }
  await saveInstantlyStatus({ ...(await readInstantlyStatus() || {}), listMappings: mappings, listProvisionedAt: new Date().toISOString(), listProvisioning: "SAFE_STORAGE_ONLY" });
  return json(response, 200, { mode: "SAFE_STORAGE_ONLY", mappings });
}

/** Public only after cryptographic verification; replayed event ids are ignored. */
async function handleInstantlyWebhook(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const secret = process.env.INSTANTLY_WEBHOOK_SECRET || "";
  const payload = await readBody(request);
  const signed = verifyInstantlyWebhookSignature(payload, String(request.headers["x-instantly-signature"] || request.headers["x-webhook-signature"] || ""), secret);
  const staticToken = verifyInstantlyWebhookToken(String(request.headers["x-grantdeskhq-webhook-token"] || ""), secret);
  if (!signed && !staticToken) return json(response, 401, { error: "Webhook authorization is invalid." });
  let event;
  try { event = normalizeInstantlyWebhook(JSON.parse(payload.toString("utf8"))); } catch { event = null; }
  if (!event) return json(response, 400, { error: "Webhook payload is invalid." });
  if (!await saveInstantlyWebhookEvent(event)) return json(response, 200, { received: true, duplicate: true });
  const records = await readInstantlyRecords();
  const record = records.find((item) => (event.instantlyLeadId && item.instantlyLeadId === event.instantlyLeadId) || (event.email && item.email === event.email));
  if (record) {
    const updated = applyInstantlyEvent(record, event);
    await saveInstantlyRecord(updated);
    const outcomeRecorded = await saveInstantlyOutcome(updated, event.type, event.id);
    if (outcomeRecorded) await reconcileGtmOpportunityEngineSafely("instantly_webhook");
  }
  const suppressionReason = event.type === "BOUNCE" ? "hard_bounce" : event.type === "UNSUBSCRIBE" ? "unsubscribe" : instantlyStopReason(event.type);
  if (suppressionReason && event.email) await recordGtmContactSuppression(event.email, [suppressionReason], "instantly_webhook");
  return json(response, 200, { received: true, matched: Boolean(record) });
}

async function handleGtmShadowStatus(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { status: await readGtmShadowStatus() });
}

async function handleGtmContentEngine(request: IncomingMessage, response: ServerResponse) {
  requireGtmAdmin(await requireUser(request));
  if (request.method === "GET") return json(response, 200, { state: await readGtmContentEngineState() });
  if (request.method !== "PATCH") return json(response, 405, { error: "Method not allowed." });
  const input = await readJson(request) as { kind?: "opportunity" | "draft" | "distribution"; id?: string; status?: string; updates?: { title?: string; metaDescription?: string; body?: string; ctaCopy?: string } };
  if (!input.kind || !input.id || !/^[a-z0-9_-]{3,160}$/i.test(input.id)) return json(response, 400, { error: "A valid content record action is required." });
  const state = await readGtmContentEngineState();
  if (!state) return json(response, 409, { error: "Content opportunities have not been generated yet." });
  const updated = input.kind === "draft" && input.updates
    ? editContentDraft(state, input.id, input.updates)
    : input.status ? updateContentEngineState(state, { kind: input.kind, id: input.id, status: input.status })
      : null;
  if (!updated) return json(response, 400, { error: "A content status or draft update is required." });
  return json(response, 200, { state: await saveGtmContentEngineState(updated) });
}

async function handleGtmContactEnrichment(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  const target = await readJson(request) as EnrichmentTarget;
  const errors = validateContactEnrichmentTarget(target);
  if (errors.length) return json(response, 400, { error: errors.join(" ") });
  return json(response, 200, { record: await enrichGtmContactInShadow(target) });
}

async function handleGtmContactEnrichmentBatch(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { segment?: unknown; limit?: unknown; dryRun?: unknown };
  if (input.segment !== "partner" && input.segment !== "direct") return json(response, 400, { error: "segment must be partner or direct." });
  const limit = Number(input.limit || 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) return json(response, 400, { error: "limit must be an integer from 1 through 20." });
  return json(response, 200, { batch: await runContactEnrichmentBatch({ segment: input.segment as EnrichmentBatchSegment, limit, dryRun: input.dryRun === true }) });
}

async function handleStoredContactEnrichmentReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const input = await readJson(request) as { segment?: unknown; limit?: unknown };
  if (input.segment !== "partner" && input.segment !== "direct") return json(response, 400, { error: "segment must be partner or direct." });
  const limit = Number(input.limit || 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) return json(response, 400, { error: "limit must be an integer from 1 through 20." });
  const reconciliation = await reconcileStoredContactEnrichmentBatch({ segment: input.segment as EnrichmentBatchSegment, limit });
  console.info("GTM_HUNTER_STORED_RECONCILE " + JSON.stringify({ segment: reconciliation.segment, reconciled: reconciliation.reconciled, ready: reconciliation.ready, needsVerification: reconciliation.needsVerification, alreadyContacted: reconciliation.alreadyContacted, verified: reconciliation.verified, acceptAll: reconciliation.acceptAll, risky: reconciliation.risky, invalid: reconciliation.invalid, resultMissing: reconciliation.resultMissing }));
  return json(response, 200, { reconciliation });
}

/** Re-evaluate the current bounded public Direct inventory from stored provider data only. */
async function handleStoredDirectDiscoveryReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const scan = await readGtmDirectDiscoveryScan();
  const reconciliation = await reconcileStoredContactEnrichmentBatch({ segment: "direct", limit: 20, discoveredDirect: scan?.opportunities || [], directOnly: true });
  if (!scan) return json(response, 200, { reconciliation, scan: null });
  const canonical = await readCanonicalGtmModel();
  const sourceUrls = new Set(scan.opportunities.map((opportunity) => opportunity.evidence[0]?.url || opportunity.organizationUrl));
  const readyCreated = canonical.records.filter((record) => record.segment === "DIRECT" && record.state === "READY_TO_SEND" && sourceUrls.has(record.sourceUrl)).length;
  const telemetry = {
    ...scan.telemetry,
    readyCreated,
    mainBottleneck: readyCreated ? "Qualified candidates passed the canonical readiness gates." : "No qualified, never-contacted discovery record currently has an appropriate finance or grants operating owner with verified contact evidence."
  };
  const saved = await saveGtmDirectDiscoveryScan({ ...scan, telemetry });
  return json(response, 200, { reconciliation, scan: saved });
}

async function handleScheduledPartnerHunterReconciliation(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  // Provider evidence must be applied before inventory is evaluated: a Partner
  // already staged, scheduled, or sent is consumed inventory, never Ready.
  const instantly = await reconcileInstantlyPolling();
  const before = await readCanonicalGtmModel();
  const decision = inventoryDecision("partner", before.metrics.partnerReady);
  const partnerEvidenceQualified = before.records.filter((record) => record.segment === "PARTNER" && record.qualified && !record.priorContact).length;
  const shouldDiscoverPartner = partnerEvidenceQualified < 150 || before.metrics.partnerReady < GTM_INVENTORY_POLICY.partner.target;
  let discovery = await readGtmPartnerDiscoveryScan();
  let channelSeedEnrichment = null;
  if (shouldDiscoverPartner) {
    const knownDomains = before.records.filter((record) => record.segment === "PARTNER").map((record) => record.organizationDomain);
    const priorContactDomains = before.records.filter((record) => record.segment === "PARTNER" && record.priorContact).map((record) => record.organizationDomain);
    try {
      discovery = await runPartnerPublicDiscovery({ knownDomains, priorContactDomains, maximum: 50 }).then(saveGtmPartnerDiscoveryScan);
      if (discovery?.opportunities.length) {
        await importGtmChannelSeeds(discovery.opportunities.map((opportunity) => discoveredPartnerToChannelSeed(opportunity)));
        // New public organization evidence enters the same canonical seed
        // queue as Drive imports. Do not send this new work through Hunter:
        // Instantly SuperSearch supplies the provider-backed contact route.
        channelSeedEnrichment = await enrichChannelSeedsWithInstantly("PARTNER");
      }
    } catch (error) { console.error("GTM_PARTNER_DISCOVERY", error); }
  }
  // Existing Hunter-backed records retain their historical reconciliation path,
  // but new acquisition work is exclusively processed through channel seeds.
  const stored = await reconcileStoredContactEnrichmentBatch({ segment: "partner", limit: 20, discoveredPartner: discovery?.opportunities || [] });
  const channelSeedReconciliation = await reconcileChannelSeedEnrichment("PARTNER");
  console.info("GTM_CHANNEL_SEED_PARTNER_REPLENISHMENT " + JSON.stringify(channelSeedEnrichment ? { segment: "PARTNER", selected: channelSeedEnrichment.selected, submitted: channelSeedEnrichment.submitted, blocked: channelSeedEnrichment.blocked, reconciled: channelSeedReconciliation.reconciled, verified: channelSeedReconciliation.verified } : { segment: "PARTNER", skipped: shouldDiscoverPartner ? "NO_NEW_PARTNER_ORGANIZATIONS" : "HEALTHY_READY_INVENTORY" }));
  const inventory = await persistInventoryAutopilot();
  let opportunityEngine = null;
  let opportunityEngineError: string | null = null;
  try { opportunityEngine = await reconcileGtmOpportunityEngine(); }
  catch (error) {
    opportunityEngineError = error instanceof Error ? error.message : "Opportunity cluster reconciliation could not be completed.";
    console.error("GTM_OPPORTUNITY_ENGINE", error);
  }
  return json(response, 200, { decision, discovery, channelSeedEnrichment, channelSeedReconciliation, stored, instantly, inventory, opportunityEngine, opportunityEngineError });
}

async function handleSearchConsoleReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const state = await saveSearchConsoleState(await reconcileSearchConsole());
  const contentReplenishment = reconcileContentInventory(await readGtmContentEngineState());
  const content = await saveGtmContentEngineState(contentReplenishment.state);
  console.info("SEARCH_CONSOLE_RECONCILE " + JSON.stringify({ analyticsStatus: state.analyticsStatus, pages: state.ranges.last28Days?.pages.length || 0, queries: state.ranges.last28Days?.queries.length || 0, sitemap: state.sitemap.result, dataThrough: state.dataThrough, errors: state.errors }));
  const inventory = await persistInventoryAutopilot();
  return json(response, 200, { state, content, contentReplenishment: { decision: contentReplenishment.decision, generated: contentReplenishment.generated, supplyConstrained: contentReplenishment.supplyConstrained, bottleneck: contentReplenishment.bottleneck }, inventory });
}

async function handleSearchConsoleState(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { state: await readSearchConsoleState() });
}

export function validateContactEnrichmentTarget(target: Partial<EnrichmentTarget> | null | undefined) {
  const errors: string[] = [];
  if (!target || !target.organization?.trim()) errors.push("An organization is required.");
  if (!target?.organizationDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(target.organizationDomain.trim())) errors.push("A verified organization domain is required.");
  if (!target?.domainSourceUrl || !/^https:\/\//.test(target.domainSourceUrl)) errors.push("A verified organization-domain source URL is required.");
  const person = target?.person;
  if (!person?.firstName?.trim() || !person.lastName?.trim() || !person.fullName?.trim()) errors.push("A named current contact is required.");
  if (!person?.currentTitle?.trim() || !person.titleSourceUrl || !/^https:\/\//.test(person.titleSourceUrl)) errors.push("A current contact title and authoritative source URL are required.");
  return errors;
}

async function handleGtmDailyScan(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const errors: string[] = [];
  // Reconcile provider state first so Ready is a post-reconciliation canonical
  // count. This is a bounded Instantly read and cannot hand off or send a lead.
  try { await reconcileInstantlyPolling(); }
  catch (error) { errors.push(error instanceof Error ? error.message : "Instantly reconciliation failed before Direct inventory evaluation."); }
  const before = await readCanonicalGtmModel();
  const directDecision = inventoryDecision("direct", before.metrics.directReady);
  const directEvidenceQualified = before.records.filter((record) => record.segment === "DIRECT" && record.qualified && !record.priorContact).length;
  const shouldDiscoverDirect = directEvidenceQualified < 500 || before.metrics.directReady < GTM_INVENTORY_POLICY.direct.target;
  let awardScan;
  if (shouldDiscoverDirect) {
    try {
      const priorAwardScan = await readGtmAwardScan();
      awardScan = await runDailyAwardScan(new Date(), priorAwardScan?.lastSuccessfulScanAt || null).then(saveGtmAwardScan);
    }
    catch (error) { errors.push(error instanceof Error ? error.message : "Award scan failed."); }
  }
  const opportunities = awardScan?.opportunities || [];
  let awardSeedImport: { imported: number; duplicate: number; upgraded: number; total: number } | null = null;
  if (opportunities.length) try {
    // Structured award evidence is an independent replenishment source.  It
    // enters the canonical queue as DISCOVERED and never bypasses official
    // domain, role, verification, suppression, or campaign checks.
    awardSeedImport = await importGtmChannelSeeds(opportunities.map((opportunity) => discoveredAwardToChannelSeed(opportunity)));
  } catch (error) { errors.push(error instanceof Error ? error.message : "Structured award discovery could not enter the canonical queue."); }
  let directDiscovery;
  if (shouldDiscoverDirect) try {
    directDiscovery = await runDirectPublicDiscovery({
      knownOrganizationIds: before.records.map((record) => record.organizationId),
      priorContactOrganizationIds: before.records.filter((record) => record.priorContact).map((record) => record.organizationId),
      suppressedDomains: before.records.filter((record) => record.suppressionStatus === "BLOCKED").map((record) => record.organizationDomain)
    });
    directDiscovery = { ...directDiscovery, sourceRegistry: directDiscovery.sourceRegistry.map((source) => source.name === "USAspending recent federal awards" ? { ...source, status: awardScan ? "PASS" : "ERROR", lastSuccess: awardScan ? directDiscovery!.generatedAt : null } : source) };
    directDiscovery = await saveGtmDirectDiscoveryScan(directDiscovery);
  } catch (error) { errors.push(error instanceof Error ? error.message : "Public Direct discovery could not be saved."); }
  const directOpportunities = directDiscovery?.opportunities || [];
  let directChannelSeedEnrichment = null;
  if (directOpportunities.length) {
    try {
      await importGtmChannelSeeds(directOpportunities.map((opportunity) => discoveredOpportunityToChannelSeed(opportunity)));
      // The daily discovery worker owns organization research only. New seeds
      // use the established Instantly-backed enrichment queue, never a
      // separate Hunter batch, so work is durable and independently
      // reconciled by the channel-seed scheduler.
      directChannelSeedEnrichment = await enrichChannelSeedsWithInstantly("DIRECT");
    }
    catch (error) { errors.push(error instanceof Error ? error.message : "Direct discovery could not enter the Instantly enrichment queue."); }
  }
  let reconciliation;
  if (awardScan || directDiscovery) {
    try { reconciliation = await reconcileAndSaveControlPlane([...initialOpportunities, ...opportunities, ...directOpportunities]); }
    catch (error) { errors.push(error instanceof Error ? error.message : "GTM Control Plane reconciliation could not be saved."); }
  }
  let shadowStatus;
  try { shadowStatus = await saveGtmShadowStatus(buildShadowStatus(opportunities.map(shadowLeadFromOpportunity), suggestedTopicsFromLeads(opportunities.map(shadowLeadFromOpportunity)))); }
  catch (error) { errors.push(error instanceof Error ? error.message : "GTM shadow status could not be saved."); }
  let social;
  const priorSocial = await readGtmDailyScan();
  try { social = await runDailySocialScan(new Date(), socialDiscoveryBreadth((priorSocial?.items || []).filter((item) => item.status === "ACTIONABLE").length)).then(saveGtmDailyScan); }
  catch (error) { errors.push(error instanceof Error ? error.message : "Social scan failed."); }
  if (social) try { await importGtmChannelSeeds(social.items.map((item) => socialSignalToChannelSeed(item)).filter((item): item is NonNullable<typeof item> => Boolean(item))); }
  catch (error) { errors.push(error instanceof Error ? error.message : "Social scan failed."); }
  const directChannelSeedReconciliation = await reconcileChannelSeedEnrichment("DIRECT");
  if (directDiscovery) {
    const canonical = await readCanonicalGtmModel();
    const readyCreated = canonical.records.filter((record) => record.segment === "DIRECT" && record.state === "READY_TO_SEND" && directDiscovery!.opportunities.some((opportunity) => record.sourceUrl === opportunity.evidence[0]?.url || record.sourceUrl === opportunity.organizationUrl)).length;
    directDiscovery = await saveGtmDirectDiscoveryScan({ ...directDiscovery, telemetry: {
      ...directDiscovery.telemetry,
      verified: directChannelSeedReconciliation.verified,
      readyCreated,
      mainBottleneck: readyCreated ? "Qualified Direct recipients passed every canonical readiness gate." : directChannelSeedEnrichment?.blocked || "Awaiting provider-backed contact enrichment and canonical readiness gates."
    } });
  }
  console.info("GTM_CHANNEL_SEED_DIRECT_REPLENISHMENT " + JSON.stringify({ selected: directChannelSeedEnrichment?.selected || 0, submitted: directChannelSeedEnrichment?.submitted || 0, blocked: directChannelSeedEnrichment?.blocked || null, reconciled: directChannelSeedReconciliation.reconciled, verified: directChannelSeedReconciliation.verified }));
  const inventory = await persistInventoryAutopilot();
  let opportunityEngine = null;
  try { opportunityEngine = await reconcileGtmOpportunityEngine(); }
  catch (error) { errors.push(error instanceof Error ? error.message : "Opportunity cluster reconciliation could not be completed."); }
  return json(response, 200, {
    status: errors.length ? "partial" : "completed",
    generatedAt: new Date().toISOString(),
    socialItemCount: social?.items.filter((item) => item.status === "ACTIONABLE").length || 0,
    socialResearchMode: "REVIEW_ONLY_FOR_ANONYMOUS; IDENTIFIED_ORGANIZATIONS_ENTER_DISCOVERED_VALIDATION",
    socialTelemetry: social ? { sourcesChecked: social.sourceCount, itemsExamined: social.itemsExamined, itemsQualified: social.itemsQualified, itemsSuppressed: social.itemsSuppressed, errors: social.errors } : null,
    awardCandidateCount: awardScan?.opportunities.length || null,
    awardSeedImport,
    directDiscovery: directDiscovery || null,
    controlPlaneCardCount: reconciliation?.cards.length || null,
    controlPlaneUniqueOrganizationCount: reconciliation?.uniqueOrganizations || null,
    shadowMode: "SHADOW",
    shadowStatus: shadowStatus || null,
    directChannelSeedEnrichment,
    directChannelSeedReconciliation,
    directDecision,
    inventory,
    opportunityEngine,
    errors
  });
}

/** Scheduler-protected, read-only telemetry for runtime validation and System Health. */
async function handleGtmSourcingStatus(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  const query = new URL(request.url || "/", "https://grantdeskhq.local").searchParams;
  const batchId = String(query.get("batchId") || "").trim().slice(0, 200);
  const [direct, social, awards, canonical, channelSeeds, circuit, receipts] = await Promise.all([readGtmDirectDiscoveryScan(), readGtmDailyScan(), readGtmAwardScan(), readCanonicalGtmModel(), listGtmChannelSeeds(), readOutboundCircuitBreaker(), listGtmScannerImportReceipts()]);
  return json(response, 200, { direct, social, awards, breaker: outboundCircuitTelemetry(circuit), channelSeeds: summarizeChannelSeedLifecycle(channelSeeds), scannerReceipts: scannerReceiptProjection(receipts, channelSeeds, social?.items || [], batchId), canonical: { metrics: canonical.metrics, records: canonical.records.filter((record) => record.segment === "DIRECT") } });
}

/** Scheduler-authenticated, calculation-only inventory refresh. It intentionally
 * performs no public research, enrichment, Instantly action, publishing, or posting. */
async function handleGtmInventoryAutopilotReconcile(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  await requireGtmScheduler(request);
  return json(response, 200, { inventory: await persistInventoryAutopilot() });
}

/** One durable, founder-readable inventory snapshot. This function never
 * discovers, enriches, stages, sends, publishes, or posts. */
async function persistInventoryAutopilot(): Promise<InventoryAutopilotSnapshot> {
  const [canonical, directScan, partnerScan, content, social] = await Promise.all([
    readCanonicalGtmModel(), readGtmDirectDiscoveryScan(), readGtmPartnerDiscoveryScan(), readGtmContentEngineState(), readGtmDailyScan()
  ]);
  const directDecision = inventoryDecision("direct", canonical.metrics.directReady);
  const partnerDecision = inventoryDecision("partner", canonical.metrics.partnerReady);
  const contentReady = (content?.drafts || []).filter((draft) => draft.status === "READY_FOR_REVIEW").length;
  const contentDecision = inventoryDecision("content", contentReady);
  const socialActionable = (social?.items || []).filter((item) => item.status === "ACTIONABLE").length;
  const socialBreadth = socialDiscoveryBreadth(socialActionable);
  const snapshot: InventoryAutopilotSnapshot = {
    generatedAt: new Date().toISOString(),
    direct: { decision: directDecision, replenishmentTriggered: directDecision.triggered, supplyConstrained: directDecision.triggered && Boolean(directScan && directScan.telemetry.readyCreated === 0), bottleneck: directScan?.telemetry.mainBottleneck || "Awaiting the next daily Direct inventory evaluation.", telemetry: { rawCandidates: directScan?.telemetry.rawCandidatesExamined ?? null, qualified: directScan?.telemetry.qualified ?? null, readyCreated: directScan?.telemetry.readyCreated ?? null, hunterFinder: directScan?.telemetry.hunterFinderCalls ?? null, hunterVerifier: directScan?.telemetry.hunterVerifierCalls ?? null } },
    partner: { decision: partnerDecision, replenishmentTriggered: partnerDecision.triggered, supplyConstrained: partnerDecision.triggered && Boolean(partnerScan && partnerScan.qualified === 0), bottleneck: partnerScan?.mainBottleneck || "Awaiting the next daily Partner inventory evaluation.", telemetry: { rawCandidates: partnerScan?.rawCandidatesExamined ?? null, qualified: partnerScan?.qualified ?? null, priorContactRemoved: partnerScan?.priorContactRemoved ?? null } },
    content: { decision: contentDecision, replenishmentTriggered: contentDecision.triggered, supplyConstrained: contentDecision.triggered && Boolean(content && !content.opportunities.some((item) => item.status === "OPPORTUNITY" && item.recommendedAction === "NEW")), bottleneck: contentDecision.triggered ? "Founder review inventory is below its operating floor." : "Founder review inventory is healthy.", telemetry: { activeReadyForReview: contentReady, activeDrafts: content?.drafts.length ?? 0 } },
    social: { actionable: socialActionable, preferredFloor: GTM_INVENTORY_POLICY.social.preferredFloor, targetRange: [GTM_INVENTORY_POLICY.social.targetMin, GTM_INVENTORY_POLICY.social.targetMax], breadth: socialBreadth, state: !social ? "BLOCKED" : socialActionable < GTM_INVENTORY_POLICY.social.preferredFloor ? "SUPPLY_CONSTRAINED" : "HEALTHY", bottleneck: social?.coverage || "Awaiting the next daily Social scan.", telemetry: { queries: social?.queryCount ?? null, urlsChecked: social?.searchResultsReturned ?? social?.sourceCount ?? null, discussionsExamined: social?.itemsExamined ?? null, stale: social?.itemsStale ?? null, irrelevant: social?.itemsIrrelevant ?? null, duplicates: social?.itemsDuplicate ?? null, respondedSkipped: social?.itemsRespondedSkipped ?? null } },
    safeguards: { autoHandoff: false, contentAutoPublish: false, socialAutoPost: false }
  };
  return saveGtmInventoryAutopilot(snapshot);
}

/**
 * Reuses durable award, Direct, Partner, Social, and canonical readiness
 * state. It performs no discovery, enrichment, campaign mutation, or send.
 */
async function reconcileGtmOpportunityEngine() {
  const [awards, direct, partners, social, canonical, prior, outcomes] = await Promise.all([
    readGtmAwardScan(), readGtmDirectDiscoveryScan(), readGtmPartnerDiscoveryScan(), readGtmDailyScan(), readCanonicalGtmModel(), readGtmOpportunityEngineState(), readGtmOutcomeEvents()
  ]);
  return saveGtmOpportunityEngineState(buildGtmOpportunityEngineState({ awards, direct, partners, social, canonical, prior, outcomes }));
}

/** Research/dashboard persistence must never turn a committed provider event
 * into a failed webhook, reconciliation, or controlled-dispatch request. */
async function reconcileGtmOpportunityEngineSafely(trigger: string) {
  try {
    return await reconcileGtmOpportunityEngine();
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "unknown_error";
    console.error(JSON.stringify({ event: "GTM_OPPORTUNITY_ENGINE_DEFERRED", trigger, reason: message, at: new Date().toISOString() }));
    return null;
  }
}

async function reconcileAndSaveControlPlane(opportunities: GtmOpportunity[]) {
  const directEmails = [...new Set(opportunities.flatMap((opportunity) => opportunity.primaryContact?.emailKind === "direct" ? [opportunity.primaryContact.email.toLowerCase()] : []))];
  const checks = await Promise.all(directEmails.map(async (email) => [email, await readGtmContactSuppression(email)] as const));
  const suppressionByEmail = Object.fromEntries(checks.map(([email, check]) => [email, check.status]));
  const reconciliation = reconcileControlPlaneQueue({
    cards: opportunities,
    suppressionByEmail,
    alreadyContactedOrganizations: confirmedHumanOutreach.map((record) => record.organization),
    alreadyContactedEmails: confirmedHumanOutreach.flatMap((record) => record.email ? [record.email] : []),
    draftOrganizations: opportunities.filter((opportunity) => opportunity.emailSubject.trim() && opportunity.draftMessage.trim()).map((opportunity) => opportunity.organization)
  });
  return saveGtmControlPlaneReconciliation(reconciliation);
}

async function handleReliabilityAccess(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { allowed: true });
}

async function handleReliabilitySummary(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { reliability: await readReliabilityDashboard() });
}

async function handleReliabilityDependencies(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  const dependencies = await checkReliabilityDependencies();
  return json(response, dependencies.status === "healthy" ? 200 : 503, { dependencies });
}

async function handleLatestReliabilityCanary(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  requireGtmAdmin(await requireUser(request));
  return json(response, 200, { canary: await readLatestReliabilityCanary() });
}

async function handleReliabilityCanary(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  if (request.headers["x-cloudscheduler"] || request.headers["x-grantdesk-health-scheduler"]) await requireHealthScheduler(request);
  else requireGtmAdmin(await requireUser(request));
  const input = await readJson(request).catch(() => ({})) as { trigger?: "daily" | "post_deploy" | "manual"; browserApiConsistency?: "pass" | "fail" | "not_evaluated" };
  const result = await runNorthstarReliabilityCanary({
    // A release canary must execute against the exact revision that received
    // the authenticated request. A configured tag can otherwise point its
    // nested report calls at an older revision and make a candidate result
    // meaningless. requestOrigin accepts only the trusted public origin or a
    // Cloud Run host and is also what customer-facing routes use.
    origin: reliabilityCanaryOrigin(requestOrigin(request), process.env.RELIABILITY_CANARY_ORIGIN),
    trigger: input.trigger || (request.headers["x-cloudscheduler"] ? "daily" : "manual"),
    firebaseReferer: process.env.RELIABILITY_FIREBASE_REFERER || "https://grantdeskhq.com",
    browserApiConsistency: input.browserApiConsistency || "not_evaluated"
  });
  return json(response, result.status === "healthy" ? 200 : 503, { canary: result });
}

async function handleReadiness(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return json(response, 405, { error: "Method not allowed." });
  }
  await requireUser(request);
  const input = await readJson(request) as ReadinessRequest;
  if (!input || !Array.isArray(input.files)) return json(response, 400, { error: "An award agreement is required." });
  const errors = validateReadinessRequest(input);
  if (errors.length) return json(response, 400, { error: errors.join(" ") });
  try {
    return json(response, 200, await compileReadinessAudit(input));
  } catch (error) {
    console.error("GrantDeskHQ readiness compiler error:", error instanceof Error ? error.message : "Unknown error");
    return json(response, 502, { error: "The readiness audit could not be completed. Confirm the test files and try again." });
  }
}

async function handleReports(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  return json(response, 200, { reports: await listReports(await requireUser(request)) });
}

async function handleSavedReport(request: IncomingMessage, response: ServerResponse, reportId: string) {
  if (!['GET', 'DELETE'].includes(request.method || "")) return json(response, 405, { error: "Method not allowed." });
  const user = await requireUser(request);
  if (request.method === "DELETE") return json(response, 200, await deleteReport(user, reportId));
  const saved = await readCompilationById(user, reportId);
  return saved ? json(response, 200, saved) : json(response, 404, { error: "Saved report was not found." });
}

async function handleReview(request: IncomingMessage, response: ServerResponse, reportId: string) {
  if (request.method !== "PATCH") return json(response, 405, { error: "Method not allowed." });
  const user = await requireUser(request);
  const input = await readJson(request) as { itemId?: string; resolution?: "resolved" | "not_applicable" };
  if (!input.itemId || (input.resolution && !["resolved", "not_applicable"].includes(input.resolution))) return json(response, 400, { error: "A valid reviewed item is required." });
  return json(response, 200, await saveReview(user, reportId, input.itemId, input.resolution || "resolved"));
}

async function handleEvidenceCollection(request: IncomingMessage, response: ServerResponse, reportId: string) {
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const user = await requireUser(request);
  const input = await readJson(request) as { files?: CompilerFile[]; replaceEvidenceId?: string };
  const files = input.files || [];
  if (!files.length || files.length > MAX_EVIDENCE_FILES || files.some((file) => file.role !== "supportingEvidence")) return json(response, 400, { error: "Add one or more valid supporting evidence files." });
  if (files.some((file) => file.size > configuredPositiveInteger("EVIDENCE_MAX_FILE_BYTES", MAX_EVIDENCE_FILE_BYTES))) return json(response, 400, { error: "One or more supporting evidence files exceed the configured file limit." });
  return json(response, 200, await addSupportingEvidence(user, reportId, files, input.replaceEvidenceId));
}

async function handleEvidenceItem(request: IncomingMessage, response: ServerResponse, reportId: string, evidenceId: string) {
  if (request.method !== "DELETE") return json(response, 405, { error: "Method not allowed." });
  return json(response, 200, await removeSupportingEvidence(await requireUser(request), reportId, evidenceId));
}

async function handleEvidenceMatchReview(request: IncomingMessage, response: ServerResponse, reportId: string, evidenceId: string) {
  if (request.method !== "PATCH") return json(response, 405, { error: "Method not allowed." });
  const input = await readJson(request) as { targetId?: string };
  if (!input.targetId?.trim()) return json(response, 400, { error: "Choose the suggested evidence match to confirm." });
  return json(response, 200, await confirmEvidenceMatch(await requireUser(request), reportId, evidenceId, input.targetId));
}

function handleConfig(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET") return json(response, 405, { error: "Method not allowed." });
  const apiKey = process.env.FIREBASE_WEB_API_KEY?.trim();
  if (!apiKey) return json(response, 503, { error: "Account service is not configured." });
  return json(response, 200, {
    apiKey,
    authDomain: "grantdeskhq-proto-ek-2026.firebaseapp.com",
    projectId: "grantdeskhq-proto-ek-2026",
    billingConfigured: isBillingConfigured(),
    foundingPricingActive: foundingPricingActive(),
    googleAnalyticsMeasurementId: process.env.GOOGLE_ANALYTICS_MEASUREMENT_ID || undefined,
    clarityProjectId: process.env.CLARITY_PROJECT_ID || undefined
  });
}

async function readJson(request: IncomingMessage) {
  return JSON.parse((await readBody(request)).toString("utf8"));
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += buffer.length;
    if (received > maxBodyBytes) throw new Error("Request body exceeds the current file limit.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function requestOrigin(request: IncomingMessage) {
  const origin = request.headers.origin;
  if (origin && allowedOrigins.has(origin)) return origin;
  const forwardedHost = String(request.headers["x-forwarded-host"] || request.headers.host || "").split(",", 1)[0].trim();
  if (/^[a-z0-9-]+-[a-z0-9-]+-[a-z0-9]+\.a\.run\.app$/i.test(forwardedHost)) return `https://${forwardedHost}`;
  return "https://grantdeskhq.com";
}

async function serveStatic(urlPath: string, headOnly: boolean, response: ServerResponse) {
  const decoded = decodeURIComponent(urlPath);
  const normalizedRoute = decoded.replace(/\/+$/, "") || "/";
  const candidate = path.resolve(root, `.${decoded}`);
  const safeCandidate = candidate.startsWith(`${root}${path.sep}`) || candidate === root ? candidate : root;
  let filePath = safeCandidate;
  let statusCode = 200;
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = path.join(filePath, "index.html");
    await stat(filePath);
  } catch {
    if (clientApplicationRoutes.has(normalizedRoute) || /^\/gtm\/seo\/content\/[a-z0-9_-]{3,160}$/i.test(normalizedRoute)) {
      filePath = path.join(root, "index.html");
    } else {
      filePath = path.join(root, "404.html");
      statusCode = 404;
    }
  }
  const body = await readFile(filePath);
  response.statusCode = statusCode;
  response.setHeader("Content-Type", mime(filePath));
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Cache-Control", filePath.endsWith("index.html") ? "no-cache" : "public, max-age=3600");
  response.end(headOnly ? undefined : body);
}

function json(response: ServerResponse, statusCode: number, body: unknown) {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(JSON.stringify(body));
}

function applyCors(request: IncomingMessage, response: ServerResponse) {
  const origin = request.headers.origin;
  if (!origin || !allowedOrigins.has(origin)) return;
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  response.setHeader("Access-Control-Max-Age", "600");
  response.setHeader("Vary", "Origin");
}

function applySecurityHeaders(response: ServerResponse) {
  response.setHeader("Content-Security-Policy", contentSecurityPolicy);
}

function mime(filePath: string) {
  const extension = path.extname(filePath).toLowerCase();
  return ({
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".pdf": "application/pdf", ".csv": "text/csv; charset=utf-8", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  } as Record<string, string>)[extension] || "application/octet-stream";
}

function configuredPositiveInteger(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}
