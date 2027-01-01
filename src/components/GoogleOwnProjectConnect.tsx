// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";
import {
  connectDrive,
  connectGoogleCalendarAccount,
  googleSavedProjects,
  linkGoogleHealth,
  linkGoogleMail,
} from "../lib/ipc";
import { Button, Callout, Input } from "./ui";
import { say, sayWith } from "../kit/lib/words";

type Service = "drive" | "calendar" | "mail" | "health";
/** With a pasted project, or through the one saved for `projectOf`. */
type Connect = (clientId?: string, clientSecret?: string, projectOf?: string) => Promise<unknown>;

/** Each service's sign-in. */
const CONNECT: Record<Service, Connect> = {
  drive: (...of) => connectDrive(...of),
  calendar: (...of) => connectGoogleCalendarAccount(...of),
  mail: (clientId, clientSecret, projectOf) =>
    linkGoogleMail({ clientId, clientSecret, projectOf }),
  health: (clientId, clientSecret, projectOf) =>
    linkGoogleHealth({ clientId, clientSecret, projectOf }),
};

/**
 * **Connect a Google account with its OWN Cloud project** — the Advanced-Protection path.
 *
 * Most accounts share the one BYO client set up at the group level. But a Google account enrolled in
 * **Advanced Protection** can't authorise a shared third-party project (Google hard-blocks it); it can
 * only sign in with a client from a project the account itself owns. And two such accounts can't share
 * one project, so each needs its own. This disclosure lets the user paste a per-account Client ID +
 * secret for that account's sign-in; the backend remembers it (keyed by the account's email) so every
 * later token refresh reuses it. Sits under the normal "Add another account" button in the Drive,
 * Calendar and Gmail connectors — same Google account identity, so a project entered for one service also
 * covers the others: an account whose project is already saved is offered as a one-click "use its
 * saved project" sign-in, with no pasting.
 *
 * Self-contained: it runs the connect itself (`CONNECT`, with the creds) and calls `onConnected` so the host refreshes its account list (and, for Calendar, syncs).
 */
export function GoogleOwnProjectConnect({
  disabled = false,
  working = [],
  onConnected,
  ...what
}: /** `connect` in place of the service's own, for a host that asks for more. */
(
  | { service: Service; connect?: Connect }
  /** Several services with one sign-in, which the host asks for itself. */
  | { service: "everything"; connect: Connect }
) & {
  disabled?: boolean;
  /** Accounts linked to this service that work: their saved project isn't offered, since signing in to one
   *  again only asks for reading. A pasted project is still taken for them, to change to it. */
  working?: string[];
  onConnected: () => void | Promise<void>;
}) {
  const signIn =
    what.service === "everything" ? what.connect : (what.connect ?? CONNECT[what.service]);
  const [open, setOpen] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  // Which sign-in is waiting on Google: the pasted project, or a saved one (by email). Its own button
  // says "Waiting for Google…"; every button is disabled meanwhile.
  const [busyFor, setBusyFor] = useState<"paste" | string | null>(null);
  const busy = busyFor != null;
  const [error, setError] = useState<string | null>(null);
  // Accounts whose own project PM already holds — offered as one-click sign-ins. Re-read whenever the
  // panel opens and whenever the host card finishes an action (`disabled` falls back to false), so a
  // project forgotten or saved by a connect or disconnect since is reflected. A button that still went
  // stale (the other Google card changed it) is refused by the backend with a clear message rather
  // than signing in some other way.
  const [saved, setSaved] = useState<string[]>([]);

  useEffect(() => {
    if (!open || disabled) return;
    let live = true;
    googleSavedProjects()
      .then((emails) => live && setSaved(emails))
      .catch(() => live && setSaved([]));
    return () => {
      live = false;
    };
  }, [open, disabled]);

  const connectWith = async (which: "paste" | string, connect: () => Promise<unknown>) => {
    setBusyFor(which);
    setError(null);
    try {
      await connect();
      setClientId("");
      setClientSecret("");
      setOpen(false);
      await onConnected();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyFor(null);
    }
  };

  const submit = () => {
    const id = clientId.trim();
    const secret = clientSecret.trim();
    return connectWith("paste", () => signIn(id, secret));
  };

  const connectSaved = (email: string) =>
    connectWith(email, () => signIn(undefined, undefined, email));

  const linked = working.map((email) => email.toLowerCase());
  const offered = saved.filter((email) => !linked.includes(email.toLowerCase()));

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-xs text-accent-text hover:brightness-110"
      >
        {open
          ? say("Hide own-project sign-in")
          : say("Advanced Protection account? Use its own project →")}
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-[var(--radius)] border border-border p-3">
          <p className="text-xs text-ink4">
            {sayWith(
              "An account with <span>Advanced Protection</span> must sign in with a Cloud project it owns, and two such accounts can’t share one. The same goes for a project you made as <span2>Personal</span2>. Paste that project’s <span3>Desktop app</span3> Client ID + secret; PM remembers it for this account only.",
              {
                span: (c) => <span className="text-ink2">{c}</span>,
                span2: (c) => <span className="text-ink2">{c}</span>,
                span3: (c) => <span className="text-ink2">{c}</span>,
              },
            )}
          </p>
          {offered.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-ink3">
                {say("Already saved a project for one of these accounts?")}
              </p>
              <div className="flex flex-wrap gap-2">
                {offered.map((email) => (
                  <Button
                    key={email}
                    variant="secondary"
                    onClick={() => void connectSaved(email)}
                    disabled={disabled || busy}
                  >
                    {busyFor === email ? (
                      say("Waiting for Google…")
                    ) : (
                      <>{say("Use {email}’s project", { email })}</>
                    )}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-ink4">{say("Or paste another account’s project:")}</p>
            </div>
          )}
          <Input
            data-dictation="off"
            type="text"
            autoComplete="off"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder={say("Client ID (…apps.googleusercontent.com)")}
          />
          <Input
            type="password"
            autoComplete="off"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder={say("Client secret")}
          />
          <Button
            onClick={submit}
            disabled={disabled || busy || !clientId.trim() || !clientSecret.trim()}
          >
            {busyFor === "paste" ? say("Waiting for Google…") : say("Connect with this project")}
          </Button>
          {error && <Callout as="p">{error}</Callout>}
        </div>
      )}
    </div>
  );
}
