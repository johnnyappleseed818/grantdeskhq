import { createHash, randomUUID } from "node:crypto";
import { canGenerateReviewPackage, encodedFileSize, isValidCompilationRequestId, MAX_EVIDENCE_FILE_BYTES, MAX_EVIDENCE_FILES, MAX_EVIDENCE_TOTAL_BYTES } from "../src/lib/prototype.ts";
import type { CompilationRequest, CompilationResult, CompilerFile, PersistedCompilationResponse, PersistedReportSource, SavedReportSummary, SupportingEvidenceFile } from "../src/types/prototype.ts";
import type { AwardDiscoveryScan, DailySocialScan, DirectDiscoveryScan } from "../src/lib/gtm.ts";
import type { ShadowPipelineStatus } from "../src/lib/gtmShadow.ts";
import type { ContentEngineState } from "../src/lib/gtmContentEngine.ts";
import type { ControlPlaneQueueReconciliation } from "../src/lib/gtmControlPlaneQueue.ts";
import type { ContactEnrichmentRecord, EnrichmentUsage, SuppressionCheck } from "../src/lib/contactEnrichment.ts";
import type { SearchConsoleState } from "./searchConsole.ts";
import type { PartnerDiscoveryScan } from "./gtmPartnerDiscovery.ts";
import type { InventoryAutopilotSnapshot } from "../src/lib/gtmInventoryPolicy.ts";
import { planGtmOpportunityEnginePersistence, restoreGtmOpportunityEnginePersistence, type GtmOpportunityEngineShardedField, type GtmOpportunityEngineState, type GtmOutcomeEvent } from "../src/lib/gtmOpportunityEngine.ts";
import type { FeedbackDisposition, FeedbackSubmission } from "../src/lib/feedback.ts";
import type { OutreachRecord } from "../src/lib/gtmOutreach.ts";
import { mergeOutreachRecords } from "../src/lib/gtmOutreach.ts";
import { isConversionLearningRecord, type ConversionLearningRecord } from "../src/lib/gtmConversion.ts";
import type { AuthenticatedUser } from "./auth.ts";
import { BillingError, normalizeAttribution, type Attribution, type BillingEventSnapshot } from "./billing.ts";
import { subscriptionIsEntitled } from "../src/content/pricing.ts";
import type { InstantlyIntegrationRecord, InstantlyWebhookEvent } from "./instantly.ts";
import type { ChannelSeedRecord } from "../src/lib/gtmChannelSeeds.ts";
import type { HandoffReservation, HandoffStatus } from "./instantlyHandoff.ts";
import { analyzeSupportingEvidence, applyEvidenceMatches, buildEvidenceTargets, normalizeSupportingEvidenceFiles } from "./evidenceReconciliation.ts";
import { applyDeterministicAccuracyChecks } from "./accuracy.ts";
import { normalizeCompilationSources } from "./sourceNormalization.ts";
import { applyWorkflowState, normalizeExplicitRequirementStatuses } from "./workflowState.ts";
import { buildReportAttention } from "../src/lib/reportAttention.ts";
import { canonicalizeRequirements } from "./reportCompiler.ts";
import { CANONICAL_ANALYSIS_VERSION, CANONICALIZATION_SCHEMA_VERSION, REPORT_PROMPT_VERSION, SOURCE_PARSER_VERSION } from "./analysisVersions.ts";
import { applyRuntimeIntegrity, buildAnalysisManifest, compareAnalysisManifests } from "./reliability.ts";
import type { AnalysisManifest, AnalysisSourceManifest } from "../src/types/reliability.ts";
import type { AnalysisDriftEvent, LastKnownGoodRelease, ReliabilityCanaryResult, ReliabilityDashboardSnapshot, ReliabilityIncident } from "../src/types/reliability.ts";
import { applicationEnvironment, applicationRevision, deploymentRevision } from "./analysisVersions.ts";
import { dueForNurture, lifecycleNurtureTask } from "./lifecycleNurture.ts";

const projectId = process.env.GOOGLE_CLOUD_PROJECT || "grantdeskhq-proto-ek-2026";
const bucket = process.env.REPORT_FILES_BUCKET || "grantdeskhq-proto-ek-2026-report-files";
const firestoreBase = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
export const COMPILATION_VERSION = CANONICAL_ANALYSIS_VERSION;
let tokenCache: { token: string; expiresAt: number } | null = null;

export interface FeedbackHistorySummary { total: number; unread: number; unresolved: number; earliestCreatedAt: string | null; latestCreatedAt: string | null; byDisposition: Record<FeedbackDisposition, number>; }
export interface FeedbackPage { feedback: FeedbackSubmission[]; nextPageToken: string | null; }

export async function saveFeedback(submission: FeedbackSubmission) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `feedback/records/submissions/${safeFeedbackDocumentId(submission.id)}`, { ...submission, userId: submission.userId || "", linkedCustomerId: submission.linkedCustomerId || "", acknowledgedAt: submission.acknowledgedAt || "" });
  return submission;
}

export async function listFeedbackPage(limit = 50, pageToken?: string): Promise<FeedbackPage> { return await readFeedbackPage(await gcpToken(), limit, pageToken); }
export async function summarizeFeedbackHistory(): Promise<FeedbackHistorySummary> {
  const accessToken = await gcpToken(); const byDisposition: Record<FeedbackDisposition, number> = { UNREVIEWED: 0, GENUINE_PROSPECT: 0, POTENTIAL_PARTNER: 0, RESOLVED_REQUEST: 0, DUPLICATE: 0, TEST: 0, SPAM: 0 };
  let total = 0; let unread = 0; let unresolved = 0; let earliestCreatedAt: string | null = null; let latestCreatedAt: string | null = null; let pageToken: string | undefined; const seenTokens = new Set<string>();
  do { const page = await readFeedbackPage(accessToken, 100, pageToken); for (const record of page.feedback) { total += 1; byDisposition[record.disposition] += 1; if (record.notificationStatus === "IN_APP_UNREAD") unread += 1; if (record.status !== "RESOLVED" && record.status !== "CLOSED") unresolved += 1; if (!earliestCreatedAt || record.createdAt < earliestCreatedAt) earliestCreatedAt = record.createdAt; if (!latestCreatedAt || record.createdAt > latestCreatedAt) latestCreatedAt = record.createdAt; } pageToken = page.nextPageToken || undefined; if (pageToken && seenTokens.has(pageToken)) throw new Error("Feedback history pagination did not advance."); if (pageToken) seenTokens.add(pageToken); } while (pageToken);
  return { total, unread, unresolved, earliestCreatedAt, latestCreatedAt, byDisposition };
}

export async function listFeedback(limit = 100): Promise<FeedbackSubmission[]> { return (await listFeedbackPage(limit)).feedback; }
async function readFeedbackPage(accessToken: string, limit: number, pageToken?: string): Promise<FeedbackPage> {
  const params = new URLSearchParams({ pageSize: String(Math.min(Math.max(limit, 1), 100)), orderBy: "createdAt desc" }); if (pageToken) params.set("pageToken", pageToken);
  const response = await authorizedFetch(`${firestoreBase}/feedback/records/submissions?${params.toString()}`, accessToken);
  if (response.status === 404) return { feedback: [], nextPageToken: null };
  if (!response.ok) throw new Error(`Feedback records could not be loaded (${response.status}).`);
  const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
  return { feedback: (body.documents || []).map((document) => feedbackFromRecord(decodeFields(document.fields || {}))).filter((record): record is FeedbackSubmission => Boolean(record)), nextPageToken: String(body.nextPageToken || "") || null };
}

export async function updateFeedbackReview(id: string, review: Pick<FeedbackSubmission, "status" | "disposition" | "adminNotes"> & { acknowledge?: boolean }): Promise<FeedbackSubmission> {
  const accessToken = await gcpToken(); const path = "feedback/records/submissions/" + safeFeedbackDocumentId(id); const response = await authorizedFetch(firestoreBase + "/" + path, accessToken);
  if (response.status === 404) throw new Error("Feedback submission was not found."); if (!response.ok) throw new Error("Feedback submission could not be loaded (" + response.status + ").");
  const existing = feedbackFromRecord(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {})); if (!existing) throw new Error("Feedback submission is invalid.");
  const acknowledged = review.acknowledge || review.status !== "NEW"; const updated = { ...existing, status: review.status, disposition: review.disposition, adminNotes: review.adminNotes, notificationStatus: acknowledged ? "IN_APP_ACKNOWLEDGED" as const : existing.notificationStatus, acknowledgedAt: acknowledged ? existing.acknowledgedAt || new Date().toISOString() : existing.acknowledgedAt };
  await writeDocument(accessToken, path, { ...updated, userId: updated.userId || "", linkedCustomerId: updated.linkedCustomerId || "", acknowledgedAt: updated.acknowledgedAt || "" }); return updated;
}

export async function reconcileGtmOutreachLedger(confirmed: OutreachRecord[]): Promise<OutreachRecord[]> {
  const accessToken = await gcpToken();
  const collection = "gtm/outreach-ledger/records";
  const response = await authorizedFetch(firestoreBase + "/" + collection + "?pageSize=100", accessToken);
  if (response.status !== 404 && !response.ok) throw new Error("GTM outreach ledger could not be loaded (" + response.status + ").");
  const existing = response.status === 404 ? [] : ((await response.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }).documents || [];
  const imported = existing.map((document) => outreachFromRecord(decodeFields(document.fields || {}))).filter((record): record is OutreachRecord => Boolean(record));
  const reconciled = mergeOutreachRecords(imported, confirmed);
  await Promise.all(confirmed.map((record) => writeDocument(accessToken, collection + "/" + safeOutreachDocumentId(record.id), {
    ...record,
    email: record.email || "",
    canonicalOpportunityId: record.canonicalOpportunityId || "",
    whyNowSignal: record.whyNowSignal || "",
    signalSource: record.signalSource || "",
    sentAt: record.sentAt || "",
    lastContactAt: record.lastContactAt || "",
    followUpDueAt: record.followUpDueAt || "",
    secondFollowUpDueAt: record.secondFollowUpDueAt || "",
    finalCloseDueAt: record.finalCloseDueAt || "",
    followUpStage: record.followUpStage || "",
    sentBy: record.sentBy || "",
    channel: record.channel || "",
    messageVariant: record.messageVariant || ""
  })));
  return reconciled;
}

/** Read-only ledger composition for founder views; it never records a send. */
export async function readGtmOutreachLedger(confirmed: OutreachRecord[]): Promise<OutreachRecord[]> {
  const accessToken = await gcpToken();
  const collection = "gtm/outreach-ledger/records";
  const response = await authorizedFetch(firestoreBase + "/" + collection + "?pageSize=100", accessToken);
  if (response.status !== 404 && !response.ok) throw new Error("GTM outreach ledger could not be loaded (" + response.status + ").");
  const existing = response.status === 404 ? [] : ((await response.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }).documents || [];
  const imported = existing.map((document) => outreachFromRecord(decodeFields(document.fields || {}))).filter((record): record is OutreachRecord => Boolean(record));
  return mergeOutreachRecords(imported, confirmed);
}

/** Private, human-review-only storage. This module exposes no send or auto-response operation. */
export async function saveGtmConversionLearning(record: ConversionLearningRecord): Promise<ConversionLearningRecord> {
  if (!isConversionLearningRecord(record)) throw new Error("Invalid conversion learning record.");
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `gtm/conversion-learning/records/${safeConversionLearningDocumentId(record.id)}`, {
    updatedAt: record.updatedAt,
    recordJson: JSON.stringify(record)
  });
  return record;
}

export async function readGtmConversionLearning(id: string): Promise<ConversionLearningRecord | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/gtm/conversion-learning/records/${safeConversionLearningDocumentId(id)}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM conversion learning could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try {
    const parsed = JSON.parse(String(record.recordJson || "")) as unknown;
    return isConversionLearningRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
export async function saveCompilation(user: AuthenticatedUser, request: CompilationRequest, result: CompilationResult) {
  const now = new Date().toISOString();
  const organizationId = `org_${user.uid}`;
  const reportId = compilationReportId(user.uid, request.requestId);
  const accessToken = await gcpToken();
  const sources = await Promise.all(request.files.map(async (file) => {
    const evidenceId = file.role === "supportingEvidence" ? safeEvidenceId(file.evidenceId || `evidence_${randomUUID().replaceAll("-", "")}`) : undefined;
    const evidenceSuffix = evidenceId ? `${evidenceId}-` : "";
    const objectName = `${organizationId}/reports/${reportId}/sources/${file.role}-${evidenceSuffix}${safeName(file.name)}`;
    await uploadObject(accessToken, objectName, file);
    return { role: file.role, name: file.name, mimeType: file.mimeType, size: file.size, objectName, sha256: sourceFileHash(file), ...(evidenceId ? { evidenceId, uploadedAt: file.uploadedAt || now } : {}) };
  }));
  const finalized = finalizeReliabilityWorkflow(request, result, undefined, sources);
  const manifest = buildAnalysisManifest({ reportId, result: finalized, sources: manifestSources(sources), createdAt: now });
  const persistedResult = { ...finalized, analysisManifest: manifest };
  const summary = summarize(reportId, request, persistedResult, now, now);
  await writeDocument(accessToken, `organizations/${organizationId}`, {
    id: organizationId, ownerUid: user.uid, ownerEmail: user.email, name: request.organizationName, createdAt: now, updatedAt: now
  });
  const setupAudit = sanitizeSetupDecisions(request, user.uid);
  await writeDocument(accessToken, `organizations/${organizationId}/reports/${reportId}`, {
    ...summary,
    ownerUid: user.uid,
    requestId: request.requestId || "",
    compilationVersion: COMPILATION_VERSION,
    resultJson: JSON.stringify(persistedResult),
    coreResultJson: JSON.stringify(persistedResult),
    manifestJson: JSON.stringify(manifest),
    sourcesJson: JSON.stringify(sources),
    coreSourcesJson: JSON.stringify(sources.filter((source) => source.role !== "supportingEvidence")),
    auditJson: JSON.stringify([...setupAudit, { at: now, actorUid: user.uid, action: "compiled", detail: "Our AI-powered solution prepared the draft, then completed an independent source check and deterministic validation." }])
  });
  await persistAnalysisManifest(accessToken, `organizations/${organizationId}/reports/${reportId}`, manifest);
  const attributionResponse = await authorizedFetch(`${firestoreBase}/organizations/${organizationId}/billing/attribution`, accessToken);
  const attribution = attributionResponse.ok
    ? storedAttribution(decodeFields(((await attributionResponse.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).attributionJson)
    : {};
  await writeLifecycleState(accessToken, user, "report_generated", attribution, { reportId });
  await writeDocument(accessToken, `organizations/${organizationId}/funnel/current`, {
    state: "REPORT_GENERATED",
    freeFirstAwardAvailable: false,
    freeFirstAwardStartedAt: now,
    freeFirstAwardReportGeneratedAt: now,
    freeFirstAwardCompletedAt: now,
    freeFirstAwardReportId: reportId,
    attributionJson: JSON.stringify(attribution),
    updatedAt: now
  });
  // The stored organization attribution is intentionally first-party. It is
  // read only to connect a previously attributed lead to product progress.
  if (attributionResponse.ok) await applyInstantlyProductLifecycle(accessToken, attribution, "report_generated", now);
  return { reportId, report: summary, result: persistedResult, sources: publicSources(sources), manifest };
}

export async function readCompilationByRequest(user: AuthenticatedUser, requestId: string | undefined): Promise<PersistedCompilationResponse | null> {
  if (!isValidCompilationRequestId(requestId)) return null;
  const reportId = compilationReportId(user.uid, requestId);
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/reports/${reportId}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Saved report could not be checked (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  if (record.ownerUid !== user.uid || record.requestId !== requestId || record.compilationVersion !== COMPILATION_VERSION || !record.resultJson) return null;
  const result = await reconcilePersistedResult(record, JSON.parse(String(record.resultJson)) as CompilationResult, accessToken);
  const report: SavedReportSummary = {
    id: reportId,
    organizationName: String(record.organizationName || ""),
    grantName: String(record.grantName || ""),
    reportingPeriod: String(record.reportingPeriod || ""),
    status: record.status === "ready" ? "ready" : "review_required",
    evidenceCoveragePercent: Number(record.evidenceCoveragePercent || 0),
    unresolvedItems: Number(record.unresolvedItems || 0),
    sourceCount: Number(record.sourceCount || 0),
    createdAt: String(record.createdAt || ""),
    updatedAt: String(record.updatedAt || "")
  };
  return { reportId, report, result, sources: publicSources(persistedSources(record)), ...(parseAnalysisManifest(record.manifestJson) ? { manifest: parseAnalysisManifest(record.manifestJson)! } : {}) };
}

export async function readCompilationById(user: AuthenticatedUser, reportId: string): Promise<PersistedCompilationResponse | null> {
  if (!/^report_[a-f0-9]{32}$/.test(reportId)) return null;
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/reports/${reportId}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Saved report could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  if (record.ownerUid !== user.uid || !record.resultJson) return null;
  const result = await reconcilePersistedResult(record, JSON.parse(String(record.resultJson)) as CompilationResult, accessToken);
  const report: SavedReportSummary = {
    id: reportId,
    organizationName: String(record.organizationName || ""),
    grantName: String(record.grantName || ""),
    reportingPeriod: String(record.reportingPeriod || ""),
    status: record.status === "ready" ? "ready" : "review_required",
    evidenceCoveragePercent: Number(record.evidenceCoveragePercent || 0),
    unresolvedItems: Number(record.unresolvedItems || 0),
    sourceCount: Number(record.sourceCount || 0),
    createdAt: String(record.createdAt || ""),
    updatedAt: String(record.updatedAt || "")
  };
  return { reportId, report, result, sources: publicSources(persistedSources(record)), ...(parseAnalysisManifest(record.manifestJson) ? { manifest: parseAnalysisManifest(record.manifestJson)! } : {}) };
}

export function compilationReportId(userUid: string, requestId: string | undefined) {
  if (!isValidCompilationRequestId(requestId)) return `report_${randomUUID().replaceAll("-", "")}`;
  const digest = createHash("sha256").update(`${userUid}:${requestId}`).digest("hex").slice(0, 32);
  return `report_${digest}`;
}

export function compilationAnalysisCacheKey(request: CompilationRequest) {
  const digest = createHash("sha256");
  digest.update(COMPILATION_VERSION);
  digest.update(`\0${CANONICALIZATION_SCHEMA_VERSION}\0${REPORT_PROMPT_VERSION}\0${SOURCE_PARSER_VERSION}`);
  digest.update(`\0${process.env.OPENAI_MODEL || "gpt-5.6-terra"}\0${process.env.OPENAI_VERIFIER_MODEL || "gpt-5.6-luna"}`);
  digest.update("\0");
  digest.update(request.organizationName.trim());
  digest.update("\0");
  digest.update(request.grantName.trim());
  digest.update("\0");
  digest.update(request.reportingPeriod.trim());
  for (const file of [...request.files].sort((left, right) => `${left.role}:${left.name}`.localeCompare(`${right.role}:${right.name}`))) {
    digest.update("\0");
    digest.update(file.role);
    digest.update("\0");
    digest.update(file.name);
    digest.update("\0");
    digest.update(file.mimeType);
    digest.update("\0");
    digest.update(String(file.size));
    digest.update("\0");
    digest.update(createHash("sha256").update(file.data).digest());
  }
  return digest.digest("hex");
}

export async function readCompilationAnalysisCache(request: CompilationRequest): Promise<CompilationResult | null> {
  const accessToken = await gcpToken();
  return readCachedJson<CompilationResult>(accessToken, `analysisCache/${compilationAnalysisCacheKey(request)}`, "resultJson");
}

export async function finalizeCompilationAnalysisCache(request: CompilationRequest, candidate: CompilationResult): Promise<CompilationResult> {
  const accessToken = await gcpToken();
  const path = `analysisCache/${compilationAnalysisCacheKey(request)}`;
  const created = await writeDocumentIfAbsent(accessToken, path, {
    compilationVersion: COMPILATION_VERSION,
    createdAt: new Date().toISOString(),
    resultJson: JSON.stringify(candidate)
  });
  if (created) return candidate;
  return await readCachedJson<CompilationResult>(accessToken, path, "resultJson") || candidate;
}

export function sanitizeSetupDecisions(request: CompilationRequest, actorUid: string) {
  const allowed = new Set(["agreement_details_applied", "reporting_period_applied", "agreement_workflow_applied"]);
  return (request.setupDecisions || []).slice(-10).flatMap((decision) => {
    if (!allowed.has(decision.action)) return [];
    const timestamp = Number.isFinite(Date.parse(decision.at)) ? decision.at : new Date().toISOString();
    return [{
      at: timestamp,
      actorUid,
      action: decision.action,
      detail: String(decision.detail || "").trim().slice(0, 500),
      sourceName: safeName(String(decision.sourceName || "Award agreement")),
      ...(decision.previousGrantName ? { previousGrantName: String(decision.previousGrantName).trim().slice(0, 240) } : {}),
      ...(decision.previousReportingPeriod ? { previousReportingPeriod: String(decision.previousReportingPeriod).trim().slice(0, 160) } : {}),
      ...(decision.selectedObligationId ? { selectedObligationId: String(decision.selectedObligationId).trim().slice(0, 120) } : {})
    }];
  });
}

export async function listReports(user: AuthenticatedUser): Promise<SavedReportSummary[]> {
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/reports?pageSize=50&orderBy=updatedAt%20desc`, await gcpToken());
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Saved reports could not be loaded (${response.status}).`);
  const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> };
  // Firestore report documents intentionally retain source, result, manifest,
  // and audit payloads for the owned-report workflow. A list response is not
  // an owned-report read: expose only the stable summary contract so an MCP
  // discovery call can never fan out full document contents.
  return (body.documents || []).map((document) => projectSavedReportSummary(decodeFields(document.fields || {})));
}

/** A strict allowlist used by every report-list caller. Keep it separate from
 * owned-report reads: source/result/audit JSON belongs only on the single
 * report endpoints after ownership has been checked. */
export function projectSavedReportSummary(record: Record<string, unknown>): SavedReportSummary {
  return {
    id: String(record.id || ""),
    organizationName: String(record.organizationName || ""),
    grantName: String(record.grantName || ""),
    reportingPeriod: String(record.reportingPeriod || ""),
    status: record.status === "ready" ? "ready" : "review_required",
    createdAt: String(record.createdAt || ""),
    updatedAt: String(record.updatedAt || ""),
    sourceCount: finiteNumber(record.sourceCount),
    evidenceCoveragePercent: finiteNumber(record.evidenceCoveragePercent),
    unresolvedItems: finiteNumber(record.unresolvedItems)
  };
}

export async function deleteReport(user: AuthenticatedUser, reportId: string) {
  const record = await readOwnedReportRecord(user, reportId);
  const sources = persistedSources(record.existing);
  for (const source of sources) await deleteObject(record.accessToken, source.objectName);
  await deleteAnalysisManifestHistory(record.accessToken, record.path);
  const response = await authorizedFetch(`${firestoreBase}/${record.path}`, record.accessToken, { method: "DELETE" });
  if (!response.ok && response.status !== 404) throw new Error(`Saved report could not be deleted (${response.status}).`);
  return { reportId, deleted: true };
}

async function deleteAnalysisManifestHistory(accessToken: string, reportPath: string) {
  const response = await authorizedFetch(`${firestoreBase}/${reportPath}/analyses?pageSize=100`, accessToken);
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`Analysis manifest history could not be enumerated for cleanup (${response.status}).`);
  const body = await response.json() as { documents?: Array<{ name?: string }> };
  for (const document of body.documents || []) {
    const relative = document.name?.split("/documents/")[1];
    if (!relative?.startsWith(`${reportPath}/analyses/`)) continue;
    const deleted = await authorizedFetch(`${firestoreBase}/${relative}`, accessToken, { method: "DELETE" });
    if (!deleted.ok && deleted.status !== 404) throw new Error(`Analysis manifest history could not be cleaned up (${deleted.status}).`);
  }
}

export async function saveReview(user: AuthenticatedUser, reportId: string, itemId: string, resolution: "resolved" | "not_applicable" = "resolved") {
  if (!/^report_[a-f0-9]{32}$/.test(reportId)) throw new Error("Invalid report identifier.");
  const accessToken = await gcpToken();
  const path = `organizations/org_${user.uid}/reports/${reportId}`;
  const existingResponse = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!existingResponse.ok) throw new Error("Saved report was not found.");
  const existing = decodeFields(((await existingResponse.json()) as { fields: Record<string, FirestoreValue> }).fields);
  if (existing.ownerUid !== user.uid || !existing.resultJson) throw new Error("Saved report was not found.");
  const sources = persistedSources(existing);
  const current = await reconcilePersistedResult(existing, JSON.parse(String(existing.resultJson)) as CompilationResult, accessToken);
  const reviewed = applyBoundedReviewDecision(current, itemId, resolution);
  const result = refreshEvidenceWorkflow(existing, sources, reviewed);
  const now = new Date().toISOString();
  const priorAudit = JSON.parse(String(existing.auditJson || "[]")) as unknown[];
  const requestLike = reportRequest(existing, sources);
  const finalized = withAnalysisManifest(reportId, requestLike, result, sources, now);
  const summary = summarize(reportId, requestLike, finalized.result, String(existing.createdAt), now, Number(existing.sourceCount || 0));
  await writeDocument(accessToken, path, {
    ...existing,
    ...summary,
    resultJson: JSON.stringify(finalized.result),
    manifestJson: JSON.stringify(finalized.manifest),
    auditJson: JSON.stringify([...priorAudit, { at: now, actorUid: user.uid, action: "review_confirmed", itemId, resolution }])
  });
  await persistAnalysisManifest(accessToken, path, finalized.manifest, parseAnalysisManifest(existing.manifestJson));
  return { reportId, report: summary, result: finalized.result, sources: publicSources(sources), manifest: finalized.manifest };
}

