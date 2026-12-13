import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { HttpError, type AuthenticatedUser } from "./auth.ts";
import { readCanonicalGtmModel } from "./gtmCanonical.ts";
import {
  cancelGmailOutboundMessage,
  completeGmailOutboundMessage,
  consumeGmailOAuthState,
  listGmailOutboundReservations,
  markGmailOutboundAmbiguous,
  markGmailOutboundMessageBounced,
  readGmailConnection,
  readGmailInboundReply,
  readGmailUnsubscribeToken,
  readGtmContactSuppression,
  recordGtmContactSuppression,
  recordGtmOrganizationSuppression,
  reserveGmailOutboundMessage,
  saveGmailConnection,
  saveGmailInboundReply,
  saveGmailOAuthState,
  saveGmailUnsubscribeToken,
  type GmailConnectionRecord
} from "./persistence.ts";

export const GMAIL_SENDER_ADDRESS = "eli.katz@grantdeskhq.com";
export const GMAIL_OAUTH_REDIRECT_URI = "https://grantdeskhq.com/api/gtm/gmail/oauth/callback";
const googleAuthorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const googleTokenEndpoint = "https://oauth2.googleapis.com/token";
const googleGmailEndpoint = "https://gmail.googleapis.com/gmail/v1/users/me";
const authorizationLifetimeMs = 10 * 60_000;
const unsubscribeLifetimeMs = 365 * 24 * 60 * 60_000;

export interface GmailOAuthConfiguration {
  clientId: string;
  clientSecret: string;
  tokenEncryptionKey: string;
  redirectUri: string;
  configured: boolean;
  outboundEnabled: boolean;
}

export interface GmailConnectionStatus {
  configured: boolean;
  outboundEnabled: boolean;
  state: "OAUTH_CLIENT_NOT_CONFIGURED" | "NOT_CONNECTED" | "CONNECTED" | "CONNECTION_INVALID";
  senderEmail: string;
  senderIdentity: "PRIMARY" | "VERIFIED_ALIAS" | null;
  gmailAccountEmail: string | null;
  lastValidatedAt: string | null;
}

export interface GmailSendInput {
  canonicalRecordId: string;
  idempotencyKey: string;
  recipientEmail: string;
  organizationDomain: string;
  subject: string;
  text: string;
  html: string;
  postalAddress: string;
  publicOrigin: string;
}

export interface GmailReplyReconciliation {
  state: "NOT_CONFIGURED" | "RECONCILED" | "FAILED";
  checked: number;
  processed: number;
  optedOut: number;
  organizationOptedOut: number;
  autoReplies: number;
  error: string | null;
}

