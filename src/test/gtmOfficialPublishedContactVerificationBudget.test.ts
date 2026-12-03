import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSeedRecord } from "../lib/gtmChannelSeeds.ts";

const api = vi.hoisted(() => ({ verify: vi.fn() }));
const persistence = vi.hoisted(() => ({ saveGtmChannelSeed: vi.fn() }));
const contacts = vi.hoisted(() => ({ recordPublishedGtmContact: vi.fn(), recordInstantlyVerifiedGtmContact: vi.fn() }));

vi.mock("../../server/instantly.ts", () => ({
  instantlyConfig: () => ({ integrationEnabled: false, apiKeyConfigured: false }),
  InstantlyClient: class { ensureEmailVerification(email: string) { return api.verify(email); } }
}));
vi.mock("../../server/persistence.ts", () => ({ ...persistence, listGtmChannelSeeds: vi.fn() }));
vi.mock("../../server/contactEnrichment.ts", () => contacts);
vi.mock("../../server/scrapeGraphEvidence.ts", () => ({
  extractPublicOrganizationEvidence: vi.fn(),
  readScrapeGraphCreditBalance: vi.fn(),
  scrapeGraphBudgetAllowsCall: vi.fn(),
  scrapeGraphRuntimeConfiguration: vi.fn()
}));

import { reconcileUnverifiedOfficialPublishedContacts, verifyOfficialPublishedScannerContacts } from "../../server/gtmScrapeGraphEnrichment.ts";

const seed: ChannelSeedRecord = {
  id: "channel_seed_1234567890abcdef12345678",
  organization: "Example Grant Nonprofit",
  organizationDomain: "example.org",
  officialOrganizationEvidenceUrl: "https://example.org/",
  segment: "DIRECT",
  targetRoleGroup: ["Director of Grants"],
  source: "chatgpt_scanner_drive",
  sourceUrl: "https://awards.example/recipient",
  observedAt: "2026-11-22T00:00:00.000Z",
  importedAt: "2026-11-22T00:00:00.000Z",
  lifecycle: "EVIDENCE_QUALIFIED",
  evidenceSummary: "Award recipient.",
  qualificationReasons: ["Official domain confirmed."],
  rejectionReason: null,
  enrichmentProvider: "official_public_source",
  enrichmentResult: null,
  deduplicationKey: "DIRECT:example",
  scannerValidatedContact: {
    firstName: "Avery",
    lastName: "Example",
    fullName: "Avery Example",
    title: "Director of Grants",
    email: "avery@example.org",
    sourceUrl: "https://example.org/staff",
    observedAt: "2026-11-22T00:00:00.000Z"
  }
};

describe("official published contact discovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistence.saveGtmChannelSeed.mockImplementation(async (value: unknown) => value);
    contacts.recordPublishedGtmContact.mockResolvedValue({
      readyForHumanApproval: false,
      verification: { readyBlocker: "Mailbox verification is required.", suppressionStatus: "CLEAR", priorContactStatus: "NONE" }
    });
  });

  it("stores public-contact evidence without treating it as mailbox verification", async () => {
    await expect(verifyOfficialPublishedScannerContacts("DIRECT", [seed], {})).resolves.toMatchObject({
      selected: 1,
      submitted: 0,
      pendingVerification: 1,
      providerStatus: "OFFICIAL_PUBLISHED_CONTACT",
      blocked: null
    });
    expect(contacts.recordPublishedGtmContact).toHaveBeenCalledWith(expect.objectContaining({
      organization: "Example Grant Nonprofit",
      organizationDomain: "example.org",
      person: expect.objectContaining({ currentTitle: "Director of Grants", titleSourceUrl: "https://example.org/staff" })
    }), "avery@example.org", "https://example.org/staff");
    expect(api.verify).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: seed.id,
      lifecycle: "EVIDENCE_QUALIFIED",
      enrichmentProvider: "official_public_source",
      enrichmentProviderStatus: "COMPLETED",
      scrapeGraphVerificationStatus: "VERIFICATION_REQUIRED"
    }));
  });

  it("retains a canonical suppression or prior-contact rejection without a provider retry", async () => {
    contacts.recordPublishedGtmContact.mockResolvedValue({
      readyForHumanApproval: false,
      verification: { readyBlocker: "Suppressed by contact-history or unsubscribe policy.", suppressionStatus: "BLOCKED", priorContactStatus: "NONE" }
    });
    await expect(verifyOfficialPublishedScannerContacts("DIRECT", [seed], {})).resolves.toMatchObject({ submitted: 0 });
    expect(api.verify).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      lifecycle: "ENRICHMENT_FAILED",
      rejectionReason: "Suppressed by contact-history or unsubscribe policy.",
      enrichmentProvider: "official_public_source"
    }));
  });

  it("keeps the historical scoped input bounded without treating it as a paid verification request", async () => {
    await expect(verifyOfficialPublishedScannerContacts("DIRECT", [seed, { ...seed, id: "channel_seed_abcdefabcdefabcdefabcdef" }], {}, { creditCap: 0.25 })).resolves.toMatchObject({ selected: 1, submitted: 0, pendingVerification: 1 });
    expect(contacts.recordPublishedGtmContact).toHaveBeenCalledTimes(1);
    expect(api.verify).not.toHaveBeenCalled();
  });

  it("reclassifies only the earlier public-contact false-verified state without resubmitting work", async () => {
    const legacy = {
      ...seed,
      lifecycle: "VERIFIED" as const,
      enrichmentProvider: "official_public_source",
      scrapeGraphVerificationStatus: "OFFICIAL_PUBLISHED_ACCEPTED"
    };
    await expect(reconcileUnverifiedOfficialPublishedContacts([legacy])).resolves.toMatchObject([
      expect.objectContaining({ id: seed.id, lifecycle: "EVIDENCE_QUALIFIED", scrapeGraphVerificationStatus: "VERIFICATION_REQUIRED" })
    ]);
    expect(contacts.recordPublishedGtmContact).toHaveBeenCalledTimes(1);
    expect(api.verify).not.toHaveBeenCalled();
  });
});
