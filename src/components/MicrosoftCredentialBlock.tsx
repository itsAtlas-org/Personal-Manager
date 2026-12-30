// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { clearMicrosoftClient, setMicrosoftClient } from "../lib/ipc";
import { AZURE_FREE_URL, MICROSOFT_REGISTER_URL } from "../lib/providerPages";
import { useBusyRun } from "../lib/useBusyRun";
import { PageLink, SetupStep, SetupSteps, SignInSetup } from "./connectors/SignInSetup";
import { Button, ConfirmDialog, Input, SectionInfo } from "./ui";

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
      <SignInSetup
        company="Microsoft"
        about={
          <>
            <p>
              An app registration that you make in your own Microsoft Entra account. You paste it
              once and OneDrive, Outlook Calendar, Outlook Contacts and Outlook Mail all use it.
            </p>
            <p>
              It is a desktop app, so there is no secret, only the client ID, which stays in your
              keychain. Setting it up connects nothing on its own.
            </p>
          </>
        }
        effort="You’ll register your own app with Microsoft: a few steps, some of them technical."
        steps={<ClientSetupGuide />}
        configured={configured}
        clearLabel="Clear client ID"
        busy={busy != null}
        error={error}
        onClear={() => setConfirmClear(true)}
      >
        <Input
          data-dictation="off"
          type="text"
          autoComplete="off"
          aria-label="Application (client) ID"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="Application (client) ID"
        />
        <Button variant="primary" onClick={saveCreds} disabled={busy != null || !clientId.trim()}>
          {busy === "save" ? "Saving…" : "Save client ID"}
        </Button>
      </SignInSetup>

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
  const said = "text-ink2";
  const mono = "font-mono text-[0.6875rem] text-ink2";
  return (
    <>
      <SetupSteps>
        <SetupStep name="Get a free Azure account">
          With a personal Microsoft account, make a{" "}
          <PageLink href={AZURE_FREE_URL}>free Azure account</PageLink> first: Microsoft no longer
          lets you register an app without one. Azure asks for a phone number and a bank card to
          check who you are. A work or school account doesn’t need this, but its admin may have to
          let you register apps.
        </SetupStep>
        <SetupStep name="Register an app">
          Open <PageLink href={MICROSOFT_REGISTER_URL}>Entra ID → App registrations</PageLink> and
          choose <span className={said}>New registration</span>. Name it anything, “PM” for example.
        </SetupStep>
        <SetupStep name="Say who may sign in">
          Under <span className={said}>Supported account types</span> choose{" "}
          <span className={said}>
            Accounts in any organizational directory and personal Microsoft accounts
          </span>
          . That lets both work or school and personal accounts sign in.
        </SetupStep>
        <SetupStep name="Tell Microsoft where PM is">
          Under <span className={said}>Redirect URI</span>, pick{" "}
          <span className={said}>Public client/native (mobile &amp; desktop)</span> and enter{" "}
          <span className={mono}>http://127.0.0.1</span>, then register. (You can also do this
          later, under{" "}
          <span className={said}>
            Authentication → Add a platform → Mobile and desktop applications
          </span>
          .)
        </SetupStep>
        <SetupStep name="Paste the ID here">
          On the app’s <span className={said}>Overview</span>, copy the{" "}
          <span className={said}>Application (client) ID</span> into the field below. There is no
          secret to create: leave it as a public client.
        </SetupStep>
      </SetupSteps>
      <SectionInfo title="Rather not make an Azure account?">
        <p>
          Add your Outlook calendar by its published link, under{" "}
          <span className={said}>Calendar subscriptions</span>, or let the OneDrive app keep your
          files on this computer and add that folder under{" "}
          <span className={said}>Folders on this computer</span>.
        </p>
      </SectionInfo>
      <SectionInfo title="A sign-in failed?">
        <p>
          <span className={said}>“need admin approval / AADSTS65001”</span>: a work or school
          account whose admin has to approve the permission:{" "}
          <span className={said}>Files.Read</span> for OneDrive,{" "}
          <span className={said}>Calendars.Read</span> for Outlook Calendar,{" "}
          <span className={said}>Contacts.Read</span> for Outlook Contacts,{" "}
          <span className={said}>Mail.Read</span> for Outlook Mail. Ask your admin, or use a
          personal Microsoft account instead.
        </p>
        <p>
          <span className={said}>“Unverified app”</span>: expected with your own app. Continue past
          it.
        </p>
        <p>
          <span className={said}>The browser can’t reach the sign-in page</span>: check that the
          redirect URI is exactly <span className={mono}>http://127.0.0.1</span> under Mobile &amp;
          desktop.
        </p>
      </SectionInfo>
    </>
  );
}
