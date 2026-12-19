import { lookup } from "node:dns/promises";
import { inflateSync } from "node:zlib";
import { createGtmScannerRecoveryCohort, listGtmChannelSeeds, listGtmScannerImportReceipts, listGtmScannerRecoveryCohorts, readGtmScannerRecoveryCohort, saveGtmChannelSeed, type GtmScannerRecoveryCohort } from "./persistence.ts";
import { extractPublicOrganizationEvidence, readScrapeGraphCreditBalance, scrapeGraphBudgetAllowsCall, scrapeGraphRuntimeConfiguration } from "./scrapeGraphEvidence.ts";
import { attachScannerSupplementalIdentityEvidence, supplementalOrganizationNames } from "./scannerDallasFoundationIdentityEvidence.ts";
import type { ChannelSeedRecord } from "../src/lib/gtmChannelSeeds.ts";

type Outcome = { canonicalRecordId: string; segment: ChannelSeedRecord["segment"]; disposition: "QUALIFIED" | "DEFERRED" | "REJECTED"; reason: string; providerHttpStatus?: number | null; providerRequestId?: string | null };
export type ScannerSourceValidationOptions = { onlyCanonicalRecordIds?: readonly string[]; allowPaidFallback?: boolean };

/**
 * A deployment can keep the durable validator running for first-party source
 * evidence while explicitly preventing every paid fallback call. An explicit
 * caller choice still wins so scoped recovery remains deterministic.
 */
export function scannerPaidFallbackAllowed(env: NodeJS.ProcessEnv = process.env, options: ScannerSourceValidationOptions = {}) {
  void env;
  void options;
  // Production operates under a no-additional-spend policy. The public parser
  // may qualify an organization, but an unavailable paid extractor is never a
  // reason to submit a request, reserve credits, or stall later records.
  return false;
}
// Accept conventional compound staff/contact routes (for example
// `/about/staff-and-board-of-directors`) without matching unrelated words
// such as `/staffing`. The same bounded, same-host page rules still apply.
const officialContactPath = /\/(?:staff(?:-and-board)?|staffandboard|team|leadership|people|our-people|about|contact|finance|financial|grants|administration|management|who-we-are|our-team)(?:[-_/]|$)/i;
const publicSourceParserVersion = "pdf-text-v1";
// v2 reconsiders v1 no-contact outcomes once and records current named role-fit people even where no individual email is published.
const publicOfficialContactScanVersion = "official-contact-v2";

/** Scanner and structured-award rows are organization research only. Direct,
 * independently fetched public evidence is the normal qualification route.
 * ScrapeGraphAI is a bounded fallback for a record whose official domain still
 * cannot be established; it is never a batch-wide prerequisite. */