export function gmailOAuthConfiguration(env: NodeJS.ProcessEnv = process.env): GmailOAuthConfiguration {
  const clientId = String(env.GMAIL_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = String(env.GMAIL_OAUTH_CLIENT_SECRET || "").trim();
  const tokenEncryptionKey = String(env.GMAIL_TOKEN_ENCRYPTION_KEY || "").trim();
  const configuredRedirect = String(env.GMAIL_OAUTH_REDIRECT_URI || GMAIL_OAUTH_REDIRECT_URI).trim();
  const redirectUri = configuredRedirect === GMAIL_OAUTH_REDIRECT_URI ? configuredRedirect : "";
  return { clientId, clientSecret, tokenEncryptionKey, redirectUri, configured: Boolean(clientId && clientSecret && tokenEncryptionKey && redirectUri), outboundEnabled: String(env.GMAIL_OUTBOUND_ENABLED || "").trim().toLowerCase() === "true" };
}

export function buildGmailAuthorizationUrl(state: string, configuration: GmailOAuthConfiguration = gmailOAuthConfiguration()) {
  if (!configuration.configured) throw new HttpError(503, "Gmail OAuth is not configured. Add the approved OAuth client binding before connecting the mailbox.");
  const url = new URL(googleAuthorizationEndpoint);
  url.searchParams.set("client_id", configuration.clientId);
  url.searchParams.set("redirect_uri", configuration.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", ["https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/userinfo.email"].join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

export async function startGmailOAuthConnection(user: AuthenticatedUser, env: NodeJS.ProcessEnv = process.env) {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) throw new HttpError(503, "Gmail OAuth is not configured. Add the approved OAuth client binding before connecting the mailbox.");
  const state = randomBytes(32).toString("base64url");
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + authorizationLifetimeMs).toISOString();
  await saveGmailOAuthState({ stateHash: hash(state), adminEmail: user.email.trim().toLowerCase(), createdAt, expiresAt });
  return { authorizationUrl: buildGmailAuthorizationUrl(state, configuration), expiresAt };
}

export async function completeGmailOAuthConnection(input: { state: string; code: string; error: string }, env: NodeJS.ProcessEnv = process.env) {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) throw new HttpError(503, "Gmail OAuth is not configured.");
  if (input.error) throw new HttpError(403, "Gmail authorization was not granted.");
  if (!input.state || !input.code) throw new HttpError(400, "Gmail authorization callback is missing state or code.");
  const state = await consumeGmailOAuthState(hash(input.state));
  if (!state) throw new HttpError(400, "Gmail authorization state is invalid, expired, or already used.");
  const tokenResponse = await fetch(googleTokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: input.code, client_id: configuration.clientId, client_secret: configuration.clientSecret, redirect_uri: configuration.redirectUri, grant_type: "authorization_code" }),
    signal: AbortSignal.timeout(20_000)
  });
  if (!tokenResponse.ok) throw new HttpError(502, `Gmail OAuth token exchange failed (${tokenResponse.status}).`);
  const token = await tokenResponse.json() as { access_token?: unknown; refresh_token?: unknown; scope?: unknown };
  const accessToken = string(token.access_token);
  const refreshToken = string(token.refresh_token);
  if (!accessToken) throw new HttpError(502, "Gmail OAuth did not return an access token.");
  if (!refreshToken) throw new HttpError(409, "Gmail OAuth did not return a refresh token. Revoke the prior GrantDeskHQ consent and authorize again.");
  const identity = await validateGmailSenderIdentity(accessToken);
  const encrypted = encryptSecret(refreshToken, configuration.tokenEncryptionKey);
  const now = new Date().toISOString();
  const record: GmailConnectionRecord = {
    connectionVersion: "gmail-oauth-v1", connectedAt: now, updatedAt: now, authorizedBy: state.adminEmail,
    gmailAccountEmail: identity.gmailAccountEmail, senderEmail: GMAIL_SENDER_ADDRESS, senderIdentity: identity.senderIdentity,
    grantedScopes: string(token.scope).split(/\s+/).filter(Boolean), refreshTokenCiphertext: encrypted.ciphertext, refreshTokenIv: encrypted.iv, refreshTokenTag: encrypted.tag, lastValidatedAt: now
  };
  await saveGmailConnection(record);
  return publicGmailConnectionStatus(record, configuration);
}

export async function gmailConnectionStatus(env: NodeJS.ProcessEnv = process.env): Promise<GmailConnectionStatus> {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) return { configured: false, outboundEnabled: false, state: "OAUTH_CLIENT_NOT_CONFIGURED", senderEmail: GMAIL_SENDER_ADDRESS, senderIdentity: null, gmailAccountEmail: null, lastValidatedAt: null };
  const connection = await readGmailConnection();
  return connection ? publicGmailConnectionStatus(connection, configuration) : { configured: true, outboundEnabled: configuration.outboundEnabled, state: "NOT_CONNECTED", senderEmail: GMAIL_SENDER_ADDRESS, senderIdentity: null, gmailAccountEmail: null, lastValidatedAt: null };
}