export function applyBoundedReviewDecision(result: CompilationResult, itemId: string, resolution: "resolved" | "not_applicable" = "resolved") {
  const programId = itemId.startsWith("program-") ? itemId.slice("program-".length) : "";
  const programCheck = programId ? result.programChecks?.find((check) => check.id === programId) : undefined;
  const qualityCheck = result.qualityChecks.find((check) => check.id === itemId);
  const finding = result.validation.findings.find((item) => item.id === itemId);
  if (programCheck && (programCheck.resolution !== "open" || programCheck.severity === "info")) throw new Error("This report item no longer requires review.");
  if (!programCheck && qualityCheck?.status !== "review" && finding?.verdict !== "review") throw new Error("This report item is not an open review decision.");

  const useEvidenceBackedValue = resolution === "resolved" && programCheck?.type === "data_conflict" && programCheck.evidenceBackedValue;
  const narrativeId = programCheck ? `evidence-backed-${programCheck.id}` : "";
  const evidenceSource = programCheck?.sources.at(-1);
  const narrative = useEvidenceBackedValue && evidenceSource
    ? [...result.narrative.filter((statement) => statement.id !== narrativeId), {
        id: narrativeId,
        text: `${result.grantProfile.granteeName?.value || "The organization"} completed ${programCheck.evidenceBackedValue} housing stability assessments during the reporting period.`,
        evidenceType: "source_fact" as const,
        source: evidenceSource,
        status: "verified" as const
      }]
    : result.narrative;
  return {
    ...result,
    narrative,
    qualityChecks: result.qualityChecks.map((check) => check.id === itemId && check.status === "review"
      ? { ...check, status: "passed" as const, required: programCheck ? false : check.required, detail: `${check.detail} Reviewed and confirmed by the signed-in user.` }
      : check),
    validation: {
      ...result.validation,
      findings: result.validation.findings.map((item) => item.id === itemId && item.verdict === "review"
        ? { ...item, verdict: "source_matched" as const, reason: `${item.reason} A professional reviewer confirmed this item.` }
        : item)
    },
    programChecks: result.programChecks?.map((check) => check.id === programId ? { ...check, resolution } : check)
  };
}

export async function addSupportingEvidence(user: AuthenticatedUser, reportId: string, files: CompilerFile[], replaceEvidenceId?: string): Promise<PersistedCompilationResponse> {
  const reconciliationStartedAt = Date.now();
  validateEvidenceFiles(files);
  if (replaceEvidenceId && !isEvidenceId(replaceEvidenceId)) throw new Error("Invalid evidence identifier.");
  const record = await readOwnedReportRecord(user, reportId);
  const priorResult = await reconcilePersistedResult(record.existing, JSON.parse(String(record.existing.resultJson)) as CompilationResult, record.accessToken);
  const priorSources = persistedSources(record.existing);
  const priorEvidence = (priorResult.evidenceFiles || []).filter((file) => file.id !== replaceEvidenceId);
  const remainingSources = sourcesAfterEvidenceReplacement(priorSources, replaceEvidenceId);
  const incomingIds = files.flatMap((file) => file.evidenceId ? [file.evidenceId] : []);
  if (new Set(incomingIds).size !== incomingIds.length || incomingIds.some((id) => priorEvidence.some((file) => file.id === id))) throw new Error("Each supporting evidence file must have a unique identifier.");
  const maxFiles = configuredPositiveInteger("EVIDENCE_MAX_FILES", MAX_EVIDENCE_FILES);
  const maxBytes = configuredPositiveInteger("EVIDENCE_MAX_TOTAL_BYTES", MAX_EVIDENCE_TOTAL_BYTES);
  if (priorEvidence.length + files.length > maxFiles) throw new Error(`A report can contain up to ${maxFiles} supporting evidence files.`);
  const aggregateBytes = priorEvidence.reduce((sum, file) => sum + file.size, 0) + files.reduce((sum, file) => sum + file.size, 0);
  if (aggregateBytes > maxBytes) throw new Error(`Supporting evidence exceeds the report's configured aggregate upload limit.`);

  const analyzed = normalizeSupportingEvidenceFiles(await analyzeSupportingEvidenceCached(record.accessToken, files, priorResult));
  const mergedEvidence = [...priorEvidence, ...analyzed];
  const uploadedSources = await Promise.all(files.map(async (file, index) => {
    const evidence = analyzed[index];
    const objectName = `org_${user.uid}/reports/${reportId}/sources/supportingEvidence-${safeEvidenceId(evidence.id)}-${safeName(file.name)}`;
    await uploadObject(record.accessToken, objectName, file);
    return evidenceSourceRecord(file, evidence, objectName);
  }));
  const now = new Date().toISOString();
  const sourceRecords = [...remainingSources, ...uploadedSources];
  assertCoreSourceBindingsPreserved(priorSources, sourceRecords);
  const updatedResult = refreshEvidenceWorkflow(record.existing, sourceRecords, {
    ...applyEvidenceMatches(priorResult, mergedEvidence),
    analysisMetrics: {
      ...(priorResult.analysisMetrics || { analysisDurationMs: 0, parserDurationMs: 0, llmDurationMs: 0, evidenceReconciliationDurationMs: 0 }),
      evidenceReconciliationDurationMs: Date.now() - reconciliationStartedAt
    }
  });
  const authoritativeSources = synchronizeEvidenceSourceState(sourceRecords, updatedResult.evidenceFiles || []);
  const requestLike = reportRequest(record.existing, authoritativeSources);
  const finalized = withAnalysisManifest(reportId, requestLike, updatedResult, authoritativeSources, now);
  const summary = summarize(reportId, requestLike, finalized.result, String(record.existing.createdAt), now, authoritativeSources.length);
  const audit = JSON.parse(String(record.existing.auditJson || "[]")) as unknown[];
  await writeDocument(record.accessToken, record.path, {
    ...record.existing,
    ...summary,
    resultJson: JSON.stringify(finalized.result),
    manifestJson: JSON.stringify(finalized.manifest),
    sourcesJson: JSON.stringify(authoritativeSources),
    auditJson: JSON.stringify([...audit, { at: now, actorUid: user.uid, action: replaceEvidenceId ? "evidence_replaced" : "evidence_added", evidenceIds: analyzed.map((item) => item.id) }])
  });
  await persistAnalysisManifest(record.accessToken, record.path, finalized.manifest, parseAnalysisManifest(record.existing.manifestJson));
  const replacedSource = priorSources.find((source) => source.evidenceId === replaceEvidenceId);
  if (replacedSource?.objectName) await deleteObject(record.accessToken, replacedSource.objectName);
  return { reportId, report: summary, result: finalized.result, sources: publicSources(authoritativeSources), manifest: finalized.manifest };
}

export async function removeSupportingEvidence(user: AuthenticatedUser, reportId: string, evidenceId: string): Promise<PersistedCompilationResponse> {
  if (!isEvidenceId(evidenceId)) throw new Error("Invalid evidence identifier.");
  const record = await readOwnedReportRecord(user, reportId);
  const priorResult = await reconcilePersistedResult(record.existing, JSON.parse(String(record.existing.resultJson)) as CompilationResult, record.accessToken);
  const priorSources = persistedSources(record.existing);
  const removedSource = priorSources.find((source) => source.evidenceId === evidenceId);
  if (!removedSource) throw new Error("Supporting evidence file was not found.");
  const sourceRecords = priorSources.filter((source) => !(source.role === "supportingEvidence" && source.evidenceId === evidenceId));
  assertCoreSourceBindingsPreserved(priorSources, sourceRecords);
  const evidenceFiles = (priorResult.evidenceFiles || []).filter((file) => file.id !== evidenceId);
  const updatedResult = refreshEvidenceWorkflow(record.existing, sourceRecords, applyEvidenceMatches(priorResult, evidenceFiles));
  const authoritativeSources = synchronizeEvidenceSourceState(sourceRecords, updatedResult.evidenceFiles || []);
  const now = new Date().toISOString();
  const requestLike = reportRequest(record.existing, authoritativeSources);
  const finalized = withAnalysisManifest(reportId, requestLike, updatedResult, authoritativeSources, now);
  const summary = summarize(reportId, requestLike, finalized.result, String(record.existing.createdAt), now, authoritativeSources.length);
  const audit = JSON.parse(String(record.existing.auditJson || "[]")) as unknown[];
  await writeDocument(record.accessToken, record.path, {
    ...record.existing,
    ...summary,
    resultJson: JSON.stringify(finalized.result),
    manifestJson: JSON.stringify(finalized.manifest),
    sourcesJson: JSON.stringify(authoritativeSources),
    auditJson: JSON.stringify([...audit, { at: now, actorUid: user.uid, action: "evidence_removed", evidenceId }])
  });
  await persistAnalysisManifest(record.accessToken, record.path, finalized.manifest, parseAnalysisManifest(record.existing.manifestJson));
  await deleteObject(record.accessToken, removedSource.objectName);
  return { reportId, report: summary, result: finalized.result, sources: publicSources(authoritativeSources), manifest: finalized.manifest };
}

export async function confirmEvidenceMatch(user: AuthenticatedUser, reportId: string, evidenceId: string, targetId: string): Promise<PersistedCompilationResponse> {
  if (!isEvidenceId(evidenceId) || !targetId.trim()) throw new Error("Invalid evidence match.");
  const record = await readOwnedReportRecord(user, reportId);
  const priorResult = await reconcilePersistedResult(record.existing, JSON.parse(String(record.existing.resultJson)) as CompilationResult, record.accessToken);
  const sources = persistedSources(record.existing);
  let found = false;
  const evidenceFiles = (priorResult.evidenceFiles || []).map((file) => {
    if (file.id !== evidenceId) return file;
    return {
      ...file,
      relevance: "matched" as const,
      matches: file.matches.map((match) => {
        if (match.targetId !== targetId) return match;
        found = true;
        return { ...match, status: "matched" as const, confirmedByUser: true };
      })
    };
  });
  if (!found) throw new Error("Suggested evidence match was not found.");
  const confirmedFile = evidenceFiles.find((file) => file.id === evidenceId)!;
  const updatedSources = sources.map((source) => source.evidenceId === evidenceId ? { ...source, relevance: confirmedFile.relevance, evidenceMatches: confirmedFile.matches } : source);
  const updatedResult = refreshEvidenceWorkflow(record.existing, updatedSources, applyEvidenceMatches(priorResult, evidenceFiles));
  const authoritativeSources = synchronizeEvidenceSourceState(updatedSources, updatedResult.evidenceFiles || []);
  const now = new Date().toISOString();
  const requestLike = reportRequest(record.existing, authoritativeSources);
  const finalized = withAnalysisManifest(reportId, requestLike, updatedResult, authoritativeSources, now);
  const summary = summarize(reportId, requestLike, finalized.result, String(record.existing.createdAt), now, authoritativeSources.length);
  const audit = JSON.parse(String(record.existing.auditJson || "[]")) as unknown[];
  await writeDocument(record.accessToken, record.path, {
    ...record.existing,
    ...summary,
    resultJson: JSON.stringify(finalized.result),
    manifestJson: JSON.stringify(finalized.manifest),
    sourcesJson: JSON.stringify(authoritativeSources),
    auditJson: JSON.stringify([...audit, { at: now, actorUid: user.uid, action: "evidence_match_confirmed", evidenceId, targetId }])
  });
  await persistAnalysisManifest(record.accessToken, record.path, finalized.manifest, parseAnalysisManifest(record.existing.manifestJson));
  return { reportId, report: summary, result: finalized.result, sources: publicSources(authoritativeSources), manifest: finalized.manifest };
}

export async function saveGtmDailyScan(scan: DailySocialScan, options: { preservePriorReviewState?: boolean } = {}) {
  const prior = await readGtmDailyScan();
  const priorStatus = new Map((prior?.items || []).map((item) => [item.id, item.status]));
  const preservePriorReviewState = options.preservePriorReviewState !== false;
  const currentIds = new Set(scan.items.map((item) => item.id));
  const retainedResearch = (prior?.items || []).filter((item) => item.id.startsWith("scanner-social-") && !currentIds.has(item.id));
  const items = [...scan.items, ...retainedResearch];
  const merged: DailySocialScan = {
    ...scan,
    items: items.map((item) => ({ ...item, status: preservePriorReviewState ? (priorStatus.get(item.id) || item.status) : item.status })),
    itemsRespondedSkipped: items.filter((item) => ["RESPONDED", "SKIPPED"].includes((preservePriorReviewState ? priorStatus.get(item.id) : item.status) || "")).length
  };
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/daily-social", {
    generatedAt: merged.generatedAt,
    itemCount: merged.items.length,
    scanJson: JSON.stringify(merged)
  });
  return merged;
}

export async function readGtmDailyScan(): Promise<DailySocialScan | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/daily-social`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Daily GTM signals could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  if (!record.scanJson) return null;
  return JSON.parse(String(record.scanJson)) as DailySocialScan;
}

/** Human review state is canonical and survives the next social scan. */
export async function updateGtmDailySocialItem(id: string, status: "RESPONDED" | "SKIPPED") {
  const scan = await readGtmDailyScan();
  if (!scan) throw new Error("No saved Social scan is available.");
  const found = scan.items.some((item) => item.id === id);
  if (!found) throw new Error("The Social item is not part of the current saved scan.");
  const updated = { ...scan, items: scan.items.map((item) => item.id === id ? { ...item, status } : item) };
  return saveGtmDailyScan(updated, { preservePriorReviewState: false });
}

export async function saveReliabilityCanaryResult(result: ReliabilityCanaryResult) {
  const accessToken = await gcpToken();
  const record = {
    runId: result.runId,
    status: result.status,
    completedAt: result.completedAt,
    deploymentRevision: result.deploymentRevision,
    canaryJson: JSON.stringify(result)
  };
  await writeDocument(accessToken, `reliability/canary/runs/${safeDocumentId(result.runId)}`, record);
  await writeDocument(accessToken, "reliability/canary", record);
  return result;
}

export async function saveReliabilityDriftEvents(events: AnalysisDriftEvent[]) {
  if (!events.length) return [];
  const accessToken = await gcpToken();
  const recordedAt = new Date().toISOString();
  await Promise.all(events.map((event) => writeDocument(accessToken, `reliability/canary/driftEvents/${safeDocumentId(event.id)}`, {
    id: event.id,
    level: event.level,
    field: event.field,
    recordedAt,
    eventJson: JSON.stringify(event)
  })));
  return events;
}

export async function readLatestReliabilityCanary(): Promise<ReliabilityCanaryResult | null> {
  const response = await authorizedFetch(`${firestoreBase}/reliability/canary`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Reliability state could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  return parseCanaryResult(record.canaryJson);
}

export async function readReliabilityDashboard(): Promise<ReliabilityDashboardSnapshot> {
  const accessToken = await gcpToken();
  const [latest, runs, drift, incidents, lastKnownGood] = await Promise.all([
    readLatestReliabilityCanary(),
    queryReliabilityCollection<ReliabilityCanaryResult>(accessToken, "reliability/canary/runs?pageSize=20&orderBy=completedAt%20desc", "canaryJson"),
    queryReliabilityCollection<AnalysisDriftEvent>(accessToken, "reliability/canary/driftEvents?pageSize=20&orderBy=recordedAt%20desc", "eventJson"),
    queryReliabilityCollection<ReliabilityIncident>(accessToken, "reliability/canary/incidents?pageSize=50&orderBy=updatedAt%20desc", "incidentJson"),
    readLastKnownGoodRelease()
  ]);
  const environment = applicationEnvironment();
  const currentApplicationRevision = applicationRevision();
  const currentDeploymentRevision = deploymentRevision();
  const activeIncidents = incidents.filter((incident) => ["open", "unknown"].includes(incident.finalStatus));
  const escalatedIncidents = incidents.filter((incident) => incident.finalStatus === "escalated");
  const latestMatchesCurrentRelease = Boolean(latest && latest.environment === environment && latest.applicationRevision === currentApplicationRevision && latest.deploymentRevision === currentDeploymentRevision);
  const latestFresh = Boolean(latest && Number.isFinite(Date.parse(latest.completedAt)) && Date.now() - Date.parse(latest.completedAt) <= 36 * 60 * 60 * 1000);
  const overallHealth = !latest || !latestMatchesCurrentRelease || !latestFresh ? "unknown" : latest.status === "healthy" && (activeIncidents.length || escalatedIncidents.length) ? "degraded" : latest.status;
  return {
    environment,
    applicationRevision: currentApplicationRevision,
    deploymentRevision: currentDeploymentRevision,
    overallHealth,
    latestCanary: latest,
    lastSuccessfulCanary: runs.find((run) => run.status === "healthy")?.completedAt || null,
    recentDriftEvents: drift,
    recentDeployments: [...new Set(runs.map((run) => run.deploymentRevision).filter(Boolean))].slice(0, 10),
    activeIncidents,
    escalatedIncidents,
    lastKnownGood
  };
}

export async function saveReliabilityIncident(incident: ReliabilityIncident) {
  await writeDocument(await gcpToken(), `reliability/canary/incidents/${safeDocumentId(incident.incidentId)}`, {
    incidentId: incident.incidentId,
    lifecycle: incident.lifecycle,
    severity: incident.severity,
    updatedAt: incident.updatedAt,
    incidentJson: JSON.stringify(incident)
  });
  return incident;
}

export async function saveLastKnownGoodRelease(release: LastKnownGoodRelease) {
  await writeDocument(await gcpToken(), "reliability/last-known-good", {
    recordedAt: release.recordedAt,
    deploymentRevision: release.deploymentRevision,
    releaseJson: JSON.stringify(release)
  });
  return release;
}

export async function readLastKnownGoodRelease(): Promise<LastKnownGoodRelease | null> {
  const response = await authorizedFetch(`${firestoreBase}/reliability/last-known-good`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Last-known-good release could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.releaseJson ? JSON.parse(String(record.releaseJson)) as LastKnownGoodRelease : null; }
  catch { return null; }
}

export async function saveReliabilityArtifact(runId: string, kind: string, value: unknown) {
  const accessToken = await gcpToken();
  const objectName = `reliability/canary/${safeDocumentId(runId)}/${safeName(kind)}.json`;
  const body = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  const response = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(objectName)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body
  });
  if (!response.ok) throw new Error(`Reliability diagnostic artifact could not be stored (${response.status}).`);
  return objectName;
}

export async function checkReliabilityDependencies() {
  const startedAt = Date.now();
  try {
    const accessToken = await gcpToken();
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    const [firestore, storage, modelProvider] = await Promise.all([
      authorizedFetch(`${firestoreBase}/reliability/canary`, accessToken),
      authorizedFetch(`https://storage.googleapis.com/storage/v1/b/${bucket}/o?maxResults=1&fields=kind`, accessToken),
      apiKey
        ? fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) })
        : Promise.resolve(null)
    ]);
    const firestoreReachable = firestore.ok || firestore.status === 404;
    const storageReachable = storage.ok;
    const modelReachable = Boolean(modelProvider?.ok);
    return {
      status: firestoreReachable && storageReachable && modelReachable ? "healthy" : "unhealthy",
      firestore: firestoreReachable ? "reachable" : `error_${firestore.status}`,
      storage: storageReachable ? "reachable" : `error_${storage.status}`,
      modelProvider: modelProvider ? modelReachable ? "reachable" : `error_${modelProvider.status}` : "not_configured",
      durationMs: Date.now() - startedAt
    };
  } catch (error) {
    return { status: "unknown", firestore: "unknown", storage: "unknown", durationMs: Date.now() - startedAt, errorCategory: error instanceof Error ? error.name : "unknown_error" };
  }
}