export async function validateScannerSourceSeedsWithScrapeGraph(env: NodeJS.ProcessEnv = process.env, options: ScannerSourceValidationOptions = {}) {
  const now = new Date().toISOString();
  // Supplemental identity evidence is immutable and source-key-bound. Persist
  // it for every matching batch record before selecting a bounded validation
  // slice, so an extractor-credit guard cannot leave the other 10 supplied
  // Direct identities without their provenance.
  const loadedSeeds = await listGtmChannelSeeds();
  const allSeeds: ChannelSeedRecord[] = [];
  for (const originalSeed of loadedSeeds) {
    const seed = attachScannerSupplementalIdentityEvidence(originalSeed);
    if (seed !== originalSeed) await saveGtmChannelSeed(seed);
    allSeeds.push(seed);
  }
  const cohorts = await listGtmScannerRecoveryCohorts();
  const requestedIds = new Set((options.onlyCanonicalRecordIds || []).map((id) => String(id || "").trim()).filter(Boolean));
  const prioritized = prioritizeScannerValidationCandidates(allSeeds, cohorts, now, env);
  // A parser improvement can reveal a published address for a record that
  // was already identity-qualified. Let the bounded scheduler-only recovery
  // re-read that one first-party page when no contact was stored; it still
  // cannot call the paid fallback, verify, enroll, or send.
  const requested = requestedIds.size
    ? allSeeds.filter((seed) => requestedIds.has(seed.id) && (prioritized.includes(seed) || needsScopedPublicContactRefresh(seed)))
    : prioritized;
  const candidates = requested.slice(0, configuredLimit(env));
  const allowPaidFallback = scannerPaidFallbackAllowed(env, options);
  const configuration = scrapeGraphRuntimeConfiguration(env);
  const result = {
    selected: candidates.length, independentOfficialEvidenceCandidates: candidates.filter((seed) => independentOfficialSourceCandidates(seed).length > 0).length, validated: 0, deferred: 0, rejected: 0, remediated: 0,
    provider: "public_source+official_domain", blocked: null as string | null,
    scrapeGraph: { configured: Boolean(configuration.enabled && configuration.apiKey), paidFallbackAllowed: allowPaidFallback, remainingCredits: null as number | null, creditsReserved: allSeeds.reduce((sum, seed) => sum + (seed.scrapeGraphEvidence?.creditsReserved || 0), 0), httpStatus: null as number | null, providerRequestId: null as string | null },
    outcomes: [] as Outcome[]
  };
  let fallbackBlock: string | null = null;
  let balance: Awaited<ReturnType<typeof readScrapeGraphCreditBalance>> | null = null;
  const checkFallback = async () => {
    if (fallbackBlock) return fallbackBlock;
    if (!configuration.enabled || !configuration.apiKey) {
      fallbackBlock = "SCRAPEGRAPH_NOT_CONFIGURED";
      result.blocked = fallbackBlock;
      return fallbackBlock;
    }
    balance = await readScrapeGraphCreditBalance(configuration);
    result.scrapeGraph.remainingCredits = balance.remaining;
    result.scrapeGraph.httpStatus = balance.httpStatus;
    result.scrapeGraph.providerRequestId = balance.providerRequestId;
    if (balance.status !== "AVAILABLE") {
      fallbackBlock = `SCRAPEGRAPH_${String(balance.errorCategory || "UNAVAILABLE").toUpperCase()}`;
      result.blocked = fallbackBlock;
      return fallbackBlock;
    }
    if (!scrapeGraphBudgetAllowsCall({ creditsAlreadyReserved: result.scrapeGraph.creditsReserved, providerRemaining: balance.remaining, configuration })) {
      fallbackBlock = "SCRAPEGRAPH_CREDIT_HEADROOM_REACHED";
      result.blocked = fallbackBlock;
      return fallbackBlock;
    }
    return null;
  };
  for (const seed of candidates) {
    // A record already qualified against an organization-controlled host does
    // not need its third-party discovery signal re-read before the bounded
    // contact pass. This closes the previous lifecycle dead-end where such
    // records could only be refreshed by an operator-scoped request.
    if (needsAutomaticPublicContactRefresh(seed)) {
      const official = publicSource(seed.officialOrganizationEvidenceUrl || seed.officialOrganizationUrl || "");
      if (official) {
        await qualifyWithIndependentOfficialEvidence(seed, official, now);
        result.validated++;
        result.outcomes.push(outcome(seed, "QUALIFIED", "EVIDENCE_QUALIFIED_OFFICIAL_CONTACT_SCAN"));
        continue;
      }
    }
    const source = publicSource(seed.sourceUrl);
    if (!source) { await record(seed, "REJECTED", "UNSAFE_OR_MALFORMED_SOURCE_URL", "The scanner source is not a permitted public HTTPS URL.", now, env, null, null, "public_source"); result.rejected++; result.outcomes.push(outcome(seed, "REJECTED", "UNSAFE_OR_MALFORMED_SOURCE_URL")); continue; }
    if (!await sourceSupportsOrganizationSignal(source, seed)) { await record(seed, "REJECTED", "SOURCE_CLAIM_NOT_INDEPENDENTLY_VERIFIED", "The public discovery source did not support the organization identity and segment signal.", now, env, null, null, "public_source"); result.rejected++; result.outcomes.push(outcome(seed, "REJECTED", "SOURCE_CLAIM_NOT_INDEPENDENTLY_VERIFIED")); continue; }
    const official = await independentlyVerifiedOfficialSource(seed, source);
    if (official) {
      await qualifyWithIndependentOfficialEvidence(seed, official, now);
      result.validated++;
      result.outcomes.push(outcome(seed, "QUALIFIED", "EVIDENCE_QUALIFIED_INDEPENDENT_PUBLIC_EVIDENCE"));
      continue;
    }
    if (!allowPaidFallback) {
      await record(seed, "DEFERRED", "OFFICIAL_DOMAIN_NOT_INDEPENDENTLY_VERIFIED_PUBLIC_ONLY", "The bounded public-only validation pass found no independently verified official domain. No fallback provider request, reservation, contact, or email was created.", now, env, null, null, "public_source");
      result.deferred++; result.outcomes.push(outcome(seed, "DEFERRED", "OFFICIAL_DOMAIN_NOT_INDEPENDENTLY_VERIFIED_PUBLIC_ONLY")); continue;
    }
    const unavailable = await checkFallback();
    if (unavailable) {
      await deferForUnavailableFallback(seed, unavailable, now, env);
      result.deferred++;
      result.outcomes.push(outcome(seed, "DEFERRED", unavailable, result.scrapeGraph.httpStatus, result.scrapeGraph.providerRequestId));
      continue;
    }
    const nextAttempt = (seed.validationAttemptCount || 0) + 1;
    const reserved = { requestId: `reserved_${seed.id}_${nextAttempt}`, sourceUrl: source.toString(), officialOrganizationUrl: null, officialOrganizationName: null, evidenceSummary: null, contactSourceUrl: null, creditsReserved: nextScrapeGraphReservedCredits(seed.scrapeGraphEvidence?.creditsReserved || 0, configuration.extractCreditCost), extractedAt: now };
    await saveGtmChannelSeed({ ...seed, lifecycle: "ROLE_UNRESOLVED", validationDisposition: "DEFERRED", validationAttemptCount: nextAttempt, validationLastAttemptAt: now, validationNextAttemptAt: retryAt(now, nextAttempt), enrichmentProvider: "scrapegraphai", enrichmentProviderStatus: "PROCESSING", enrichmentResult: "ScrapeGraphAI public-source extraction is in progress; no identity, contact, or email is inferred.", enrichmentUpdatedAt: now, scrapeGraphEvidence: reserved });
    result.scrapeGraph.creditsReserved += configuration.extractCreditCost;
    const extracted = await extractPublicOrganizationEvidence({ sourceUrl: source.toString(), organization: seed.organization, segment: seed.segment, configuration });
    if (extracted.status === "UNAVAILABLE") {
      const reason = `SCRAPEGRAPH_${String(extracted.errorCategory || "UNAVAILABLE").toUpperCase()}`;
      const accountCondition = ["authentication", "insufficient_credits", "rate_limited"].includes(String(extracted.errorCategory));
      if (accountCondition) {
        await deferForUnavailableFallback({ ...seed, scrapeGraphEvidence: reserved }, reason, now, env, extracted.httpStatus, extracted.requestId);
        fallbackBlock = reason;
        result.blocked = reason;
      } else {
        await record({ ...seed, scrapeGraphEvidence: reserved }, "DEFERRED", reason, "The public evidence extractor did not return a result; the record remains deferred without a generated contact.", now, env, extracted.httpStatus, extracted.requestId);
      }
      result.deferred++; result.outcomes.push(outcome(seed, "DEFERRED", reason, extracted.httpStatus, extracted.requestId)); continue;
    }
    const extractedOfficial = publicSource(extracted.officialOrganizationUrl || "");
    if (!extractedOfficial || !await officialSourceSupportsOrganization(extractedOfficial, seed)) { await record({ ...seed, scrapeGraphEvidence: { ...reserved, requestId: extracted.requestId || reserved.requestId, officialOrganizationUrl: extracted.officialOrganizationUrl, officialOrganizationName: extracted.officialOrganizationName, evidenceSummary: extracted.evidenceSummary, contactSourceUrl: extracted.contact?.sourceUrl || null, extractedAt: now } }, "DEFERRED", "OFFICIAL_DOMAIN_NOT_INDEPENDENTLY_VERIFIED", "The extractor returned no independently verifiable official organization domain. The record remains deferred.", now, env, extracted.httpStatus, extracted.requestId); result.deferred++; result.outcomes.push(outcome(seed, "DEFERRED", "OFFICIAL_DOMAIN_NOT_INDEPENDENTLY_VERIFIED", extracted.httpStatus, extracted.requestId)); continue; }
    const domain = extractedOfficial.hostname.toLowerCase().replace(/^www\./, "");
    // A contact must be visibly published on a same-domain official page. The
    // original source can be a funder, award notice, or directory and must
    // never be mistaken for contact evidence merely because it names the org.
    const contactSource = extractedContactSourceForVerification(extracted.contact, domain);
    const contact = extracted.contact && contactSource && roleFits(seed.segment, extracted.contact.title) && extracted.contact.email.endsWith(`@${domain}`) && await pageSupportsPublishedContact(contactSource, seed, extracted.contact) ? { ...extracted.contact, observedAt: now } : null;
    await saveGtmChannelSeed({ ...seed, lifecycle: "EVIDENCE_QUALIFIED", organizationDomain: domain, officialOrganizationUrl: extractedOfficial.toString(), officialOrganizationEvidenceUrl: extractedOfficial.toString(), qualificationProvider: "scrapegraphai_extract+public_source", qualificationUpdatedAt: now, validationDisposition: "QUALIFIED", validationAttemptCount: nextAttempt, validationLastAttemptAt: now, validationNextAttemptAt: null, rejectionReason: null, scannerValidatedContact: contact, scrapeGraphEvidence: { ...reserved, requestId: extracted.requestId || reserved.requestId, officialOrganizationUrl: extractedOfficial.toString(), officialOrganizationName: extracted.officialOrganizationName, evidenceSummary: extracted.evidenceSummary, contactSourceUrl: contact?.sourceUrl || null, extractedAt: now }, enrichmentProvider: "scrapegraphai", enrichmentProviderStatus: contact ? "COMPLETED" : "PROCESSING", enrichmentResult: contact ? "ScrapeGraphAI located an explicitly published role-fit work email. Instantly verification is required before readiness." : "Organization evidence qualified. A public current role-fit email remains unresolved and will be checked only on official organization pages.", enrichmentUpdatedAt: now, qualificationReasons: [...seed.qualificationReasons, "Public source independently supports the segment signal.", "Official organization domain independently verified after ScrapeGraphAI extraction."] });
    result.validated++; result.outcomes.push(outcome(seed, "QUALIFIED", contact ? "EVIDENCE_QUALIFIED_PUBLIC_CONTACT" : "EVIDENCE_QUALIFIED_CONTACT_UNRESOLVED", extracted.httpStatus, extracted.requestId));
  }
  return result;
}

