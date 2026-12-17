import { listGtmChannelSeeds, saveGtmChannelSeed, type GtmScannerRecoveryCohort } from "./persistence.ts";
import { hasOfficialPublishedContactForVerification, reconcileUnverifiedOfficialPublishedContacts, scannerScrapeGraphPageLimit, verifyOfficialPublishedScannerContacts } from "./gtmScrapeGraphEnrichment.ts";
import type { ChannelSeedRecord } from "../src/lib/gtmChannelSeeds.ts";

export type ChannelSeedEnrichmentSegment = "DIRECT" | "PARTNER";
export type ChannelSeedEnrichmentOptions = {
  /** Scheduler-only recovery mode: verify one already-published address without
   * falling through to any contact-discovery provider. */
  onlyCanonicalRecordId?: string;
  /** Maximum documented verifier credits this invocation may consume. */
  verificationCreditCap?: number;
};
export interface ChannelSeedEnrichmentResult { segment: ChannelSeedEnrichmentSegment; selected: number; previewCount: number | null; submitted: number; resourceId: string | null; providerStatus: string | null; blocked: string | null; }

/** Safe aggregate telemetry for the scheduler and System Health. It contains
 * no organization, contact, source URL, provider ID, or provider payload. */
export function summarizeChannelSeedLifecycle(seeds: ReadonlyArray<Pick<ChannelSeedRecord, "segment" | "source" | "lifecycle" | "organizationDomain" | "scannerClaimedDomain" | "officialOrganizationEvidenceUrl" | "scannerValidatedContact" | "scrapeGraphVerificationStatus" | "enrichmentProviderStatus" | "enrichmentLastProviderError" | "rejectionReason">>) {
  const freshCounts = () => ({ total: 0, lifecycle: {} as Record<string, number>, providerStatus: {} as Record<string, number>, terminalReason: {} as Record<string, number> });
  const freshScannerBlockers = () => ({ total: 0, discovered: 0, missingOfficialDomain: 0, missingOfficialContactPage: 0, missingNamedDecisionMaker: 0, missingPublishedWorkEmail: 0, verificationRequired: 0, suppressedOrPriorContact: 0, duplicate: 0, icpRejected: 0, schedulerOrProcessingFailure: 0, verifiedButNotReady: 0, other: 0 });
  const direct = freshCounts();
  const partner = freshCounts();
  const directScannerBlockers = freshScannerBlockers();
  const partnerScannerBlockers = freshScannerBlockers();
  const increment = (target: ReturnType<typeof freshCounts>, key: "lifecycle" | "providerStatus" | "terminalReason", value: string | null | undefined) => {
    if (!value) return;
    target[key][value] = (target[key][value] || 0) + 1;
  };
  for (const seed of seeds) {
    if (seed.segment !== "DIRECT" && seed.segment !== "PARTNER") continue;
    const target = seed.segment === "DIRECT" ? direct : partner;
    target.total += 1;
    increment(target, "lifecycle", seed.lifecycle);
    increment(target, "providerStatus", seed.enrichmentProviderStatus);
    if (seed.lifecycle === "ENRICHMENT_FAILED" || seed.lifecycle === "CONTACT_UNRESOLVED" || seed.lifecycle === "REJECTED") increment(target, "terminalReason", seed.rejectionReason);
    if (seed.source !== "chatgpt_scanner_drive") continue;
    const scanner = seed.segment === "DIRECT" ? directScannerBlockers : partnerScannerBlockers;
    scanner.total += 1;
    if (seed.lifecycle === "DISCOVERED") scanner.discovered += 1;
    const reason = String(seed.rejectionReason || seed.enrichmentLastProviderError || "").toUpperCase();
    const contact = seed.scannerValidatedContact;
    // One earliest blocking gate per seed prevents inflated, overlapping counts.
    if (seed.lifecycle === "VERIFIED") scanner.verifiedButNotReady += 1;
    else if (/SUPPRESSION|ALREADY_CONTACTED|DO_NOT_CONTACT|BOUNCE/.test(reason)) scanner.suppressedOrPriorContact += 1;
    else if (/DUPLICATE/.test(reason) || seed.lifecycle === "DUPLICATE") scanner.duplicate += 1;
    else if (seed.lifecycle === "REJECTED" || /ICP|SOURCE_CLAIM_NOT_INDEPENDENTLY_VERIFIED|OUTSIDE_ICP/.test(reason)) scanner.icpRejected += 1;
    else if (/HTTP_|TIMEOUT|PROCESSING|UNAVAILABLE|FAILED/.test(reason) && seed.lifecycle !== "DISCOVERED") scanner.schedulerOrProcessingFailure += 1;
    else if (!seed.organizationDomain && !seed.scannerClaimedDomain) scanner.missingOfficialDomain += 1;
    else if (!seed.officialOrganizationEvidenceUrl && seed.lifecycle !== "EVIDENCE_QUALIFIED") scanner.missingOfficialContactPage += 1;
    else if (!contact?.fullName || !contact.title) scanner.missingNamedDecisionMaker += 1;
    else if (!contact.email) scanner.missingPublishedWorkEmail += 1;
    else if (seed.scrapeGraphVerificationStatus === "VERIFICATION_REQUIRED" || /VERIFICATION/.test(reason)) scanner.verificationRequired += 1;
    else scanner.other += 1;
  }
  return { total: direct.total + partner.total, direct, partner, scannerBlockers: { total: directScannerBlockers.total + partnerScannerBlockers.total, direct: directScannerBlockers, partner: partnerScannerBlockers } };
}