export async function verifyGmailConnection(env: NodeJS.ProcessEnv = process.env) {
  const connection = await requireGmailConnection(env);
  const accessToken = await gmailAccessToken(connection, env);
  const identity = await validateGmailSenderIdentity(accessToken);
  const updated = { ...connection, gmailAccountEmail: identity.gmailAccountEmail, senderIdentity: identity.senderIdentity, lastValidatedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
  await saveGmailConnection(updated);
  return publicGmailConnectionStatus(updated, gmailOAuthConfiguration(env));
}

/** This low-level sender is deliberately not exposed as a public API. A
 * scheduler/controller must supply the canonical record and idempotency key.
 * It rechecks suppression immediately before Gmail accepts a message. */
export async function sendGmailFirstTouch(input: GmailSendInput, env: NodeJS.ProcessEnv = process.env) {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.outboundEnabled) throw new HttpError(409, "Gmail outbound sending is disabled by production configuration.");
  const suppression = await readGtmContactSuppression(input.recipientEmail, input.organizationDomain);
  if (suppression.status !== "CLEAR") throw new HttpError(409, suppression.status === "BLOCKED" ? "Recipient is suppressed." : "Recipient suppression status cannot be read safely.");
  const reservation = await reserveGmailOutboundMessage({ idempotencyKey: input.idempotencyKey, canonicalRecordId: input.canonicalRecordId, email: input.recipientEmail, organizationDomain: input.organizationDomain });
  if (!reservation.created) throw new HttpError(409, "A Gmail send reservation already exists for this recipient; reconcile it before any retry.");
  // A reply, one-click opt-out, or manual suppression can arrive after queue
  // selection. Check again at the irreversible send boundary and leave a
  // durable cancelled reservation rather than risking delivery.
  const finalSuppression = await readGtmContactSuppression(input.recipientEmail, input.organizationDomain);
  if (finalSuppression.status !== "CLEAR") {
    await cancelGmailOutboundMessage(input.idempotencyKey);
    throw new HttpError(409, finalSuppression.status === "BLOCKED" ? "Recipient became suppressed before Gmail submission." : "Recipient suppression status cannot be read safely before Gmail submission.");
  }
  const connection = await requireGmailConnection(env);
  const unsubscribeUrl = await createGmailUnsubscribeUrl(input.recipientEmail, input.organizationDomain, input.publicOrigin, env);
  const raw = buildGmailRfc822({ ...input, unsubscribeUrl });
  try {
    const response = await gmailFetch("/messages/send", await gmailAccessToken(connection, env), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw: Buffer.from(raw).toString("base64url") }) });
    if (!response.ok) throw new Error(`Gmail send failed (${response.status}).`);
    const result = await response.json() as { id?: unknown; threadId?: unknown };
    const providerMessageId = string(result.id);
    const providerThreadId = string(result.threadId);
    if (!providerMessageId || !providerThreadId) throw new Error("Gmail accepted a send without a message and thread identifier.");
    await completeGmailOutboundMessage(input.idempotencyKey, providerMessageId, providerThreadId);
    return { providerMessageId, providerThreadId, acceptedAt: new Date().toISOString() };
  } catch (error) {
    await markGmailOutboundAmbiguous(input.idempotencyKey);
    throw error;
  }
}