export async function saveGtmAwardScan(scan: AwardDiscoveryScan) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/daily-awards", {
    generatedAt: scan.generatedAt,
    itemCount: scan.opportunities.length,
    scanStatus: scan.scanStatus,
    lastSuccessfulScanAt: scan.lastSuccessfulScanAt,
    source: scan.source,
    newAwardCount: scan.newAwardCount,
    duplicateCount: scan.duplicateCount,
    futureDatedCount: scan.futureDatedCount || 0,
    errorCount: scan.errorCount,
    scanJson: JSON.stringify(scan)
  });
  return scan;
}

export async function readGtmAwardScan(): Promise<AwardDiscoveryScan | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/daily-awards`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Daily GTM award signals could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  if (!record.scanJson) return null;
  return JSON.parse(String(record.scanJson)) as AwardDiscoveryScan;
}

/** Durable, bounded public Direct discovery. Raw evidence stays attached to each opportunity. */
export async function saveGtmDirectDiscoveryScan(scan: DirectDiscoveryScan) {
  const accessToken = await gcpToken();
  const existing = await readGtmDirectDiscoveryScan();
  const known = new Map((existing?.opportunities || []).map((opportunity) => [opportunity.id, opportunity]));
  for (const opportunity of scan.opportunities) known.set(opportunity.id, opportunity);
  const persisted: DirectDiscoveryScan = { ...scan, opportunities: [...known.values()].sort((left, right) => String(right.observedAt).localeCompare(String(left.observedAt))).slice(0, 250) };
  await writeDocument(accessToken, "gtm/direct-discovery", { generatedAt: persisted.generatedAt, itemCount: persisted.opportunities.length, scanJson: JSON.stringify(persisted) });
  return persisted;
}

export async function readGtmDirectDiscoveryScan(): Promise<DirectDiscoveryScan | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/direct-discovery`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Direct discovery state could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.scanJson ? JSON.parse(String(record.scanJson)) as DirectDiscoveryScan : null; }
  catch { return null; }
}

/** Durable public Partner research candidates. These are research only until
 * the normal canonical contact and suppression gates approve them. */
export async function saveGtmPartnerDiscoveryScan(scan: PartnerDiscoveryScan) {
  const accessToken = await gcpToken();
  const existing = await readGtmPartnerDiscoveryScan();
  const known = new Map((existing?.opportunities || []).map((opportunity) => [opportunity.id, opportunity]));
  for (const opportunity of scan.opportunities) known.set(opportunity.id, opportunity);
  const persisted: PartnerDiscoveryScan = { ...scan, opportunities: [...known.values()].sort((left, right) => right.observedAt.localeCompare(left.observedAt)).slice(0, 250) };
  await writeDocument(accessToken, "gtm/partner-discovery", { generatedAt: persisted.generatedAt, itemCount: persisted.opportunities.length, scanJson: JSON.stringify(persisted) });
  return persisted;
}

export async function readGtmPartnerDiscoveryScan(): Promise<PartnerDiscoveryScan | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/partner-discovery`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Partner discovery state could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.scanJson ? JSON.parse(String(record.scanJson)) as PartnerDiscoveryScan : null; }
  catch { return null; }
}

/** Idempotent organization-only storage. It cannot call an enrichment or delivery provider. */
export async function importGtmChannelSeeds(seeds: readonly ChannelSeedRecord[]) {
  const accessToken = await gcpToken();
  const existing = new Map((await listGtmChannelSeeds()).map((seed) => [seed.id, seed]));
  let imported = 0; let duplicate = 0; let upgraded = 0;
  for (const seed of seeds) {
    const created = await writeDocumentIfAbsent(accessToken, `gtm/channel-seeds/records/${safeChannelSeedDocumentId(seed.id)}`, {
      importedAt: seed.importedAt, segment: seed.segment, lifecycle: seed.lifecycle, recordJson: JSON.stringify(seed)
    });
    if (created) imported += 1;
    else {
      const prior = existing.get(seed.id);
      const canUpgrade = prior?.lifecycle === "DISCOVERED" && Boolean(seed.organizationDomain) && seed.sourceUrl !== "https://chatgpt.com/share/6a913e29-1c68-83ed-acc3-8c6e00423acb?ogimg=plain";
      if (canUpgrade) {
        await writeDocument(accessToken, `gtm/channel-seeds/records/${safeChannelSeedDocumentId(seed.id)}`, { importedAt: prior!.importedAt, segment: seed.segment, lifecycle: seed.lifecycle, recordJson: JSON.stringify({ ...seed, importedAt: prior!.importedAt }) });
        upgraded += 1;
      } else duplicate += 1;
    }
  }
  return { imported, duplicate, upgraded, total: seeds.length };
}

export const GTM_HISTORICAL_PROJECTION_LIMIT = 10_000;

/**
 * Lists the complete bounded channel-seed collection. Firestore limits a
 * collection page to 100 documents; treating that page as the full queue
 * silently stranded later scanner/discovery rows from validation, enrichment,
 * and canonical projection once the queue crossed 100 records.
 */
export async function listGtmChannelSeeds(limit = GTM_HISTORICAL_PROJECTION_LIMIT): Promise<ChannelSeedRecord[]> {
  const accessToken = await gcpToken();
  const maximum = Math.max(1, Math.min(Math.floor(limit), GTM_HISTORICAL_PROJECTION_LIMIT));
  const seeds: ChannelSeedRecord[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const remaining = maximum - seeds.length;
    const query = new URLSearchParams({ pageSize: String(Math.min(remaining, 100)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/channel-seeds/records?${query}`, accessToken);
    if (response.status === 404) return seeds;
    if (!response.ok) throw new Error(`GTM channel seeds could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (seeds.length >= maximum) break;
      const value = decodeFields(document.fields || {}).recordJson;
      try { if (value) seeds.push(JSON.parse(String(value)) as ChannelSeedRecord); }
      catch { /* A malformed historical document remains skipped, as before. */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || seeds.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("GTM channel-seed pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (seeds.length < maximum);
  return seeds;
}

/** Retains only safe organization-seed lifecycle data; provider contact data
 * stays in Instantly until independently verified and reconciled. */
export async function saveGtmChannelSeed(seed: ChannelSeedRecord): Promise<ChannelSeedRecord> {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `gtm/channel-seeds/records/${safeChannelSeedDocumentId(seed.id)}`, {
    importedAt: seed.importedAt, segment: seed.segment, lifecycle: seed.lifecycle,
    enrichmentResourceId: seed.enrichmentResourceId || "", enrichmentOperationId: seed.enrichmentOperationId || "", enrichmentBackgroundJobId: seed.enrichmentBackgroundJobId || "", enrichmentJobId: seed.enrichmentJobId || "", enrichmentProviderStatus: seed.enrichmentProviderStatus || "", enrichmentSubmittedAt: seed.enrichmentSubmittedAt || "", enrichmentLastCheckedAt: seed.enrichmentLastCheckedAt || "", enrichmentAttemptCount: seed.enrichmentAttemptCount || 0, enrichmentLastProviderError: seed.enrichmentLastProviderError || "", enrichmentAccessRecoveryVersion: seed.enrichmentAccessRecoveryVersion || "", enrichmentTerminalAt: seed.enrichmentTerminalAt || "", enrichmentUpdatedAt: seed.enrichmentUpdatedAt || "",
    recordJson: JSON.stringify(seed)
  });
  return seed;
}

export interface McpOauthClientRecord {
  clientId: string;
  redirectUris: string[];
  createdAt: string;
}

export interface McpOauthAuthorizationRecord {
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  scopes: string[];
  user: AuthenticatedUser;
  createdAt: string;
  expiresAt: string;
}

export interface McpOauthAccessTokenRecord {
  tokenHash: string;
  clientId: string;
  resource: string;
  scopes: string[];
  user: AuthenticatedUser;
  createdAt: string;
  expiresAt: string;
}

/** Refresh tokens are opaque, hashed at rest, audience-bound, and single-use
 * on rotation. They deliberately retain the OAuth user snapshot so a refresh
 * never needs to recover a Firebase bearer token. */
export interface McpOauthRefreshTokenRecord {
  tokenHash: string;
  clientId: string;
  resource: string;
  scopes: string[];
  user: AuthenticatedUser;
  createdAt: string;
  expiresAt: string;
}

export async function saveMcpOauthClient(record: McpOauthClientRecord) {
  const accessToken = await gcpToken();
  const created = await writeDocumentIfAbsent(accessToken, `mcp/oauth-clients/records/${safeDocumentId(record.clientId)}`, { clientJson: JSON.stringify(record), createdAt: record.createdAt });
  return created;
}

export async function readMcpOauthClient(clientId: string): Promise<McpOauthClientRecord | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/mcp/oauth-clients/records/${safeDocumentId(clientId)}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`MCP OAuth client could not be loaded (${response.status}).`);
  try {
    const parsed = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).clientJson || "")) as McpOauthClientRecord;
    return typeof parsed.clientId === "string" && Array.isArray(parsed.redirectUris) ? parsed : null;
  } catch { return null; }
}

export async function saveMcpOauthAuthorization(record: McpOauthAuthorizationRecord) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `mcp/oauth-authorizations/records/${safeDocumentId(record.codeHash)}`, { authorizationJson: JSON.stringify(record), expiresAt: record.expiresAt, createdAt: record.createdAt });
}

export async function consumeMcpOauthAuthorization(codeHash: string): Promise<McpOauthAuthorizationRecord | null> {
  const accessToken = await gcpToken();
  const path = `mcp/oauth-authorizations/records/${safeDocumentId(codeHash)}`;
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`MCP OAuth authorization could not be loaded (${response.status}).`);
  let record: McpOauthAuthorizationRecord;
  try { record = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).authorizationJson || "")) as McpOauthAuthorizationRecord; }
  catch { return null; }
  if (!record?.codeHash || Date.parse(record.expiresAt) <= Date.now()) return null;
  // Firestore's create precondition makes an authorization code single-use
  // across Cloud Run instances without deleting immutable auth evidence.
  const redeemed = await writeDocumentIfAbsent(accessToken, `mcp/oauth-redemptions/records/${safeDocumentId(codeHash)}`, { codeHash, redeemedAt: new Date().toISOString(), clientId: record.clientId });
  return redeemed ? record : null;
}

export async function saveMcpOauthAccessToken(record: McpOauthAccessTokenRecord) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `mcp/oauth-tokens/records/${safeDocumentId(record.tokenHash)}`, { tokenJson: JSON.stringify(record), expiresAt: record.expiresAt, createdAt: record.createdAt });
}

export async function readMcpOauthAccessToken(tokenHash: string): Promise<McpOauthAccessTokenRecord | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/mcp/oauth-tokens/records/${safeDocumentId(tokenHash)}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`MCP OAuth token could not be loaded (${response.status}).`);
  try {
    const parsed = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).tokenJson || "")) as McpOauthAccessTokenRecord;
    return parsed?.tokenHash && Date.parse(parsed.expiresAt) > Date.now() ? parsed : null;
  } catch { return null; }
}

export async function saveMcpOauthRefreshToken(record: McpOauthRefreshTokenRecord) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `mcp/oauth-refresh-tokens/records/${safeDocumentId(record.tokenHash)}`, { tokenJson: JSON.stringify(record), expiresAt: record.expiresAt, createdAt: record.createdAt });
}

export async function consumeMcpOauthRefreshToken(tokenHash: string): Promise<McpOauthRefreshTokenRecord | null> {
  const accessToken = await gcpToken();
  const path = `mcp/oauth-refresh-tokens/records/${safeDocumentId(tokenHash)}`;
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`MCP OAuth refresh token could not be loaded (${response.status}).`);
  let record: McpOauthRefreshTokenRecord;
  try { record = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).tokenJson || "")) as McpOauthRefreshTokenRecord; }
  catch { return null; }
  if (!record?.tokenHash || Date.parse(record.expiresAt) <= Date.now()) return null;
  // Rotation is an immutable compare-and-set boundary: a retry of an already
  // redeemed refresh token must reauthorize rather than mint a second pair.
  const redeemed = await writeDocumentIfAbsent(accessToken, `mcp/oauth-refresh-redemptions/records/${safeDocumentId(tokenHash)}`, { tokenHash, redeemedAt: new Date().toISOString(), clientId: record.clientId });
  return redeemed ? record : null;
}

/**
 * A SuperSearch request can create provider-side work even when the HTTP
 * response is lost.  This immutable, seed-and-generation scoped claim is the
 * pre-write boundary for that operation: a scheduler replay must reconcile or
 * advance the configured recovery generation, never submit the same
 * organization a second time just because a prior response was ambiguous.
 */
export async function reserveGtmChannelSeedEnrichmentSubmission(input: { seedId: string; segment: "DIRECT" | "PARTNER"; recoveryVersion: string; provider: "instantly_supersearch" }) {
  const accessToken = await gcpToken();
  const id = `seed_enrichment_${createHash("sha256").update(`${input.seedId}:${input.recoveryVersion}:${input.provider}`).digest("hex").slice(0, 40)}`;
  const createdAt = new Date().toISOString();
  const created = await writeDocumentIfAbsent(accessToken, `gtm/channel-seed-enrichment-submissions/records/${safeDocumentId(id)}`, {
    id,
    seedId: input.seedId,
    segment: input.segment,
    recoveryVersion: input.recoveryVersion,
    provider: input.provider,
    createdAt
  });
  return { acquired: created, id, createdAt };
}

export async function saveGtmInventoryAutopilot(snapshot: InventoryAutopilotSnapshot) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/inventory-autopilot", { generatedAt: snapshot.generatedAt, stateJson: JSON.stringify(snapshot) });
  return snapshot;
}

export interface GtmScannerImportReceipt {
  id: string;
  batchId: string;
  sourceFileId: string;
  socialEvidenceAdded?: number;
  /** Separate from organization rows: explicitly identified, recent social
   * organizations inserted only as DISCOVERED validation candidates. */
  socialCandidatesCreated?: number;
  socialCandidateDuplicate?: number;
  socialCandidateRecordIds?: string[];
  contentHash: string;
  processedAt: string;
  accepted: number;
  duplicate: number;
  rejected: number;
  pending: number;
  canonicalRecordIds: string[];
  errors: Array<{ sourceRecordKey: string; reason: string }>;
  /** Present on new immutable receipts. Older receipts remain unmodified. */
  rowsSeen?: number;
  rejectionReasons?: Record<string, number>;
  receiptKind?: "IMPORT" | "RECONCILIATION" | "QUARANTINE";
  originalReceiptId?: string;
  alreadyImported?: boolean;
  /** A batch ID with different immutable bytes is never re-imported. */
  quarantined?: boolean;
  quarantineReason?: string;
  conflictingReceiptId?: string;
}


/** Mutable delivery evidence kept separate from the immutable import receipt.
 * A receipt is never changed when its private Drive mirror is retried. */
export interface GtmScannerReceiptMirrorStatus {
  receiptId: string;
  batchId: string;
  sourceFileId: string;
  contentHash: string;
  state: "MIRRORED" | "RETRYABLE_FAILURE" | "PERMANENT_FAILURE" | "FAILED";
  fileId: string;
  error: string;
  attemptedAt: string;
}

/**
 * A fixed, source-bound recovery cohort is an audit record for validation
 * priority only. It is deliberately stored alongside scanner receipts and
 * channel seeds rather than becoming a second prospect database. Cohort
 * membership never qualifies, enriches, verifies, reserves, enrolls, or
 * sends a recipient.
 */
export interface GtmScannerRecoveryCohort {
  id: string;
  batchId: string;
  sourceFileId: string;
  contentHash: string;
  segment: "DIRECT";
  canonicalRecordIds: string[];
  selectedAt: string;
  selectionBasis: string;
  creationSource: "scheduler_authenticated_recovery";
  stateVersion: 1;
}

function scannerRecoveryCohortPath(batchId: string) {
  return `gtm/scanner-recovery-cohorts/records/${safeDocumentId(`direct:${batchId}`)}`;
}

export async function readGtmScannerRecoveryCohort(batchId: string): Promise<GtmScannerRecoveryCohort | null> {
  const response = await authorizedFetch(`${firestoreBase}/${scannerRecoveryCohortPath(batchId)}`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM scanner recovery cohort could not be loaded (${response.status}).`);
  const value = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).cohortJson;
  try { return value ? JSON.parse(String(value)) as GtmScannerRecoveryCohort : null; } catch { return null; }
}

/** The complete bounded collection is needed so an earlier cohort cannot hide
 * a later one when scheduled validation chooses its safe priority ordering. */
