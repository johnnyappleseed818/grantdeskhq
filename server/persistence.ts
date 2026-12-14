import { createHash, randomUUID } from "node:crypto";
import { canGenerateReviewPackage, isValidCompilationRequestId } from "../src/lib/prototype.ts";
import type { CompilationRequest, CompilationResult, PersistedCompilationResponse, SavedReportSummary } from "../src/types/prototype.ts";
import type { AwardDiscoveryScan, DailySocialScan } from "../src/lib/gtm.ts";
import type { FeedbackDisposition, FeedbackSubmission } from "../src/lib/feedback.ts";
import type { AuthenticatedUser } from "./auth.ts";
import type { BillingEventSnapshot } from "./billing.ts";

const projectId = process.env.GOOGLE_CLOUD_PROJECT || "grantdeskhq-proto-ek-2026";
const bucket = process.env.REPORT_FILES_BUCKET || "grantdeskhq-proto-ek-2026-report-files";
const firestoreBase = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
const compilationVersion = "2026-08-10-evidence-v2";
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

export async function saveCompilation(user: AuthenticatedUser, request: CompilationRequest, result: CompilationResult) {
  const now = new Date().toISOString();
  const organizationId = `org_${user.uid}`;
  const reportId = compilationReportId(user.uid, request.requestId);
  const accessToken = await gcpToken();
  const sources = await Promise.all(request.files.map(async (file) => {
    const objectName = `${organizationId}/reports/${reportId}/sources/${file.role}-${safeName(file.name)}`;
    await uploadObject(accessToken, objectName, file);
    return { role: file.role, name: file.name, mimeType: file.mimeType, size: file.size, objectName };
  }));
  const summary = summarize(reportId, request, result, now, now);
  await writeDocument(accessToken, `organizations/${organizationId}`, {
    id: organizationId, ownerUid: user.uid, ownerEmail: user.email, name: request.organizationName, createdAt: now, updatedAt: now
  });
  const setupAudit = sanitizeSetupDecisions(request, user.uid);
  await writeDocument(accessToken, `organizations/${organizationId}/reports/${reportId}`, {
    ...summary,
    ownerUid: user.uid,
    requestId: request.requestId || "",
    compilationVersion,
    resultJson: JSON.stringify(result),
    sourcesJson: JSON.stringify(sources),
    auditJson: JSON.stringify([...setupAudit, { at: now, actorUid: user.uid, action: "compiled", detail: "Our AI-powered solution prepared the draft, then completed an independent source check and deterministic validation." }])
  });
  return { reportId, report: summary, result };
}

export async function readCompilationByRequest(user: AuthenticatedUser, requestId: string | undefined): Promise<PersistedCompilationResponse | null> {
  if (!isValidCompilationRequestId(requestId)) return null;
  const reportId = compilationReportId(user.uid, requestId);
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/reports/${reportId}`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Saved report could not be checked (${response.status}).`);
  const record = decodeFields(((await response.json()) as { fields?: Record<string, FirestoreValue> }).fields || {});
  if (record.ownerUid !== user.uid || record.requestId !== requestId || record.compilationVersion !== compilationVersion || !record.resultJson) return null;
  const result = JSON.parse(String(record.resultJson)) as CompilationResult;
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
  return { reportId, report, result };
}

export function compilationReportId(userUid: string, requestId: string | undefined) {
  if (!isValidCompilationRequestId(requestId)) return `report_${randomUUID().replaceAll("-", "")}`;
  const digest = createHash("sha256").update(`${userUid}:${requestId}`).digest("hex").slice(0, 32);
  return `report_${digest}`;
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
  return (body.documents || []).map((document) => decodeFields(document.fields || {}) as unknown as SavedReportSummary);
}

export async function saveReview(user: AuthenticatedUser, reportId: string, result: CompilationResult, itemId: string) {
  if (!/^report_[a-f0-9]{32}$/.test(reportId)) throw new Error("Invalid report identifier.");
  const accessToken = await gcpToken();
  const path = `organizations/org_${user.uid}/reports/${reportId}`;
  const existingResponse = await authorizedFetch(`${firestoreBase}/${path}`, accessToken);
  if (!existingResponse.ok) throw new Error("Saved report was not found.");
  const existing = decodeFields(((await existingResponse.json()) as { fields: Record<string, FirestoreValue> }).fields);
  if (existing.ownerUid !== user.uid) throw new Error("Saved report was not found.");
  const now = new Date().toISOString();
  const priorAudit = JSON.parse(String(existing.auditJson || "[]")) as unknown[];
  const requestLike = { organizationName: String(existing.organizationName), grantName: String(existing.grantName), reportingPeriod: String(existing.reportingPeriod), files: [] } as CompilationRequest;
  const summary = summarize(reportId, requestLike, result, String(existing.createdAt), now, Number(existing.sourceCount || 0));
  await writeDocument(accessToken, path, {
    ...existing,
    ...summary,
    resultJson: JSON.stringify(result),
    auditJson: JSON.stringify([...priorAudit, { at: now, actorUid: user.uid, action: "review_confirmed", itemId }])
  });
  return { report: summary };
}