/** Idempotent, no-cost public-contact preparation. It uses only an
 * organization-published, role-fit address and keeps verification mandatory;
 * it cannot invoke a paid discovery provider or campaign transport. */
export async function enrichChannelSeedsWithPublicContacts(segment: ChannelSeedEnrichmentSegment, env: NodeJS.ProcessEnv = process.env, options: ChannelSeedEnrichmentOptions = {}): Promise<ChannelSeedEnrichmentResult> {
  const allSeeds = await normalizePersistedProviderNoResultSeeds(
    await reconcileUnverifiedOfficialPublishedContacts(await listGtmChannelSeeds())
  );
  const candidates = options.onlyCanonicalRecordId
    ? allSeeds.filter((seed) => seed.id === options.onlyCanonicalRecordId)
    : allSeeds.filter((seed) => seed.segment === segment && seed.lifecycle === "EVIDENCE_QUALIFIED");
  const publishedContacts = candidates
    .filter((seed) => hasOfficialPublishedContactForVerification(seed, segment))
    .sort((left, right) => left.importedAt.localeCompare(right.importedAt) || left.id.localeCompare(right.id))
    .slice(0, publicContactVerificationBatchLimit(env));
  if (publishedContacts.length) {
    return options.verificationCreditCap === undefined
      ? verifyOfficialPublishedScannerContacts(segment, publishedContacts, env)
      : verifyOfficialPublishedScannerContacts(segment, publishedContacts, env, { creditCap: options.verificationCreditCap });
  }
  return {
    segment,
    selected: candidates.length,
    previewCount: null,
    submitted: 0,
    resourceId: null,
    providerStatus: "PUBLIC_CONTACT_REQUIRED",
    blocked: options.onlyCanonicalRecordId ? "NO_SCOPED_OFFICIAL_PUBLISHED_CONTACT" : "NO_OFFICIAL_PUBLISHED_CONTACT"
  };
}

export function publicContactVerificationBatchLimit(env: NodeJS.ProcessEnv) {
  const configured = Number(env.GTM_PUBLIC_CONTACT_VERIFICATION_MAX_PER_RUN || 10);
  return Number.isInteger(configured) && configured > 0 ? Math.min(25, configured) : 10;
}

/** Historical Instantly submissions are preserved for audit. The cancelled
 * integration is never polled or retried by production workers. */
export async function reconcileChannelSeedEnrichment(segment: ChannelSeedEnrichmentSegment) {
  const seeds = (await normalizePersistedProviderNoResultSeeds(await listGtmChannelSeeds()))
    .filter((seed) => seed.segment === segment && seed.lifecycle === "ENRICHMENT_SUBMITTED");
  return {
    segment,
    reconciled: 0,
    verified: 0,
    pending: seeds.length,
    neverSubmitted: 0,
    processing: 0,
    completedButUnreconciled: 0,
    providerRejected: 0,
    rateLimited: 0,
    missingProviderObject: 0,
    stale: 0,
    failed: 0,
    blocked: seeds.length ? "INSTANTLY_RETIRED_HISTORICAL_RECONCILIATION_REQUIRED" : null
  };
}