export async function listGtmScannerRecoveryCohorts(limit = 100): Promise<GtmScannerRecoveryCohort[]> {
  const maximum = Math.max(1, Math.min(Math.floor(limit), 250));
  const cohorts: GtmScannerRecoveryCohort[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: String(Math.min(100, maximum - cohorts.length)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/scanner-recovery-cohorts/records?${query}`, await gcpToken());
    if (response.status === 404) return cohorts;
    if (!response.ok) throw new Error(`GTM scanner recovery cohorts could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (cohorts.length >= maximum) break;
      const value = decodeFields(document.fields || {}).cohortJson;
      try { if (value) cohorts.push(JSON.parse(String(value)) as GtmScannerRecoveryCohort); }
      catch { /* Malformed historical audit metadata never authorizes a cohort. */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || cohorts.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("GTM scanner recovery cohort pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (cohorts.length < maximum);
  return cohorts.sort((left, right) => left.selectedAt.localeCompare(right.selectedAt));
}

/** Immutable compare-and-set write. A retry may recover the identical cohort,
 * but a changed source file/hash or changed selection is a safety failure. */
export async function createGtmScannerRecoveryCohort(cohort: GtmScannerRecoveryCohort) {
  const path = scannerRecoveryCohortPath(cohort.batchId);
  const accessToken = await gcpToken();
  const created = await writeDocumentIfAbsent(accessToken, path, {
    batchId: cohort.batchId,
    sourceFileId: cohort.sourceFileId,
    contentHash: cohort.contentHash,
    selectedAt: cohort.selectedAt,
    cohortJson: JSON.stringify(cohort)
  });
  if (created) return { cohort, created: true };
  const existing = await readGtmScannerRecoveryCohort(cohort.batchId);
  const same = existing
    && existing.sourceFileId === cohort.sourceFileId
    && existing.contentHash === cohort.contentHash
    && existing.segment === cohort.segment
    && existing.canonicalRecordIds.join("|") === cohort.canonicalRecordIds.join("|");
  if (!same) throw new Error("Immutable scanner recovery cohort conflicts with the committed receipt binding or selection.");
  return { cohort: existing, created: false };
}

export async function readGtmScannerImportReceipt(id: string): Promise<GtmScannerImportReceipt | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/scanner-imports/records/${safeDocumentId(id)}`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM scanner import receipt could not be loaded (${response.status}).`);
  const value = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).receiptJson;
  try { return value ? JSON.parse(String(value)) as GtmScannerImportReceipt : null; } catch { return null; }
}

/** Authenticated reporting projection of immutable scanner receipts. It returns
 * processing facts only; lead/contact records remain in their canonical store. */
export async function listGtmScannerImportReceipts(limit = GTM_HISTORICAL_PROJECTION_LIMIT): Promise<GtmScannerImportReceipt[]> {
  const maximum = Math.max(1, Math.min(Math.floor(limit), GTM_HISTORICAL_PROJECTION_LIMIT));
  const receipts: GtmScannerImportReceipt[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    // Firestore's document-list default is document-name order. New immutable
    // scanner receipts can therefore fall outside the bounded reporting window
    // even though the import committed successfully. Read newest first so the
    // projection reflects the latest durable processing result without replaying
    // the source batch.
    const query = new URLSearchParams({
      pageSize: String(Math.min(100, maximum - receipts.length)),
      orderBy: "processedAt desc"
    });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/scanner-imports/records?${query}`, await gcpToken());
    if (response.status === 404) return receipts;
    if (!response.ok) throw new Error(`GTM scanner import receipts could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (receipts.length >= maximum) break;
      const value = decodeFields(document.fields || {}).receiptJson;
      try { if (value) receipts.push(JSON.parse(String(value)) as GtmScannerImportReceipt); }
      catch { /* Malformed historical telemetry never authorizes a re-import. */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || receipts.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("GTM scanner import receipt pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (receipts.length < maximum);
  return receipts.sort((left, right) => right.processedAt.localeCompare(left.processedAt));
}

export async function saveGtmScannerImportReceipt(receipt: GtmScannerImportReceipt) {
  await writeDocument(await gcpToken(), `gtm/scanner-imports/records/${safeDocumentId(receipt.id)}`, { batchId: receipt.batchId, sourceFileId: receipt.sourceFileId, contentHash: receipt.contentHash, processedAt: receipt.processedAt, rowsSeen: receipt.rowsSeen || 0, accepted: receipt.accepted, duplicate: receipt.duplicate, rejected: receipt.rejected, pending: receipt.pending, receiptKind: receipt.receiptKind || "IMPORT", alreadyImported: receipt.alreadyImported || false, receiptJson: JSON.stringify(receipt) });
  return receipt;
}
export async function listGtmScannerReceiptMirrorStatuses(limit = 2_500): Promise<GtmScannerReceiptMirrorStatus[]> {
  const maximum = Math.max(1, Math.min(Math.floor(limit), 2_500));
  const statuses: GtmScannerReceiptMirrorStatus[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: String(Math.min(100, maximum - statuses.length)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/scanner-receipt-mirrors/records?${query}`, await gcpToken());
    if (response.status === 404) return statuses;
    if (!response.ok) throw new Error(`GTM scanner receipt mirror statuses could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (statuses.length >= maximum) break;
      const value = decodeFields(document.fields || {}).statusJson;
      try { if (value) statuses.push(JSON.parse(String(value)) as GtmScannerReceiptMirrorStatus); }
      catch { /* A malformed visibility record must not change receipt authority. */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || statuses.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("GTM scanner receipt mirror status pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (statuses.length < maximum);
  return statuses.sort((left, right) => right.attemptedAt.localeCompare(left.attemptedAt));
}

export async function saveGtmScannerReceiptMirrorStatus(status: GtmScannerReceiptMirrorStatus) {
  await writeDocument(await gcpToken(), `gtm/scanner-receipt-mirrors/records/${safeDocumentId(status.receiptId)}`, {
    receiptId: status.receiptId,
    batchId: status.batchId,
    sourceFileId: status.sourceFileId,
    contentHash: status.contentHash,
    state: status.state,
    attemptedAt: status.attemptedAt,
    statusJson: JSON.stringify(status)
  });
  return status;
}

export async function readGtmInventoryAutopilot(): Promise<InventoryAutopilotSnapshot | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/inventory-autopilot`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM inventory autopilot state could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.stateJson ? JSON.parse(String(record.stateJson)) as InventoryAutopilotSnapshot : null; }
  catch { return null; }
}

/** Durable source-backed market-event and cluster state. This contains only
 * research, founder decisions, and experiment observations; it has no send,
 * campaign, or uploaded-document execution path. */
export async function saveGtmOpportunityEngineState(state: GtmOpportunityEngineState) {
  const accessToken = await gcpToken();
  const plan = planGtmOpportunityEnginePersistence(state);
  const stateJson = JSON.stringify(plan.root);
  const snapshotFingerprint = createHash("sha256").update(JSON.stringify({ ...plan.root, generatedAt: "" })).update(JSON.stringify(plan.shards.map((shard) => [shard.field, shard.items]))).digest("hex").slice(0, 40);
  const snapshotId = `snapshot_${snapshotFingerprint}`;
  for (const shard of plan.shards) {
    await writeDocument(accessToken, `gtm/opportunity-engine/snapshots/${snapshotId}/shards/${shard.field}_${shard.index}`, {
      snapshotId,
      field: shard.field,
      index: shard.index,
      itemsJson: JSON.stringify(shard.items)
    }, "GTM opportunity snapshot shard");
  }
  await writeDocument(accessToken, "gtm/opportunity-engine", {
    generatedAt: state.generatedAt,
    clusterCount: state.clusters.length,
    signalCount: state.signals.length,
    stateJson,
    persistenceVersion: 2,
    snapshotId,
    shardCountsJson: JSON.stringify(plan.shardCounts)
  });
  return state;
}

export async function readGtmOpportunityEngineState(): Promise<GtmOpportunityEngineState | null> {
  const response = await authorizedFetch(`${firestoreBase}/gtm/opportunity-engine`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM opportunity-engine state could not be loaded (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try {
    const root = record.stateJson ? JSON.parse(String(record.stateJson)) as GtmOpportunityEngineState : null;
    const snapshotId = String(record.snapshotId || "");
    if (!root || !snapshotId || Number(record.persistenceVersion || 0) < 2) return root;
    const shardCounts = JSON.parse(String(record.shardCountsJson || "{}")) as Record<GtmOpportunityEngineShardedField, number>;
    const shards = await readGtmOpportunityEngineSnapshotShards(await gcpToken(), snapshotId);
    return restoreGtmOpportunityEnginePersistence(root, shards, shardCounts);
  }
  catch { return null; }
}

async function readGtmOpportunityEngineSnapshotShards(accessToken: string, snapshotId: string) {
  const shards: Array<{ field: GtmOpportunityEngineShardedField; index: number; items: unknown[] }> = [];
  let pageToken = "";
  let hasNextPage = true;
  const seenPageTokens = new Set<string>();
  while (hasNextPage) {
    const query = new URLSearchParams({ pageSize: "100" });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/opportunity-engine/snapshots/${safeDocumentId(snapshotId)}/shards?${query}`, accessToken);
    if (response.status === 404) throw new Error("GTM opportunity snapshot shards are unavailable.");
    if (!response.ok) throw new Error(`GTM opportunity snapshot shards could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      const value = decodeFields(document.fields || {});
      const field = String(value.field || "") as GtmOpportunityEngineShardedField;
      const index = Number(value.index);
      if (!GTM_OPPORTUNITY_ENGINE_SHARDED_FIELD_SET.has(field) || !Number.isInteger(index) || index < 0) continue;
      const items = JSON.parse(String(value.itemsJson || "[]"));
      if (!Array.isArray(items)) throw new Error("GTM opportunity snapshot shard is malformed.");
      shards.push({ field, index, items });
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken) {
      hasNextPage = false;
      continue;
    }
    if (seenPageTokens.has(nextPageToken)) throw new Error("GTM opportunity snapshot shard pagination repeated a continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  }
  return shards;
}

const GTM_OPPORTUNITY_ENGINE_SHARDED_FIELD_SET = new Set<GtmOpportunityEngineShardedField>(["signals", "clusters", "distributionNodes", "experiments", "outcomeEvents"]);

/** Outcome events are individually immutable so a poll retry, webhook retry,
 * or Cloud Run instance change cannot count an actual provider event twice. */
export async function saveGtmOutcomeEvent(event: GtmOutcomeEvent) {
  const accessToken = await gcpToken();
  return writeDocumentIfAbsent(accessToken, `gtm/opportunity-outcomes/records/${safeDocumentId(event.id)}`, {
    eventJson: JSON.stringify(event), source: event.source, sourceEventId: event.sourceEventId, occurredAt: event.occurredAt
  });
}

export async function readGtmOutcomeEvents(limit = 500): Promise<GtmOutcomeEvent[]> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/gtm/opportunity-outcomes/records?pageSize=${Math.min(Math.max(limit, 1), 500)}`, accessToken);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`GTM outcome events could not be loaded (${response.status}).`);
  return (((await response.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }).documents || []).flatMap((document) => {
    try {
      const event = JSON.parse(String(decodeFields(document.fields || {}).eventJson || "")) as GtmOutcomeEvent;
      return event?.id && event?.source && event?.type ? [event] : [];
    } catch { return []; }
  }).sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
}

export async function saveGtmControlPlaneReconciliation(reconciliation: ControlPlaneQueueReconciliation) {
  const accessToken = await gcpToken();
  const persisted = { ...reconciliation, generatedAt: new Date().toISOString() };
  await writeDocument(accessToken, "gtm/control-plane-reconciliation", {
    generatedAt: persisted.generatedAt,
    cardCount: persisted.cards.length,
    uniqueOrganizationCount: persisted.uniqueOrganizations,
    reconciliationJson: JSON.stringify(persisted)
  });
  return persisted;
}

export async function readGtmControlPlaneReconciliation(): Promise<ControlPlaneQueueReconciliation | null> {
  const response = await authorizedFetch(firestoreBase + "/gtm/control-plane-reconciliation", await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("GTM Control Plane reconciliation could not be loaded (" + response.status + ").");
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.reconciliationJson ? JSON.parse(String(record.reconciliationJson)) as ControlPlaneQueueReconciliation : null; }
  catch { return null; }
}

export async function saveGtmShadowStatus(status: ShadowPipelineStatus) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/shadow-status", { generatedAt: status.generatedAt, statusJson: JSON.stringify(status) });
  return status;
}

export async function readGtmShadowStatus(): Promise<ShadowPipelineStatus | null> {
  const response = await authorizedFetch(firestoreBase + "/gtm/shadow-status", await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("GTM shadow status could not be loaded (status " + response.status + ").");
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  return record.statusJson ? JSON.parse(String(record.statusJson)) as ShadowPipelineStatus : null;
}

/** Founder-review content state. It never publishes or posts externally. */
export async function saveGtmContentEngineState(state: ContentEngineState) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/content-engine", { generatedAt: state.generatedAt, stateJson: JSON.stringify(state) });
  return state;
}

export async function readGtmContentEngineState(): Promise<ContentEngineState | null> {
  const response = await authorizedFetch(firestoreBase + "/gtm/content-engine", await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("GTM content state could not be loaded (status " + response.status + ").");
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.stateJson ? JSON.parse(String(record.stateJson)) as ContentEngineState : null; }
  catch { return null; }
}

export async function saveGtmContactEnrichment(record: ContactEnrichmentRecord) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `gtm/contact-enrichments/records/${safeGtmContactDocumentId(record.id)}`, {
    updatedAt: record.updatedAt,
    recordJson: JSON.stringify(record)
  });
  return record;
}

export async function readGtmContactEnrichment(id: string): Promise<ContactEnrichmentRecord | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/gtm/contact-enrichments/records/${safeGtmContactDocumentId(id)}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM contact enrichment could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  try { return record.recordJson ? JSON.parse(String(record.recordJson)) as ContactEnrichmentRecord : null; }
  catch { return null; }
}

/** The canonical readiness model must read every bounded persisted contact
 * enrichment. Firestore pages at 100 records; stopping at page one could
 * strand later provider-verified contacts outside READY while leaving them
 * safely in the database. Provider payloads remain private. */
export async function listGtmContactEnrichments(limit = 2_500): Promise<ContactEnrichmentRecord[]> {
  const accessToken = await gcpToken();
  const maximum = Math.max(1, Math.min(Math.floor(limit), 2_500));
  const records: ContactEnrichmentRecord[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const remaining = maximum - records.length;
    const query = new URLSearchParams({ pageSize: String(Math.min(remaining, 100)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/contact-enrichments/records?${query}`, accessToken);
    if (response.status === 404) return records;
    if (!response.ok) throw new Error(`GTM contact enrichments could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (records.length >= maximum) break;
      const value = decodeFields(document.fields || {}).recordJson;
      try { if (value) records.push(JSON.parse(String(value)) as ContactEnrichmentRecord); }
      catch { /* A malformed historical record stays isolated from the canonical queue. */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || records.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("GTM contact-enrichment pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (records.length < maximum);
  return records;
}

export async function saveGtmEnrichmentUsage(usage: EnrichmentUsage) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/contact-enrichment-usage/records/current", {
    updatedAt: usage.updatedAt,
    usageJson: JSON.stringify(usage)
  });
  return usage;
}

export async function readGtmEnrichmentUsage(): Promise<EnrichmentUsage | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/gtm/contact-enrichment-usage/records/current`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GTM contact-enrichment usage could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  try { return record.usageJson ? JSON.parse(String(record.usageJson)) as EnrichmentUsage : null; }
  catch { return null; }
}


/** Search Console state is stored separately from acquisition data and contains no GA4 metrics. */
export async function saveSearchConsoleState(state: SearchConsoleState) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "seo/search-console/state/current", {
    updatedAt: state.updatedAt,
    lastSuccessfulSync: state.lastSuccessfulSync || "",
    dataThrough: state.dataThrough || "",
    stateJson: JSON.stringify(state)
  });
  return state;
}

export async function readSearchConsoleState(): Promise<SearchConsoleState | null> {
  const response = await authorizedFetch(`${firestoreBase}/seo/search-console/state/current`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Search Console state could not be loaded (" + response.status + ").");
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  try { return record.stateJson ? JSON.parse(String(record.stateJson)) as SearchConsoleState : null; }
  catch { return null; }
}

export interface GtmOutboundTombstone {
  tombstoneId: string;
  emailHash: string;
  organizationId: string;
  canonicalRecordId: string;
  reason: "ALREADY_CONTACTED";
  priorContactReference: string;
  priorContactAt: string;
  historicalCampaignId: string;
  historicalProviderLeadId: string;
  incidentId: string;
  creationSource: string;
  creationOperator: string;
  permanent: true;
  createdAt: string;
}

function outboundTombstoneEmailHash(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function outboundTombstonePath(tombstoneId: string) {
  return "gtm/outbound-tombstones/records/" + safeDocumentId(tombstoneId);
}

function outboundTombstoneIndexPath(email: string) {
  return "gtm/outbound-tombstones/email-index/email_" + outboundTombstoneEmailHash(email).slice(0, 40);
}

function outboundTombstoneFromFields(fields: Record<string, unknown>): GtmOutboundTombstone | null {
  if (String(fields.reason || "") !== "ALREADY_CONTACTED" || fields.permanent !== true) return null;
  const tombstoneId = String(fields.tombstoneId || "");
  if (!tombstoneId) return null;
  return { tombstoneId, emailHash: String(fields.emailHash || ""), organizationId: String(fields.organizationId || ""), canonicalRecordId: String(fields.canonicalRecordId || ""), reason: "ALREADY_CONTACTED", priorContactReference: String(fields.priorContactReference || ""), priorContactAt: String(fields.priorContactAt || ""), historicalCampaignId: String(fields.historicalCampaignId || ""), historicalProviderLeadId: String(fields.historicalProviderLeadId || ""), incidentId: String(fields.incidentId || ""), creationSource: String(fields.creationSource || ""), creationOperator: String(fields.creationOperator || ""), permanent: true, createdAt: String(fields.createdAt || "") };
}

export async function readGtmOutboundTombstone(email: string, organizationId = ""): Promise<GtmOutboundTombstone | null> {
  const normalized = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) return null;
  const token = await gcpToken();
  const index = await authorizedFetch(firestoreBase + "/" + outboundTombstoneIndexPath(normalized), token);
  if (index.status === 404) return null;
  if (!index.ok) throw new Error("Outbound tombstone index could not be read (" + index.status + ").");
  const indexFields = decodeFields(((await index.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const tombstoneId = String(indexFields.tombstoneId || "");
  if (!tombstoneId) throw new Error("Outbound tombstone index is invalid.");
  const response = await authorizedFetch(firestoreBase + "/" + outboundTombstonePath(tombstoneId), token);
  if (!response.ok) throw new Error("Outbound tombstone could not be read (" + response.status + ").");
  const tombstone = outboundTombstoneFromFields(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}));
  if (!tombstone || tombstone.emailHash !== outboundTombstoneEmailHash(normalized) || (organizationId && tombstone.organizationId !== organizationId)) throw new Error("Outbound tombstone identity is invalid.");
  return tombstone;
}

export async function createGtmOutboundTombstone(input: Omit<GtmOutboundTombstone, "tombstoneId" | "emailHash" | "createdAt" | "permanent"> & { email: string }) {
  const normalized = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized) || !input.organizationId || !input.canonicalRecordId || !input.priorContactReference) throw new Error("Outbound tombstone identity and prior-contact evidence are required.");
  const emailHash = outboundTombstoneEmailHash(normalized);
  const tombstoneId = "tombstone_" + createHash("sha256").update(emailHash + ":" + input.organizationId).digest("hex").slice(0, 40);
  const tombstone: GtmOutboundTombstone = { ...input, tombstoneId, emailHash, reason: "ALREADY_CONTACTED", permanent: true, createdAt: new Date().toISOString() };
  const token = await gcpToken();
  const created = await writeDocumentIfAbsent(token, outboundTombstonePath(tombstoneId), tombstone as unknown as Record<string, unknown>);
  if (!created) {
    const existing = await readGtmOutboundTombstone(normalized, input.organizationId);
    if (!existing || existing.canonicalRecordId !== input.canonicalRecordId || existing.priorContactReference !== input.priorContactReference || existing.incidentId !== input.incidentId) throw new Error("Existing outbound tombstone conflicts with immutable incident evidence.");
    return { tombstone: existing, created: false };
  }
  const indexed = await writeDocumentIfAbsent(token, outboundTombstoneIndexPath(normalized), { tombstoneId, emailHash, organizationId: input.organizationId, status: "PERMANENT", createdAt: tombstone.createdAt });
  if (!indexed) throw new Error("Outbound tombstone email identity is already assigned.");
  await recordGtmContactSuppression(normalized, ["prior_outreach"], "outbound_incident_tombstone");
  return { tombstone, created: true };
}

/**
 * Older ambiguous provider operations occasionally retained only an
 * email-scoped reservation. This immutable record preserves its opaque
 * provenance without inventing a canonical organization or contact. The
 * canonical contact suppression is the enforcement point used at every
 * discovery, READY, reservation, handoff, and reconciliation boundary.
 */
export interface UnattributedProviderOutcomeQuarantine {
  quarantineId: string;
  emailHash: string;
  reservationReference: string;
  sourceHash: string;
  campaignId: string;
  incidentId: string;
  creationSource: string;
  creationOperator: string;
  permanent: true;
  createdAt: string;
}

function unattributedProviderOutcomeQuarantinePath(quarantineId: string) {
  return "gtm/instantly/safety/ambiguous-handoff-quarantines/records/" + safeDocumentId(quarantineId);
}

export async function createUnattributedProviderOutcomeQuarantine(input: {
  email: string;
  idempotencyKey: string;
  source: string;
  campaignId: string;
  incidentId: string;
  creationSource: string;
  creationOperator: string;
}) {
  const normalized = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)
    || !input.idempotencyKey.trim()
    || !input.source.trim()
    || !input.campaignId.trim()
    || !input.incidentId.trim()) {
    throw new Error("Unattributed provider outcome requires complete opaque reservation provenance.");
  }
  const emailHash = outboundTombstoneEmailHash(normalized);
  const reservationReference = createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 40);
  const sourceHash = createHash("sha256").update(input.source).digest("hex").slice(0, 40);
  const quarantineId = "unattributed_" + createHash("sha256").update(`${emailHash}:${reservationReference}:${input.incidentId}`).digest("hex").slice(0, 40);
  const record: UnattributedProviderOutcomeQuarantine = {
    quarantineId,
    emailHash,
    reservationReference,
    sourceHash,
    campaignId: input.campaignId,
    incidentId: input.incidentId,
    creationSource: input.creationSource,
    creationOperator: input.creationOperator,
    permanent: true,
    createdAt: new Date().toISOString()
  };
  const token = await gcpToken();
  const created = await writeDocumentIfAbsent(token, unattributedProviderOutcomeQuarantinePath(quarantineId), record as unknown as Record<string, unknown>);
  return { quarantine: record, created };
}

export async function readGtmContactSuppression(email: string, organizationDomain = ""): Promise<SuppressionCheck> {
  const normalizedEmail = email.trim().toLowerCase();
  const checkedAt = new Date().toISOString();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalizedEmail)) {
    return { status: "UNKNOWN", reasons: ["A valid direct business email is required before suppression history can be checked."], checkedAt, sourcesChecked: [] };
  }
  try {
    const accessToken = await gcpToken();
    const tombstone = await readGtmOutboundTombstone(normalizedEmail);
    if (tombstone) return { status: "BLOCKED", reasons: ["permanent outbound tombstone"], checkedAt, sourcesChecked: ["gtm/outbound-tombstones"] };
    const response = await authorizedFetch(`${firestoreBase}/gtm/contact-suppressions/records/${contactSuppressionDocumentId(normalizedEmail)}`, accessToken);
    if (!response.ok && response.status !== 404) throw new Error(`Suppression document status ${response.status}`);
    const document = response.status === 404 ? null : await response.json() as { fields?: Record<string, FirestoreValue> };
    const record = document ? decodeFields(document.fields || {}) : {};
    const suppressionReasons = parseSuppressionReasons(record.reasonsJson);
    if (suppressionReasons.length) return { status: "BLOCKED", reasons: suppressionReasons, checkedAt, sourcesChecked: ["gtm/contact-suppressions/records"] };
    const organizationSuppression = organizationDomain ? await readGtmOrganizationSuppression(organizationDomain) : null;
    if (organizationSuppression?.status === "BLOCKED") return { status: "BLOCKED", reasons: organizationSuppression.reasons, checkedAt, sourcesChecked: ["gtm/contact-suppressions/records", ...organizationSuppression.sourcesChecked] };
    if (organizationSuppression?.status === "UNKNOWN") return { status: "UNKNOWN", reasons: organizationSuppression.reasons, checkedAt, sourcesChecked: ["gtm/contact-suppressions/records"] };
    const existingSignup = await organizationExistsForEmail(accessToken, normalizedEmail);
    if (existingSignup) return { status: "BLOCKED", reasons: ["existing signup or customer record"], checkedAt, sourcesChecked: ["gtm/contact-suppressions/records", "organizations.ownerEmail"] };
    return { status: "CLEAR", reasons: [], checkedAt, sourcesChecked: ["gtm/contact-suppressions/records", "organizations.ownerEmail"] };
  } catch {
    return { status: "UNKNOWN", reasons: ["GTM suppression and contact history could not be read safely."], checkedAt, sourcesChecked: [] };
  }
}

export async function recordGtmContactSuppression(email: string, reasons: string[], source: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalizedEmail)) return;
  const accessToken = await gcpToken();
  const documentId = contactSuppressionDocumentId(normalizedEmail);
  const existingResponse = await authorizedFetch(`${firestoreBase}/gtm/contact-suppressions/records/${documentId}`, accessToken);
  if (!existingResponse.ok && existingResponse.status !== 404) throw new Error(`GTM suppression record could not be read (${existingResponse.status}).`);
  const existing = existingResponse.status === 404
    ? []
    : parseSuppressionReasons(decodeFields(((await existingResponse.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).reasonsJson);
  const allowed = new Set(["unsubscribe", "opt_out", "do_not_contact", "complaint", "hard_bounce", "prior_outreach", "existing_signup", "existing_customer", "duplicate_contact", "provider_outcome_unresolved"]);
  const merged = [...new Set([...existing, ...reasons.map((reason) => reason.trim().toLowerCase()).filter((reason) => allowed.has(reason))])];
  await writeDocument(accessToken, `gtm/contact-suppressions/records/${documentId}`, {
    emailHash: documentId,
    reasonsJson: JSON.stringify(merged),
    source: source.slice(0, 160),
    updatedAt: new Date().toISOString()
  }, "GTM contact suppression");
}

/** A durable organization-wide block is deliberately separate from a
 * recipient-level suppression. It is only written after a confirmed,
 * explicit organization-wide request and is checked by every sender that
 * knows the recipient organization domain. */
export async function readGtmOrganizationSuppression(organizationDomain: string): Promise<SuppressionCheck> {
  const normalizedDomain = normalizeSuppressionOrganizationDomain(organizationDomain);
  const checkedAt = new Date().toISOString();
  if (!normalizedDomain) return { status: "UNKNOWN", reasons: ["A valid organization domain is required before organization-wide suppression can be checked."], checkedAt, sourcesChecked: [] };
  try {
    const accessToken = await gcpToken();
    const documentId = organizationSuppressionDocumentId(normalizedDomain);
    const response = await authorizedFetch(`${firestoreBase}/gtm/contact-suppressions/organizations/${documentId}`, accessToken);
    if (!response.ok && response.status !== 404) throw new Error(`Organization suppression document status ${response.status}`);
    if (response.status === 404) return { status: "CLEAR", reasons: [], checkedAt, sourcesChecked: ["gtm/contact-suppressions/organizations"] };
    const reasons = parseSuppressionReasons(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).reasonsJson);
    return reasons.length
      ? { status: "BLOCKED", reasons, checkedAt, sourcesChecked: ["gtm/contact-suppressions/organizations"] }
      : { status: "CLEAR", reasons: [], checkedAt, sourcesChecked: ["gtm/contact-suppressions/organizations"] };
  } catch {
    return { status: "UNKNOWN", reasons: ["Organization-wide suppression could not be read safely."], checkedAt, sourcesChecked: [] };
  }
}

export async function recordGtmOrganizationSuppression(organizationDomain: string, reasons: string[], source: string) {
  const normalizedDomain = normalizeSuppressionOrganizationDomain(organizationDomain);
  if (!normalizedDomain) throw new Error("A valid non-consumer organization domain is required for organization-wide suppression.");
  const allowed = new Set(["unsubscribe", "opt_out", "do_not_contact", "complaint", "hard_bounce"]);
  const acceptedReasons = reasons.map((reason) => reason.trim().toLowerCase()).filter((reason) => allowed.has(reason));
  if (!acceptedReasons.length) throw new Error("Organization-wide suppression requires an explicit suppression reason.");
  const accessToken = await gcpToken();
  const documentId = organizationSuppressionDocumentId(normalizedDomain);
  const path = `gtm/contact-suppressions/organizations/${documentId}`;
  const existingResponse = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!existingResponse.ok && existingResponse.status !== 404) throw new Error(`Organization suppression record could not be read (${existingResponse.status}).`);
  const existing = existingResponse.status === 404
    ? []
    : parseSuppressionReasons(decodeFields(((await existingResponse.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).reasonsJson);
  await writeDocument(accessToken, path, {
    organizationDomainHash: documentId,
    reasonsJson: JSON.stringify([...new Set([...existing, ...acceptedReasons])]),
    source: source.slice(0, 160),
    updatedAt: new Date().toISOString()
  }, "GTM organization suppression");
}

export interface GmailOAuthStateRecord {
  stateHash: string;
  adminEmail: string;
  createdAt: string;
  expiresAt: string;
}

export interface GmailConnectionRecord {
  connectionVersion: "gmail-oauth-v1";
  connectedAt: string;
  updatedAt: string;
  authorizedBy: string;
  gmailAccountEmail: string;
  senderEmail: string;
  senderIdentity: "PRIMARY" | "VERIFIED_ALIAS";
  grantedScopes: string[];
  refreshTokenCiphertext: string;
  refreshTokenIv: string;
  refreshTokenTag: string;
  lastValidatedAt: string;
}

export interface GmailInboundReplyRecord {
  messageId: string;
  threadId: string;
  fromEmail: string;
  receivedAt: string;
  classification: "OPT_OUT" | "ORGANIZATION_OPT_OUT" | "HARD_BOUNCE" | "REPLY" | "AUTO_REPLY" | "UNCLASSIFIED";
  status: "PROCESSED" | "RETRYABLE";
  source: "gmail";
  processedAt: string;
}

export interface GmailUnsubscribeTokenRecord {
  tokenId: string;
  createdAt: string;
  expiresAt: string;
  emailCiphertext: string;
  emailIv: string;
  emailTag: string;
  organizationDomain: string;
}

export interface GmailOutboundReservation {
  idempotencyKey: string;
  canonicalRecordId: string;
  emailHash: string;
  organizationDomainHash: string;
  status: "RESERVED" | "ACCEPTED" | "AMBIGUOUS" | "CANCELLED" | "BOUNCED";
  createdAt: string;
  updatedAt: string;
  providerMessageId: string;
  providerThreadId: string;
}

function gmailConnectionPath() { return "gtm/gmail/connection/current"; }
function gmailStatePath(stateHash: string) { return `gtm/gmail/oauth-states/${safeDocumentId(stateHash)}`; }
function gmailStateRedemptionPath(stateHash: string) { return `gtm/gmail/oauth-redemptions/${safeDocumentId(stateHash)}`; }
function gmailInboundReplyPath(messageId: string) { return `gtm/gmail/inbound-replies/${safeDocumentId(messageId)}`; }
function gmailUnsubscribeTokenPath(tokenId: string) { return `gtm/gmail/unsubscribe-tokens/${safeDocumentId(tokenId)}`; }
function gmailOutboundReservationPath(idempotencyKey: string) { return `gtm/gmail/outbound-reservations/${safeDocumentId(createHash("sha256").update(idempotencyKey).digest("hex"))}`; }
function gmailOutboundEmailIndexPath(emailHash: string) { return `gtm/gmail/outbound-email-index/${safeDocumentId(emailHash)}`; }

/** A stable, non-reversible recipient reference shared by the Gmail sender,
 * reconciliation worker, and durable first-touch uniqueness index. */
export function gmailOutboundEmailHash(email: string) { return contactSuppressionDocumentId(email.trim().toLowerCase()); }

export async function saveGmailOAuthState(record: GmailOAuthStateRecord) {
  const created = await writeDocumentIfAbsent(await gcpToken(), gmailStatePath(record.stateHash), {
    stateJson: JSON.stringify(record), createdAt: record.createdAt, expiresAt: record.expiresAt
  });
  if (!created) throw new Error("Gmail OAuth state collision.");
}

export async function consumeGmailOAuthState(stateHash: string): Promise<GmailOAuthStateRecord | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/${gmailStatePath(stateHash)}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Gmail OAuth state could not be loaded (${response.status}).`);
  let record: GmailOAuthStateRecord;
  try { record = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).stateJson || "")) as GmailOAuthStateRecord; }
  catch { return null; }
  if (!record.stateHash || Date.parse(record.expiresAt) <= Date.now()) return null;
  const redeemed = await writeDocumentIfAbsent(accessToken, gmailStateRedemptionPath(stateHash), { stateHash, redeemedAt: new Date().toISOString(), adminEmail: record.adminEmail });
  return redeemed ? record : null;
}

