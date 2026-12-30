// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { clearMicrosoftClient, setMicrosoftClient } from "../lib/ipc";
import { AZURE_FREE_URL, MICROSOFT_REGISTER_URL } from "../lib/providerPages";
import { useBusyRun } from "../lib/useBusyRun";
import { Button, Callout, ConfirmDialog, Explain, Input } from "./ui";

/**
 * The shared **BYO Microsoft OAuth client** credential block — one Microsoft Entra "Mobile & desktop"
 * app registration the user pastes once and that OneDrive, Outlook Calendar, Outlook Contacts and
 * Outlook Mail reuse.
 * Unlike Google's block this is a **public client**: there is no secret to copy — just the
 * Application (client) ID. It is **provider-level**: `microsoft::has_client()` is a single global
 * flag, so clearing it signs every Microsoft service out.
 *
 * Rendered inside the OneDrive block when it isn't yet usable: `configured=false` shows the setup
 * wizard + paste form; `configured=true` shows a one-line confirmed state with a Clear action.
 * `onChange` refreshes the host after a save/clear. PM ships no Microsoft secret — there isn't one;
 * the client id lives only in the keychain.
 */
export function MicrosoftCredentialBlock({
  configured,
  onChange,
}: {
  configured: boolean;
  onChange: () => void | Promise<void>;
}) {
  const [clientId, setClientId] = useState("");
  const [showSetup, setShowSetup] = useState(false);
  const { busy, error, run } = useBusyRun();
  const [confirmClear, setConfirmClear] = useState(false);

  // The host refresh rides inside the mutation so its failure surfaces on the same error line.
  const saveCreds = () =>
    run("save", async () => {
      await setMicrosoftClient(clientId.trim());
      setClientId("");
      await onChange();
    });

  // Refresh the host even when the clear fails part-way (a locked keychain stops it after some
  // accounts are gone), so both Microsoft sections show what is actually left.
  const clearCreds = () =>
    run("clear", async () => {
      try {
        await clearMicrosoftClient();
      } finally {
        await onChange();
      }
    });

  return (
    <div data-help="connectors-microsoft-client">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h4 className="text-sm font-semibold text-ink">Microsoft sign-in (one-time setup)</h4>
          <Explain title="What is the Microsoft sign-in?">
            <p>
              An app registration that you make in your own Microsoft Entra account. You paste it
              once and OneDrive, Outlook Calendar, Outlook Contacts and Outlook Mail all use it.
            </p>
            <p>
              It is a desktop app, so there is no secret, only the client ID, which stays in your
              keychain. Setting it up connects nothing on its own.
            </p>
          </Explain>
        </div>
        {configured && (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-st-quick">
            <span aria-hidden>✓</span> Configured
          </span>
        )}
      </div>

      {!configured ? (
        <>
          <p className="mt-1 text-xs text-ink3">
            You’ll register your own app with Microsoft: a few steps, some of them technical.
          </p>
          <button
            aria-expanded={showSetup}
            onClick={() => setShowSetup((s) => !s)}
            className="mt-1 text-xs text-accent-text hover:brightness-110"
          >
            {showSetup ? "Hide setup steps" : "How do I create this? →"}
          </button>
          {showSetup && <ClientSetupGuide />}
          <div className="mt-2 space-y-2">
            <Input
              data-dictation="off"
              type="text"
              autoComplete="off"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Application (client) ID"
            />
            <Button onClick={saveCreds} disabled={busy != null || !clientId.trim()}>
              {busy === "save" ? "Saving…" : "Save client ID"}
            </Button>
          </div>
        </>
      ) : (
        <div className="mt-2">
          <Button
            variant="tertiary"
            size="sm"
            onClick={() => setConfirmClear(true)}
            disabled={busy != null}
          >
            Clear client ID
          </Button>
        </div>
      )}

      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}

      <ConfirmDialog
        open={confirmClear}
        title="Clear Microsoft client ID?"
        danger
        confirmLabel="Clear"
        onConfirm={() => {
          setConfirmClear(false);
          void clearCreds();
        }}
        onClose={() => setConfirmClear(false)}
      >
        This forgets your Microsoft client ID and signs out every connected OneDrive, Outlook
        Calendar, Outlook Contacts and Outlook Mail account, because they all sign in through it.
        OneDrive&rsquo;s indexed items stay findable, and people from Outlook stay in PM. PM&rsquo;s
        copies of your Outlook events and mail are deleted; your calendar and mailbox stay as they
        are. You can enter the client ID again anytime and reconnect.
      </ConfirmDialog>
    </div>
  );
}

