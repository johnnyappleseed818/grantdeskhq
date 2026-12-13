import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ savedState: null as Record<string, unknown> | null, savedConnection: null as Record<string, unknown> | null, consumed: { stateHash: "state-hash", adminEmail: "eli.katz@grantdeskhq.com", createdAt: "2026-12-06T00:00:00.000Z", expiresAt: "2030-12-06T00:00:00.000Z" } as Record<string, unknown> | null }));

vi.mock("../../server/persistence.ts", () => ({
  cancelGmailOutboundMessage: vi.fn(), completeGmailOutboundMessage: vi.fn(), consumeGmailOAuthState: vi.fn(async () => state.consumed), markGmailOutboundAmbiguous: vi.fn(),
  listGmailOutboundReservations: vi.fn(async () => []), readGmailConnection: vi.fn(async () => null), readGmailInboundReply: vi.fn(async () => null), readGmailUnsubscribeToken: vi.fn(async () => null), readGtmContactSuppression: vi.fn(async () => ({ status: "CLEAR" })),
  recordGtmContactSuppression: vi.fn(), recordGtmOrganizationSuppression: vi.fn(), reserveGmailOutboundMessage: vi.fn(async () => ({ created: true })),
  saveGmailConnection: vi.fn(async (record: Record<string, unknown>) => { state.savedConnection = record; }), saveGmailInboundReply: vi.fn(),
  saveGmailOAuthState: vi.fn(async (record: Record<string, unknown>) => { state.savedState = record; }), saveGmailUnsubscribeToken: vi.fn()
}));

import { applyManualGmailSuppression, buildGmailAuthorizationUrl, completeGmailOAuthConnection, explicitOptOut, explicitOrganizationOptOut, extractFreshReplyText, gmailConnectionStatus, isGmailHardBounce, gmailOAuthConfiguration, senderIdentityFromGmail, sendGmailFirstTouch, startGmailOAuthConnection } from "../../server/gmailOAuth.ts";
import { cancelGmailOutboundMessage, readGtmContactSuppression, recordGtmContactSuppression, recordGtmOrganizationSuppression } from "../../server/persistence.ts";

const env = {
  GMAIL_OAUTH_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
  GMAIL_OAUTH_CLIENT_SECRET: "test-client-secret",
  GMAIL_TOKEN_ENCRYPTION_KEY: "test-token-encryption-key"
};