export async function saveGmailConnection(record: GmailConnectionRecord) {
  await writeDocument(await gcpToken(), gmailConnectionPath(), {
    connectionJson: JSON.stringify(record), updatedAt: record.updatedAt, senderEmail: record.senderEmail, senderIdentity: record.senderIdentity
  }, "Gmail OAuth connection");
}

export async function readGmailConnection(): Promise<GmailConnectionRecord | null> {
  const response = await authorizedFetch(`${firestoreBase}/${gmailConnectionPath()}`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Gmail OAuth connection could not be loaded (${response.status}).`);
  try {
    const record = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).connectionJson || "")) as GmailConnectionRecord;
    return record.connectionVersion === "gmail-oauth-v1" && record.senderEmail && record.refreshTokenCiphertext ? record : null;
  } catch { return null; }
}

export async function saveGmailInboundReply(record: GmailInboundReplyRecord) {
  await writeDocument(await gcpToken(), gmailInboundReplyPath(record.messageId), { replyJson: JSON.stringify(record), processedAt: record.processedAt, status: record.status });
}

export async function readGmailInboundReply(messageId: string): Promise<GmailInboundReplyRecord | null> {
  const response = await authorizedFetch(`${firestoreBase}/${gmailInboundReplyPath(messageId)}`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Gmail inbound reply could not be loaded (${response.status}).`);
  try { return JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).replyJson || "")) as GmailInboundReplyRecord; }
  catch { return null; }
}

export async function saveGmailUnsubscribeToken(record: GmailUnsubscribeTokenRecord) {
  await writeDocument(await gcpToken(), gmailUnsubscribeTokenPath(record.tokenId), { tokenJson: JSON.stringify(record), expiresAt: record.expiresAt, createdAt: record.createdAt });
}

export async function readGmailUnsubscribeToken(tokenId: string): Promise<GmailUnsubscribeTokenRecord | null> {
  const response = await authorizedFetch(`${firestoreBase}/${gmailUnsubscribeTokenPath(tokenId)}`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Gmail unsubscribe token could not be loaded (${response.status}).`);
  try {
    const record = JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).tokenJson || "")) as GmailUnsubscribeTokenRecord;
    return record.tokenId && Date.parse(record.expiresAt) > Date.now() ? record : null;
  } catch { return null; }
}

export async function reserveGmailOutboundMessage(input: { idempotencyKey: string; canonicalRecordId: string; email: string; organizationDomain: string }) {
  const email = input.email.trim().toLowerCase();
  if (!input.idempotencyKey.trim() || !input.canonicalRecordId.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Gmail outbound reservation requires a canonical record, idempotency key, and valid recipient address.");
  const now = new Date().toISOString();
  const record: GmailOutboundReservation = {
    idempotencyKey: input.idempotencyKey,
    canonicalRecordId: input.canonicalRecordId,
    emailHash: gmailOutboundEmailHash(email),
    organizationDomainHash: normalizeSuppressionOrganizationDomain(input.organizationDomain) ? organizationSuppressionDocumentId(normalizeSuppressionOrganizationDomain(input.organizationDomain)) : "",
    status: "RESERVED",
    createdAt: now,
    updatedAt: now,
    providerMessageId: "",
    providerThreadId: ""
  };
  const token = await gcpToken();
  // This email-scoped index is the cross-import, cross-campaign, and
  // cross-worker first-touch fence. A record-scoped idempotency key alone
  // would permit a later canonical merge to send the same recipient twice.
  const indexed = await writeDocumentIfAbsent(token, gmailOutboundEmailIndexPath(record.emailHash), {
    emailHash: record.emailHash,
    canonicalRecordId: record.canonicalRecordId,
    reservationPath: gmailOutboundReservationPath(input.idempotencyKey),
    createdAt: now,
    status: record.status
  });
  if (!indexed) return { created: false, reservation: record };
  const created = await writeDocumentIfAbsent(token, gmailOutboundReservationPath(input.idempotencyKey), { reservationJson: JSON.stringify(record), createdAt: now, status: record.status });
  if (!created) throw new Error("Gmail outbound reservation already exists after the recipient was reserved.");
  return { created: true, reservation: record };
}

export async function completeGmailOutboundMessage(idempotencyKey: string, providerMessageId: string, providerThreadId = "") {
  const path = gmailOutboundReservationPath(idempotencyKey);
  const response = await authorizedFetch(`${firestoreBase}/${path}`, await gcpToken());
  if (!response.ok) throw new Error(`Gmail outbound reservation could not be loaded (${response.status}).`);
  const fields = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const current = JSON.parse(String(fields.reservationJson || "")) as GmailOutboundReservation;
  const completed: GmailOutboundReservation = { ...current, status: "ACCEPTED", providerMessageId: providerMessageId.slice(0, 256), providerThreadId: providerThreadId.slice(0, 256), updatedAt: new Date().toISOString() };
  await writeDocument(await gcpToken(), path, { reservationJson: JSON.stringify(completed), createdAt: completed.createdAt, status: completed.status }, "Gmail outbound reservation");
  return completed;
}

export async function markGmailOutboundAmbiguous(idempotencyKey: string) {
  const path = gmailOutboundReservationPath(idempotencyKey);
  const response = await authorizedFetch(`${firestoreBase}/${path}`, await gcpToken());
  if (!response.ok) throw new Error(`Gmail outbound reservation could not be loaded (${response.status}).`);
  const fields = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const current = JSON.parse(String(fields.reservationJson || "")) as GmailOutboundReservation;
  const ambiguous: GmailOutboundReservation = { ...current, status: "AMBIGUOUS", updatedAt: new Date().toISOString() };
  await writeDocument(await gcpToken(), path, { reservationJson: JSON.stringify(ambiguous), createdAt: ambiguous.createdAt, status: ambiguous.status }, "Gmail outbound reservation");
  return ambiguous;
}

export async function markGmailOutboundMessageBounced(idempotencyKey: string) {
  const path = gmailOutboundReservationPath(idempotencyKey);
  const response = await authorizedFetch(`${firestoreBase}/${path}`, await gcpToken());
  if (!response.ok) throw new Error(`Gmail outbound reservation could not be loaded (${response.status}).`);
  const fields = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const current = JSON.parse(String(fields.reservationJson || "")) as GmailOutboundReservation;
  if (current.status !== "ACCEPTED") return current;
  const bounced: GmailOutboundReservation = { ...current, status: "BOUNCED", updatedAt: new Date().toISOString() };
  await writeDocument(await gcpToken(), path, { reservationJson: JSON.stringify(bounced), createdAt: bounced.createdAt, status: bounced.status }, "Gmail outbound reservation");
  return bounced;
}

export async function cancelGmailOutboundMessage(idempotencyKey: string) {
  const path = gmailOutboundReservationPath(idempotencyKey);
  const response = await authorizedFetch(`${firestoreBase}/${path}`, await gcpToken());
  if (!response.ok) throw new Error(`Gmail outbound reservation could not be loaded (${response.status}).`);
  const fields = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const current = JSON.parse(String(fields.reservationJson || "")) as GmailOutboundReservation;
  const cancelled: GmailOutboundReservation = { ...current, status: "CANCELLED", updatedAt: new Date().toISOString() };
  await writeDocument(await gcpToken(), path, { reservationJson: JSON.stringify(cancelled), createdAt: cancelled.createdAt, status: cancelled.status }, "Gmail outbound reservation");
  return cancelled;
}

/** Bounded complete pagination for Gmail sender reconciliation. Only opaque
 * hashes and provider message/thread references are returned. */
export async function listGmailOutboundReservations(limit = 2_500): Promise<GmailOutboundReservation[]> {
  const token = await gcpToken();
  const maximum = Math.max(1, Math.min(Math.floor(limit), 2_500));
  const records: GmailOutboundReservation[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: String(Math.min(200, maximum - records.length)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/gmail/outbound-reservations?${query}`, token);
    if (response.status === 404) return records;
    if (!response.ok) throw new Error(`Gmail outbound reservations could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (records.length >= maximum) break;
      try {
        const record = JSON.parse(String(decodeFields(document.fields || {}).reservationJson || "")) as GmailOutboundReservation;
        if (record?.idempotencyKey && record?.emailHash && record?.canonicalRecordId) records.push(record);
      } catch { /* malformed historical records are fail-closed and ignored here */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || records.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("Gmail outbound reservation pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (records.length < maximum);
  return records;
}

export type LifecycleEventName = "assessment_viewed" | "account_created" | "first_report_started" | "source_file_added" | "ready_to_generate" | "report_generation_started" | "report_generated" | "report_viewed" | "pricing_viewed" | "checkout_started" | "checkout_completed" | "subscription_started" | "payment_failed" | "nudge_sent" | "sales_assist_created";

export interface FreeFirstAwardStatus {
  freeFirstAwardAvailable: boolean;
  freeFirstAwardStartedAt: string;
  freeFirstAwardReportGeneratedAt: string;
  freeFirstAwardCompletedAt: string;
  freeFirstAwardReportId: string;
  paid: boolean;
  lifecycleState: string;
  promotionalNurtureAllowed: boolean;
}

/** Server-side gate: browser storage cannot reset the one-award entitlement. */
export async function beginFreeFirstAward(user: AuthenticatedUser, requestId: string, attributionInput: unknown = {}) {
  const status = await readFreeFirstAwardStatus(user);
  if (status.paid) return { ...status, allowed: true };
  if (status.freeFirstAwardReportGeneratedAt) {
    throw new BillingError(409, "Your Free First Award has already been generated. Choose a plan to continue with another award.");
  }
  const accessToken = await gcpToken();
  const now = new Date().toISOString();
  const attribution = normalizeAttribution(attributionInput);
  await writeDocument(accessToken, `organizations/org_${user.uid}/funnel/current`, {
    state: "FREE_FIRST_AWARD_STARTED",
    freeFirstAwardAvailable: true,
    freeFirstAwardStartedAt: status.freeFirstAwardStartedAt || now,
    freeFirstAwardReportGeneratedAt: "",
    freeFirstAwardCompletedAt: "",
    freeFirstAwardReportId: "",
    activeRequestId: String(requestId || "").slice(0, 128),
    attributionJson: JSON.stringify({ ...await readBillingAttribution(user), ...attribution }),
    promotionalNurtureAllowed: status.promotionalNurtureAllowed,
    updatedAt: now
  });
  await saveLifecycleEvent(user, "first_report_started", attribution);
  return { ...status, freeFirstAwardAvailable: true, freeFirstAwardStartedAt: status.freeFirstAwardStartedAt || now, allowed: true };
}

export async function readFreeFirstAwardStatus(user: AuthenticatedUser): Promise<FreeFirstAwardStatus> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/funnel/current`, accessToken);
  if (response.status !== 404 && !response.ok) throw new Error(`Free First Award state could not be loaded (${response.status}).`);
  const record = response.status === 404 ? {} : decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const billing = await readBillingStatus(user);
  // Accounts that already have reports predate the durable entitlement record.
  // Treat their historic report as used rather than giving an accidental second
  // free award. New accounts get the available entitlement on first real compile.
  const historicReports = !record.freeFirstAwardReportGeneratedAt ? await listReports(user) : [];
  return {
    freeFirstAwardAvailable: !record.freeFirstAwardReportGeneratedAt && historicReports.length === 0,
    freeFirstAwardStartedAt: String(record.freeFirstAwardStartedAt || ""),
    freeFirstAwardReportGeneratedAt: String(record.freeFirstAwardReportGeneratedAt || (historicReports.length ? historicReports[0]?.createdAt || "historic" : "")),
    freeFirstAwardCompletedAt: String(record.freeFirstAwardCompletedAt || ""),
    freeFirstAwardReportId: String(record.freeFirstAwardReportId || historicReports[0]?.id || ""),
    paid: Boolean(billing?.entitlementActive),
    lifecycleState: String(record.state || (historicReports.length ? "REPORT_GENERATED" : "FREE_FIRST_AWARD_AVAILABLE")),
    promotionalNurtureAllowed: record.promotionalNurtureAllowed !== false
  };
}

export async function saveFunnelPreferences(user: AuthenticatedUser, input: unknown) {
  const allowed = Boolean(input && typeof input === "object" && !Array.isArray(input) && (input as Record<string, unknown>).promotionalNurtureAllowed !== false);
  const accessToken = await gcpToken();
  const current = await readFreeFirstAwardStatus(user);
  await writeDocument(accessToken, `organizations/org_${user.uid}/funnel/current`, {
    state: current.lifecycleState,
    freeFirstAwardAvailable: current.freeFirstAwardAvailable,
    freeFirstAwardStartedAt: current.freeFirstAwardStartedAt,
    freeFirstAwardReportGeneratedAt: current.freeFirstAwardReportGeneratedAt,
    freeFirstAwardCompletedAt: current.freeFirstAwardCompletedAt,
    freeFirstAwardReportId: current.freeFirstAwardReportId,
    promotionalNurtureAllowed: allowed,
    updatedAt: new Date().toISOString()
  });
  await writeDocument(accessToken, `funnel/accounts/records/${safeDocumentId(user.uid)}`, {
    uid: user.uid,
    email: user.email,
    state: current.lifecycleState,
    occurredAt: new Date().toISOString(),
    event: current.lifecycleState.toLowerCase(),
    promotionalNurtureAllowed: allowed,
    attributionJson: "{}",
    detailsJson: "{}"
  });
  return { promotionalNurtureAllowed: allowed };
}

