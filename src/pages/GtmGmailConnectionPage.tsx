import { FormEvent, useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { apiRequest } from "../lib/api";

type Connection = {
  configured: boolean;
  outboundEnabled: boolean;
  state: "OAUTH_CLIENT_NOT_CONFIGURED" | "NOT_CONNECTED" | "CONNECTED" | "CONNECTION_INVALID";
  senderEmail: string;
  senderIdentity: "PRIMARY" | "VERIFIED_ALIAS" | null;
  gmailAccountEmail: string | null;
  lastValidatedAt: string | null;
};

export function GtmGmailConnectionPage() {
  const { user, loading, token } = useAuth();
  const [search] = useSearchParams();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [message, setMessage] = useState(search.get("message") || "");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [organizationDomain, setOrganizationDomain] = useState("");
  const [organizationWide, setOrganizationWide] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    const body = await apiRequest<{ connection: Connection }>("/api/gtm/gmail/connection", await token());
    setConnection(body.connection);
  }, [token, user]);

  useEffect(() => { void load().catch((error) => setMessage(error instanceof Error ? error.message : "Gmail connection could not be read.")); }, [load]);

  const connect = async () => {
    setBusy(true); setMessage("");
    try {
      const body = await apiRequest<{ authorizationUrl: string }>("/api/gtm/gmail/oauth/start", await token(), { method: "POST" });
      window.location.assign(body.authorizationUrl);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Gmail authorization could not start."); setBusy(false); }
  };

  const verify = async () => {
    setBusy(true); setMessage("");
    try {
      const body = await apiRequest<{ connection: Connection }>("/api/gtm/gmail/verify", await token(), { method: "POST" });
      setConnection(body.connection); setMessage("Gmail sender identity was revalidated.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Gmail sender identity could not be verified."); }
    finally { setBusy(false); }
  };

  const suppress = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      await apiRequest("/api/gtm/gmail/suppression", await token(), { method: "POST", body: JSON.stringify({ email, organizationDomain, organizationWide, reason: "do_not_contact" }) });
      setEmail(""); setOrganizationDomain(""); setMessage(organizationWide ? "Organization-wide suppression saved." : "Recipient suppression saved.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Suppression could not be saved."); }
    finally { setBusy(false); }
  };

  if (loading) return <main className="site-shell py-16"><p>Loading account access…</p></main>;
  if (!user) return <main className="site-shell py-16"><h1>Connect GrantDeskHQ email</h1><p>Sign in as the private GrantDeskHQ administrator to connect the designated business mailbox.</p><Link className="button button-primary" to="/login">Sign in</Link></main>;

  const callbackStatus = search.get("status");
  return <main className="site-shell py-12 max-w-3xl">
    <p className="eyebrow">Private founder controls</p>
    <h1>GrantDeskHQ Gmail connection</h1>
    <p>Connect only <strong>eli.katz@grantdeskhq.com</strong>. The authorization checks whether it is the primary Gmail account or an accepted send-as alias before a credential is stored.</p>
    {callbackStatus === "connected" && <p className="status-badge status-success">Gmail authorization completed. Verify the stored sender identity below.</p>}
    {message && <p className="status-badge status-review">{message}</p>}
    <section className="gtm-opportunity mt-6">
      <h2>Connection state</h2>
      {connection ? <dl className="gtm-facts"><div><dt>Status</dt><dd>{connection.state.replaceAll("_", " ")}</dd></div><div><dt>Designated sender</dt><dd>{connection.senderEmail}</dd></div><div><dt>Identity</dt><dd>{connection.senderIdentity || "Not verified"}</dd></div><div><dt>Mailbox account</dt><dd>{connection.gmailAccountEmail || "Not connected"}</dd></div><div><dt>Outbound</dt><dd>{connection.outboundEnabled ? "Configured" : "Disabled until separately approved"}</dd></div></dl> : <p>Loading connection status…</p>}
      <div className="gtm-actions mt-4">
        <button className="button button-primary" type="button" disabled={busy || connection?.state === "CONNECTED"} onClick={() => void connect()}>Connect Gmail</button>
        <button className="button button-secondary" type="button" disabled={busy || connection?.state !== "CONNECTED"} onClick={() => void verify()}>Verify sender identity</button>
      </div>
    </section>
    <section className="gtm-opportunity mt-6">
      <h2>Manual permanent suppression</h2>
      <p>This action applies before any future Direct or Partner handoff. Organization-wide suppression requires its confirmed work domain.</p>
      <form onSubmit={(event) => void suppress(event)} className="grid gap-3 max-w-xl">
        <label>Recipient work email<input required={!organizationWide} value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="off" /></label>
        <label>Organization domain<input required={organizationWide} value={organizationDomain} onChange={(event) => setOrganizationDomain(event.target.value)} placeholder="example.org" autoComplete="off" /></label>
        <label><input type="checkbox" checked={organizationWide} onChange={(event) => setOrganizationWide(event.target.checked)} /> Suppress the entire confirmed organization domain</label>
        <button className="button button-secondary" disabled={busy} type="submit">Save do-not-contact suppression</button>
      </form>
    </section>
  </main>;
}