export async function reconcileGmailReplies(env: NodeJS.ProcessEnv = process.env): Promise<GmailReplyReconciliation> {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) return { state: "NOT_CONFIGURED", checked: 0, processed: 0, optedOut: 0, organizationOptedOut: 0, autoReplies: 0, error: null };
  try {
    const connection = await requireGmailConnection(env);
    const accessToken = await gmailAccessToken(connection, env);
    const list = await gmailFetch(`/messages?maxResults=100&q=${encodeURIComponent(`label:inbox newer_than:30d -from:${GMAIL_SENDER_ADDRESS}`)}`, accessToken);
    if (!list.ok) throw new Error(`Gmail inbox listing failed (${list.status}).`);
    const messages = (await list.json() as { messages?: Array<{ id?: unknown; threadId?: unknown }> }).messages || [];
    const acceptedByThread = new Map((await listGmailOutboundReservations()).filter((reservation) => reservation.status === "ACCEPTED" && reservation.providerThreadId).map((reservation) => [reservation.providerThreadId, reservation] as const));
    const canonicalById = new Map((await readCanonicalGtmModel()).records.map((record) => [record.id, record] as const));
    const result: GmailReplyReconciliation = { state: "RECONCILED", checked: messages.length, processed: 0, optedOut: 0, organizationOptedOut: 0, autoReplies: 0, error: null };
    for (const message of messages) {
      const messageId = string(message.id);
      const threadId = string(message.threadId);
      // Inbox mail unrelated to a GrantDeskHQ first touch must never alter a
      // prospect's lifecycle or suppression state.
      if (!messageId || !threadId || !acceptedByThread.has(threadId)) continue;
      const existing = await readGmailInboundReply(messageId);
      if (existing?.status === "PROCESSED") continue;
      const response = await gmailFetch(`/messages/${encodeURIComponent(messageId)}?format=full`, accessToken);
      if (!response.ok) throw new Error(`Gmail message read failed (${response.status}).`);
      const parsed = parseGmailInboundMessage(await response.json() as GmailMessage, connection.senderEmail);
      if (!parsed) continue;
      const now = new Date().toISOString();
      const classification = parsed.hardBounce ? "HARD_BOUNCE" : parsed.autoReply ? "AUTO_REPLY" : explicitOrganizationOptOut(parsed.body) ? "ORGANIZATION_OPT_OUT" : explicitOptOut(parsed.body) ? "OPT_OUT" : parsed.body ? "REPLY" : "UNCLASSIFIED";
      try {
        if (classification === "ORGANIZATION_OPT_OUT") {
          const domain = organizationDomainFromEmail(parsed.fromEmail);
          if (domain) await recordGtmOrganizationSuppression(domain, ["opt_out"], "gmail_inbound_reply");
          else await recordGtmContactSuppression(parsed.fromEmail, ["opt_out"], "gmail_inbound_reply_unscoped");
          result.organizationOptedOut += 1;
        } else if (classification === "OPT_OUT") {
          await recordGtmContactSuppression(parsed.fromEmail, ["unsubscribe"], "gmail_inbound_reply");
          result.optedOut += 1;
        } else if (classification === "HARD_BOUNCE") {
          // Bounce mail is sent by a provider mailbox, not the recipient. Use
          // the accepted outbound thread to mark the opaque recipient fence.
          const reservation = acceptedByThread.get(threadId);
          if (reservation) {
            await markGmailOutboundMessageBounced(reservation.idempotencyKey);
            const recipient = canonicalById.get(reservation.canonicalRecordId);
            if (recipient?.email) await recordGtmContactSuppression(recipient.email, ["hard_bounce"], "gmail_inbound_hard_bounce");
          }
        } else if (classification === "REPLY") {
          // A human reply ends automated outreach even when it is not an opt-out.
          await recordGtmContactSuppression(parsed.fromEmail, ["do_not_contact"], "gmail_human_reply_stop");
        } else if (classification === "AUTO_REPLY") result.autoReplies += 1;
        await saveGmailInboundReply({ messageId, threadId: string(message.threadId), fromEmail: parsed.fromEmail, receivedAt: parsed.receivedAt || now, classification, status: "PROCESSED", source: "gmail", processedAt: now });
        result.processed += 1;
      } catch {
        await saveGmailInboundReply({ messageId, threadId: string(message.threadId), fromEmail: parsed.fromEmail, receivedAt: parsed.receivedAt || now, classification, status: "RETRYABLE", source: "gmail", processedAt: now });
      }
    }
    return result;
  } catch (error) {
    return { state: "FAILED", checked: 0, processed: 0, optedOut: 0, organizationOptedOut: 0, autoReplies: 0, error: safeError(error) };
  }
}