/** Step-by-step for creating a BYO Microsoft Entra "Mobile & desktop" public OAuth client. */
function ClientSetupGuide() {
  const link = "text-accent-text underline hover:brightness-110";
  return (
    <div className="mt-2 space-y-2 rounded-[var(--radius)] bg-surface px-3 py-2 text-xs text-ink3">
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>
          With a personal Microsoft account, make a{" "}
          <a href={AZURE_FREE_URL} target="_blank" rel="noreferrer" className={link}>
            free Azure account
          </a>{" "}
          first: Microsoft no longer lets you register an app without one. Azure asks for a phone
          number and a bank card to check who you are. A work or school account doesn’t need this,
          but its admin may have to let you register apps.
        </li>
        <li>
          Open{" "}
          <a href={MICROSOFT_REGISTER_URL} target="_blank" rel="noreferrer" className={link}>
            Entra ID → App registrations
          </a>{" "}
          and choose <span className="text-ink2">New registration</span>.
        </li>
        <li>
          Name it anything (e.g. “PM”). Under{" "}
          <span className="text-ink2">Supported account types</span> choose{" "}
          <span className="text-ink2">
            Accounts in any organizational directory and personal Microsoft accounts
          </span>
          . That is what lets both work/school and personal Microsoft accounts sign in to OneDrive,
          Outlook Calendar and Outlook Mail.
        </li>
        <li>
          Under <span className="text-ink2">Redirect URI</span>, pick platform{" "}
          <span className="text-ink2">Public client/native (mobile &amp; desktop)</span> and enter{" "}
          <span className="font-mono text-[0.6875rem] text-ink2">http://127.0.0.1</span>. (You can
          also do this later under{" "}
          <span className="text-ink2">
            Authentication → Add a platform → Mobile and desktop applications
          </span>
          .) Register.
        </li>
        <li>
          On the app’s <span className="text-ink2">Overview</span>, copy the{" "}
          <span className="text-ink2">Application (client) ID</span> and paste it below. There is no
          secret to create: leave it as a public client.
        </li>
      </ol>
      <p>
        Rather not make an Azure account? Add your Outlook calendar by its published link, under{" "}
        <span className="text-ink2">Calendar subscriptions</span>, or let the OneDrive app keep your
        files on this computer and add that folder under{" "}
        <span className="text-ink2">Folders on this computer</span>.
      </p>
      <p>
        If a sign-in fails: <span className="text-ink2">“need admin approval / AADSTS65001”</span>{" "}
        means a work/school tenant requires an admin to approve the permission:{" "}
        <span className="text-ink2">Files.Read</span> for OneDrive,{" "}
        <span className="text-ink2">Calendars.Read</span> for Outlook Calendar,{" "}
        <span className="text-ink2">Contacts.Read</span> for Outlook Contacts,{" "}
        <span className="text-ink2">Mail.Read</span> for Outlook Mail. Ask your admin, or use a
        personal Microsoft account instead. The “unverified app” notice is expected: continue past
        it. If the browser can’t reach the sign-in page, double-check the redirect URI is exactly{" "}
        <span className="font-mono text-[0.6875rem] text-ink2">http://127.0.0.1</span> under Mobile
        &amp; desktop.
      </p>
    </div>
  );
}