const providerNoRoleFitReasons = new Set(["NO_ROLE_FIT_PROVIDER_CONTACT", "NO_ROLE_FIT_VERIFIED_PROVIDER_CONTACT"]);
export function isProviderNoRoleFitReason(reason: string | null | undefined) { return providerNoRoleFitReasons.has(String(reason || "")); }

/** Legacy completed no-result rows predate CONTACT_UNRESOLVED. Migrate only
 * that exact terminal outcome in place; failed provider operations and
 * ambiguous submissions retain their existing fail-closed state. */
export function normalizeProviderNoRoleFitSeed(seed: ChannelSeedRecord): ChannelSeedRecord {
  if (seed.lifecycle === "ENRICHMENT_FAILED" && seed.enrichmentProviderStatus === "COMPLETED" && isProviderNoRoleFitReason(seed.rejectionReason)) {
    return { ...seed, lifecycle: "CONTACT_UNRESOLVED", enrichmentResult: seed.enrichmentResult || seed.rejectionReason || "NO_ROLE_FIT_VERIFIED_PROVIDER_CONTACT" };
  }
  return seed;
}

async function normalizePersistedProviderNoResultSeeds(seeds: Awaited<ReturnType<typeof listGtmChannelSeeds>>) {
  const normalized = seeds.map(normalizeProviderNoRoleFitSeed);
  await Promise.all(normalized.flatMap((seed, index) => seed === seeds[index] ? [] : [saveGtmChannelSeed(seed)]));
  return normalized;
}

