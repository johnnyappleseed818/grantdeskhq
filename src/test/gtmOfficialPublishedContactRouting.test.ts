import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSeedRecord } from "../lib/gtmChannelSeeds.ts";

const persistence = vi.hoisted(() => ({
  listGtmChannelSeeds: vi.fn(),
  listGtmScannerRecoveryCohorts: vi.fn(),
  saveGtmChannelSeed: vi.fn(),
}));
const verifier = vi.hoisted(() => ({ verify: vi.fn() }));

vi.mock("../../server/persistence.ts", () => persistence);
vi.mock("../../server/gtmScrapeGraphEnrichment.ts", () => ({
  scannerScrapeGraphPageLimit: () => 3,
  hasOfficialPublishedContactForVerification: (seed: ChannelSeedRecord) => Boolean(seed.scannerValidatedContact?.email),
  reconcileUnverifiedOfficialPublishedContacts: async (seeds: ChannelSeedRecord[]) => seeds,
  verifyOfficialPublishedScannerContacts: verifier.verify,
}));

import { enrichChannelSeedsWithPublicContacts } from "../../server/gtmChannelSeedEnrichment.ts";

const publicContactSeed: ChannelSeedRecord = {
  id: "channel_seed_1234567890abcdef12345678", organization: "Example Grant Nonprofit", segment: "DIRECT", targetRoleGroup: ["Executive Director"], source: "chatgpt_scanner_drive", sourceUrl: "https://awards.example/recipient", observedAt: "2026-11-22T00:00:00.000Z", importedAt: "2026-11-22T00:00:00.000Z", lifecycle: "EVIDENCE_QUALIFIED", organizationDomain: "example.org", evidenceSummary: "Award recipient with reporting context.", qualificationReasons: ["Official domain confirmed."], rejectionReason: null, enrichmentProvider: "official_public_source", enrichmentResult: null, deduplicationKey: "DIRECT:example grant nonprofit",
  scannerValidatedContact: { firstName: "Avery", lastName: "Example", fullName: "Avery Example", title: "Executive Director", email: "avery@example.org", sourceUrl: "https://example.org/staff", observedAt: "2026-11-22T00:00:00.000Z" },
};
const secondPublicContactSeed: ChannelSeedRecord = { ...publicContactSeed, id: "channel_seed_abcdefabcdefabcdefabcdef", organization: "Second Example", importedAt: "2026-11-23T00:00:00.000Z" };

describe("official published contact routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistence.listGtmChannelSeeds.mockResolvedValue([publicContactSeed]);
    persistence.listGtmScannerRecoveryCohorts.mockResolvedValue([]);
    verifier.verify.mockResolvedValue({ segment: "DIRECT", selected: 1, previewCount: null, submitted: 0, resourceId: null, providerStatus: "OFFICIAL_PUBLISHED_CONTACT", blocked: null, pendingVerification: 1, noPublishedContact: 0 });
  });

  it("routes a published role-fit address to no-cost evidence retention before any paid preflight", async () => {
    await expect(enrichChannelSeedsWithPublicContacts("DIRECT", {})).resolves.toMatchObject({ providerStatus: "OFFICIAL_PUBLISHED_CONTACT", selected: 1 });
    expect(verifier.verify).toHaveBeenCalledWith("DIRECT", [publicContactSeed], {});
  });

  it("scopes a capped recovery to its canonical record and never falls through to paid discovery", async () => {
    persistence.listGtmChannelSeeds.mockResolvedValue([publicContactSeed, secondPublicContactSeed]);
    await expect(enrichChannelSeedsWithPublicContacts("DIRECT", {}, { onlyCanonicalRecordId: secondPublicContactSeed.id, verificationCreditCap: 0.25 })).resolves.toMatchObject({ providerStatus: "OFFICIAL_PUBLISHED_CONTACT", selected: 1 });
    expect(verifier.verify).toHaveBeenCalledWith("DIRECT", [secondPublicContactSeed], {}, { creditCap: 0.25 });
  });

  it("does not use paid discovery when the scoped record lacks an audited public contact", async () => {
    persistence.listGtmChannelSeeds.mockResolvedValue([{ ...publicContactSeed, scannerValidatedContact: null }]);
    await expect(enrichChannelSeedsWithPublicContacts("DIRECT", {}, { onlyCanonicalRecordId: publicContactSeed.id, verificationCreditCap: 0.25 })).resolves.toMatchObject({ blocked: "NO_SCOPED_OFFICIAL_PUBLISHED_CONTACT", submitted: 0 });
    expect(verifier.verify).not.toHaveBeenCalled();
  });
});