export async function saveGtmDailyScan(scan: DailySocialScan) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/daily-social", {
    generatedAt: scan.generatedAt,
    itemCount: scan.items.length,
    scanJson: JSON.stringify(scan)
  });
  return scan;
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

export async function saveGtmAwardScan(scan: AwardDiscoveryScan) {
  const accessToken = await gcpToken();
  await writeDocument(accessToken, "gtm/daily-awards", {
    generatedAt: scan.generatedAt,
    itemCount: scan.opportunities.length,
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

export async function saveBillingEvent(snapshot: BillingEventSnapshot) {
  const accessToken = await gcpToken();
  const organizationId = `org_${snapshot.uid}`;
  const eventId = safeDocumentId(snapshot.eventId);
  await writeDocument(accessToken, `organizations/${organizationId}/billingEvents/${eventId}`, { ...snapshot });
  await writeDocument(accessToken, `organizations/${organizationId}/billing/current`, { ...snapshot });
}

export async function readBillingStatus(user: AuthenticatedUser) {
  const response = await authorizedFetch(`${firestoreBase}/organizations/org_${user.uid}/billing/current`, await gcpToken());
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Billing status could not be loaded (${response.status}).`);
  const document = await response.json() as { fields?: Record<string, FirestoreValue> };
  const record = decodeFields(document.fields || {});
  return {
    plan: String(record.plan || ""),
    interval: String(record.interval || ""),
    status: String(record.status || ""),
    updatedAt: String(record.updatedAt || "")
  };
}

function summarize(id: string, request: CompilationRequest, result: CompilationResult, createdAt: string, updatedAt: string, sourceCount = request.files.length): SavedReportSummary {
  const unresolvedItems = result.qualityChecks.filter((item) => item.required && item.status !== "passed").length
    + result.validation.findings.filter((item) => item.verdict !== "source_matched").length;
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

async function writeDocument(accessToken: string, path: string, record: Record<string, unknown>) {
  const response = await authorizedFetch(`${firestoreBase}/${path}`, accessToken, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields: encodeFields(record) }) });
  if (!response.ok) throw new Error(`Workspace record could not be saved (${response.status}).`);
}

async function gcpToken() {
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
function safeName(name: string) { return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120); }
function safeDocumentId(value: string) {
  const safe = value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 140);
  if (!safe) throw new Error("Invalid billing event identifier.");
  return safe;
}
function safeFeedbackDocumentId(value: string) {
  if (!/^feedback_[a-f0-9]{32}$/.test(value)) throw new Error("Invalid feedback identifier.");
  return value;
}

function feedbackFromRecord(record: Record<string, unknown>): FeedbackSubmission | null {
  const categories = ["PRODUCT_FEEDBACK", "FEATURE_REQUEST", "PROBLEM_BUG", "BILLING_ACCOUNT", "SALES", "PARTNERSHIP", "OTHER"];
  const statuses = ["NEW", "REVIEWED", "PLANNED", "RESOLVED", "CLOSED"]; const dispositions = ["UNREVIEWED", "GENUINE_PROSPECT", "POTENTIAL_PARTNER", "RESOLVED_REQUEST", "DUPLICATE", "TEST", "SPAM"]; const id = String(record.id || "");
  if (!/^feedback_[a-f0-9]{32}$/.test(id) || !categories.includes(String(record.category)) || !statuses.includes(String(record.status))) return null;
  const legacyNotification = String(record.notificationStatus || "");
  return { id, createdAt: String(record.createdAt || ""), userId: String(record.userId || "") || null, name: String(record.name || ""), email: String(record.email || ""), organization: String(record.organization || ""), category: String(record.category) as FeedbackSubmission["category"], message: String(record.message || ""), sourcePage: String(record.sourcePage || ""), status: String(record.status) as FeedbackSubmission["status"], disposition: dispositions.includes(String(record.disposition)) ? String(record.disposition) as FeedbackSubmission["disposition"] : "UNREVIEWED", adminNotes: String(record.adminNotes || ""), linkedCustomerId: String(record.linkedCustomerId || "") || null, notificationStatus: legacyNotification === "SENT" || legacyNotification === "FAILED" || legacyNotification === "IN_APP_ACKNOWLEDGED" ? legacyNotification : "IN_APP_UNREAD", acknowledgedAt: String(record.acknowledgedAt || "") || null };
}