export async function createGmailUnsubscribeUrl(email: string, organizationDomain: string, publicOrigin: string, env: NodeJS.ProcessEnv = process.env) {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) throw new HttpError(503, "Gmail OAuth is not configured.");
  const tokenId = `unsub_${randomUUID().replaceAll("-", "")}`;
  const encrypted = encryptSecret(email.trim().toLowerCase(), configuration.tokenEncryptionKey);
  await saveGmailUnsubscribeToken({ tokenId, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + unsubscribeLifetimeMs).toISOString(), emailCiphertext: encrypted.ciphertext, emailIv: encrypted.iv, emailTag: encrypted.tag, organizationDomain: normalizeOrganizationDomain(organizationDomain) });
  return `${safePublicOrigin(publicOrigin)}/unsubscribe?token=${encodeURIComponent(tokenId)}`;
}

export async function processGmailUnsubscribe(tokenId: string, env: NodeJS.ProcessEnv = process.env) {
  if (!/^unsub_[a-f0-9]{32}$/i.test(tokenId)) throw new HttpError(400, "Invalid unsubscribe request.");
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) throw new HttpError(503, "Unsubscribe processing is temporarily unavailable.");
  const token = await readGmailUnsubscribeToken(tokenId);
  if (!token) throw new HttpError(410, "This unsubscribe link is invalid or expired.");
  const email = decryptSecret({ ciphertext: token.emailCiphertext, iv: token.emailIv, tag: token.emailTag }, configuration.tokenEncryptionKey);
  await recordGtmContactSuppression(email, ["unsubscribe"], "gmail_one_click_unsubscribe");
  return { unsubscribed: true };
}

export async function applyManualGmailSuppression(input: { email: string; organizationDomain?: string; organizationWide?: boolean; reason: "unsubscribe" | "opt_out" | "do_not_contact" | "complaint" | "hard_bounce" }) {
  if (input.organizationWide) {
    const domain = normalizeOrganizationDomain(input.organizationDomain || "");
    if (!domain) throw new HttpError(400, "A valid organization domain is required for an organization-wide suppression.");
    await recordGtmOrganizationSuppression(domain, [input.reason], "gmail_manual_admin");
    return { scope: "ORGANIZATION", domain };
  }
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "A valid recipient email is required for contact suppression.");
  await recordGtmContactSuppression(email, [input.reason], "gmail_manual_admin");
  return { scope: "CONTACT", emailHash: hash(email).slice(0, 16) };
}

export function explicitOptOut(value: string) {
  return /\b(?:unsubscribe|remove me|do not contact me(?: again)?|don.t contact me(?: again)?|stop emailing me|opt[ -]?out)\b/i.test(value);
}

export function explicitOrganizationOptOut(value: string) {
  return /\b(?:do not contact (?:us|anyone (?:at|from) (?:our )?(?:organization|org|company))|remove (?:us|our (?:organization|org|company))|unsubscribe (?:our (?:organization|org|company)|everyone (?:at|from) (?:our )?(?:organization|org|company))|stop emailing (?:us|our (?:organization|org|company)))\b/i.test(value);
}

export function extractFreshReplyText(value: string) {
  const lines = value.replace(/\r\n?/g, "\n").split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line) || /^\s*On .+wrote:\s*$/i.test(line) || /^\s*From:\s.+$/i.test(line) || /^\s*--\s*$/.test(line)) break;
    kept.push(line);
  }
  return kept.join("\n").trim().slice(0, 10_000);
}

export function senderIdentityFromGmail(profileEmail: string, sendAs: GmailSendAs[]) {
  const matching = sendAs.find((entry) => string(entry.sendAsEmail).toLowerCase() === GMAIL_SENDER_ADDRESS);
  if (!matching) throw new HttpError(409, `Gmail has not configured ${GMAIL_SENDER_ADDRESS} as a primary or verified alias.`);
  if (matching.isPrimary === true && profileEmail.trim().toLowerCase() === GMAIL_SENDER_ADDRESS) return "PRIMARY" as const;
  if (String(matching.verificationStatus || "").toLowerCase() === "accepted") return "VERIFIED_ALIAS" as const;
  throw new HttpError(409, `Gmail has not verified ${GMAIL_SENDER_ADDRESS} as a send-as alias.`);
}

