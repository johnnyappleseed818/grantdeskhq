import { createHash } from "node:crypto";
import { gmailConnectionStatus, reconcileGmailReplies, sendGmailFirstTouch } from "./gmailOAuth.ts";
import { gmailOutboundEmailHash, listGmailOutboundReservations, readGtmContactSuppression } from "./persistence.ts";
import { readCanonicalGtmModel } from "./gtmCanonical.ts";
import type { CanonicalGtmModel, CanonicalGtmRecord, CanonicalSegment } from "../src/lib/gtmCanonical.ts";

export type GmailDispatchSegment = Extract<CanonicalSegment, "DIRECT" | "PARTNER">;
export type GmailDispatchBlocker =
  | "GMAIL_OAUTH_CLIENT_NOT_CONFIGURED"
  | "GMAIL_NOT_CONNECTED"
  | "GMAIL_OUTBOUND_DISABLED"
  | "GMAIL_BUSINESS_POSTAL_ADDRESS_NOT_CONFIGURED"
  | "GMAIL_DAILY_FIRST_TOUCH_LIMIT_NOT_CONFIGURED"
  | "OUTSIDE_APPROVED_SENDING_WINDOW"
  | "GMAIL_REPLY_RECONCILIATION_FAILED"
  | "NO_ELIGIBLE_RECIPIENT"
  | null;

export interface GmailDispatchResult {
  segment: GmailDispatchSegment;
  selected: number;
  accepted: number;
  skippedExistingReservation: number;
  skippedSuppressed: number;
  skippedPriorContact: number;
  failed: number;
  blocker: GmailDispatchBlocker;
  acceptedCanonicalRecordIds: string[];
  failedCanonicalRecordIds: string[];
  replyReconciliation: "NOT_RUN" | "RECONCILED" | "FAILED";
  observedAt: string;
}

export interface GmailDispatchDependencies {
  readModel?: () => Promise<CanonicalGtmModel>;
  listReservations?: () => ReturnType<typeof listGmailOutboundReservations>;
  readSuppression?: typeof readGtmContactSuppression;
  send?: typeof sendGmailFirstTouch;
  connection?: typeof gmailConnectionStatus;
  reconcileReplies?: typeof reconcileGmailReplies;
  now?: () => Date;
}

type GmailDispatchConfiguration = { dailyLimit: number; postalAddress: string; publicOrigin: string };

/** Gmail is the only active outbound transport. This controller intentionally
 * knows nothing about legacy paid enrichment providers or campaign APIs. */
export async function dispatchGmailFirstTouches(
  segment: GmailDispatchSegment,
  env: NodeJS.ProcessEnv = process.env,
  dependencies: GmailDispatchDependencies = {}
): Promise<GmailDispatchResult> {
  const now = dependencies.now?.() || new Date();
  const observedAt = now.toISOString();
  const initial = (): GmailDispatchResult => ({
    segment, selected: 0, accepted: 0, skippedExistingReservation: 0,
    skippedSuppressed: 0, skippedPriorContact: 0, failed: 0, blocker: null,
    acceptedCanonicalRecordIds: [], failedCanonicalRecordIds: [],
    replyReconciliation: "NOT_RUN", observedAt
  });
  const result = initial();
  const configuration = gmailDispatchConfiguration(env);
  if (!configuration.postalAddress) return { ...result, blocker: "GMAIL_BUSINESS_POSTAL_ADDRESS_NOT_CONFIGURED" };
  if (!configuration.dailyLimit) return { ...result, blocker: "GMAIL_DAILY_FIRST_TOUCH_LIMIT_NOT_CONFIGURED" };

  const connection = await (dependencies.connection || gmailConnectionStatus)(env);
  if (!connection.configured) return { ...result, blocker: "GMAIL_OAUTH_CLIENT_NOT_CONFIGURED" };
  if (connection.state !== "CONNECTED") return { ...result, blocker: "GMAIL_NOT_CONNECTED" };
  if (!connection.outboundEnabled) return { ...result, blocker: "GMAIL_OUTBOUND_DISABLED" };
  if (!withinApprovedGmailWindow(now)) return { ...result, blocker: "OUTSIDE_APPROVED_SENDING_WINDOW" };

  const reconciled = await (dependencies.reconcileReplies || reconcileGmailReplies)(env);
  result.replyReconciliation = reconciled.state === "RECONCILED" ? "RECONCILED" : "FAILED";
  if (reconciled.state !== "RECONCILED") return { ...result, blocker: "GMAIL_REPLY_RECONCILIATION_FAILED" };

  const [model, reservations] = await Promise.all([
    (dependencies.readModel || readCanonicalGtmModel)(),
    (dependencies.listReservations || listGmailOutboundReservations)()
  ]);
  const today = dateInDetroit(now);
  const acceptedToday = reservations.filter((reservation) => reservation.status === "ACCEPTED" && dateInDetroit(new Date(reservation.updatedAt || reservation.createdAt)) === today).length;
  const remaining = Math.max(0, configuration.dailyLimit - acceptedToday);
  const reservedEmails = new Set(reservations.filter((reservation) => reservation.status !== "CANCELLED").map((reservation) => reservation.emailHash));
  const reservedRecords = new Set(reservations.filter((reservation) => reservation.status !== "CANCELLED").map((reservation) => reservation.canonicalRecordId));
  const ready = model.records.filter((record) => record.segment === segment && record.state === "READY_TO_SEND");
  const candidates: CanonicalGtmRecord[] = [];
  for (const record of ready) {
    if (!record.email || !record.contact || !record.organizationDomain || record.priorContact || record.suppressionStatus !== "CLEAR") {
      result.skippedPriorContact++;
      continue;
    }
    if (reservedRecords.has(record.id) || reservedEmails.has(gmailOutboundEmailHash(record.email))) {
      result.skippedExistingReservation++;
      continue;
    }
    const suppression = await (dependencies.readSuppression || readGtmContactSuppression)(record.email, record.organizationDomain);
    if (suppression.status !== "CLEAR") {
      result.skippedSuppressed++;
      continue;
    }
    candidates.push(record);
    if (candidates.length >= remaining) break;
  }
  result.selected = candidates.length;
  if (!candidates.length) return { ...result, blocker: "NO_ELIGIBLE_RECIPIENT" };

  for (const record of candidates) {
    const idempotencyKey = gmailFirstTouchIdempotencyKey(record);
    const copy = gmailFirstTouchCopy(record);
    try {
      await (dependencies.send || sendGmailFirstTouch)({
        canonicalRecordId: record.id,
        idempotencyKey,
        recipientEmail: record.email!,
        organizationDomain: record.organizationDomain,
        subject: copy.subject,
        text: copy.text,
        html: copy.html,
        postalAddress: configuration.postalAddress,
        publicOrigin: configuration.publicOrigin
      }, env);
      result.accepted++;
      result.acceptedCanonicalRecordIds.push(record.id);
    } catch {
      // The low-level sender has already written an ACCEPTED, AMBIGUOUS, or
      // CANCELLED reservation. Never retry from this invocation.
      result.failed++;
      result.failedCanonicalRecordIds.push(record.id);
    }
  }
  return result;
}