const directRecoverySelectionBasis = "Deterministic pre-validation priority: Direct scanner records from the immutable receipt, ordered by safe public-source shape and explicit post-award evidence terms. This is not qualification evidence and does not authorize contact or outreach.";

/** Creates or returns the fixed recovery cohort from the immutable receipt.
 * The caller is scheduler-authenticated, and this operation cannot call an
 * evidence, contact, verification, enrollment, or delivery provider. */
export async function createOrReadScannerDirectRecoveryCohort(batchId: string) {
  const normalizedBatchId = batchId.trim();
  if (!isPermittedScannerBatchId(normalizedBatchId)) throw new Error("batchId is not a permitted immutable scanner batch identifier.");
  const existing = await readGtmScannerRecoveryCohort(normalizedBatchId);
  if (existing) return { cohort: existing, created: false };
  const receipts = await listGtmScannerImportReceipts();
  const receipt = receipts
    .filter((item) => item.batchId === normalizedBatchId && !item.quarantined && item.sourceFileId && item.contentHash && item.canonicalRecordIds?.length)
    .sort((left, right) => Number(right.receiptKind === "RECONCILIATION") - Number(left.receiptKind === "RECONCILIATION") || right.processedAt.localeCompare(left.processedAt))[0];
  if (!receipt) throw new Error("No committed immutable scanner receipt is available for this batch.");
  const selected = selectScannerDirectRecoveryCohort(await listGtmChannelSeeds(), receipt.batchId, receipt.canonicalRecordIds, 10);
  if (selected.length < 1) throw new Error("The committed scanner receipt has no recoverable Direct organization records for a cohort.");
  const cohort: GtmScannerRecoveryCohort = {
    id: `scanner_direct_recovery_${receipt.batchId}`,
    batchId: receipt.batchId,
    sourceFileId: receipt.sourceFileId,
    contentHash: receipt.contentHash,
    segment: "DIRECT",
    canonicalRecordIds: selected.map((seed) => seed.id),
    selectedAt: new Date().toISOString(),
    selectionBasis: directRecoverySelectionBasis,
    creationSource: "scheduler_authenticated_recovery",
    stateVersion: 1
  };
  return createGtmScannerRecoveryCohort(cohort);
}

/** Scanner exports have used both descriptive daily IDs and UUID batch IDs.
 * The receipt/hash binding is the authority for immutability; this guard only
 * keeps identifiers safe for persistence and must not strand a valid UUID
 * import behind a legacy naming convention. */
export function isPermittedScannerBatchId(batchId: string) {
  return /^[a-z0-9][a-z0-9_-]{6,158}[a-z0-9]$/i.test(batchId);
}

/** A fixed cohort may prioritize one evidence pass after the immutable cohort
 * was selected. A historical attempt before selection does not strand that
 * record, while post-cohort retries immediately return to normal bounded
 * scheduling so a bad batch can never starve the production queue. */
export function prioritizeScannerValidationCandidates(seeds: readonly ChannelSeedRecord[], cohorts: readonly GtmScannerRecoveryCohort[], now: string, env: NodeJS.ProcessEnv = process.env) {
  const due = seeds.filter((seed) => (
    requiresIndependentPublicValidation(seed) && (scannerValidationDueForScrapeGraph(seed, now, env) || parserRecoveryDue(seed))
  ) || needsAutomaticPublicContactRefresh(seed));
  const cohortById = new Map<string, GtmScannerRecoveryCohort>();
  for (const cohort of cohorts.filter((entry) => entry.segment === "DIRECT")) {
    for (const id of cohort.canonicalRecordIds) {
      const current = cohortById.get(id);
      if (!current || current.selectedAt < cohort.selectedAt) cohortById.set(id, cohort);
    }
  }
  const priority = due.filter((seed) => {
    const cohort = cohortById.get(seed.id);
    return Boolean(cohort) && !validatedSinceCohortSelection(seed, cohort!);
  });
  const selected = new Set(priority.map((seed) => seed.id));
  // Firestore collection pagination is deterministic by document name, not by
  // import time. Selecting the first bounded page therefore stranded newly
  // committed scanner batches behind unrelated historical hashes. Keep the
  // explicit recovery cohort first, then make untouched work observable in a
  // predictable fresh-first order. Deferred retries keep their existing
  // queue order, so a newly imported batch cannot turn retries into another
  // unbounded priority lane.
  const normal = due
    .filter((seed) => !selected.has(seed.id))
    .sort(compareUntouchedValidationWork);
  const ordered = [...priority, ...normal];
  // A record with an independently supplied official-domain candidate can
  // proceed without spending a ScrapeGraphAI credit. Keep cohort ordering
  // within each group, but process those records before fallback-dependent
  // work so a headroom-protected extractor cannot stall independent evidence.
  return [
    ...ordered.filter((seed) => independentOfficialSourceCandidates(seed).length > 0),
    ...ordered.filter((seed) => independentOfficialSourceCandidates(seed).length === 0)
  ];
}