/** Produces a durable, reviewable queue only. It never sends email unless a
 * separately configured provider/delivery worker is introduced and enabled. */
export async function reconcileLifecycleNurture(now = new Date()) {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/funnel/accounts/records?pageSize=100`, accessToken);
  if (response.status === 404) return { checked: 0, queued: 0, due: 0, delivery: "NOT_CONFIGURED" as const };
  if (!response.ok) throw new Error(`Lifecycle records could not be loaded (${response.status}).`);
  const records = ((await response.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }).documents || [];
  let queued = 0;
  let due = 0;
  for (const document of records) {
    const item = decodeFields(document.fields || {});
    const task = lifecycleNurtureTask({ uid: String(item.uid || ""), email: String(item.email || ""), event: String(item.event || ""), occurredAt: String(item.occurredAt || ""), promotionalNurtureAllowed: item.promotionalNurtureAllowed !== false });
    if (!task) continue;
    const created = await writeDocumentIfAbsent(accessToken, `funnel/nurture/records/${safeDocumentId(task.id)}`, { taskJson: JSON.stringify(task), status: dueForNurture(task, now) ? "ELIGIBLE" : "SCHEDULED", createdAt: now.toISOString(), updatedAt: now.toISOString() });
    if (created) queued += 1;
    if (dueForNurture(task, now)) due += 1;
  }
  return { checked: records.length, queued, due, delivery: "NOT_CONFIGURED" as const };
}

export async function saveLifecycleEvent(user: AuthenticatedUser, event: LifecycleEventName, attributionInput: unknown = {}) {
  const accessToken = await gcpToken();
  const organizationId = `org_${user.uid}`;
  const attribution = normalizeAttribution(attributionInput);
  if (Object.keys(attribution).length) {
    await writeDocument(accessToken, `organizations/${organizationId}/billing/attribution`, { attributionJson: JSON.stringify(attribution), updatedAt: new Date().toISOString() });
  }
  const occurredAt = new Date().toISOString();
  await writeLifecycleState(accessToken, user, event, attribution);
  await applyInstantlyProductLifecycle(accessToken, attribution, event, occurredAt);
  return attribution;
}

export async function readBillingAttribution(user: AuthenticatedUser): Promise<Attribution> {
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/billing/attribution`, await gcpToken());
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`Billing attribution could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  return storedAttribution(decodeFields(document.fields || {}).attributionJson);
}

export function shouldApplyBillingEvent(snapshot: BillingEventSnapshot, priorEventId = "", priorEventAt = "") {
  return snapshot.eventId !== priorEventId && (!priorEventAt || snapshot.stripeEventCreatedAt >= priorEventAt);
}

export async function saveBillingEvent(snapshot: BillingEventSnapshot) {
  const accessToken = await gcpToken();
  const organizationId = `org_${snapshot.uid}`;
  const eventPath = `organizations/${organizationId}/billingEvents/${safeDocumentId(snapshot.eventId)}`;
  const created = await writeDocumentIfAbsent(accessToken, eventPath, billingRecord(snapshot));
  if (!created) return { duplicate: true, applied: false };

  const currentPath = `organizations/${organizationId}/billing/current`;
  const currentResponse = await authorizedFetch(`${firestoreBase}/${currentPath}`, accessToken);
  if (currentResponse.status !== 404 && !currentResponse.ok) throw new Error(`Billing status could not be loaded (${currentResponse.status}).`);
  const prior = currentResponse.status === 404 ? {} : decodeFields(((await currentResponse.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const priorEventAt = String(prior.stripeEventCreatedAt || "");
  if (shouldApplyBillingEvent(snapshot, String(prior.eventId || ""), priorEventAt)) {
    await writeDocument(accessToken, currentPath, billingRecord(mergeBillingSnapshot(prior, snapshot)));
  }
  if (snapshot.subscriptionStatus === "active" || snapshot.subscriptionStatus === "trialing") {
    await writeDocumentIfAbsent(accessToken, `organizations/${organizationId}/lifecycleEvents/subscription_started`, {
      event: "subscription_started",
      uid: snapshot.uid,
      occurredAt: snapshot.updatedAt,
      attributionJson: JSON.stringify(snapshot.attribution)
    });
  }
  const paid = snapshot.subscriptionStatus === "active" || snapshot.subscriptionStatus === "trialing";
  const priorFunnelResponse = await authorizedFetch(`${firestoreBase}/organizations/${organizationId}/funnel/current`, accessToken);
  const priorFunnel = priorFunnelResponse.ok ? decodeFields(((await priorFunnelResponse.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}) : {};
  await writeDocument(accessToken, `organizations/${organizationId}/funnel/current`, {
    state: paid ? "PAID" : snapshot.subscriptionStatus === "past_due" ? "PAYMENT_FAILED" : "BILLING_UPDATED",
    freeFirstAwardAvailable: false,
    freeFirstAwardStartedAt: String(priorFunnel.freeFirstAwardStartedAt || ""),
    freeFirstAwardReportGeneratedAt: String(priorFunnel.freeFirstAwardReportGeneratedAt || ""),
    freeFirstAwardCompletedAt: String(priorFunnel.freeFirstAwardCompletedAt || ""),
    freeFirstAwardReportId: String(priorFunnel.freeFirstAwardReportId || ""),
    promotionalNurtureAllowed: priorFunnel.promotionalNurtureAllowed !== false,
    attributionJson: JSON.stringify(snapshot.attribution),
    updatedAt: snapshot.updatedAt
  });
  await writeLifecycleState(accessToken, { uid: snapshot.uid, email: "", emailVerified: false, name: "" }, paid ? "checkout_completed" : snapshot.subscriptionStatus === "past_due" ? "payment_failed" : "subscription_started", snapshot.attribution);
  if (snapshot.subscriptionStatus === "active" || snapshot.subscriptionStatus === "trialing") await applyInstantlyProductLifecycle(accessToken, snapshot.attribution, "subscription_started", snapshot.updatedAt, "STRIPE", snapshot.eventId);
  return { duplicate: false, applied: shouldApplyBillingEvent(snapshot, String(prior.eventId || ""), priorEventAt) };
}

export async function saveInstantlyRecord(record: InstantlyIntegrationRecord) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, `gtm/instantly/records/${safeDocumentId(record.id)}`, { recordJson: JSON.stringify(record), updatedAt: record.updatedAt }, "Instantly membership evidence");
  return record;
}

export interface InstantlyHandoffRecord extends HandoffReservation {
  source: string;
  providerCampaignId: string;
  providerMessageId: string;
  handoffStartedAt: string;
  leaseOwner: string;
  leaseExpiry: string;
  lastError: string;
  attemptCount: number;
}

function handoffDocumentId(normalizedEmail: string) {

  return `handoff_${createHash("sha256").update(normalizedEmail).digest("hex")}`;
}

export function instantlyHandoffDocumentPath(normalizedEmail: string) {
  return "gtm/instantly/handoffs/" + handoffDocumentId(normalizedEmail);
}

function handoffFromFields(fields: Record<string, unknown>): InstantlyHandoffRecord {
  return {
    idempotencyKey: String(fields.idempotencyKey || ""), normalizedEmail: String(fields.normalizedEmail || ""), campaignId: String(fields.campaignId || ""),
    handoffStatus: (fields.handoffStatus === "HANDED_OFF" || fields.handoffStatus === "FAILED" ? fields.handoffStatus : "HANDOFF_STARTED") as HandoffStatus,
    externalLeadId: String(fields.externalLeadId || ""), handedOffAt: String(fields.handedOffAt || ""), source: String(fields.source || ""),
    providerCampaignId: String(fields.providerCampaignId || ""), providerMessageId: String(fields.providerMessageId || ""),
    handoffStartedAt: String(fields.handoffStartedAt || ""), leaseOwner: String(fields.leaseOwner || ""), leaseExpiry: String(fields.leaseExpiry || ""), lastError: String(fields.lastError || ""), attemptCount: Number(fields.attemptCount || 0)
  };
}

/** A contact-scoped deterministic Firestore document is the final concurrency
 * boundary. It serializes all campaigns for one address and therefore enforces
 * both exact campaign idempotency and the cross-campaign 30-day cooldown. */
export async function reserveInstantlyHandoff(input: { idempotencyKey: string; normalizedEmail: string; campaignId: string; source: string }) {
  const accessToken = await gcpToken();
  const path = instantlyHandoffDocumentPath(input.normalizedEmail);
  const now = new Date().toISOString();
  const initial: InstantlyHandoffRecord = { ...input, handoffStatus: "HANDOFF_STARTED", externalLeadId: "", handedOffAt: "", providerCampaignId: input.campaignId, providerMessageId: "", handoffStartedAt: now, leaseOwner: randomUUID(), leaseExpiry: new Date(Date.now() + 10 * 60 * 1_000).toISOString(), lastError: "", attemptCount: 1 };
  if (await writeDocumentIfAbsent(accessToken, path, { ...initial })) return { acquired: true, record: initial };
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!response.ok) throw new Error(`Instantly handoff reservation could not be loaded (${response.status}).`);
  const existing = handoffFromFields(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}));
  const referenceAt = existing.handedOffAt || existing.handoffStartedAt;
  const withinCooldown = Boolean(referenceAt) && Date.now() - new Date(referenceAt).getTime() < 30 * 24 * 60 * 60 * 1_000;
  if (existing.campaignId !== input.campaignId && withinCooldown) return { acquired: false, record: existing, reason: "CONTACT_COOLDOWN_30D" as const };
  if (existing.campaignId === input.campaignId) return { acquired: false, record: existing, reason: existing.handoffStatus === "HANDED_OFF" ? "ALREADY_HANDED_OFF" as const : "EXISTING_RESERVATION" as const };
  // An expired record may be reused only after the cooldown; preserve its audit
  // key in the document history field and atomically replace the single guard.
  await writeDocument(accessToken, path, { ...initial, priorIdempotencyKey: existing.idempotencyKey, priorCampaignId: existing.campaignId, priorHandoffStatus: existing.handoffStatus });
  return { acquired: true, record: initial };
}

export async function completeInstantlyHandoff(idempotencyKey: string, normalizedEmail: string, externalLeadId: string) {
  const accessToken = await gcpToken();
  const path = instantlyHandoffDocumentPath(normalizedEmail);
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!response.ok) throw new Error(`Instantly handoff reservation could not be loaded (${response.status}).`);
  const current = handoffFromFields(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}));
  if (current.idempotencyKey !== idempotencyKey) throw new Error("Instantly handoff reservation key mismatch.");
  await writeDocument(accessToken, path, { ...current, handoffStatus: "HANDED_OFF", externalLeadId, providerCampaignId: current.campaignId, handedOffAt: new Date().toISOString(), leaseExpiry: "", lastError: "", attemptCount: current.attemptCount + 1 });
}

export async function failInstantlyHandoff(idempotencyKey: string, normalizedEmail: string, message: string) {
  const accessToken = await gcpToken();
  const path = instantlyHandoffDocumentPath(normalizedEmail);
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!response.ok) throw new Error(`Instantly handoff reservation could not be loaded (${response.status}).`);
  const current = handoffFromFields(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}));
  if (current.idempotencyKey !== idempotencyKey) throw new Error("Instantly handoff reservation key mismatch.");
  await writeDocument(accessToken, path, { ...current, handoffStatus: "FAILED", lastError: message.slice(0, 300), attemptCount: current.attemptCount + 1 });
}

export interface OutboundCircuitBreakerState {
  tripped: boolean;
  reason: string;
  detail: string;
  trippedAt: string;
}

const outboundCircuitPath = "gtm/instantly/safety/circuit-breaker";

export function outboundCircuitEventId(state: Pick<OutboundCircuitBreakerState, "reason" | "detail" | "trippedAt">) {
  return createHash("sha256").update(`${state.reason}:${state.detail}:${state.trippedAt}`).digest("hex").slice(0, 24);
}

export async function assertOutboundCircuitClosed() {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/${outboundCircuitPath}`, accessToken);
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`Outbound circuit breaker could not be read (${response.status}).`);
  const fields = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  if (fields.tripped === true || String(fields.tripped) === "true") throw new Error("Outbound circuit breaker is tripped.");
}


export async function readOutboundCircuitBreaker() {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/${outboundCircuitPath}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Outbound circuit breaker could not be read (${response.status}).`);
  const fields = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  const base = { tripped: fields.tripped === true || String(fields.tripped) === "true", reason: String(fields.reason || ""), detail: String(fields.detail || ""), trippedAt: String(fields.trippedAt || "") };
  return { ...base, incidentId: String(fields.incidentId || "") || outboundCircuitEventId(base), version: Math.max(1, Number(fields.version || 1)), generation: Math.max(1, Number(fields.generation || 1)), resetEventId: String(fields.resetEventId || ""), resetReason: String(fields.resetReason || ""), resolvedIncidentId: String(fields.resolvedIncidentId || ""), resolutionAuditId: String(fields.resolutionAuditId || "") };
}

/** Scheduler-visible breaker state intentionally excludes free-text detail,
 * which may contain a provider response or recipient-derived context. */
export function outboundCircuitTelemetry(state: Awaited<ReturnType<typeof readOutboundCircuitBreaker>>) {
  if (!state) return null;
  return {
    tripped: state.tripped,
    reason: state.reason,
    trippedAt: state.trippedAt,
    incidentId: state.incidentId,
    version: state.version,
    generation: state.generation,
    resetEventId: state.resetEventId,
    resolvedIncidentId: state.resolvedIncidentId,
    resolutionAuditId: state.resolutionAuditId
  };
}

export async function tripOutboundCircuitBreaker(reason: string, detail: string) {
  const prior = await readOutboundCircuitBreaker();
  if (prior?.tripped) return;
  const accessToken = await gcpToken();
  const state: OutboundCircuitBreakerState = { tripped: true, reason: reason.slice(0, 120), detail: detail.slice(0, 300), trippedAt: new Date().toISOString() };
  const next = { ...state, incidentId: outboundCircuitEventId(state), generation: prior?.generation || 1, version: prior ? prior.version + 1 : 1 };
  await writeDocument(accessToken, outboundCircuitPath, next);
}

export async function resetOutboundCircuitBreaker(input: { expectedEventId: string; reason: string; executionIdentity: string; prerequisites: Record<string, boolean>; dryRun: boolean }) {
  const current = await readOutboundCircuitBreaker();
  if (!current) throw new Error("No outbound circuit-breaker event exists.");
  const eventId = outboundCircuitEventId(current);
  if (eventId !== input.expectedEventId) throw new Error("Outbound circuit-breaker event is stale.");
  if (!current.tripped) {
    if (current.resetEventId === eventId && current.resetReason === input.reason) return { eventId, idempotent: true, cleared: true };
    throw new Error("Outbound circuit breaker is already cleared by a different reset.");
  }
  if (!input.reason.trim()) throw new Error("An explicit circuit-breaker reset reason is required.");
  if (!Object.values(input.prerequisites).every(Boolean)) throw new Error("Outbound circuit-breaker reset prerequisites are not satisfied.");
  const auditId = safeDocumentId(`reset:${eventId}:${input.reason.trim().toLowerCase()}`);
  const audit = { eventId, prior: current, reason: input.reason.trim().slice(0, 300), executionIdentity: input.executionIdentity, prerequisites: input.prerequisites, timestamp: new Date().toISOString() };
  if (input.dryRun) return { eventId, auditId, idempotent: false, cleared: false, audit };
  const accessToken = await gcpToken();
  const created = await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/reset-audits/${auditId}`, audit);
  if (!created) {
    const after = await readOutboundCircuitBreaker();
    if (after?.resetEventId === eventId && after.resetReason === audit.reason) return { eventId, auditId, idempotent: true, cleared: true };
  }
  await writeDocument(accessToken, outboundCircuitPath, { ...current, tripped: false, resetEventId: eventId, resetReason: audit.reason, resetExecutionIdentity: input.executionIdentity, resetAt: audit.timestamp });
  return { eventId, auditId, idempotent: false, cleared: true };
}

export async function closeOutboundCircuitIncident(input: { expectedEventId: string; expectedVersion: number; reason: string; executionIdentity: string; tombstoneId: string; prerequisites: Record<string, boolean>; dryRun: boolean }) {
  const current = await readOutboundCircuitBreaker();
  if (!current?.tripped) throw new Error("No active outbound circuit-breaker incident exists.");
  const eventId = outboundCircuitEventId(current);
  if (eventId !== input.expectedEventId || current.version !== input.expectedVersion) throw new Error("Outbound circuit-breaker incident is stale.");
  if (!input.reason.trim() || !input.tombstoneId.trim() || !Object.values(input.prerequisites).every(Boolean)) throw new Error("Outbound incident-closure prerequisites are not satisfied.");
  const auditId = safeDocumentId(`closure:${eventId}:${input.tombstoneId}:${input.reason.trim().toLowerCase()}`);
  const audit = { auditId, eventId, expectedVersion: input.expectedVersion, prior: current, reason: input.reason.trim().slice(0, 300), executionIdentity: input.executionIdentity, tombstoneId: input.tombstoneId, prerequisites: input.prerequisites, codeRuleVersion: "outbound-incident-closure-v1", timestamp: new Date().toISOString() };
  if (input.dryRun) return { eventId, auditId, cleared: false, idempotent: false, nextGeneration: current.generation + 1, audit };
  const accessToken = await gcpToken();
  await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/incidents/records/${safeDocumentId(eventId)}`, { incidentId: eventId, stateJson: JSON.stringify(current), preservedAt: audit.timestamp, codeRuleVersion: audit.codeRuleVersion });
  const created = await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/incident-closures/records/${auditId}`, audit);
  if (!created) {
    const after = await readOutboundCircuitBreaker();
    if (after?.resetEventId === eventId && after.resetReason === audit.reason) return { eventId, auditId, cleared: true, idempotent: true, nextGeneration: after.generation };
  }
  const next = { ...current, tripped: false, version: current.version + 1, generation: current.generation + 1, resetEventId: eventId, resetReason: audit.reason, resetExecutionIdentity: input.executionIdentity, resetAt: audit.timestamp, resolvedIncidentId: eventId, resolutionAuditId: auditId, codeRuleVersion: audit.codeRuleVersion };
  await writeDocument(accessToken, outboundCircuitPath, next);
  return { eventId, auditId, cleared: true, idempotent: false, nextGeneration: next.generation };
}

/**
 * Resolves a post-write ambiguity only after the associated recipient has been
 * either adopted from Instantly or permanently quarantined by the caller. This
 * is intentionally separate from the historical-contact closure: a missing
 * provider lead is not evidence that the recipient was contacted.
 */
export async function closeAmbiguousProviderOutcomeIncident(input: { expectedEventId: string; expectedVersion: number; reason: string; executionIdentity: string; resolutionRecordIds: string[]; prerequisites: Record<string, boolean>; dryRun: boolean }) {
  const current = await readOutboundCircuitBreaker();
  if (!current) throw new Error("No outbound circuit-breaker event exists.");
  const eventId = outboundCircuitEventId(current);
  if (!current.tripped) {
    if (current.resetEventId === input.expectedEventId) return { eventId: input.expectedEventId, auditId: current.resolutionAuditId || "", cleared: true, idempotent: true, nextGeneration: current.generation };
    throw new Error("No active outbound circuit-breaker incident exists.");
  }
  if (eventId !== input.expectedEventId || current.version !== input.expectedVersion || current.reason !== "AMBIGUOUS_PROVIDER_OUTCOME") throw new Error("Outbound ambiguous-provider incident is stale or mismatched.");
  if (!input.reason.trim() || !input.resolutionRecordIds.length || !Object.values(input.prerequisites).every(Boolean)) throw new Error("Outbound ambiguous-provider resolution prerequisites are not satisfied.");
  const auditId = safeDocumentId(`ambiguous-closure:${eventId}:${input.resolutionRecordIds.slice().sort().join(":")}:${input.reason.trim().toLowerCase()}`);
  const audit = {
    auditId,
    eventId,
    expectedVersion: input.expectedVersion,
    prior: current,
    reason: input.reason.trim().slice(0, 300),
    executionIdentity: input.executionIdentity,
    resolutionRecordIds: [...new Set(input.resolutionRecordIds)].sort(),
    prerequisites: input.prerequisites,
    codeRuleVersion: "ambiguous-provider-outcome-closure-v1",
    timestamp: new Date().toISOString()
  };
  if (input.dryRun) return { eventId, auditId, cleared: false, idempotent: false, nextGeneration: current.generation + 1, audit };
  const accessToken = await gcpToken();
  await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/incidents/records/${safeDocumentId(eventId)}`, { incidentId: eventId, stateJson: JSON.stringify(current), preservedAt: audit.timestamp, codeRuleVersion: audit.codeRuleVersion });
  const created = await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/ambiguous-handoff-closures/records/${auditId}`, audit);
  if (!created) {
    const after = await readOutboundCircuitBreaker();
    if (after?.resetEventId === eventId && after.resolutionAuditId === auditId) return { eventId, auditId, cleared: true, idempotent: true, nextGeneration: after.generation };
  }
  const next = { ...current, tripped: false, version: current.version + 1, generation: current.generation + 1, resetEventId: eventId, resetReason: audit.reason, resetExecutionIdentity: input.executionIdentity, resetAt: audit.timestamp, resolvedIncidentId: eventId, resolutionAuditId: auditId, codeRuleVersion: audit.codeRuleVersion };
  await writeDocument(accessToken, outboundCircuitPath, next);
  return { eventId, auditId, cleared: true, idempotent: false, nextGeneration: next.generation };
}

