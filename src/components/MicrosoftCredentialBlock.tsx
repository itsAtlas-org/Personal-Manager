// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { clearMicrosoftClient, setMicrosoftClient } from "../lib/ipc";
import { AZURE_FREE_URL, MICROSOFT_REGISTER_URL } from "../lib/providerPages";
import { useBusyRun } from "../lib/useBusyRun";
import { PageLink, SetupStep, SetupSteps, SignInSetup } from "./connectors/SignInSetup";
import { PartedDocuments, useParting } from "./PartedDocuments";
import { Button, ConfirmDialog, Input, SectionInfo } from "./ui";
import { say, sayWith } from "../kit/lib/words";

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
  const parting = useParting(confirmClear ? "onedrive:" : null);

  // The host refresh rides inside the mutation so its failure surfaces on the same error line.
  const saveCreds = () =>
    run("save", async () => {
      await setMicrosoftClient(clientId.trim());
      setClientId("");
      await onChange();
    });

  // Refresh the host even when the clear fails part-way (a locked keychain stops it after some
  // accounts are gone), so both Microsoft sections show what is actually left.
  const clearCreds = (settle: () => Promise<void>) =>
    run("clear", async () => {
      try {
        await clearMicrosoftClient();
        await settle();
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
              {say(
                "An app registration that you make in your own Microsoft Entra account. You paste it once and OneDrive, Outlook Calendar, Outlook Contacts and Outlook Mail all use it.",
              )}
            </p>
            <p>
              {say(
                "It is a desktop app, so there is no secret, only the client ID, which stays in your keychain. Setting it up connects nothing on its own.",
              )}
            </p>
          </>
        }
        effort={say(
          "You’ll register your own app with Microsoft: a few steps, some of them technical.",
        )}
        steps={<ClientSetupGuide />}
        configured={configured}
        clearLabel={say("Clear client ID")}
        busy={busy != null}
        error={error}
        onClear={() => setConfirmClear(true)}
      >
        <Input
          data-dictation="off"
          type="text"
          autoComplete="off"
          aria-label={say("Application (client) ID")}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder={say("Application (client) ID")}
        />
        <Button variant="primary" onClick={saveCreds} disabled={busy != null || !clientId.trim()}>
          {busy === "save" ? say("Saving…") : say("Save client ID")}
        </Button>
      </SignInSetup>

      <ConfirmDialog
        open={confirmClear}
        title={say("Clear Microsoft client ID?")}
        danger
        confirmLabel={parting.choice === "delete" ? say("Clear and delete") : say("Clear")}
        confirmDisabled={parting.looking}
        onConfirm={() => {
          setConfirmClear(false);
          void clearCreds(parting.settle);
        }}
        onClose={() => setConfirmClear(false)}
      >
        {say(
          "This forgets your Microsoft client ID and signs out every connected OneDrive, Outlook Calendar, Outlook Contacts and Outlook Mail account, because they all sign in through it. OneDrive’s indexed items stay findable, and people from Outlook stay in PM. PM’s copies of your Outlook events and mail are deleted; your calendar and mailbox stay as they are. You can enter the client ID again anytime and reconnect.",
        )}
        <PartedDocuments of={parting} place="OneDrive" />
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
        <SetupStep name={say("Get a free Azure account")}>
          {sayWith(
            "With a personal Microsoft account, make a <page>free Azure account</page> first: Microsoft no longer lets you register an app without one. Azure asks for a phone number and a bank card to check who you are. A work or school account doesn’t need this, but its admin may have to let you register apps.",
            { page: (c) => <PageLink href={AZURE_FREE_URL}>{c}</PageLink> },
          )}
        </SetupStep>
        <SetupStep name={say("Register an app")}>
          {sayWith(
            "Open <pagelink>Entra ID → App registrations</pagelink> and choose <span>New registration</span>. Name it anything, “PM” for example.",
            {
              pagelink: (c) => <PageLink href={MICROSOFT_REGISTER_URL}>{c}</PageLink>,
              span: (c) => <span className={said}>{c}</span>,
            },
          )}
        </SetupStep>
        <SetupStep name={say("Say who may sign in")}>
          {sayWith(
            "Under <span>Supported account types</span> choose <span2>Accounts in any organizational directory and personal Microsoft accounts</span2>. That lets both work or school and personal accounts sign in.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
            },
          )}
        </SetupStep>
        <SetupStep name={say("Tell Microsoft where PM is")}>
          {sayWith(
            "Under <span>Redirect URI</span>, pick <span2>Public client/native (mobile & desktop)</span2> and enter <span3>http://127.0.0.1</span3>, then register. (You can also do this later, under",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
              span3: (c) => <span className={mono}>{c}</span>,
            },
          )}{" "}
          <span className={said}>
            {say("Authentication → Add a platform → Mobile and desktop applications")}
          </span>
          .)
        </SetupStep>
        <SetupStep name={say("Paste the ID here")}>
          {sayWith(
            "On the app’s <span>Overview</span>, copy the <span2>Application (client) ID</span2> into the field below. There is no secret to create: leave it as a public client.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
            },
          )}
        </SetupStep>
      </SetupSteps>
      <SectionInfo title={say("Rather not make an Azure account?")}>
        <p>
          {sayWith(
            "Add your Outlook calendar by its published link, under <span>Calendar subscriptions</span>, or let the OneDrive app keep your files on this computer and add that folder under",
            { span: (c) => <span className={said}>{c}</span> },
          )}{" "}
          <span className={said}>{say("Folders on this computer")}</span>.
        </p>
      </SectionInfo>
      <SectionInfo title={say("A sign-in failed?")}>
        <p>
          {sayWith(
            "<span>“need admin approval / AADSTS65001”</span>: a work or school account whose admin has to approve the permission: <span2>Files.Read</span2> for OneDrive, <span3>Calendars.Read</span3> for Outlook Calendar, <span4>Contacts.Read</span4> for Outlook Contacts, <span5>Mail.Read</span5> for Outlook Mail. Ask your admin, or use a personal Microsoft account instead.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
              span3: (c) => <span className={said}>{c}</span>,
              span4: (c) => <span className={said}>{c}</span>,
              span5: (c) => <span className={said}>{c}</span>,
            },
          )}
        </p>
        <p>
          {sayWith("<span>“Unverified app”</span>: expected with your own app. Continue past it.", {
            span: (c) => <span className={said}>{c}</span>,
          })}
        </p>
        <p>
          {sayWith(
            "<span>The browser can’t reach the sign-in page</span>: check that the redirect URI is exactly <span2>http://127.0.0.1</span2> under Mobile & desktop.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={mono}>{c}</span>,
            },
          )}
        </p>
      </SectionInfo>
    </>
  );
}