function compareUntouchedValidationWork(left: ChannelSeedRecord, right: ChannelSeedRecord) {
  const leftUntouched = (left.validationAttemptCount || 0) === 0;
  const rightUntouched = (right.validationAttemptCount || 0) === 0;
  if (leftUntouched !== rightUntouched) return leftUntouched ? -1 : 1;
  if (!leftUntouched) return 0;
  const leftImported = Date.parse(left.importedAt || "");
  const rightImported = Date.parse(right.importedAt || "");
  if (Number.isFinite(leftImported) && Number.isFinite(rightImported) && leftImported !== rightImported) return rightImported - leftImported;
  if (Number.isFinite(leftImported) !== Number.isFinite(rightImported)) return Number.isFinite(leftImported) ? -1 : 1;
  return 0;
}

function validatedSinceCohortSelection(seed: ChannelSeedRecord, cohort: GtmScannerRecoveryCohort) {
  const lastAttemptAt = Date.parse(seed.validationLastAttemptAt || "");
  const cohortSelectedAt = Date.parse(cohort.selectedAt || "");
  return Number.isFinite(lastAttemptAt) && Number.isFinite(cohortSelectedAt) && lastAttemptAt >= cohortSelectedAt;
}

/** The score is strictly a deterministic work-order preference. Every source,
 * official-domain, role, email, verification, suppression, and enrollment
 * gate still runs in the normal validator/controller path. */
export function selectScannerDirectRecoveryCohort(seeds: readonly ChannelSeedRecord[], batchId: string, canonicalRecordIds: readonly string[], maximum = 10) {
  const receiptIds = new Set(canonicalRecordIds);
  const limit = Math.max(1, Math.min(10, Math.floor(maximum)));
  return seeds
    .filter((seed) => seed.segment === "DIRECT" && seed.source === "chatgpt_scanner_drive" && seed.scannerBatchId === batchId && receiptIds.has(seed.id) && (seed.lifecycle === "DISCOVERED" || seed.lifecycle === "ROLE_UNRESOLVED"))
    .sort((left, right) => directRecoveryPriority(right) - directRecoveryPriority(left) || left.id.localeCompare(right.id))
    .slice(0, limit);
}

function directRecoveryPriority(seed: ChannelSeedRecord) {
  const source = publicSource(seed.sourceUrl);
  const terms = `${seed.evidenceSummary} ${seed.qualificationReasons.join(" ")}`.toLowerCase();
  return (source ? 2 : 0)
    + (seed.scannerClaimedDomain && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(seed.scannerClaimedDomain) ? 2 : 0)
    + (/grant|restricted fund|post-award|report|compliance|budget/.test(terms) ? 2 : 0)
    + (seed.targetRoleGroup.length ? 1 : 0);
}

/** Only organization-research sources need the independent-domain validation
 * pass. Provider-discovered seeds already carry separately verified evidence
 * and remain on their existing Instantly-first path. */
export function requiresIndependentPublicValidation(seed: Pick<ChannelSeedRecord, "source">) {
  return seed.source === "chatgpt_scanner_drive" || seed.source === "usaspending_award" || seed.source === "social_public_identified";
}