function text(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
export function providerLeadIsVerified(lead: Record<string, unknown>) { return Number(lead.verification_status) === 1; }
/** The provider distinguishes target resource, enrichment operation, and optional
 * background-import job. Old persisted records used enrichmentJobId for the
 * operation; they remain readable but are never sent to the resource endpoint. */
export function superSearchProviderReferences(seed: Pick<ChannelSeedRecord, "enrichmentResourceId" | "enrichmentBackgroundJobId" | "enrichmentOperationId" | "enrichmentJobId">) {
  return {
    resourceId: text(seed.enrichmentResourceId),
    backgroundJobId: text(seed.enrichmentBackgroundJobId),
    operationId: text(seed.enrichmentOperationId || (!seed.enrichmentBackgroundJobId ? seed.enrichmentJobId : ""))
  };
}
export function backgroundJobProcessing(job: Record<string, unknown> | null) {
  if (!job) return false;
  return !["completed", "complete", "success", "failed", "error", "cancelled", "canceled"].includes(text(job.status).toLowerCase());
}
export function backgroundJobFailed(job: Record<string, unknown> | null) {
  if (!job) return false;
  return ["failed", "error", "cancelled", "canceled"].includes(text(job.status).toLowerCase());
}
/** A deliberately small first recovery probe avoids repeating the former
 * 43/50-record request against a workspace with a bounded credit allowance.
 * Operators may raise it only through the deployed configuration after a
 * successful provider result and capacity review. */
/**
 * The former default of one was a one-off recovery probe.  Normal durable
 * processing remains deliberately bounded, but lets the configured provider
 * allowance determine how many independent organizations can be submitted.
 */
export function superSearchBatchLimit(env: NodeJS.ProcessEnv) { const configured = Number(env.GTM_SUPERSEARCH_MAX_PER_RUN || 10); return Number.isInteger(configured) && configured > 0 ? Math.min(25, configured) : 10; }
export function superSearchSubmissionLimit(candidateCount: number, allowance: number, env: NodeJS.ProcessEnv) {
  return Math.max(0, Math.min(Math.max(0, Math.floor(candidateCount)), superSearchBatchLimit(env), Math.max(0, Math.floor(allowance))));
}
export function superSearchAccessRecoveryVersion(env: NodeJS.ProcessEnv) { return String(env.GTM_SUPERSEARCH_ACCESS_RECOVERY_VERSION || "v1").trim().slice(0, 80) || "v1"; }
export function superSearchAvailableCredits(plan: unknown): number | null {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return null;
  const root = plan as Record<string, unknown>;
  const expectedProduct = String(root.plan_id_leadfinder || root.leadfinder_plan_id || "").trim();
  const entries: Array<Record<string, unknown>> = [];
  const visit = (value: unknown, depth = 0) => {
    if (depth > 4 || !value) return;
    if (Array.isArray(value)) { value.forEach((item) => visit(item, depth + 1)); return; }
    if (typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record.available_credits !== undefined) entries.push(record);
    Object.values(record).forEach((item) => visit(item, depth + 1));
  };
  visit(root);
  const selected = entries.find((entry) => !expectedProduct || String(entry.product || entry.plan_id || "").trim() === expectedProduct) || entries[0];
  const value = Number(selected?.available_credits);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
export function superSearchEligibleSeed(seed: { organizationDomain?: string | null; source?: string; lifecycle: string; rejectionReason?: string | null; enrichmentTerminalAt?: string | null; enrichmentAttemptCount?: number | null; enrichmentAccessRecoveryVersion?: string | null; scrapeGraphVerificationStatus?: string | null }, recoveryVersion = "v1") {
  if (!seed.organizationDomain) return false;
  // An official-page address is useful contact discovery, but never a reason
  // to spend on a second discovery operation while mailbox verification is
  // still required.  Other qualified records remain independently selectable.
  if (seed.scrapeGraphVerificationStatus === "VERIFICATION_REQUIRED") return false;
  if (seed.lifecycle === "ENRICHMENT_BLOCKED" && String(seed.rejectionReason || "").startsWith("INSTANTLY_SUPERSEARCH_")) return seed.enrichmentAccessRecoveryVersion !== recoveryVersion;
  return seed.lifecycle === "EVIDENCE_QUALIFIED"
    || seed.lifecycle === "ENRICHMENT_PENDING"
    || (seed.source === "chatgpt_scanner_drive" && seed.lifecycle === "ENRICHMENT_FAILED" && seed.rejectionReason === "NO_EXPLICIT_PUBLISHED_ROLE_FIT_EMAIL")
    || (seed.lifecycle === "ENRICHMENT_FAILED" && !seed.enrichmentTerminalAt && (seed.enrichmentAttemptCount || 0) < 3);
}

/** The fixed Direct recovery cohort is an immutable work-order audit record,
 * not qualification or outreach authority. Reuse it here so a bounded
 * SuperSearch probe cannot be consumed by unrelated older queue items before
 * the one evidence-qualified cohort member gets its approved contact lookup. */
export function prioritizeChannelSeedEnrichmentCandidates(seeds: readonly ChannelSeedRecord[], cohorts: readonly GtmScannerRecoveryCohort[], segment: ChannelSeedEnrichmentSegment, recoveryVersion = "v1") {
  const eligible = seeds.filter((seed) => seed.segment === segment && superSearchEligibleSeed(seed, recoveryVersion));
  if (segment !== "DIRECT") return eligible;
  const cohortIds = new Set(cohorts
    .filter((cohort) => cohort.segment === "DIRECT")
    .sort((left, right) => right.selectedAt.localeCompare(left.selectedAt))
    .flatMap((cohort) => cohort.canonicalRecordIds));
  const priority = eligible.filter((seed) => cohortIds.has(seed.id));
  const selected = new Set(priority.map((seed) => seed.id));
  return [...priority, ...eligible.filter((seed) => !selected.has(seed.id))];
}

export function scannerSeedNeedsPublicContactScan(seed: { enrichmentTerminalAt?: string | null; enrichmentLastProviderError?: string | null; scrapeGraphEvidence?: { pagesExamined?: string[] | null } | null }, env: NodeJS.ProcessEnv = process.env) { const examined = seed.scrapeGraphEvidence?.pagesExamined || []; return (!seed.enrichmentTerminalAt || seed.enrichmentLastProviderError === "NO_EXPLICIT_PUBLISHED_ROLE_FIT_EMAIL") && examined.length < scannerScrapeGraphPageLimit(env); }
export function providerJobIsStale(seed: { enrichmentSubmittedAt?: string | null; enrichmentUpdatedAt?: string | null }, now: number, env: NodeJS.ProcessEnv = process.env) { const submitted = Date.parse(seed.enrichmentSubmittedAt || seed.enrichmentUpdatedAt || ""); const staleMs = Number(env.INSTANTLY_ENRICHMENT_STALE_MS || 3600000); return Number.isFinite(submitted) && now - submitted > (Number.isFinite(staleMs) && staleMs >= 60000 ? staleMs : 3600000); }
