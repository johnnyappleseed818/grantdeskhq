import { beforeEach, describe, expect, it, vi } from "vitest";
import { deflateSync } from "node:zlib";
import type { ChannelSeedRecord } from "../lib/gtmChannelSeeds.ts";

const persistence = vi.hoisted(() => ({
  listGtmChannelSeeds: vi.fn(),
  listGtmScannerRecoveryCohorts: vi.fn(),
  saveGtmChannelSeed: vi.fn(),
  createGtmScannerRecoveryCohort: vi.fn(),
  listGtmScannerImportReceipts: vi.fn(),
  readGtmScannerRecoveryCohort: vi.fn(),
}));
const provider = vi.hoisted(() => ({
  readBalance: vi.fn(),
  extract: vi.fn(),
}));

vi.mock("../../server/persistence.ts", () => persistence);
vi.mock("../../server/scrapeGraphEvidence.ts", () => ({
  scrapeGraphRuntimeConfiguration: () => ({ enabled: true, apiKey: "configured", extractCreditCost: 5, minimumProviderHeadroom: 100, maximumCumulativeCredits: 405 }),
  readScrapeGraphCreditBalance: provider.readBalance,
  extractPublicOrganizationEvidence: provider.extract,
  scrapeGraphBudgetAllowsCall: () => true,
}));
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn().mockResolvedValue([{ address: "8.8.8.8" }]);
  return { lookup, default: { lookup } };
});

import { extractPublicPdfText, scannerPaidFallbackAllowed, validateScannerSourceSeedsWithScrapeGraph } from "../../server/scannerScrapeGraphValidation.ts";

const seed = (id: string, sourceUrl = "https://myowf.org/fiscalsponsorship"): ChannelSeedRecord => ({
  id, organization: "Oregon Wildlife Foundation", segment: "PARTNER", targetRoleGroup: ["Nonprofit Practice Lead"], source: "chatgpt_scanner_drive", sourceUrl,
  observedAt: "2026-11-20T00:00:00.000Z", importedAt: "2026-11-20T00:00:00.000Z", lifecycle: "DISCOVERED", organizationDomain: null,
  evidenceSummary: "Fiscal sponsorship grant reporting services.", qualificationReasons: ["Imported scanner candidate is DISCOVERED only."], rejectionReason: null,
  enrichmentProvider: null, enrichmentResult: null, deduplicationKey: `PARTNER:${id}`,
});