function normalizedDomain(value: string | null | undefined) {
  const trimmed = String(value || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(trimmed) ? trimmed : null;
}

function sameDomain(left: URL, right: string) {
  const host = left.hostname.toLowerCase().replace(/^www\./, "");
  return host === right || host.endsWith(`.${right}`) || right.endsWith(`.${host}`);
}

export function extractedContactSourceForVerification(contact: { sourceUrl?: string | null } | null | undefined, officialDomain: string) {
  const source = publicSource(contact?.sourceUrl || "");
  return source && sameDomain(source, officialDomain) ? source : null;
}

/** Uses only a supplied organization domain or a prior official URL. A
 * discovery/funder/directory page never becomes an organization domain just
 * because it names the organization. */
export function independentOfficialSourceCandidates(seed: ChannelSeedRecord) {
  const candidates: URL[] = [];
  const known = publicSource(seed.officialOrganizationUrl || "");
  if (known) candidates.push(known);
  const domain = normalizedDomain(seed.organizationDomain) || normalizedDomain(seed.scannerClaimedDomain);
  if (domain) {
    const claimed = publicSource(`https://${domain}/`);
    if (claimed && !candidates.some((candidate) => sameDomain(candidate, domain))) candidates.push(claimed);
  }
  const supplemental = publicSource(seed.scannerSupplementalIdentityEvidence?.identityEvidenceUrl || "");
  if (supplemental && !candidates.some((candidate) => candidate.toString() === supplemental.toString())) candidates.push(supplemental);
  return candidates;
}

async function independentlyVerifiedOfficialSource(seed: ChannelSeedRecord, discoverySource: URL) {
  // A scanner source on the explicitly claimed organization-controlled domain
  // is already a first-party public source. sourceSupportsOrganizationSignal
  // has fetched it independently and confirmed both the organization name and
  // the segment signal before this function runs. Do not require a paid
  // extractor merely because the canonical official URL shares that hostname.
  // Third-party funder, directory, and job-board sources still fail this gate
  // and require a separately verified official organization page.
  if (scannerDiscoverySourceMatchesClaimedDomain(seed, discoverySource) && await officialSourceSupportsOrganization(discoverySource, seed)) return discoverySource;
  if (await sourceSelfIdentifiesOrganization(discoverySource, seed)) return discoverySource;
  for (const candidate of independentOfficialSourceCandidates(seed)) {
    if (sameDomain(candidate, discoverySource.hostname.toLowerCase().replace(/^www\./, ""))) continue;
    if (await officialSourceSupportsOrganization(candidate, seed)) return candidate;
  }
  return null;
}

export function scannerDiscoverySourceMatchesClaimedDomain(
  seed: Pick<ChannelSeedRecord, "organizationDomain" | "scannerClaimedDomain">,
  discoverySource: URL
) {
  const claimed = normalizedDomain(seed.organizationDomain) || normalizedDomain(seed.scannerClaimedDomain);
  return Boolean(claimed && sameDomain(discoverySource, claimed));
}

async function qualifyWithIndependentOfficialEvidence(seed: ChannelSeedRecord, official: URL, now: string) {
  const domain = official.hostname.toLowerCase().replace(/^www\./, "");
  const contactScan = await findExplicitPublishedOfficialContact(seed, official, domain, now);
  const contact = contactScan.contact;
  const priorEvidence = seed.scrapeGraphEvidence;
  await saveGtmChannelSeed({
    ...seed,
    lifecycle: "EVIDENCE_QUALIFIED",
    organizationDomain: domain,
    officialOrganizationUrl: official.toString(),
    officialOrganizationEvidenceUrl: official.toString(),
    qualificationProvider: "independent_public_source",
    qualificationUpdatedAt: now,
    validationDisposition: "QUALIFIED",
    validationLastAttemptAt: now,
    validationNextAttemptAt: null,
    rejectionReason: null,
    scannerValidatedContact: contact,
    scrapeGraphEvidence: {
      requestId: priorEvidence?.requestId || `official_public_contact_${seed.id}`,
      requestIds: priorEvidence?.requestIds,
      sourceUrl: official.toString(),
      officialOrganizationUrl: official.toString(),
      officialOrganizationName: priorEvidence?.officialOrganizationName || seed.organization,
      evidenceSummary: priorEvidence?.evidenceSummary || "Bounded organization-controlled public-page contact scan.",
      contactSourceUrl: contact?.sourceUrl || null,
      pagesExamined: contactScan.pagesExamined,
      creditsReserved: priorEvidence?.creditsReserved || 0,
      extractedAt: now
    },
    enrichmentProvider: "official_public_source",
    enrichmentProviderStatus: contact?.email ? "PROCESSING" : "COMPLETED",
    enrichmentResult: contact?.email
      ? "An independently fetched official organization page explicitly publishes a current role-fit work email. Independent mailbox verification remains required before readiness."
      : contact
        ? "An independently fetched official organization page identifies a current role-fit decision-maker but does not publish an individual work email. No address was generated, verified, enrolled, or sent."
        : "A bounded, no-cost scan of the verified official organization pages found no explicitly published current role-fit work email. No generated address, paid lookup, verification, enrollment, or send was attempted.",
    enrichmentLastProviderError: contact?.email ? null : "NO_EXPLICIT_PUBLISHED_ROLE_FIT_EMAIL",
    enrichmentTerminalAt: contact?.email ? null : now,
    enrichmentUpdatedAt: now,
    scannerUnknownFields: { ...parserVersionFields(seed), officialPublicContactScanVersion: publicOfficialContactScanVersion },
    qualificationReasons: [...seed.qualificationReasons, "Independent official organization page confirms the organization identity and domain."]
  });
}

/** Reads a small, prioritised set of HTTPS pages on an already-verified official host. This is evidence collection only: a returned address still requires independent mailbox verification and the canonical suppression gates. */
async function findExplicitPublishedOfficialContact(seed: ChannelSeedRecord, official: URL, domain: string, observedAt: string): Promise<{ contact: NonNullable<ChannelSeedRecord["scannerValidatedContact"]> | null; pagesExamined: string[] }> {
  const pages = await boundedOfficialContactPages(official, 8);
  const candidates: Array<NonNullable<ChannelSeedRecord["scannerValidatedContact"]>> = [];
  for (const page of pages) {
    const contact = explicitlyPublishedRoleFitContact(page.document, seed, domain, page.url, observedAt);
    if (contact) candidates.push(contact);
  }
  const distinct = [...new Map(candidates.map((contact) => [String(contact.email || `${contact.fullName}\u0000${contact.title}`).toLowerCase(), contact])).values()];
  return { contact: distinct.sort(comparePublishedRoleFitContacts)[0] || null, pagesExamined: pages.map((page) => page.url) };
}

type OfficialContactPage = { url: string; document: string };

/** Eight same-host pages is a fixed ceiling. Links are collected before the
 * ceiling is applied and ranked by their path and visible label, so navigation
 * order cannot starve staff, finance, grants, or leadership pages. */
async function boundedOfficialContactPages(official: URL, maximum: number): Promise<OfficialContactPage[]> {
  const root = canonicalOfficialPage(official);
  if (!root || maximum < 1) return [];
  const rootDocument = await publicDocument(official);
  const links = officialContactLinks(rootDocument, official)
    .sort((left, right) => left.priority - right.priority || left.url.localeCompare(right.url));
  const pages: OfficialContactPage[] = [{ url: root, document: rootDocument }];
  const seen = new Set([root]);
  for (const link of links) {
    if (pages.length >= maximum || seen.has(link.url)) continue;
    seen.add(link.url);
    pages.push({ url: link.url, document: await publicDocument(new URL(link.url)) });
  }
  return pages;
}

function officialContactLinks(document: string, official: URL) {
  const links: Array<{ url: string; priority: number }> = [];
  for (const match of document.matchAll(/<a\b[^>]*\bhref\s*=\s*["\x27]([^"\x27#?]+)[^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const candidate = new URL(match[1]!, official);
      const page = canonicalOfficialPage(candidate);
      const label = String(match[2] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (!page || !sameOfficialHost(candidate, official) || !(officialContactPath.test(candidate.pathname) || /\b(?:staff|team|leadership|people|finance|financial|grant|management|administration|board)\b/i.test(label))) continue;
      links.push({ url: page, priority: officialContactPagePriority(page, label) });
    } catch { /* Untrusted markup is not evidence. */ }
  }
  return links;
}

function explicitlyPublishedRoleFitContact(document: string, seed: ChannelSeedRecord, domain: string, sourceUrl: string, observedAt: string): NonNullable<ChannelSeedRecord["scannerValidatedContact"]> | null {
  if (!document || !supplementalOrganizationNames(seed).some((name) => mentionsOrganization(document.toLowerCase(), name))) return null;
  // Organization sites often publish a work address only in a mailto href.
  // Materialize it before removing markup. A resulting address remains merely
  // published evidence and can never become READY without verification.
  const withPublishedMailto = document.replace(/(<a\b[^>]*\bhref\s*=\s*["\x27]mailto:([A-Z0-9._%+-]+@[A-Z0-9.-]+)[^>]*>)/gi, (_match, anchor: string, email: string) => `${anchor} ${email} `);
  const plain = withPublishedMailto.replace(/<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<[^>]+>/gi, " ").replace(/&(?:amp|nbsp|#39|quot);/gi, " ").replace(/\s+/g, " ").trim();
  const emails = [...plain.matchAll(/\b[A-Z0-9._%+-]+@([A-Z0-9-]+(?:\.[A-Z0-9-]+)+)\b/gi)].map((match) => ({ email: match[0]!.toLowerCase(), at: match.index || 0, host: match[1]!.toLowerCase() }));
  const matches: Array<NonNullable<ChannelSeedRecord["scannerValidatedContact"]>> = [];
  const roles = /\b(?:chief financial officer|finance director|director of finance|controller|director of grants|grants manager|manager of grants(?:\s+(?:and|&)\s+municipal relations)?|grants administrator|director of institutional giving|executive director|chief operating officer|founder|ceo|managing partner|nonprofit practice lead|partner|principal)\b/gi;
  for (const titleMatch of plain.matchAll(roles)) {
    const title = titleMatch[0]!;
    if (!roleFits(seed.segment, title)) continue;
    const titleAt = titleMatch.index || 0;
    const start = Math.max(0, titleAt - 360);
    const end = Math.min(plain.length, titleAt + title.length + 360);
    const beforeTitle = plain.slice(start, titleAt);
    const afterTitle = plain.slice(titleAt + title.length, end);
    const names = [...beforeTitle.matchAll(/\b([A-Z][a-z]+(?:[ \x27-][A-Z][a-z]+){1,3})\b/g)].map((match) => match[1]!).reverse()
      .concat([...afterTitle.matchAll(/\b([A-Z][a-z]+(?:[ \x27-][A-Z][a-z]+){1,3})\b/g)].map((match) => match[1]!));
    const fullName = names.find((name) => isPlausiblePublishedPersonName(name));
    if (!fullName) continue;
    const publishedEmails = emails.filter((email) => email.host === domain && email.at >= start && email.at <= end)
      .sort((left, right) => Math.abs(left.at - titleAt) - Math.abs(right.at - titleAt));
    if (publishedEmails.length > 1 && Math.abs(publishedEmails[0]!.at - titleAt) === Math.abs(publishedEmails[1]!.at - titleAt)) continue;
    const nameParts = fullName.trim().split(/\s+/);
    if (nameParts.length < 2) continue;
    const email = publishedEmails[0];
    matches.push({ firstName: nameParts[0]!, lastName: nameParts.at(-1)!, fullName, title, ...(email ? { email: email.email } : {}), sourceUrl, observedAt });
  }
  const distinct = [...new Map(matches.map((contact) => [String(contact.email || `${contact.fullName}\u0000${contact.title}`).toLowerCase(), contact])).values()];
  return distinct.sort(comparePublishedRoleFitContacts)[0] || null;
}

function isPlausiblePublishedPersonName(name: string) {
  const first = name.trim().split(/\s+/)[0] || "";
  return !/^(email|contact|executive|director|chief|finance|financial|grants|program|staff|board|leadership|about|management)$/i.test(first);
}

function comparePublishedRoleFitContacts(left: NonNullable<ChannelSeedRecord["scannerValidatedContact"]>, right: NonNullable<ChannelSeedRecord["scannerValidatedContact"]>) {
  const emailDifference = Number(Boolean(right.email)) - Number(Boolean(left.email));
  if (emailDifference) return emailDifference;
  const roleDifference = publishedRoleFitPriority(left.title) - publishedRoleFitPriority(right.title);
  return roleDifference || left.fullName.localeCompare(right.fullName) || left.sourceUrl.localeCompare(right.sourceUrl);
}

function publishedRoleFitPriority(title: string) {
  const value = title.toLowerCase();
  if (/chief financial officer|finance director|director of finance|controller/.test(value)) return 0;
  if (/director of grants|grants manager|manager of grants|grants administrator|institutional giving/.test(value)) return 1;
  if (/executive director|chief operating officer/.test(value)) return 2;
  return 3;
}

function sameOfficialHost(left: URL, right: URL) { return left.hostname.toLowerCase().replace(/^www\./, "") === right.hostname.toLowerCase().replace(/^www\./, ""); }
function canonicalOfficialPage(url: URL) { return url.protocol === "https:" && !url.username && !url.password ? `${url.origin}${url.pathname.replace(/\/+$/, "") || "/"}` : null; }
function officialContactPagePriority(page: string, label = "") { const value = new URL(page).pathname.toLowerCase() + " " + label.toLowerCase(); const index = ["finance", "financial", "grants", "staff", "team", "leadership", "people", "management", "administration", "our-team", "contact", "about", "who-we-are"].findIndex((part) => value.includes(part)); return index < 0 ? Number.MAX_SAFE_INTEGER : index; }

/** An account-level fallback condition is not a record-quality failure. Keep
 * the record resumable without burning validation attempts or converting it
 * into a permanent rejection. */
async function deferForUnavailableFallback(seed: ChannelSeedRecord, reason: string, now: string, env: NodeJS.ProcessEnv, httpStatus: number | null = null, requestId: string | null = null) {
  const minutes = Number(env.GTM_SCRAPEGRAPH_FALLBACK_RETRY_MINUTES || 360);
  const delay = Number.isFinite(minutes) && minutes >= 15 ? Math.min(24 * 60, Math.floor(minutes)) : 360;
  await saveGtmChannelSeed({
    ...seed,
    lifecycle: "ROLE_UNRESOLVED",
    validationDisposition: "DEFERRED",
    validationLastAttemptAt: now,
    validationNextAttemptAt: new Date(Date.parse(now) + delay * 60_000).toISOString(),
    rejectionReason: reason,
    enrichmentProvider: "scrapegraphai_fallback",
    enrichmentProviderStatus: "BLOCKED",
    enrichmentLastProviderError: httpStatus ? `${reason} HTTP_${httpStatus}${requestId ? ` REQUEST_${requestId}` : ""}`.slice(0, 500) : reason,
    enrichmentResult: "Independent official-domain evidence was not yet available. The optional public extractor is unavailable, so this record remains deferred without creating a contact or affecting unrelated records.",
    enrichmentUpdatedAt: now
  });
}

async function record(seed: ChannelSeedRecord, disposition: "DEFERRED" | "REJECTED", reason: string, detail: string, now: string, env: NodeJS.ProcessEnv, httpStatus: number | null = null, requestId: string | null = null, provider = "scrapegraphai") {
  const attempts = (seed.validationAttemptCount || 0) + 1;
  const exhausted = disposition === "DEFERRED" && attempts >= configuredMaxAttempts(env);
  const final = exhausted ? "REJECTED" : disposition;
  await saveGtmChannelSeed({ ...seed, lifecycle: final === "REJECTED" ? "REJECTED" : "ROLE_UNRESOLVED", rejectionReason: exhausted ? `${reason}_RETRY_EXHAUSTED` : reason, enrichmentProvider: provider, enrichmentProviderStatus: final === "REJECTED" ? "FAILED" : "PROCESSING", enrichmentLastProviderError: httpStatus ? `${reason} HTTP_${httpStatus}${requestId ? ` REQUEST_${requestId}` : ""}`.slice(0, 500) : reason, enrichmentResult: detail, qualificationProvider: provider === "public_source" ? "independent_public_source" : "scrapegraphai_extract+public_source", qualificationUpdatedAt: now, validationDisposition: final, validationAttemptCount: attempts, validationLastAttemptAt: now, validationNextAttemptAt: final === "DEFERRED" ? retryAt(now, attempts) : null, enrichmentUpdatedAt: now, scannerUnknownFields: parserVersionFields(seed) });
}
function outcome(seed: ChannelSeedRecord, disposition: Outcome["disposition"], reason: string, providerHttpStatus: number | null = null, providerRequestId: string | null = null): Outcome { return { canonicalRecordId: seed.id, segment: seed.segment, disposition, reason, providerHttpStatus, providerRequestId }; }
export function scannerValidationDueForScrapeGraph(seed: ChannelSeedRecord, now: string, env: NodeJS.ProcessEnv = process.env) { if (seed.lifecycle === "DISCOVERED") return true; if (seed.lifecycle !== "ROLE_UNRESOLVED") return false; const attempts = seed.validationAttemptCount || 0; if (attempts >= configuredMaxAttempts(env)) return false; if (seed.validationDisposition && seed.validationDisposition !== "DEFERRED") return false; const next = Date.parse(seed.validationNextAttemptAt || ""); return !Number.isFinite(next) || next <= Date.parse(now); }
function parserRecoveryDue(seed: ChannelSeedRecord) {
  if (seed.lifecycle !== "REJECTED" || seed.rejectionReason !== "SOURCE_CLAIM_NOT_INDEPENDENTLY_VERIFIED") return false;
  if (String(seed.scannerUnknownFields?.publicSourceParserVersion || "") === publicSourceParserVersion) return false;
  try { return new URL(seed.sourceUrl).pathname.toLowerCase().endsWith(".pdf"); } catch { return false; }
}
function parserVersionFields(seed: ChannelSeedRecord) {
  try {
    return new URL(seed.sourceUrl).pathname.toLowerCase().endsWith(".pdf")
      ? { ...seed.scannerUnknownFields, publicSourceParserVersion }
      : seed.scannerUnknownFields;
  } catch { return seed.scannerUnknownFields; }
}
/** A qualified official domain receives one bounded, no-cost contact
 * scan automatically. A durable version marker prevents a daily scheduler
 * from endlessly refetching a page that did not publish an eligible contact. */
export function needsAutomaticPublicContactRefresh(seed: Pick<ChannelSeedRecord, "lifecycle" | "source" | "organizationDomain" | "officialOrganizationUrl" | "officialOrganizationEvidenceUrl" | "qualificationProvider" | "validationDisposition" | "scannerValidatedContact" | "scannerUnknownFields">) {
  if (String(seed.scannerValidatedContact?.email || "").trim()) return false;
  if (String(seed.scannerUnknownFields?.officialPublicContactScanVersion || "") === publicOfficialContactScanVersion) return false;
  const hasVerifiedOfficialUrl = Boolean(publicSource(seed.officialOrganizationEvidenceUrl || seed.officialOrganizationUrl || ""));
  const independentlyQualified = seed.validationDisposition === "QUALIFIED" && seed.qualificationProvider === "independent_public_source";
  const resumableLifecycle = seed.lifecycle === "EVIDENCE_QUALIFIED" || seed.lifecycle === "ENRICHMENT_BLOCKED";
  return seed.source === "chatgpt_scanner_drive" && independentlyQualified && resumableLifecycle && hasVerifiedOfficialUrl;
}

function needsScopedPublicContactRefresh(seed: ChannelSeedRecord) {
  if (needsAutomaticPublicContactRefresh(seed)) return true;
  if (String(seed.scannerValidatedContact?.email || "").trim()) return false;
  if (seed.lifecycle === "EVIDENCE_QUALIFIED") return true;
  // Manual recovery remains available for one historical public-only record
  // whose first-party qualification predates the automatic scan marker.
  return seed.lifecycle === "ENRICHMENT_BLOCKED"
    && seed.validationDisposition === "QUALIFIED"
    && seed.qualificationProvider === "independent_public_source"
    && Boolean(seed.organizationDomain && seed.officialOrganizationEvidenceUrl);
}
/** Retries consume credits too; a later attempt can never reset the durable per-record accounting. */
export function nextScrapeGraphReservedCredits(existing: number, extractCreditCost: number) { return Math.max(0, Number.isFinite(existing) ? existing : 0) + Math.max(0, Number.isFinite(extractCreditCost) ? extractCreditCost : 0); }
/**
 * The normal public-only validator uses at most three same-host pages per
 * organization and never spends credits or sends email. Keep that bounded
 * work aligned with the existing scanner validator's 30-record ceiling so a
 * one-per-day scheduler does not strand the recovered historical queue for
 * months. Operators may still lower this with the existing environment flag.
 */
function configuredLimit(env: NodeJS.ProcessEnv) { const value = Number(env.GTM_SCRAPEGRAPH_MAX_PER_RUN || env.GTM_SCANNER_VALIDATION_MAX_PER_RUN || 30); return Number.isInteger(value) && value > 0 ? Math.min(value, 30) : 30; }
function configuredMaxAttempts(env: NodeJS.ProcessEnv) { const value = Number(env.GTM_SCANNER_VALIDATION_MAX_ATTEMPTS || 3); return Number.isInteger(value) && value >= 1 ? Math.min(value, 5) : 3; }
function retryAt(now: string, attempts: number) { return new Date(Date.parse(now) + Math.min(24 * 60 * 60 * 1_000, 15 * 60 * 1_000 * 2 ** Math.max(0, attempts - 1))).toISOString(); }
async function sourceSupportsOrganizationSignal(source: URL, seed: ChannelSeedRecord) {
  const host = source.hostname.toLowerCase().replace(/^www\./, "");
  if (seed.source === "usaspending_award") {
    return seed.segment === "DIRECT" && /(^|\.)usaspending\.gov$/.test(host) && Boolean(seed.scannerUnknownFields?.awardEvidenceId || seed.scannerUnknownFields?.awardStartDate);
  }
  const text = await publicText(source);
  return mentionsOrganization(text, seed.organization) && (seed.segment === "DIRECT" ? /grant|funder|restricted fund|compliance|budget|report/.test(text) : /nonprofit|fractional cfo|accounting|grant|fiscal|controller/.test(text));
}
async function officialSourceSupportsOrganization(source: URL, seed: ChannelSeedRecord) {
  const text = await publicText(source);
  return supplementalOrganizationNames(seed).some((organization) => mentionsOrganization(text, organization));
}
async function sourceSelfIdentifiesOrganization(source: URL, seed: ChannelSeedRecord) { return documentSelfIdentifiesOrganization(await publicDocument(source), supplementalOrganizationNames(seed)); }
/** Page prose or a title alone is not enough: the source host must expose matching site metadata or structured organization data. */
export function documentSelfIdentifiesOrganization(document: string, organizationNames: readonly string[]) {
  const metadata = [...String(document || "").matchAll(/<meta\b[^>]*(?:property|name)\s*=\s*["'](?:og:site_name|application-name)["'][^>]*>/gi)].map((match) => /\bcontent\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1] || "").join(" ");
  const structured = [...String(document || "").matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1] || "").join(" ");
  const asserted = `${metadata} ${structured}`.toLowerCase().replace(/[^a-z0-9@._+-]+/g, " ");
  return organizationNames.some((organization) => mentionsOrganization(asserted, organization));
}
async function pageSupportsPublishedContact(source: URL, seed: ChannelSeedRecord, contact: { fullName: string; title: string; email: string }) {
  const text = await publicText(source);
  return supplementalOrganizationNames(seed).some((organization) => mentionsOrganization(text, organization)) && text.includes(contact.fullName.toLowerCase()) && text.includes(contact.email.toLowerCase()) && text.includes(contact.title.toLowerCase());
}
function roleFits(segment: ChannelSeedRecord["segment"], title: string) { return segment === "DIRECT" ? /\b(cfo|finance|controller|grants|executive director|chief operating)\b/i.test(title) : /\b(founder|ceo|partner|principal|fractional cfo|director)\b/i.test(title); }
/**
 * First-party sites sometimes use an operating name while an award notice uses
 * the corresponding legal style (for example, adding "Charities of the").
 * Accept that narrow difference only when every distinctive token remains on
 * the official page. This stays stricter than a prefix or acronym match, so
 * regional affiliates cannot be merged through a shared brand.
 */
function mentionsOrganization(text: string, organization: string) {
  const parts = organization.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((part) => part.length > 2);
  if (!parts.length) return false;
  if (parts.every((part) => text.includes(part))) return true;
  const legalStyleWords = new Set(["the", "and", "for", "with", "charities", "charity", "inc", "incorporated", "llc", "ltd", "organization", "organizations"]);
  const distinctive = parts.filter((part) => !legalStyleWords.has(part));
  return distinctive.length >= 4 && distinctive.every((part) => text.includes(part));
}
async function publicText(source: URL) { return (await publicDocument(source)).toLowerCase().replace(/[^a-z0-9@._+-]+/g, " "); }
async function publicDocument(source: URL) {
  try {
    const addresses = await lookup(source.hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => privateAddress(entry.address))) return "";
    const response = await fetch(source, { redirect: "error", headers: { Accept: "text/html,application/pdf;q=0.9" }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok || Number(response.headers.get("content-length") || 0) > 512_000) return "";
    const bytes = await boundedBytes(response, 512_000);
    const isPdf = /application\/pdf/i.test(response.headers.get("content-type") || "") || source.pathname.toLowerCase().endsWith(".pdf");
    return isPdf ? extractPublicPdfText(bytes) : new TextDecoder().decode(bytes);
  } catch { return ""; }
}
async function boundedBytes(response: Response, maximum: number) { const reader = response.body?.getReader(); if (!reader) return new Uint8Array(); const chunks: Uint8Array[] = []; let size = 0; try { while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > maximum) { await reader.cancel(); return new Uint8Array(); } chunks.push(value); } } finally { reader.releaseLock(); } const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; } return bytes; }
/** Extract only literal strings from a bounded public PDF. Unsupported
 * encodings fail closed, leaving the record deferred rather than inventing
 * organization evidence. */
export function extractPublicPdfText(bytes: Uint8Array) {
  const pdf = Buffer.from(bytes).toString("latin1");
  const streams = [pdf];
  for (const match of pdf.matchAll(/\/Filter\s*\/FlateDecode[\s\S]{0,4096}?stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try { streams.push(inflateSync(Buffer.from(match[1] || "", "latin1"), { maxOutputLength: 1_048_576 }).toString("latin1")); } catch { /* malformed stream is not evidence */ }
  }
  return streams.flatMap(pdfLiteralStrings).join(" ").replace(/\s+/g, " ").trim();
}
function pdfLiteralStrings(stream: string) {
  const values: string[] = [];
  for (const match of stream.matchAll(/\((?:\\[0-7]{1,3}|\\[nrtbf()\\]|[^\\()])*\)/g)) {
    const literal = (match[0] || "").slice(1, -1);
    values.push(literal.replace(/\\([0-7]{1,3}|[nrtbf()\\])/g, (_escape, value: string) => {
      if (/^[0-7]+$/.test(value)) return String.fromCharCode(parseInt(value, 8));
      return ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[value] || value;
    }));
  }
  return values;
}
function privateAddress(address: string) { const value = address.toLowerCase(); return value === "::1" || value.startsWith("fe80:") || value.startsWith("fc") || value.startsWith("fd") || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value); }
function publicSource(value: string) { try { const url = new URL(value); const host = url.hostname.toLowerCase().replace(/^www\./, ""); return url.protocol === "https:" && !url.username && !url.password && !/^(localhost|metadata\.google\.internal|127\.|10\.|192\.168\.|169\.254\.)/.test(host) ? url : null; } catch { return null; } }
