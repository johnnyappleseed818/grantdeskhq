import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSeedRecord } from "../lib/gtmChannelSeeds.ts";

const api = vi.hoisted(() => ({ plan: vi.fn(), verify: vi.fn() }));
const persistence = vi.hoisted(() => ({ saveGtmChannelSeed: vi.fn() }));
vi.mock("../../server/instantly.ts", () => ({
  instantlyConfig: () => ({ integrationEnabled: true, apiKeyConfigured: true }),
  InstantlyClient: class { getWorkspaceBillingPlanDetails() { return api.plan(); } ensureEmailVerification(email: string) { return api.verify(email); } },
}));
vi.mock("../../server/persistence.ts", () => ({ ...persistence, listGtmChannelSeeds: vi.fn() }));
vi.mock("../../server/contactEnrichment.ts", () => ({ recordInstantlyVerifiedGtmContact: vi.fn() }));
vi.mock("../../server/scrapeGraphEvidence.ts", () => ({ extractPublicOrganizationEvidence: vi.fn(), readScrapeGraphCreditBalance: vi.fn(), scrapeGraphBudgetAllowsCall: vi.fn(), scrapeGraphRuntimeConfiguration: vi.fn() }));

import { INSTANTLY_EMAIL_VERIFICATION_CREDIT_COST, verifierCreditCapCount, verifyOfficialPublishedScannerContacts } from "../../server/gtmScrapeGraphEnrichment.ts";

const seed: ChannelSeedRecord = {
  id: "channel_seed_1234567890abcdef12345678", organization: "Example Grant Nonprofit", organizationDomain: "example.org", segment: "DIRECT", targetRoleGroup: ["Executive Director"], source: "chatgpt_scanner_drive", sourceUrl: "https://awards.example/recipient", observedAt: "2026-11-22T00:00:00.000Z", importedAt: "2026-11-22T00:00:00.000Z", lifecycle: "EVIDENCE_QUALIFIED", evidenceSummary: "Award recipient.", qualificationReasons: ["Official domain confirmed."], rejectionReason: null, enrichmentProvider: "official_public_source", enrichmentResult: null, deduplicationKey: "DIRECT:example", scannerValidatedContact: { firstName: "Avery", lastName: "Example", fullName: "Avery Example", title: "Executive Director", email: "avery@example.org", sourceUrl: "https://example.org/staff", observedAt: "2026-11-22T00:00:00.000Z" },
};

describe("official published verification budget", () => {
  beforeEach(() => { vi.clearAllMocks(); api.plan.mockResolvedValue({ subscriptions: { credits: { available_credits: 0.5 } } }); api.verify.mockResolvedValue({ verification_status: "pending" }); persistence.saveGtmChannelSeed.mockImplementation(async (value: unknown) => value); });
  it("permits exactly one documented 0.25-credit verification under the scoped cap", async () => {
    await expect(verifyOfficialPublishedScannerContacts("DIRECT", [seed], {}, { creditCap: 0.25 })).resolves.toMatchObject({ selected: 1, pendingVerification: 1, blocked: null });
    expect(api.verify).toHaveBeenCalledTimes(1);
  });
  it("blocks before the provider verification call when usable balance is below the documented cost", async () => {
    api.plan.mockResolvedValue({ subscriptions: { credits: { available_credits: 0.24 } } });
    await expect(verifyOfficialPublishedScannerContacts("DIRECT", [seed], {}, { creditCap: 0.25 })).resolves.toMatchObject({ blocked: "INSTANTLY_EMAIL_VERIFICATION_CREDITS_UNAVAILABLE", submitted: 0 });
    expect(api.verify).not.toHaveBeenCalled();
  });
  it("never converts a cap below the documented cost into a verification request", () => {
    expect(INSTANTLY_EMAIL_VERIFICATION_CREDIT_COST).toBe(0.25);
    expect(verifierCreditCapCount(0.249)).toBe(0);
    expect(verifierCreditCapCount(0.25)).toBe(1);
    expect(verifierCreditCapCount(1)).toBe(1);
  });
});
