import { describe, expect, it, vi } from "vitest";
import { dispatchGmailFirstTouches, gmailFirstTouchIdempotencyKey } from "../../server/gmailDispatch.ts";
import { gmailOutboundEmailHash } from "../../server/persistence.ts";
import type { CanonicalGtmModel, CanonicalGtmRecord } from "../lib/gtmCanonical.ts";

function record(overrides: Partial<CanonicalGtmRecord> = {}): CanonicalGtmRecord {
  return {
    id: "seed-direct", organizationId: "org:example.org", organization: "Example Nonprofit", organizationDomain: "example.org",
    segment: "DIRECT", state: "READY_TO_SEND", qualified: true, contact: "Pat Finance", title: "Finance Director",
    email: "pat@example.org", verificationStatus: "VERIFIED", suppressionStatus: "CLEAR", priorContact: false,
    blockers: [], nextAction: "Eligible", whyNow: "Official award notice", sourceUrl: "https://example.org/awards", partnerType: null,
    subject: null, draft: null, instantlyStatus: null, instantlyLeadId: null, instantlyCampaignId: null, lastUpdated: "2026-12-12T12:00:00.000Z",
    ...overrides
  };
}
function model(records: CanonicalGtmRecord[]): CanonicalGtmModel {
  return { generatedAt: "2026-12-12T12:00:00.000Z", records, queues: { RESEARCH_BACKLOG: [], NEEDS_VERIFICATION: [], OUTBOUND_QUARANTINED: [], READY_TO_SEND: records.map((item) => item.id), ALREADY_CONTACTED: [], AWAITING_REPLY: [], FOLLOW_UP_DUE: [], REPLIED: [], POSITIVE: [], TRIAL: [], PAID: [] }, metrics: { directReady: records.filter((item) => item.segment === "DIRECT").length, partnerReady: records.filter((item) => item.segment === "PARTNER").length, directNeedsVerification: 0, partnerNeedsVerification: 0, followUpsDue: 0, awaitingReply: 0, replies: 0, positiveReplies: 0, trials: 0, paid: 0, mrr: 0 } };
}
const env = { GMAIL_BUSINESS_POSTAL_ADDRESS: "123 Main Street, Example, NY 10001", GMAIL_DAILY_FIRST_TOUCH_LIMIT: "2" };
const connection = async () => ({ configured: true, outboundEnabled: true, state: "CONNECTED" as const, senderEmail: "eli.katz@grantdeskhq.com", senderIdentity: "PRIMARY" as const, gmailAccountEmail: "eli.katz@grantdeskhq.com", lastValidatedAt: "2026-12-12T12:00:00.000Z" });
const reconciliation = async () => ({ state: "RECONCILED" as const, checked: 0, processed: 0, optedOut: 0, organizationOptedOut: 0, autoReplies: 0, error: null });
const businessHour = () => new Date("2026-12-11T15:00:00.000Z");

describe("Gmail first-touch dispatch", () => {
  it("sends only a clear, ready recipient once and supplies a stable idempotency key", async () => {
    const send = vi.fn(async (...args: [unknown, NodeJS.ProcessEnv?]) => { void args; return { providerMessageId: "gmail-message", providerThreadId: "gmail-thread", acceptedAt: "2026-12-11T15:00:00.000Z" }; });
    const result = await dispatchGmailFirstTouches("DIRECT", env, { readModel: async () => model([record()]), listReservations: async () => [], readSuppression: async () => ({ status: "CLEAR" } as never), send, connection, reconcileReplies: reconciliation, now: businessHour });
    expect(result).toMatchObject({ selected: 1, accepted: 1, blocker: null, acceptedCanonicalRecordIds: ["seed-direct"] });
    const sent = send.mock.calls.at(0)?.at(0) as { idempotencyKey: string; subject: string } | undefined;
    expect(sent?.idempotencyKey).toBe(gmailFirstTouchIdempotencyKey(record()));
    expect(sent?.subject).toContain("grant reporting");
  });

  it("never sends an already reserved recipient or a suppressed recipient", async () => {
    const ready = record();
    const send = vi.fn();
    const existing = { idempotencyKey: "existing", canonicalRecordId: "other", emailHash: "5d41402abc4b2a76b9719d911017c592", organizationDomainHash: "", status: "ACCEPTED" as const, createdAt: "2026-12-10T15:00:00.000Z", updatedAt: "2026-12-10T15:00:00.000Z", providerMessageId: "m", providerThreadId: "t" };
    const duplicate = await dispatchGmailFirstTouches("DIRECT", env, { readModel: async () => model([ready]), listReservations: async () => [{ ...existing, emailHash: gmailOutboundEmailHash(ready.email!) }], readSuppression: async () => ({ status: "CLEAR" } as never), send, connection, reconcileReplies: reconciliation, now: businessHour });
    expect(duplicate).toMatchObject({ accepted: 0, blocker: "NO_ELIGIBLE_RECIPIENT", skippedExistingReservation: 1 });
    const suppressed = await dispatchGmailFirstTouches("DIRECT", env, { readModel: async () => model([ready]), listReservations: async () => [], readSuppression: async () => ({ status: "BLOCKED" } as never), send, connection, reconcileReplies: reconciliation, now: businessHour });
    expect(suppressed).toMatchObject({ accepted: 0, blocker: "NO_ELIGIBLE_RECIPIENT", skippedSuppressed: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("fails closed until an explicit postal address and daily first-touch limit exist", async () => {
    const result = await dispatchGmailFirstTouches("DIRECT", {}, { now: businessHour });
    expect(result.blocker).toBe("GMAIL_BUSINESS_POSTAL_ADDRESS_NOT_CONFIGURED");
  });
});