export function gmailDispatchConfiguration(env: NodeJS.ProcessEnv = process.env): GmailDispatchConfiguration {
  const dailyLimit = boundedPositiveInteger(env.GMAIL_DAILY_FIRST_TOUCH_LIMIT, 500);
  const postalAddress = String(env.GMAIL_BUSINESS_POSTAL_ADDRESS || "").trim().replace(/\s+/g, " ").slice(0, 240);
  return { dailyLimit, postalAddress, publicOrigin: "https://grantdeskhq.com" };
}

export function withinApprovedGmailWindow(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Detroit", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const weekday = parts.find((part) => part.type === "weekday")?.value || "";
  const hour = Number(parts.find((part) => part.type === "hour")?.value || "99");
  return !["Sat", "Sun"].includes(weekday) && hour >= 9 && hour < 17;
}

export function gmailFirstTouchIdempotencyKey(record: Pick<CanonicalGtmRecord, "id" | "email">) {
  return "gmail-first-touch:v1:" + createHash("sha256").update(record.id + ":" + String(record.email || "").trim().toLowerCase()).digest("hex");
}

export function gmailFirstTouchCopy(record: Pick<CanonicalGtmRecord, "organization" | "segment" | "contact">) {
  const firstName = String(record.contact || "there").trim().split(/\s+/)[0] || "there";
  const direct = record.segment === "DIRECT";
  const subject = direct
    ? "A question about " + record.organization + "'s grant reporting"
    : "A question about " + record.organization + "'s nonprofit reporting work";
  const middle = direct
    ? "Public information indicates " + record.organization + " has grant-related reporting work. GrantDeskHQ helps teams compare an approved budget, actual spending, and supporting records before a funder report."
    : "Public information describes " + record.organization + " as serving nonprofit finance or grant-reporting work. GrantDeskHQ helps teams compare an approved budget, actual spending, and supporting records before a funder report.";
  const question = direct
    ? "Would it be useful to compare a draft for one upcoming report using redacted materials?"
    : "Would it be useful to try that workflow with one client report using redacted materials?";
  const text = ["Hi " + firstName + ",", "", middle, "", question + " The first award is free: https://grantdeskhq.com/assessment", "", "Eli Katz", "GrantDeskHQ"].join("\n");
  const html = "<p>Hi " + escapeHtml(firstName) + ",</p><p>" + escapeHtml(middle) + "</p><p>" + escapeHtml(question) + " <a href=\"https://grantdeskhq.com/assessment\">Try a Free First Award</a>.</p><p>Eli Katz<br>GrantDeskHQ</p>";
  return { subject, text, html };
}

function boundedPositiveInteger(value: string | undefined, maximum: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : 0;
}
function dateInDetroit(value: Date) { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Detroit" }).format(value); }
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] || character); }