/** Closes a bounded provider-safety incident after every failed reservation
 * has been adopted or permanently quarantined. It preserves the original
 * incident and never creates, retries, or removes a provider lead. */
export async function closeProviderSafetyIncident(input: { expectedEventId: string; expectedVersion: number; reason: string; executionIdentity: string; resolutionRecordIds: string[]; prerequisites: Record<string, boolean>; dryRun: boolean }) {
  const current = await readOutboundCircuitBreaker();
  if (!current) throw new Error("No outbound circuit-breaker event exists.");
  const eventId = outboundCircuitEventId(current);
  if (!current.tripped) {
    if (current.resetEventId === input.expectedEventId) return { eventId: input.expectedEventId, auditId: current.resolutionAuditId || "", cleared: true, idempotent: true, nextGeneration: current.generation };
    throw new Error("No active outbound circuit-breaker incident exists.");
  }
  const supportedReasons = new Set(["AMBIGUOUS_PROVIDER_OUTCOME", "DUPLICATE_PROVIDER_ENROLLMENT"]);
  if (eventId !== input.expectedEventId || current.version !== input.expectedVersion || !supportedReasons.has(current.reason)) throw new Error("Outbound provider-safety incident is stale or mismatched.");
  if (!input.reason.trim() || !input.resolutionRecordIds.length || !Object.values(input.prerequisites).every(Boolean)) throw new Error("Outbound provider-safety resolution prerequisites are not satisfied.");
  const resolutionRecordIds = [...new Set(input.resolutionRecordIds)].sort();
  const auditId = safeDocumentId(`provider-safety-closure:${eventId}:${resolutionRecordIds.join(":")}:${input.reason.trim().toLowerCase()}`);
  const audit = { auditId, eventId, expectedVersion: input.expectedVersion, prior: current, reason: input.reason.trim().slice(0, 300), executionIdentity: input.executionIdentity, resolutionRecordIds, prerequisites: input.prerequisites, codeRuleVersion: "provider-safety-closure-v1", timestamp: new Date().toISOString() };
  if (input.dryRun) return { eventId, auditId, cleared: false, idempotent: false, nextGeneration: current.generation + 1, audit };
  const accessToken = await gcpToken();
  await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/incidents/records/${safeDocumentId(eventId)}`, { incidentId: eventId, stateJson: JSON.stringify(current), preservedAt: audit.timestamp, codeRuleVersion: audit.codeRuleVersion });
  const created = await writeDocumentIfAbsent(accessToken, `gtm/instantly/safety/provider-safety-closures/records/${auditId}`, audit);
  if (!created) {
    const after = await readOutboundCircuitBreaker();
    if (after?.resetEventId === eventId && after.resolutionAuditId === auditId) return { eventId, auditId, cleared: true, idempotent: true, nextGeneration: after.generation };
  }
  const next = { ...current, tripped: false, version: current.version + 1, generation: current.generation + 1, resetEventId: eventId, resetReason: audit.reason, resetExecutionIdentity: input.executionIdentity, resetAt: audit.timestamp, resolvedIncidentId: eventId, resolutionAuditId: auditId, codeRuleVersion: audit.codeRuleVersion };
  await writeDocument(accessToken, outboundCircuitPath, next);
  return { eventId, auditId, cleared: true, idempotent: false, nextGeneration: next.generation };
}
/**
 * The automatic dispatcher must see every bounded persisted membership, not
 * only Firestore's first page. Otherwise a historical or newly-created record
 * beyond page one could look eligible and trigger a duplicate provider write.
 */
export async function readInstantlyRecords(limit = 2_500): Promise<InstantlyIntegrationRecord[]> {
  const accessToken = await gcpToken();
  const maximum = Math.max(1, Math.min(Math.floor(limit), 2_500));
  const records: InstantlyIntegrationRecord[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: String(Math.min(200, maximum - records.length)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/instantly/records?${query}`, accessToken);
    if (response.status === 404) return records;
    if (!response.ok) throw new Error(`Instantly records could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (records.length >= maximum) break;
      try {
        const value = JSON.parse(String(decodeFields(document.fields || {}).recordJson || "")) as InstantlyIntegrationRecord;
        if (value?.id) records.push(value);
      } catch { /* A malformed historical record cannot make a recipient eligible. */ }
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || records.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("Instantly record pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (records.length < maximum);
  return records;
}

/** Historical provider membership is not an in-flight write. The durable
 * handoff lease is the only authoritative reservation boundary. */
/** Reservations are the duplicate-write boundary, so they use the same
 * bounded complete pagination as membership records. */
export async function listInstantlyHandoffReservations(limit = 2_500): Promise<InstantlyHandoffRecord[]> {
  const accessToken = await gcpToken();
  const maximum = Math.max(1, Math.min(Math.floor(limit), 2_500));
  const reservations: InstantlyHandoffRecord[] = [];
  const seenPageTokens = new Set<string>();
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: String(Math.min(200, maximum - reservations.length)) });
    if (pageToken) query.set("pageToken", pageToken);
    const response = await authorizedFetch(`${firestoreBase}/gtm/instantly/handoffs?${query}`, accessToken);
    if (response.status === 404) return reservations;
    if (!response.ok) throw new Error(`Instantly handoff reservations could not be loaded (${response.status}).`);
    const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }>; nextPageToken?: string };
    for (const document of body.documents || []) {
      if (reservations.length >= maximum) break;
      reservations.push(handoffFromFields(decodeFields(document.fields || {})));
    }
    const nextPageToken = String(body.nextPageToken || "");
    if (!nextPageToken || reservations.length >= maximum) break;
    if (seenPageTokens.has(nextPageToken)) throw new Error("Instantly handoff reservation pagination returned a repeated continuation token.");
    seenPageTokens.add(nextPageToken);
    pageToken = nextPageToken;
  } while (reservations.length < maximum);
  return reservations;
}

export function hasActiveInstantlyHandoffReservation(reservations: readonly InstantlyHandoffRecord[], now = Date.now()) {
  return reservations.some((reservation) => reservation.handoffStatus === "HANDOFF_STARTED" && (!reservation.leaseExpiry || !Number.isFinite(Date.parse(reservation.leaseExpiry)) || Date.parse(reservation.leaseExpiry) > now));
}

export async function saveInstantlyWebhookEvent(event: InstantlyWebhookEvent) {
  const accessToken = await gcpToken();
  return writeDocumentIfAbsent(accessToken, `gtm/instantly/events/${safeDocumentId(event.id)}`, { eventJson: JSON.stringify(event), occurredAt: event.occurredAt });
}

export async function saveInstantlyStatus(status: Record<string, unknown>) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/instantly/status/current", { statusJson: JSON.stringify(status), updatedAt: new Date().toISOString() }, "Instantly reconciliation snapshot");
}

export async function readInstantlyStatus(): Promise<Record<string, unknown> | null> {
  const accessToken = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/gtm/instantly/status/current`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Instantly status could not be loaded (${response.status}).`);
  try { return JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).statusJson || "")) as Record<string, unknown>; } catch { return null; }
}

export interface GtmDispatchActivation {
  segment: "DIRECT" | "PARTNER";
  campaignId: string;
  configurationFingerprint: string;
  canaryRecordId: string;
  providerLeadId: string;
  acceptedAt: string;
  providerSentAt: string;
  outcome: "NONE" | "ACCEPTED" | "SENT" | "FAILED";
  dailyCapacity: number;
  lastSuccessfulDispatchAt: string;
  failureReason: string;
  stateVersion: number;
  updatedAt: string;
}
function dispatchActivationPath(segment: "DIRECT" | "PARTNER") { return `gtm/instantly/dispatch-activations/${segment.toLowerCase()}`; }
export async function readGtmDispatchActivation(segment: "DIRECT" | "PARTNER"): Promise<GtmDispatchActivation | null> {
  const token = await gcpToken();
  const response = await authorizedFetch(`${firestoreBase}/${dispatchActivationPath(segment)}`, token);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Dispatch activation could not be loaded (${response.status}).`);
  try { return JSON.parse(String(decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}).activationJson || "")) as GtmDispatchActivation; } catch { return null; }
}
export async function saveGtmDispatchActivation(next: GtmDispatchActivation) {
  const token = await gcpToken();
  await writeDocument(token, dispatchActivationPath(next.segment), { activationJson: JSON.stringify(next), updatedAt: next.updatedAt }, "Instantly dispatch activation");
  await writeDocumentIfAbsent(token, `gtm/instantly/dispatch-audits/${safeDocumentId(`${next.segment}:${next.stateVersion}:${next.updatedAt}`)}`, { activationJson: JSON.stringify(next), occurredAt: next.updatedAt });
}

async function applyInstantlyProductLifecycle(accessToken: string, attribution: Attribution, event: LifecycleEventName, occurredAt: string, outcomeSource: "PRODUCT" | "STRIPE" = "PRODUCT", sourceEventId?: string) {
  const leadId = String(attribution.lead_id || "");
  if (!leadId) return;
  const response = await authorizedFetch(`${firestoreBase}/gtm/instantly/records?pageSize=200`, accessToken);
  if (response.status === 404 || !response.ok) return;
  const records = (((await response.json()) as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> }).documents || []).flatMap((document) => {
    try { const record = JSON.parse(String(decodeFields(document.fields || {}).recordJson || "")) as InstantlyIntegrationRecord; return record?.id ? [record] : []; } catch { return []; }
  });
  const record = records.find((item) => item.instantlyLeadId === leadId || item.productAttributionId === leadId);
  if (!record) return;
  const lifecycle = event === "first_report_started" ? { freeFirstAwardStartedAt: occurredAt } : event === "report_generated" ? { reportGeneratedAt: occurredAt } : event === "subscription_started" ? { paidAt: occurredAt } : event === "checkout_started" ? { sequenceStopRequestedAt: occurredAt } : {};
  if (!Object.keys(lifecycle).length) return;
  // Product engagement is canonical evidence that cold outreach must stop. The
  // current Instantly API key is intentionally read-first; this durable stop
  // request prevents a later reconciliation from treating the contact as an
  // eligible cold-sequence candidate while preserving the provider record.
  const updated = { ...record, ...lifecycle, sequenceStopRequestedAt: occurredAt, sequenceStopReason: event === "first_report_started" ? "FREE_FIRST_AWARD_STARTED" : event === "report_generated" ? "REPORT_GENERATED" : "PAID", updatedAt: occurredAt };
  await writeDocument(accessToken, `gtm/instantly/records/${safeDocumentId(updated.id)}`, { recordJson: JSON.stringify(updated), updatedAt: updated.updatedAt });
  if (updated.email) await recordGtmContactSuppression(updated.email, [event === "subscription_started" ? "existing_customer" : "existing_signup"], "first_party_product_lifecycle");
  const type = event === "first_report_started" ? "FREE_FIRST_AWARD_STARTED" : event === "report_generated" ? "REPORT_GENERATED" : event === "checkout_started" ? "CHECKOUT_STARTED" : event === "subscription_started" ? "PAID" : null;
  if (type) {
    await writeDocumentIfAbsent(accessToken, `gtm/opportunity-outcomes/records/${safeDocumentId(`${outcomeSource}:${sourceEventId || `${event}:${record.id}`}`)}`, {
      eventJson: JSON.stringify({
        id: `${outcomeSource}:${sourceEventId || `${event}:${record.id}`}`,
        source: outcomeSource,
        sourceEventId: sourceEventId || `${event}:${record.id}`,
        type,
        occurredAt,
        organization: record.organization || null,
        canonicalOrganizationId: record.canonicalOrganizationId || null,
        instantlyLeadId: record.instantlyLeadId || null,
        evidence: { source: outcomeSource === "STRIPE" ? "Stripe webhook" : "first-party product lifecycle", reference: sourceEventId || event, confidence: "KNOWN" }
      } satisfies GtmOutcomeEvent), source: outcomeSource, sourceEventId: sourceEventId || `${event}:${record.id}`, occurredAt
    });
  }
}

export async function readBillingStatus(user: AuthenticatedUser) {
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/billing/current`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Billing status could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  const subscriptionStatus = String(record.subscriptionStatus || "");
  return {
    stripeCustomerId: String(record.stripeCustomerId || ""),
    stripeSubscriptionId: String(record.stripeSubscriptionId || ""),
    stripePriceId: String(record.stripePriceId || ""),
    planKey: String(record.planKey || ""),
    subscriptionStatus,
    foundingPricingApplied: record.foundingPricingApplied === true,
    currentPeriodStart: String(record.currentPeriodStart || ""),
    currentPeriodEnd: String(record.currentPeriodEnd || ""),
    cancelAtPeriodEnd: record.cancelAtPeriodEnd === true,
    entitlementActive: subscriptionIsEntitled(subscriptionStatus),
    updatedAt: String(record.updatedAt || "")
  };
}

function billingRecord(snapshot: BillingEventSnapshot) {
  return { ...snapshot, attributionJson: JSON.stringify(snapshot.attribution) };
}

function mergeBillingSnapshot(prior: Record<string, unknown>, snapshot: BillingEventSnapshot): BillingEventSnapshot {
  const invoice = snapshot.eventType.startsWith("invoice.");
  return {
    ...snapshot,
    stripeCustomerId: snapshot.stripeCustomerId || String(prior.stripeCustomerId || ""),
    stripeSubscriptionId: snapshot.stripeSubscriptionId || String(prior.stripeSubscriptionId || ""),
    stripePriceId: snapshot.stripePriceId || String(prior.stripePriceId || ""),
    currentPeriodStart: snapshot.currentPeriodStart || String(prior.currentPeriodStart || ""),
    currentPeriodEnd: snapshot.currentPeriodEnd || String(prior.currentPeriodEnd || ""),
    cancelAtPeriodEnd: invoice ? prior.cancelAtPeriodEnd === true : snapshot.cancelAtPeriodEnd,
    attribution: { ...storedAttribution(prior.attributionJson), ...snapshot.attribution }
  };
}

function storedAttribution(value: unknown): Attribution {
  try { return normalizeAttribution(JSON.parse(String(value || "{}"))); }
  catch { return {}; }
}

async function writeLifecycleState(accessToken: string, user: AuthenticatedUser, event: LifecycleEventName, attribution: Attribution, detail: Record<string, unknown> = {}) {
  const occurredAt = new Date().toISOString();
  const organizationId = `org_${user.uid}`;
  await writeDocumentIfAbsent(accessToken, `organizations/${organizationId}/lifecycleEvents/${event}`, { event, uid: user.uid, occurredAt, attributionJson: JSON.stringify(attribution) });
  const funnelAccountPath = `funnel/accounts/records/${safeDocumentId(user.uid)}`;
  const priorResponse = await authorizedFetch(`${firestoreBase}/${funnelAccountPath}`, accessToken);
  const prior = priorResponse.ok ? decodeFields(((await priorResponse.json()) as { fields?: Record<string, FirestoreValue> }).fields || {}) : {};
  await writeDocument(accessToken, funnelAccountPath, {
    uid: user.uid,
    email: user.email,
    state: event.toUpperCase(),
    occurredAt,
    attributionJson: JSON.stringify(attribution),
    event,
    promotionalNurtureAllowed: prior.promotionalNurtureAllowed !== false,
    detailsJson: JSON.stringify(detail)
  });
}


function summarize(id: string, request: CompilationRequest, result: CompilationResult, createdAt: string, updatedAt: string, sourceCount = request.files.length): SavedReportSummary {
  const unresolvedItems = buildReportAttention(result).length;
  return { id, organizationName: request.organizationName, grantName: request.grantName, reportingPeriod: request.reportingPeriod, status: canGenerateReviewPackage(result) ? "ready" : "review_required", evidenceCoveragePercent: result.validation.evidenceCoveragePercent, unresolvedItems, sourceCount, createdAt, updatedAt };
}

async function uploadObject(accessToken: string, objectName: string, file: CompilationRequest["files"][number]) {
  const encoded = file.data.split(",", 2)[1];
  if (!encoded) throw new Error(`Source file ${file.name} is invalid.`);
  const response = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(objectName)}`, {
    method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": file.mimeType }, body: Buffer.from(encoded, "base64")
  });
  if (!response.ok) throw new Error(`Source file ${file.name} could not be stored.`);
}