async function requireGmailConnection(env: NodeJS.ProcessEnv) {
  const configuration = gmailOAuthConfiguration(env);
  if (!configuration.configured) throw new HttpError(503, "Gmail OAuth is not configured.");
  const connection = await readGmailConnection();
  if (!connection) throw new HttpError(409, "Gmail is not connected. Complete the owner OAuth flow before processing mail.");
  return connection;
}

async function gmailAccessToken(connection: GmailConnectionRecord, env: NodeJS.ProcessEnv) {
  const configuration = gmailOAuthConfiguration(env);
  const refreshToken = decryptSecret({ ciphertext: connection.refreshTokenCiphertext, iv: connection.refreshTokenIv, tag: connection.refreshTokenTag }, configuration.tokenEncryptionKey);
  const response = await fetch(googleTokenEndpoint, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: configuration.clientId, client_secret: configuration.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }), signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new HttpError(502, `Gmail OAuth refresh failed (${response.status}). Reconnect the mailbox.`);
  const payload = await response.json() as { access_token?: unknown };
  const accessToken = string(payload.access_token);
  if (!accessToken) throw new HttpError(502, "Gmail OAuth refresh returned no access token.");
  return accessToken;
}

async function validateGmailSenderIdentity(accessToken: string) {
  const [profileResponse, sendAsResponse] = await Promise.all([gmailFetch("/profile", accessToken), gmailFetch("/settings/sendAs", accessToken)]);
  if (!profileResponse.ok || !sendAsResponse.ok) throw new HttpError(502, `Gmail sender identity check failed (${profileResponse.status}/${sendAsResponse.status}).`);
  const profile = await profileResponse.json() as { emailAddress?: unknown };
  const sendAs = (await sendAsResponse.json() as { sendAs?: GmailSendAs[] }).sendAs || [];
  const gmailAccountEmail = string(profile.emailAddress).toLowerCase();
  if (!gmailAccountEmail) throw new HttpError(502, "Gmail profile did not identify the authorized account.");
  return { gmailAccountEmail, senderIdentity: senderIdentityFromGmail(gmailAccountEmail, sendAs) };
}

async function gmailFetch(path: string, accessToken: string, init: RequestInit = {}) {
  return fetch(`${googleGmailEndpoint}${path}`, { ...init, headers: { Authorization: `Bearer ${accessToken}`, ...init.headers }, signal: AbortSignal.timeout(20_000) });
}

function publicGmailConnectionStatus(record: GmailConnectionRecord, configuration: GmailOAuthConfiguration): GmailConnectionStatus {
  return { configured: configuration.configured, outboundEnabled: configuration.outboundEnabled, state: "CONNECTED", senderEmail: record.senderEmail, senderIdentity: record.senderIdentity, gmailAccountEmail: record.gmailAccountEmail, lastValidatedAt: record.lastValidatedAt };
}

function encryptSecret(value: string, tokenEncryptionKey: string) {
  const key = createHash("sha256").update(`grantdeskhq:gmail-token-storage:v1:${tokenEncryptionKey}`).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64url"), iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
}

