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
  verifyOfficialPublishedScannerContacts: verifier.verify,
}));

import { enrichChannelSeedsWithInstantly } from "../../server/gtmChannelSeedEnrichment.ts";

const publicContactSeed: ChannelSeedRecord = {
  id: "channel_seed_1234567890abcdef12345678", organization: "Example Grant Nonprofit", segment: "DIRECT", targetRoleGroup: ["Executive Director"], source: "chatgpt_scanner_drive", sourceUrl: "https://awards.example/recipient", observedAt: "2026-11-22T00:00:00.000Z", importedAt: "2026-11-22T00:00:00.000Z", lifecycle: "EVIDENCE_QUALIFIED", organizationDomain: "example.org", evidenceSummary: "Award recipient with reporting context.", qualificationReasons: ["Official domain confirmed."], rejectionReason: null, enrichmentProvider: "official_public_source", enrichmentResult: null, deduplicationKey: "DIRECT:example grant nonprofit",
  scannerValidatedContact: { firstName: "Avery", lastName: "Example", fullName: "Avery Example", title: "Executive Director", email: "avery@example.org", sourceUrl: "https://example.org/staff", observedAt: "2026-11-22T00:00:00.000Z" },
};

describe("official published contact routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistence.listGtmChannelSeeds.mockResolvedValue([publicContactSeed]);
    persistence.listGtmScannerRecoveryCohorts.mockResolvedValue([]);
    verifier.verify.mockResolvedValue({ segment: "DIRECT", selected: 1, previewCount: null, submitted: 0, resourceId: null, providerStatus: "INSTANTLY_EMAIL_VERIFICATION", blocked: null, pendingVerification: 1, noPublishedContact: 0 });
  });

  it("routes a published role-fit address to verification before any SuperSearch preflight", async () => {
    await expect(enrichChannelSeedsWithInstantly("DIRECT", {})).resolves.toMatchObject({ providerStatus: "INSTANTLY_EMAIL_VERIFICATION", selected: 1 });
    expect(verifier.verify).toHaveBeenCalledWith("DIRECT", [publicContactSeed], {});
  });
});