async function deleteObject(accessToken: string, objectName: string) {
  const response = await authorizedFetch(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(objectName)}`, accessToken, { method: "DELETE" });
  if (!response.ok && response.status !== 404) throw new Error("Supporting evidence metadata was updated, but the prior stored object could not be removed.");
}

export interface StoredSource {
  role: CompilerFile["role"];
  name: string;
  mimeType: string;
  size: number;
  objectName: string;
  sha256?: string;
  evidenceId?: string;
  uploadedAt?: string;
  parsingStatus?: SupportingEvidenceFile["parsingStatus"];
  relevance?: SupportingEvidenceFile["relevance"];
  evidenceMatches?: SupportingEvidenceFile["matches"];
}

async function readOwnedReportRecord(user: AuthenticatedUser, reportId: string) {
  if (!/^report_[a-f0-9]{32}$/.test(reportId)) throw new Error("Invalid report identifier.");
  const accessToken = await gcpToken();
  const path = `organizations/org_${user.uid}/reports/${reportId}`;
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!response.ok) throw new Error("Saved report was not found.");
  const existing = decodeFields(((await response.json()) as { fields: Record<string, FirestoreValue> }).fields);
  if (existing.ownerUid !== user.uid || !existing.resultJson) throw new Error("Saved report was not found.");
  return { accessToken, path, existing };
}

function evidenceSourceRecord(file: CompilerFile, evidence: SupportingEvidenceFile, objectName: string): StoredSource {
  return {
    role: "supportingEvidence",
    name: file.name,
    mimeType: file.mimeType,
    size: file.size,
    objectName,
    sha256: sourceFileHash(file),
    evidenceId: evidence.id,
    uploadedAt: evidence.uploadedAt,
    parsingStatus: evidence.parsingStatus,
    relevance: evidence.relevance,
    evidenceMatches: evidence.matches
  };
}

function publicSources(sources: StoredSource[]): PersistedReportSource[] {
  return sources.map((source) => ({
    role: source.role,
    name: source.name,
    mimeType: source.mimeType,
    size: source.size,
    evidenceId: source.evidenceId,
    uploadedAt: source.uploadedAt,
    parsingStatus: source.parsingStatus,
    relevance: source.relevance,
    evidenceMatches: source.evidenceMatches
  }));
}

function manifestSources(sources: StoredSource[]): AnalysisSourceManifest[] {
  return sources.map((source) => ({
    role: source.role,
    name: source.name,
    size: source.size,
    sha256: source.sha256 || createHash("sha256").update(`${source.role}\0${source.objectName}\0${source.size}`).digest("hex"),
    ...(source.relevance ? { relevance: source.relevance } : {}),
    ...(source.evidenceMatches?.length ? { evidenceTargetIds: source.evidenceMatches.filter((match) => match.status === "matched" || match.confirmedByUser).map((match) => match.targetId).sort() } : {})
  }));
}

function sourceFileHash(file: CompilerFile) {
  const encoded = file.data.split(",", 2)[1] || "";
  return createHash("sha256").update(Buffer.from(encoded, "base64")).digest("hex");
}

function finalizeReliabilityWorkflow(request: CompilationRequest, result: CompilationResult, priorManifest?: AnalysisManifest, sources: StoredSource[] = []) {
  return applyWorkflowState(request, applyRuntimeIntegrity(result, priorManifest, manifestSources(sources)));
}

function withAnalysisManifest(reportId: string, request: CompilationRequest, result: CompilationResult, sources: StoredSource[], createdAt: string) {
  const finalized = finalizeReliabilityWorkflow(request, result, undefined, sources);
  const manifest = buildAnalysisManifest({ reportId, result: finalized, sources: manifestSources(sources), createdAt });
  return { result: { ...finalized, analysisManifest: manifest }, manifest };
}

function parseAnalysisManifest(value: unknown): AnalysisManifest | undefined {
  try {
    const parsed = JSON.parse(String(value || "")) as Partial<AnalysisManifest>;
    return parsed?.analysisId && parsed?.canonicalBusinessStateHash && Array.isArray(parsed.sourceFiles) ? parsed as AnalysisManifest : undefined;
  } catch {
    return undefined;
  }
}

async function persistAnalysisManifest(accessToken: string, reportPath: string, manifest: AnalysisManifest, prior?: AnalysisManifest) {
  await writeDocument(accessToken, `${reportPath}/analyses/${safeDocumentId(manifest.analysisId)}`, {
    analysisId: manifest.analysisId,
    createdAt: manifest.createdAt,
    canonicalBusinessStateHash: manifest.canonicalBusinessStateHash,
    deploymentRevision: manifest.deploymentRevision,
    manifestJson: JSON.stringify(manifest)
  });
  if (prior) await saveReliabilityDriftEvents(compareAnalysisManifests(prior, manifest).events);
}

export function synchronizeEvidenceSourceState(sources: StoredSource[], evidenceFiles: SupportingEvidenceFile[]) {
  const authoritative = new Map(evidenceFiles.map((file) => [file.id, file]));
  return sources.map((source) => {
    if (!source.evidenceId) return source;
    const evidence = authoritative.get(source.evidenceId);
    return evidence ? {
      ...source,
      parsingStatus: evidence.parsingStatus,
      relevance: evidence.relevance,
      evidenceMatches: evidence.matches
    } : source;
  });
}

function refreshEvidenceWorkflow(record: Record<string, unknown>, sources: StoredSource[], result: CompilationResult) {
  const request = reportRequest(record, sources);
  return finalizeReliabilityWorkflow(request, applyWorkflowState(request, result), undefined, sources);
}

async function reconcilePersistedResult(record: Record<string, unknown>, result: CompilationResult, accessToken: string) {
  const sources = persistedSources(record);
  const request = reportRequest(record, sources);
  let normalized = normalizeExplicitRequirementStatuses(canonicalizePersistedRequirements(restoreCoreFinancialBaseline(record, result)));
  if (mappingsNeedDeterministicRecovery(normalized)) normalized = await recoverDeterministicFinancialState(request, sources, normalized, accessToken);
  const reconciled = applyWorkflowState(request, applyEvidenceMatches(normalized, result.evidenceFiles || []));
  return finalizeReliabilityWorkflow(request, reconciled, parseAnalysisManifest(record.manifestJson), sources);
}

function canonicalizePersistedRequirements(result: CompilationResult): CompilationResult {
  const requirements = canonicalizeRequirements(result.requirements);
  const retainedIds = new Set(requirements.map((item) => item.id));
  return {
    ...result,
    requirements,
    validation: {
      ...result.validation,
      findings: result.validation.findings.filter((finding) => !finding.itemId.startsWith("requirement:") || retainedIds.has(finding.itemId.slice("requirement:".length)))
    }
  };
}

function restoreCoreFinancialBaseline(record: Record<string, unknown>, current: CompilationResult) {
  const core = parseCompilationResult(record.coreResultJson);
  if (!core || core.mappings.length !== current.mappings.length || mappingsNeedDeterministicRecovery(core)) return current;
  const transactionIds = new Set(core.mappings.map((mapping) => mapping.transactionId));
  const financialFinding = (item: CompilationResult["validation"]["findings"][number]) => item.itemId === "ledger"
    || item.itemId.startsWith("mapping:")
    || transactionIds.has(item.itemId)
    || transactionIds.has(item.itemId.replace(/^mapping:/, ""));
  return {
    ...current,
    mappings: core.mappings,
    financialAnalysis: core.financialAnalysis,
    qualityChecks: [
      ...current.qualityChecks.filter((check) => check.id !== "deterministic-ledger" && !check.id.startsWith("deterministic-financial-")),
      ...core.qualityChecks.filter((check) => check.id === "deterministic-ledger" || check.id.startsWith("deterministic-financial-"))
    ],
    validation: {
      ...current.validation,
      findings: [...current.validation.findings.filter((finding) => !financialFinding(finding)), ...core.validation.findings.filter(financialFinding)]
    }
  };
}

async function recoverDeterministicFinancialState(request: CompilationRequest, sources: StoredSource[], result: CompilationResult, accessToken: string) {
  const ledgerSource = sources.find((source) => source.role === "ledgerExport");
  if (!ledgerSource) return result;
  try {
    const ledger = await downloadStoredSource(accessToken, ledgerSource);
    const requestWithLedger = {
      ...request,
      files: request.files.map((file) => file.role === "ledgerExport" && file.name === ledger.name ? ledger : file)
    };
    const normalized = await normalizeCompilationSources(requestWithLedger);
    if (!normalized.ledgerRows.length) return result;
    return applyDeterministicAccuracyChecks(normalized.request, result, normalized.ledgerRows);
  } catch (error) {
    console.error("GrantDeskHQ financial-state recovery skipped:", error instanceof Error ? error.message : "Unknown error");
    return result;
  }
}

async function downloadStoredSource(accessToken: string, source: StoredSource): Promise<CompilerFile> {
  const response = await authorizedFetch(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(source.objectName)}?alt=media`, accessToken);
  if (!response.ok) throw new Error(`Stored accounting source could not be read (${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer()).toString("base64");
  return { role: source.role, name: source.name, mimeType: source.mimeType, size: source.size, data: `data:${source.mimeType};base64,${data}` };
}

export function mappingsNeedDeterministicRecovery(result: Pick<CompilationResult, "mappings">) {
  if (result.mappings.length < 10) return false;
  const unresolved = result.mappings.filter((mapping) => mapping.reportTreatment === "needs_category_review" || mapping.mappingConfidence === "unmapped").length;
  return unresolved >= 3 && unresolved / result.mappings.length >= 0.5;
}

function parseCompilationResult(value: unknown): CompilationResult | null {
  try {
    const parsed = JSON.parse(String(value || "")) as Partial<CompilationResult>;
    return parsed && Array.isArray(parsed.mappings) && Array.isArray(parsed.qualityChecks) && parsed.validation ? parsed as CompilationResult : null;
  } catch {
    return null;
  }
}

export function sourcesAfterEvidenceReplacement(priorSources: StoredSource[], replaceEvidenceId?: string) {
  if (!replaceEvidenceId) return [...priorSources];
  return priorSources.filter((source) => !(source.role === "supportingEvidence" && source.evidenceId === replaceEvidenceId));
}

export function persistedSources(record: Record<string, unknown>): StoredSource[] {
  const current = parseStoredSources(record.sourcesJson);
  const immutableCore = parseStoredSources(record.coreSourcesJson).filter((source) => source.role !== "supportingEvidence");
  const merged = [...immutableCore, ...current];
  return [...new Map(merged.map((source) => [storedSourceKey(source), source])).values()];
}

function parseStoredSources(value: unknown): StoredSource[] {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed.filter(isStoredSource) : [];
  } catch {
    return [];
  }
}

function isStoredSource(value: unknown): value is StoredSource {
  if (!value || typeof value !== "object") return false;
  const source = value as Partial<StoredSource>;
  return typeof source.role === "string" && typeof source.name === "string" && typeof source.objectName === "string";
}

function storedSourceKey(source: StoredSource) {
  return source.evidenceId ? `evidence:${source.evidenceId}` : `core:${source.role}:${source.objectName}`;
}

function assertCoreSourceBindingsPreserved(before: StoredSource[], after: StoredSource[]) {
  const afterKeys = new Set(after.filter((source) => source.role !== "supportingEvidence").map(storedSourceKey));
  const missing = before.filter((source) => source.role !== "supportingEvidence" && !afterKeys.has(storedSourceKey(source)));
  if (missing.length) throw new Error("Supporting evidence could not be updated because a core report source binding would be lost.");
}

function reportRequest(record: Record<string, unknown>, sources: StoredSource[]): CompilationRequest {
  return {
    organizationName: String(record.organizationName || ""),
    grantName: String(record.grantName || ""),
    reportingPeriod: String(record.reportingPeriod || ""),
    files: sources.map((source) => ({ role: source.role, name: source.name, mimeType: source.mimeType, size: source.size, data: "data:application/octet-stream;base64," }))
  };
}

function validateEvidenceFiles(files: CompilerFile[]) {
  if (!files.length || files.some((file) => file.role !== "supportingEvidence")) throw new Error("Only supporting evidence files can be added here.");
  const actualSizes = files.map((file) => encodedFileSize(file.data));
  if (actualSizes.some((size) => size === null)) throw new Error("Every evidence file must contain valid base64-encoded file data.");
  if (files.some((file, index) => Math.abs((actualSizes[index] || 0) - file.size) > 2)) throw new Error("One or more evidence file sizes do not match the uploaded data.");
  if (files.some((file) => file.evidenceId && !isEvidenceId(file.evidenceId))) throw new Error("One or more supporting evidence identifiers are invalid.");
  if (files.some((file) => !isSupportedEvidenceFile(file))) throw new Error("One or more supporting evidence files use an unsupported format.");
  const maxFileBytes = configuredPositiveInteger("EVIDENCE_MAX_FILE_BYTES", MAX_EVIDENCE_FILE_BYTES);
  if (actualSizes.some((size) => (size || 0) > maxFileBytes)) throw new Error("One or more supporting evidence files exceed the configured file limit.");
}

function isSupportedEvidenceFile(file: CompilerFile) {
  return /\.(xlsx|csv|pdf|docx|txt|png|jpe?g)$/i.test(file.name);
}

function configuredPositiveInteger(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function isEvidenceId(value: string) {
  return /^evidence_[a-zA-Z0-9_-]{8,80}$/.test(value);
}

function safeEvidenceId(value: string) {
  if (!isEvidenceId(value)) throw new Error("Invalid evidence identifier.");
  return value;
}

type CachedEvidenceAnalysis = Pick<SupportingEvidenceFile, "parsingStatus" | "relevance" | "matches" | "parsingMessage">;

async function analyzeSupportingEvidenceCached(accessToken: string, files: CompilerFile[], result: CompilationResult) {
  const targetFingerprint = createHash("sha256").update(JSON.stringify(
    buildEvidenceTargets(result).map((target) => ({ id: target.id, type: target.type })).sort((left, right) => left.id.localeCompare(right.id))
  )).digest("hex");
  const keys = files.map((file) => evidenceAnalysisCacheKey(file, targetFingerprint));
  const cached = await Promise.all(keys.map((key) => readCachedJson<CachedEvidenceAnalysis>(accessToken, `evidenceAnalysisCache/${key}`, "analysisJson")));
  const missingIndexes = cached.flatMap((value, index) => value ? [] : [index]);
  const analyzedMissing = missingIndexes.length
    ? await analyzeSupportingEvidence(missingIndexes.map((index) => files[index]), result)
    : [];
  const analyzedByIndex = new Map(missingIndexes.map((index, offset) => [index, analyzedMissing[offset]]));

  return Promise.all(files.map(async (file, index) => {
    let analysis = cached[index];
    const candidate = analyzedByIndex.get(index);
    if (!analysis && candidate) {
      const cacheCandidate: CachedEvidenceAnalysis = {
        parsingStatus: candidate.parsingStatus,
        relevance: candidate.relevance,
        matches: candidate.matches,
        parsingMessage: candidate.parsingMessage
      };
      if (candidate.parsingStatus === "parsed") {
        const path = `evidenceAnalysisCache/${keys[index]}`;
        const created = await writeDocumentIfAbsent(accessToken, path, {
          compilationVersion: COMPILATION_VERSION,
          createdAt: new Date().toISOString(),
          analysisJson: JSON.stringify(cacheCandidate)
        });
        analysis = created ? cacheCandidate : await readCachedJson<CachedEvidenceAnalysis>(accessToken, path, "analysisJson") || cacheCandidate;
      } else {
        analysis = cacheCandidate;
      }
    }
    const fallback: CachedEvidenceAnalysis = analysis || {
      parsingStatus: "failed",
      relevance: "review",
      matches: [],
      parsingMessage: "Evidence analysis is temporarily unavailable."
    };
    return {
      id: file.evidenceId || `evidence_${randomUUID().replaceAll("-", "")}`,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      uploadedAt: file.uploadedAt && Number.isFinite(Date.parse(file.uploadedAt)) ? file.uploadedAt : new Date().toISOString(),
      ...fallback
    } satisfies SupportingEvidenceFile;
  }));
}

function evidenceAnalysisCacheKey(file: CompilerFile, targetFingerprint: string) {
  const digest = createHash("sha256");
  digest.update(COMPILATION_VERSION);
  digest.update("\0");
  digest.update(targetFingerprint);
  digest.update("\0");
  digest.update(file.name);
  digest.update("\0");
  digest.update(file.mimeType);
  digest.update("\0");
  digest.update(String(file.size));
  digest.update("\0");
  digest.update(createHash("sha256").update(file.data).digest());
  return digest.digest("hex");
}

async function readCachedJson<T>(accessToken: string, path: string, field: string): Promise<T | null> {
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Analysis cache could not be read (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  if (record.compilationVersion !== COMPILATION_VERSION || !record[field]) return null;
  try { return JSON.parse(String(record[field])) as T; }
  catch { return null; }
}

async function queryReliabilityCollection<T>(accessToken: string, path: string, field: string): Promise<T[]> {
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Reliability history could not be loaded (${response.status}).`);
  const body = await response.json() as { documents?: Array<{ fields?: Record<string, FirestoreValue> }> };
  return (body.documents || []).flatMap((document) => {
    const record = decodeFields(document.fields || {});
    try { return record[field] ? [JSON.parse(String(record[field])) as T] : []; }
    catch { return []; }
  });
}

function parseCanaryResult(value: unknown): ReliabilityCanaryResult | null {
  try {
    const parsed = JSON.parse(String(value || "")) as Partial<ReliabilityCanaryResult>;
    return parsed?.runId && parsed?.status && Array.isArray(parsed.assertions) ? parsed as ReliabilityCanaryResult : null;
  } catch {
    return null;
  }
}

async function writeDocumentIfAbsent(accessToken: string, path: string, record: Record<string, unknown>) {
  const response = await authorizedFetch(`${firestoreBase}/${path}?currentDocument.exists=false`, accessToken, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: encodeFields(record) })
  });
  if (response.ok) return true;
  if (response.status === 409 || response.status === 412) return false;
  throw new Error(`Analysis cache could not be saved (${response.status}).`);
}

export function firestoreWriteErrorCategory(value: unknown) {
  const status = value && typeof value === "object" && !Array.isArray(value) ? String((value as { error?: { status?: unknown } }).error?.status || "") : "";
  return /^[A-Z][A-Z_]{2,63}$/.test(status) ? status : "UNCLASSIFIED";
}

async function writeDocument(accessToken: string, path: string, record: Record<string, unknown>, operation = "Workspace record") {
  const url = `${firestoreBase}/${path}`;
  const body = JSON.stringify({ fields: encodeFields(record) });
  const init = { method: "PATCH", headers: { "Content-Type": "application/json" }, body };
  const retryableStatuses = new Set([408, 429, 500, 502, 503, 504]);
  // Firestore permits only a limited write rate to an individual document.
  // Several idempotent scheduler lanes may legitimately reconcile the same
  // compact control-plane document. Retry across that short rate window rather
  // than reporting an operational failure or dropping the newest snapshot.
  const maxAttempts = 7;
  let response: Response | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    response = await authorizedFetch(url, accessToken, init);
    if (response.ok || !retryableStatuses.has(response.status) || attempt === maxAttempts) break;
    const configuredBase = Number(process.env.PERSISTENCE_RETRY_BASE_MS);
    const base = Number.isFinite(configuredBase) && configuredBase >= 0 ? configuredBase : 500;
    const delay = persistenceRetryDelay(response.headers.get("retry-after"), attempt, base);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  if (!response?.ok) {
    let category = "UNCLASSIFIED";
    try { category = firestoreWriteErrorCategory(await response?.clone().json()); } catch { /* Provider text may contain data; retain only the safe category. */ }
    throw new Error(`${operation} could not be saved (${response?.status || 503}; ${category}; payload_bytes=${Buffer.byteLength(body)}).`);
  }
}

/** A zero Retry-After is not a safe immediate retry for a contended Firestore
 * document. Preserve bounded exponential backoff unless the provider gives a
 * positive wait value. */
export function persistenceRetryDelay(retryAfterHeader: string | null, attempt: number, base: number, random = Math.random()) {
  const retryAfter = Number(retryAfterHeader);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1_000, 10_000);
  return Math.min(Math.max(base, 1) * (2 ** Math.max(attempt - 1, 0)) + Math.floor(Math.max(0, Math.min(random, 0.999999)) * 250), 10_000);
}
export async function gcpToken() {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) return tokenCache.token;
  const response = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", { headers: { "Metadata-Flavor": "Google" } });
  if (!response.ok) throw new Error("Cloud service credentials are unavailable.");
  const body = await response.json() as { access_token: string; expires_in: number };
  tokenCache = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return body.access_token;
}

function authorizedFetch(url: string, token: string, init: RequestInit = {}) {
  return fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
}

type FirestoreValue = { stringValue?: string; integerValue?: string; doubleValue?: number; booleanValue?: boolean };
function encodeFields(record: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, typeof value === "number" ? (Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }) : typeof value === "boolean" ? { booleanValue: value } : { stringValue: String(value ?? "") }]));
}
function decodeFields(fields: Record<string, FirestoreValue>) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.stringValue ?? (value.integerValue !== undefined ? Number(value.integerValue) : value.doubleValue ?? value.booleanValue ?? "")]));
}
function finiteNumber(value: unknown) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function safeName(name: string) { return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120); }
function safeDocumentId(value: string) {
  const safe = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 140);
  if (!safe) throw new Error("Invalid billing event identifier.");
  return safe;
}

function safeGtmContactDocumentId(value: string) {
  const safe = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 180);
  if (!/^contact_[a-zA-Z0-9_-]+$/.test(safe)) throw new Error("Invalid GTM contact enrichment identifier.");
  return safe;
}

function safeChannelSeedDocumentId(value: string) {
  if (!/^channel_seed_[a-f0-9]{24}$/.test(value)) throw new Error("Invalid GTM channel seed identifier.");
  return value;
}

function safeFeedbackDocumentId(value: string) {
  if (!/^feedback_[a-f0-9]{32}$/.test(value)) throw new Error("Invalid feedback identifier.");
  return value;
}

function safeOutreachDocumentId(value: string) {
  if (!/^outreach_(direct|partner)_[a-z0-9_]+$/.test(value)) throw new Error("Invalid GTM outreach identifier.");
  return value;
}

function safeConversionLearningDocumentId(value: string) {
  if (!/^conversion_[a-z0-9_]+$/.test(value)) throw new Error("Invalid GTM conversion learning identifier.");
  return value;
}

/** Decodes a stored human-confirmed outreach event; it does not send or schedule email. */
export function outreachFromRecord(record: Record<string, unknown>): OutreachRecord | null {
  const id = String(record.id || "");
  const type = String(record.type || "");
  if (!/^outreach_(direct|partner)_[a-z0-9_]+$/.test(id) || (type !== "DIRECT_NONPROFIT" && type !== "PARTNER")) return null;
  const sentAt = String(record.sentAt || "") || null;
  const parsed = {
    ...record,
    email: String(record.email || "") || null,
    canonicalOpportunityId: String(record.canonicalOpportunityId || "") || null,
    whyNowSignal: String(record.whyNowSignal || "") || null,
    signalSource: String(record.signalSource || "") || null,
    sentAt,
    sentTimePrecision: sentAt ? "DATE_CONFIRMED" : "DATE_NOT_RECORDED",
    lastContactAt: String(record.lastContactAt || "") || null,
    followUpDueAt: String(record.followUpDueAt || "") || null,
    secondFollowUpDueAt: String(record.secondFollowUpDueAt || "") || null,
    finalCloseDueAt: String(record.finalCloseDueAt || "") || null,
    followUpStage: String(record.followUpStage || "") || undefined,
    sentBy: String(record.sentBy || "") || null,
    channel: String(record.channel || "") || null,
    messageVariant: String(record.messageVariant || "") || null,
    initialOutreachGuard: "DO_NOT_SEND_NEW_INITIAL_OUTREACH"
  } as OutreachRecord;
  const validEmail = parsed.email === null || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(parsed.email);
  return parsed.source === "HUMAN_CONFIRMED_OUTREACH" && parsed.status === "SENT" && validEmail ? parsed : null;
}

function feedbackFromRecord(record: Record<string, unknown>): FeedbackSubmission | null {
  const categories = ["PRODUCT_FEEDBACK", "FEATURE_REQUEST", "PROBLEM_BUG", "BILLING_ACCOUNT", "SALES", "PARTNERSHIP", "OTHER"]; const statuses = ["NEW", "REVIEWED", "PLANNED", "RESOLVED", "CLOSED"]; const dispositions = ["UNREVIEWED", "GENUINE_PROSPECT", "POTENTIAL_PARTNER", "RESOLVED_REQUEST", "DUPLICATE", "TEST", "SPAM"]; const id = String(record.id || "");
  if (!/^feedback_[a-f0-9]{32}$/.test(id) || !categories.includes(String(record.category)) || !statuses.includes(String(record.status))) return null;
  const notification = String(record.notificationStatus || ""); const notificationStatus = notification === "SENT" || notification === "FAILED" || notification === "IN_APP_ACKNOWLEDGED" ? notification : "IN_APP_UNREAD";
  const disposition = dispositions.includes(String(record.disposition)) ? String(record.disposition) as FeedbackDisposition : "UNREVIEWED";
  return { id, createdAt: String(record.createdAt || ""), userId: String(record.userId || "") || null, name: String(record.name || ""), email: String(record.email || ""), organization: String(record.organization || ""), category: String(record.category) as FeedbackSubmission["category"], message: String(record.message || ""), sourcePage: String(record.sourcePage || ""), status: String(record.status) as FeedbackSubmission["status"], disposition, adminNotes: String(record.adminNotes || ""), linkedCustomerId: String(record.linkedCustomerId || "") || null, notificationStatus: notificationStatus as FeedbackSubmission["notificationStatus"], acknowledgedAt: String(record.acknowledgedAt || "") || null };
}

function contactSuppressionDocumentId(email: string) {
  return `email_${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 40)}`;
}

function organizationSuppressionDocumentId(domain: string) {
  return `organization_${createHash("sha256").update(domain.trim().toLowerCase()).digest("hex").slice(0, 40)}`;
}

function normalizeSuppressionOrganizationDomain(value: string) {
  const domain = value.trim().toLowerCase().replace(/^www\./, "");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) return "";
  if (/(?:^|\.)(gmail|yahoo|hotmail|outlook)\.com$/.test(domain)) return "";
  return domain;
}

function parseSuppressionReasons(value: unknown) {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed.filter((reason): reason is string => typeof reason === "string" && reason.trim().length > 0).map((reason) => reason.trim()) : [];
  } catch {
    return [];
  }
}

async function organizationExistsForEmail(accessToken: string, email: string) {
  const response = await authorizedFetch(`${firestoreBase}:runQuery`, accessToken, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "organizations" }],
        where: { fieldFilter: { field: { fieldPath: "ownerEmail" }, op: "EQUAL", value: { stringValue: email } } },
        limit: 1
      }
    })
  });
  if (!response.ok) throw new Error(`Organization suppression query could not be completed (${response.status}).`);
  const rows = await response.json() as Array<{ document?: unknown }>;
  return rows.some((row) => Boolean(row.document));
}