function decryptSecret(input: { ciphertext: string; iv: string; tag: string }, tokenEncryptionKey: string) {
  try {
    const key = createHash("sha256").update(`grantdeskhq:gmail-token-storage:v1:${tokenEncryptionKey}`).digest();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(input.iv, "base64url"));
    decipher.setAuthTag(Buffer.from(input.tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(input.ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch { throw new HttpError(503, "The stored Gmail credential cannot be decrypted. Reconnect the mailbox."); }
}

function buildGmailRfc822(input: GmailSendInput & { unsubscribeUrl: string }) {
  const boundary = `gdhq_${randomUUID().replaceAll("-", "")}`;
  const text = `${input.text.trim()}\n\nReply to stop future outreach.\nUnsubscribe: ${input.unsubscribeUrl}`;
  const html = `${input.html.trim()}<p><a href="${escapeHtml(input.unsubscribeUrl)}">Unsubscribe</a> or reply to stop future outreach.</p><p>${escapeHtml(input.postalAddress)}</p>`;
  return [
    `From: GrantDeskHQ <${GMAIL_SENDER_ADDRESS}>`, `Reply-To: ${GMAIL_SENDER_ADDRESS}`, `To: ${input.recipientEmail.trim().toLowerCase()}`, `Subject: ${encodeHeader(input.subject)}`,
    "MIME-Version: 1.0", `List-Unsubscribe: <${input.unsubscribeUrl}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click", `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", text,
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", html,
    `--${boundary}--`, ""
  ].join("\r\n");
}

type GmailSendAs = { sendAsEmail?: unknown; isPrimary?: unknown; verificationStatus?: unknown };
type GmailMessage = { internalDate?: unknown; payload?: { headers?: Array<{ name?: unknown; value?: unknown }>; mimeType?: unknown; body?: { data?: unknown }; parts?: GmailMessage["payload"][] } };

function parseGmailInboundMessage(message: GmailMessage, senderEmail: string) {
  const headers = new Map((message.payload?.headers || []).map((header) => [string(header.name).toLowerCase(), string(header.value)]));
  const fromEmail = emailFromHeader(headers.get("from") || "");
  if (!fromEmail || fromEmail === senderEmail.toLowerCase()) return null;
  const autoReply = /auto-(replied|submitted)|bulk|junk/i.test(headers.get("auto-submitted") || "") || /out of office|automatic reply/i.test(headers.get("subject") || "");
  const hardBounce = isGmailHardBounce(fromEmail, headers.get("subject") || "");
  return { fromEmail, autoReply, hardBounce, body: extractFreshReplyText(decodeGmailBody(message.payload)), receivedAt: numericDate(message.internalDate) };
}

export function isGmailHardBounce(fromEmail: string, subject: string) { return /(?:mailer-daemon|postmaster)@/i.test(fromEmail) || /(?:delivery status notification|undeliverable|delivery failed)/i.test(subject); }

function decodeGmailBody(payload: GmailMessage["payload"]): string {
  if (!payload) return "";
  if (String(payload.mimeType || "").toLowerCase() === "text/plain" && payload.body?.data) return Buffer.from(string(payload.body.data), "base64url").toString("utf8");
  for (const part of payload.parts || []) { const decoded = decodeGmailBody(part); if (decoded) return decoded; }
  return payload.body?.data ? Buffer.from(string(payload.body.data), "base64url").toString("utf8") : "";
}

function emailFromHeader(value: string) { const candidate = (value.match(/<([^>]+)>/)?.[1] || value).trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(candidate) ? candidate : ""; }
function numericDate(value: unknown) { const numeric = Number(value); return Number.isFinite(numeric) && numeric > 0 ? new Date(numeric).toISOString() : ""; }
function organizationDomainFromEmail(email: string) { return normalizeOrganizationDomain(email.split("@").at(-1) || ""); }
function normalizeOrganizationDomain(value: string) { const domain = value.trim().toLowerCase().replace(/^www\./, ""); return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain) && !/(?:^|\.)(gmail|yahoo|hotmail|outlook)\.com$/.test(domain) ? domain : ""; }
function safePublicOrigin(value: string) { try { const origin = new URL(value).origin; return origin === "https://grantdeskhq.com" || origin === "https://www.grantdeskhq.com" ? origin : "https://grantdeskhq.com"; } catch { return "https://grantdeskhq.com"; } }
function hash(value: string) { return createHash("sha256").update(value).digest("hex"); }
function string(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
function safeError(value: unknown) { return value instanceof HttpError ? value.message : value instanceof Error ? value.message.replace(/https?:\/\/\S+/g, "[url]").slice(0, 180) : "Gmail reconciliation failed."; }
function encodeHeader(value: string) { return value.replace(/[\r\n]+/g, " ").trim().slice(0, 180); }
function escapeHtml(value: string) { return value.replace(/[&<>"\x27]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "\x27": "&#39;" })[char] || char); }