describe("public-only scanner validation", () => {
  it("never enables a paid fallback from runtime configuration or request options", () => {
    expect(scannerPaidFallbackAllowed({ GTM_SCANNER_PUBLIC_SOURCE_ONLY: "false" }, { allowPaidFallback: true })).toBe(false);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    persistence.listGtmScannerRecoveryCohorts.mockResolvedValue([]);
    persistence.saveGtmChannelSeed.mockImplementation(async (record: ChannelSeedRecord) => record);
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response('<meta property="og:site_name" content="Oregon Wildlife Foundation"><script type="application/ld+json">{"name":"Oregon Wildlife Foundation","@type":"Organization"}</script><p>Fiscal sponsorship provides nonprofit grant and financial services.</p>', { status: 200, headers: { "content-length": "240" } }))));
  });

  it("qualifies one self-identifying first-party source without a fallback balance probe or extraction", async () => {
    const target = seed("channel_seed_f5722a5c32c8f8993cf9d7c4");
    const untouched = seed("channel_seed_aaaaaaaaaaaaaaaaaaaaaaaa", "https://unrelated.example/award");
    persistence.listGtmChannelSeeds.mockResolvedValue([target, untouched]);

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledTimes(1);
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({ id: target.id, lifecycle: "EVIDENCE_QUALIFIED", organizationDomain: "myowf.org", qualificationProvider: "independent_public_source" }));
  });

  it("reads bounded official award PDF text before public-only validation without a provider call", async () => {
    const target = { ...seed("channel_seed_pdfpdfpdfpdfpdfpdfpdfp", "https://awards.example/awardees.pdf"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, scannerClaimedDomain: "example.org" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n", "latin1"),
      deflateSync(Buffer.from("BT (Example Grant Nonprofit received an award for grant reporting compliance.) Tj ET", "latin1")),
      Buffer.from("\nendstream\nendobj\n%%EOF", "latin1")
    ]);
    expect(extractPublicPdfText(pdf)).toContain("Example Grant Nonprofit");
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("awardees.pdf")) return new Response(pdf, { status: 200, headers: { "content-type": "application/pdf", "content-length": String(pdf.byteLength) } });
      return new Response("<meta property=\"og:site_name\" content=\"Example Grant Nonprofit\"><script type=\"application/ld+json\">{\"name\":\"Example Grant Nonprofit\",\"@type\":\"Organization\"}</script><p>Example Grant Nonprofit grant reporting services.</p>", { status: 200, headers: { "content-length": "240" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({ id: target.id, lifecycle: "EVIDENCE_QUALIFIED", organizationDomain: "example.org", qualificationProvider: "independent_public_source" }));
  });

  it("reconsiders a pre-parser PDF rejection once without reopening other terminal records", async () => {
    const target = { ...seed("channel_seed_pdfrecoverypdfrecover", "https://awards.example/awardees.pdf"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, scannerClaimedDomain: "example.org", lifecycle: "REJECTED" as const, rejectionReason: "SOURCE_CLAIM_NOT_INDEPENDENTLY_VERIFIED", validationDisposition: "REJECTED" as const };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n<< /Filter /FlateDecode >>\nstream\n", "latin1"),
      deflateSync(Buffer.from("(Example Grant Nonprofit received an award for reporting compliance.)", "latin1")),
      Buffer.from("\nendstream", "latin1")
    ]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => String(input).includes("awardees.pdf")
      ? new Response(pdf, { status: 200, headers: { "content-type": "application/pdf", "content-length": String(pdf.byteLength) } })
      : new Response("<meta property=\"og:site_name\" content=\"Example Grant Nonprofit\"><script type=\"application/ld+json\">{\"name\":\"Example Grant Nonprofit\"}</script><p>Example Grant Nonprofit grant reporting services.</p>", { status: 200, headers: { "content-length": "220" } })));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({ lifecycle: "EVIDENCE_QUALIFIED", scannerUnknownFields: expect.objectContaining({ publicSourceParserVersion: "pdf-text-v1" }) }));
  });

  it("carries one explicitly published same-domain executive address forward for verification without fallback extraction", async () => {
    const target = { ...seed("channel_seed_bbbbbbbbbbbbbbbbbbbbbbbb", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, organizationDomain: "example.org" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = '<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit","@type":"Organization"}</script><p>Grant reporting and budget compliance.</p><a href="/staff">Staff</a>';
      const staff = '<meta property="og:site_name" content="Example Grant Nonprofit"><p>Avery Example Executive Director avery@example.org</p>';
      return new Response(url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "260" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      lifecycle: "EVIDENCE_QUALIFIED",
      scannerValidatedContact: expect.objectContaining({ title: "Executive Director", email: "avery@example.org", sourceUrl: "https://example.org/staff" })
    }));
  });

  it("carries a published Manager of Grants role forward without fallback extraction", async () => {
    const target = { ...seed("channel_seed_eeeeeeeeeeeeeeeeeeeeeeee", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, organizationDomain: "example.org" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = '<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit","@type":"Organization"}</script><p>Grant reporting and budget compliance.</p><a href="/staff">Staff</a>';
      const staff = '<meta property="og:site_name" content="Example Grant Nonprofit"><p>Jordan Example Manager of Grants and Municipal Relations jordan@example.org</p>';
      return new Response(url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "300" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      lifecycle: "EVIDENCE_QUALIFIED",
      scannerValidatedContact: expect.objectContaining({ title: "Manager of Grants and Municipal Relations", email: "jordan@example.org", sourceUrl: "https://example.org/staff" })
    }));
  });

  it("carries a mailto-only Manager of Grants address forward without fallback extraction", async () => {
    const target = { ...seed("channel_seed_fefefefefefefefefefefefe", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, organizationDomain: "example.org" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = '<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit","@type":"Organization"}</script><p>Grant reporting and budget compliance.</p><a href="/staff">Staff</a>';
      const staff = '<meta property="og:site_name" content="Example Grant Nonprofit"><p>Jordan Example Manager of Grants and Municipal Relations <a href="mailto:jordan@example.org">Email Jordan</a></p>';
      return new Response(url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "320" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      scannerValidatedContact: expect.objectContaining({ title: "Manager of Grants and Municipal Relations", email: "jordan@example.org", sourceUrl: "https://example.org/staff" })
    }));
  });

  it("follows a compound staff-and-board path for a published role-fit address without fallback extraction", async () => {
    const target = { ...seed("channel_seed_fafafafafafafafafafafafa", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, organizationDomain: "example.org" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = '<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit","@type":"Organization"}</script><p>Grant reporting and budget compliance.</p><a href="/about/staff-and-board-of-directors/">Staff and board</a><a href="/staffing">Careers</a>';
      const staff = '<meta property="og:site_name" content="Example Grant Nonprofit"><p>Jordan Example Manager of Grants and Municipal Relations <a href="mailto:jordan@example.org">Email Jordan</a></p>';
      return new Response(url.includes("staff-and-board-of-directors") ? staff : root, { status: 200, headers: { "content-length": "360" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      scannerValidatedContact: expect.objectContaining({ title: "Manager of Grants and Municipal Relations", email: "jordan@example.org", sourceUrl: "https://example.org/about/staff-and-board-of-directors" })
    }));
  });

  it("records an explicitly current role-fit staff member without inventing an email and prioritizes staff routes over generic links", async () => {
    const target = { ...seed("channel_seed_bcbcbcbcbcbcbcbcbcbcbcbc", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, organizationDomain: "example.org" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = `<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit"}</script><a href="/about">About</a><a href="/contact">Contact</a><a href="/management">Management</a><a href="/staffandboard">Staff and board</a>`;
      const staff = `<meta property="og:site_name" content="Example Grant Nonprofit"><p>Taylor Example Controller</p>`;
      return new Response(url.endsWith("/staffandboard") ? staff : root, { status: 200, headers: { "content-length": "320" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    const saved = persistence.saveGtmChannelSeed.mock.calls[0]?.[0] as ChannelSeedRecord;
    expect(saved).toMatchObject({ enrichmentProviderStatus: "COMPLETED", enrichmentLastProviderError: "NO_EXPLICIT_PUBLISHED_ROLE_FIT_EMAIL", scannerValidatedContact: { fullName: "Taylor Example", title: "Controller", sourceUrl: "https://example.org/staffandboard" } });
    expect(saved.scannerValidatedContact?.email).toBeUndefined();
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
  });

  it("automatically scans one already-qualified official domain without a provider call", async () => {
    const target = { ...seed("channel_seed_aeaeaeaeaeaeaeaeaeaeaeae", "https://awards.example/recipient"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, lifecycle: "EVIDENCE_QUALIFIED" as const, organizationDomain: "example.org", officialOrganizationEvidenceUrl: "https://example.org/", validationDisposition: "QUALIFIED" as const, qualificationProvider: "independent_public_source" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = `<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit"}</script><a href="/staff">Staff</a>`;
      const staff = `<meta property="og:site_name" content="Example Grant Nonprofit"><p>Jordan Example Manager of Grants and Municipal Relations <a href="mailto:jordan@example.org">Email Jordan</a></p>`;
      return new Response(url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "320" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      scannerUnknownFields: expect.objectContaining({ officialPublicContactScanVersion: "official-contact-v2" }),
      scannerValidatedContact: expect.objectContaining({ email: "jordan@example.org" })
    }));
  });

  it("refreshes one requested qualified record that has no stored public contact without fallback extraction", async () => {
    const target = { ...seed("channel_seed_abababababababababababab", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, lifecycle: "EVIDENCE_QUALIFIED" as const, organizationDomain: "example.org", validationDisposition: "QUALIFIED" as const, validationAttemptCount: 1, qualificationProvider: "independent_public_source" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = '<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit","@type":"Organization"}</script><p>Grant reporting and budget compliance.</p><a href="/staff">Staff</a>';
      const staff = '<meta property="og:site_name" content="Example Grant Nonprofit"><p>Jordan Example Manager of Grants and Municipal Relations <a href="mailto:jordan@example.org">Email Jordan</a></p>';
      return new Response(url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "320" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      lifecycle: "EVIDENCE_QUALIFIED",
      scannerValidatedContact: expect.objectContaining({ title: "Manager of Grants and Municipal Relations", email: "jordan@example.org", sourceUrl: "https://example.org/staff" })
    }));
  });

  it("refreshes one requested independently-qualified record blocked only by paid discovery without fallback extraction", async () => {
    const target = { ...seed("channel_seed_cdcdcdcdcdcdcdcdcdcdcdcd", "https://example.org/award"), organization: "Example Grant Nonprofit", segment: "DIRECT" as const, lifecycle: "ENRICHMENT_BLOCKED" as const, organizationDomain: "example.org", officialOrganizationEvidenceUrl: "https://example.org/", validationDisposition: "QUALIFIED" as const, validationAttemptCount: 1, qualificationProvider: "independent_public_source", rejectionReason: "INSTANTLY_SUPERSEARCH_CREDITS_UNAVAILABLE" };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const root = '<meta property="og:site_name" content="Example Grant Nonprofit"><script type="application/ld+json">{"name":"Example Grant Nonprofit","@type":"Organization"}</script><p>Grant reporting and budget compliance.</p><a href="/staff">Staff</a>';
      const staff = '<meta property="og:site_name" content="Example Grant Nonprofit"><p>Jordan Example Manager of Grants and Municipal Relations <a href="mailto:jordan@example.org">Email Jordan</a></p>';
      return new Response(url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "320" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      lifecycle: "EVIDENCE_QUALIFIED",
      scannerValidatedContact: expect.objectContaining({ title: "Manager of Grants and Municipal Relations", email: "jordan@example.org" })
    }));
  });

  it("accepts a verified operating-name variant only when every distinctive regional identity token remains on the official site", async () => {
    const target = {
      ...seed("channel_seed_cccccccccccccccccccccccc", "https://funder.example/award"),
      organization: "Ronald McDonald House Charities of the Four States",
      segment: "DIRECT" as const,
      organizationDomain: "example.org"
    };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const award = "Ronald McDonald House Charities of the Four States received a grant for reporting compliance.";
      const root = `<meta property="og:site_name" content="Ronald McDonald House Four States"><p>Ronald McDonald House Four States supports families.</p><a href="/staff">Staff</a>`;
      const staff = `<meta property="og:site_name" content="Ronald McDonald House Four States"><p>Ronald McDonald House Four States Avery Example Executive Director avery@example.org</p>`;
      return new Response(url.includes("funder.example") ? award : url.endsWith("/staff") ? staff : root, { status: 200, headers: { "content-length": "260" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 1, deferred: 0 });
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      lifecycle: "EVIDENCE_QUALIFIED",
      organizationDomain: "example.org",
      scannerValidatedContact: expect.objectContaining({ email: "avery@example.org", sourceUrl: "https://example.org/staff" })
    }));
  });

  it("does not treat a different regional affiliate as the legal-name variant", async () => {
    const target = {
      ...seed("channel_seed_dddddddddddddddddddddddd", "https://funder.example/award"),
      organization: "Ronald McDonald House Charities of the Four States",
      segment: "DIRECT" as const,
      organizationDomain: "example.org"
    };
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const award = "Ronald McDonald House Charities of the Four States received a grant for reporting compliance.";
      const root = `<meta property="og:site_name" content="Ronald McDonald House Dallas"><p>Ronald McDonald House Dallas supports families.</p>`;
      return new Response(url.includes("funder.example") ? award : root, { status: 200, headers: { "content-length": "220" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({}, { onlyCanonicalRecordIds: [target.id], allowPaidFallback: false });

    expect(result).toMatchObject({ selected: 1, validated: 0, deferred: 1 });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({ id: target.id, lifecycle: "ROLE_UNRESOLVED", rejectionReason: "OFFICIAL_DOMAIN_NOT_INDEPENDENTLY_VERIFIED_PUBLIC_ONLY" }));
  });

  it("honors the runtime public-only guard for the normal scheduled validator", async () => {
    const target = seed("channel_seed_efefefefefefefefefefefef", "https://funder.example/award");
    persistence.listGtmChannelSeeds.mockResolvedValue([target]);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const body = url.includes("funder.example")
        ? "Oregon Wildlife Foundation received a grant for reporting compliance."
        : "Unrelated organization site.";
      return new Response(body, { status: 200, headers: { "content-length": "90" } });
    }));

    const result = await validateScannerSourceSeedsWithScrapeGraph({ GTM_SCANNER_PUBLIC_SOURCE_ONLY: "true" });

    expect(result).toMatchObject({ selected: 1, validated: 0, deferred: 1, scrapeGraph: { paidFallbackAllowed: false } });
    expect(provider.readBalance).not.toHaveBeenCalled();
    expect(provider.extract).not.toHaveBeenCalled();
    expect(persistence.saveGtmChannelSeed).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      lifecycle: "ROLE_UNRESOLVED",
      rejectionReason: "OFFICIAL_DOMAIN_NOT_INDEPENDENTLY_VERIFIED_PUBLIC_ONLY"
    }));
  });
});