describe("Gmail OAuth connection safeguards", () => {
  it("creates a single-use opaque state and a Google authorization URL with the exact callback", async () => {
    state.savedState = null;
    const started = await startGmailOAuthConnection({ uid: "owner", email: "eli.katz@grantdeskhq.com", emailVerified: true, name: "Eli" }, env);
    const url = new URL(started.authorizationUrl);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe("https://grantdeskhq.com/api/gtm/gmail/oauth/callback");
    expect(url.searchParams.get("scope")).toContain("gmail.send");
    expect(url.searchParams.get("scope")).toContain("gmail.readonly");
    expect(state.savedState).toMatchObject({ adminEmail: "eli.katz@grantdeskhq.com" });
    expect(JSON.stringify(state.savedState)).not.toContain(url.searchParams.get("state") || "missing");
  });

  it("rejects a mutable redirect target and a sender identity that is not primary or accepted", () => {
    expect(gmailOAuthConfiguration({ ...env, GMAIL_OAUTH_REDIRECT_URI: "https://example.invalid/callback" }).configured).toBe(false);
    expect(() => senderIdentityFromGmail("owner@example.org", [{ sendAsEmail: "eli.katz@grantdeskhq.com", verificationStatus: "pending" }])).toThrow(/not verified/i);
    expect(senderIdentityFromGmail("owner@example.org", [{ sendAsEmail: "eli.katz@grantdeskhq.com", verificationStatus: "accepted" }])).toBe("VERIFIED_ALIAS");
    expect(senderIdentityFromGmail("eli.katz@grantdeskhq.com", [{ sendAsEmail: "eli.katz@grantdeskhq.com", isPrimary: true }])).toBe("PRIMARY");
    expect(() => buildGmailAuthorizationUrl("state", gmailOAuthConfiguration({ ...env, GMAIL_OAUTH_REDIRECT_URI: "https://example.invalid/callback" }))).toThrow(/not configured/i);
  });

  it("encrypts the refresh token before persistence and validates the designated alias", async () => {
    state.savedConnection = null;
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("oauth2.googleapis.com")) return new Response(JSON.stringify({ access_token: "access-token", refresh_token: "refresh-token", scope: "https://www.googleapis.com/auth/gmail.send" }), { status: 200 });
      if (url.endsWith("/profile")) return new Response(JSON.stringify({ emailAddress: "owner@example.org" }), { status: 200 });
      if (url.endsWith("/settings/sendAs")) return new Response(JSON.stringify({ sendAs: [{ sendAsEmail: "eli.katz@grantdeskhq.com", verificationStatus: "accepted" }] }), { status: 200 });
      return new Response("missing", { status: 404 });
    });
    vi.stubGlobal("fetch", fetcher);
    await completeGmailOAuthConnection({ state: "state", code: "code", error: "" }, env);
    expect(state.savedConnection).toMatchObject({ senderEmail: "eli.katz@grantdeskhq.com", senderIdentity: "VERIFIED_ALIAS" });
    expect(JSON.stringify(state.savedConnection)).not.toContain("refresh-token");
    vi.unstubAllGlobals();
  });

  it("cancels a new reservation when suppression changes at the final Gmail send boundary", async () => {
    vi.mocked(readGtmContactSuppression)
      .mockResolvedValueOnce({ status: "CLEAR" } as never)
      .mockResolvedValueOnce({ status: "BLOCKED" } as never);
    await expect(sendGmailFirstTouch({ canonicalRecordId: "record", idempotencyKey: "key", recipientEmail: "grants@example.org", organizationDomain: "example.org", subject: "Subject", text: "Text", html: "<p>Text</p>", postalAddress: "123 Main St", publicOrigin: "https://grantdeskhq.com" }, { ...env, GMAIL_OUTBOUND_ENABLED: "true" })).rejects.toThrow(/suppressed/i);
    expect(cancelGmailOutboundMessage).toHaveBeenCalledWith("key");
  });

  it("recognizes explicit removal language only in fresh reply text and not in quoted outreach", () => {
    expect(explicitOptOut("Please remove me from future messages.")).toBe(true);
    expect(explicitOrganizationOptOut("Please do not contact anyone at our organization.")).toBe(true);
    expect(explicitOptOut(extractFreshReplyText("Thanks.\n\nOn Tue someone wrote:\n> Please unsubscribe"))).toBe(false);
    expect(extractFreshReplyText("Please stop.\n-- \nSignature")).toBe("Please stop.");
  });

  it("recognizes mailer-daemon delivery failures as hard bounces without treating them as human replies", () => {
    expect(isGmailHardBounce("mailer-daemon@example.com", "Delivery Status Notification (Failure)")).toBe(true);
    expect(isGmailHardBounce("person@example.org", "Thanks")).toBe(false);
  });

  it("stores manual recipient and organization-wide opt-outs through distinct permanent suppression records", async () => {
    vi.mocked(recordGtmContactSuppression).mockClear();
    vi.mocked(recordGtmOrganizationSuppression).mockClear();
    await applyManualGmailSuppression({ email: "grants@example.org", reason: "do_not_contact" });
    await applyManualGmailSuppression({ email: "", organizationDomain: "example.org", organizationWide: true, reason: "opt_out" });
    expect(recordGtmContactSuppression).toHaveBeenCalledWith("grants@example.org", ["do_not_contact"], "gmail_manual_admin");
    expect(recordGtmOrganizationSuppression).toHaveBeenCalledWith("example.org", ["opt_out"], "gmail_manual_admin");
    await expect(applyManualGmailSuppression({ email: "not-an-email", reason: "do_not_contact" })).rejects.toThrow(/valid recipient email/i);
  });

  it("does not claim a missing OAuth client is a connected mailbox", async () => {
    await expect(gmailConnectionStatus({})).resolves.toMatchObject({ state: "OAUTH_CLIENT_NOT_CONFIGURED", configured: false, outboundEnabled: false });
    await expect(gmailConnectionStatus({ GMAIL_OAUTH_CLIENT_ID: env.GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET: env.GMAIL_OAUTH_CLIENT_SECRET })).resolves.toMatchObject({ state: "OAUTH_CLIENT_NOT_CONFIGURED", configured: false });
  });
});
