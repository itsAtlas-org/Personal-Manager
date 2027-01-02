// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { clearGoogleClient, setGoogleClient } from "../lib/ipc";
import { GOOGLE_PAGES } from "../lib/providerPages";
import { useBusyRun } from "../lib/useBusyRun";
import { PageLink, SetupStep, SetupSteps, SignInSetup } from "./connectors/SignInSetup";
import { PartedDocuments, useParting } from "./PartedDocuments";
import { Button, ConfirmDialog, Input, SectionInfo } from "./ui";
import { say, sayWith } from "../kit/lib/words";

/**
 * The shared **BYO Google OAuth client** credential block — one Google Cloud "Desktop app"
 * client (id + secret) the user pastes once and that every Google service reuses (Calendar,
 * Contacts, Drive and Gmail). It is **provider-level**: `google::has_client()` is a single
 * global flag, so configuring it from any Google service block enables them all, and clearing it
 * signs every Google service out.
 *
 * Rendered inside a Google service block when that service isn't yet usable: `configured=false`
 * shows the setup wizard + paste form; `configured=true` shows a one-line confirmed state with a
 * Clear action. `onChange` refreshes the host after a save/clear. PM ships no Google secret
 * (rule #1) — the credentials live only in the keychain.
 */
export function GoogleCredentialBlock({
  configured,
  onChange,
}: {
  configured: boolean;
  onChange: () => void | Promise<void>;
}) {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const { busy, error, run } = useBusyRun();
  const [confirmClear, setConfirmClear] = useState(false);
  const parting = useParting(confirmClear ? "gdrive:" : null);

  // The host refresh rides inside the mutation so its failure surfaces on the same error line.
  const saveCreds = () =>
    run("save", async () => {
      await setGoogleClient(clientId.trim(), clientSecret.trim());
      setClientId("");
      setClientSecret("");
      await onChange();
    });

  const clearCreds = (settle: () => Promise<void>) =>
    run("clear", async () => {
      await clearGoogleClient();
      await settle();
      await onChange();
    });

  return (
    <div data-help="connectors-google-client">
      <SignInSetup
        company="Google"
        about={
          <>
            <p>
              {say(
                "A “Desktop app” client that you make in your own Google Cloud project. You paste it once and Calendar, Drive, Contacts and Gmail all use it.",
              )}
            </p>
            <p>
              {say(
                "PM ships no Google secret: you supply your own, and it stays in your keychain. Setting it up connects nothing on its own.",
              )}
            </p>
          </>
        }
        effort={say(
          "You’ll make your own project in Google Cloud: a handful of steps, some of them technical.",
        )}
        steps={<ClientSetupGuide />}
        configured={configured}
        clearLabel={say("Clear credentials")}
        busy={busy != null}
        error={error}
        onClear={() => setConfirmClear(true)}
      >
        <Input
          data-dictation="off"
          type="text"
          autoComplete="off"
          aria-label={say("Client ID")}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder={say("Client ID (…apps.googleusercontent.com)")}
        />
        <Input
          type="password"
          autoComplete="off"
          aria-label={say("Client secret")}
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          placeholder={say("Client secret")}
        />
        <Button
          variant="primary"
          onClick={saveCreds}
          disabled={busy != null || !clientId.trim() || !clientSecret.trim()}
        >
          {busy === "save" ? say("Saving…") : say("Save credentials")}
        </Button>
      </SignInSetup>

      <ConfirmDialog
        open={confirmClear}
        title={say("Clear Google credentials?")}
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
          "This forgets your Google client ID + secret and signs out every connected Google service (Calendar, Drive, Contacts, Gmail), clearing its mirrored data. Google Drive backups are turned off and their sign-in is removed; the backups already in your Drive are kept. Your people stay in PM. They keep their links to their Google contacts, shown as Not syncing. Calendar subscriptions (iCal) are unaffected. You can re-enter the credentials anytime.",
        )}
        <PartedDocuments of={parting} place="Google Drive" />
      </ConfirmDialog>
    </div>
  );
}

/** Step-by-step for creating a BYO Google Cloud "Desktop app" OAuth client. */
function ClientSetupGuide() {
  const said = "text-ink2";
  return (
    <>
      <SetupSteps>
        <SetupStep name={say("Make a project")}>
          {sayWith(
            "Open the <pagelink>Google Cloud Console</pagelink> and create a project, or reuse one.",
            { pagelink: (c) => <PageLink href={GOOGLE_PAGES.project}>{c}</PageLink> },
          )}
        </SetupStep>
        <SetupStep name={say("Turn on what you’ll use")}>
          {say("With your project selected, open")}{" "}
          <PageLink href={GOOGLE_PAGES.allApis}>{say("all six on one page")}</PageLink>{" "}
          {sayWith("and press <span>Enable</span>. Or turn on only the ones you want:", {
            span: (c) => <span className={said}>{c}</span>,
          })}{" "}
          <PageLink href={GOOGLE_PAGES.calendarApi}>Google Calendar API</PageLink>,{" "}
          <PageLink href={GOOGLE_PAGES.peopleApi}>{say("Google People API")}</PageLink>{" "}
          {say("(that is Contacts),")}{" "}
          <PageLink href={GOOGLE_PAGES.driveApi}>Google Drive API</PageLink>,{" "}
          <PageLink href={GOOGLE_PAGES.sheetsApi}>{say("Google Sheets API")}</PageLink>{" "}
          {say("(lets Drive read a spreadsheet’s tabs and column headers, not just its name),")}{" "}
          <PageLink href={GOOGLE_PAGES.docsApi}>{say("Google Docs API")}</PageLink>{" "}
          {say("(lets you edit a Google Doc in PM) and")}{" "}
          <PageLink href={GOOGLE_PAGES.gmailApi}>Gmail API</PageLink>.
        </SetupStep>
        <SetupStep name={say("Say who may sign in")}>
          {sayWith(
            "On the <pagelink>OAuth consent screen</pagelink> choose user type <span>External</span>. Then add the exact Google account you’ll sign in with under <span2>Audience → Test users</span2>.",
            {
              pagelink: (c) => <PageLink href={GOOGLE_PAGES.audience}>{c}</PageLink>,
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
            },
          )}
        </SetupStep>
        <SetupStep name={say("Create the client")}>
          {say("Under")}{" "}
          <PageLink href="https://console.cloud.google.com/apis/credentials">
            {say("Credentials")}
          </PageLink>{" "}
          {sayWith("press <span>Create credentials → OAuth client ID</span> and choose", {
            span: (c) => <span className={said}>{c}</span>,
          })}{" "}
          <span className={said}>{say("Desktop app")}</span>.
        </SetupStep>
        <SetupStep name={say("Paste it here")}>
          {say(
            "Copy the Client ID and Client secret into the fields below before you close Google’s window: it shows the whole secret only once.",
          )}
        </SetupStep>
      </SetupSteps>
      <SectionInfo title={say("Only ever one Google account? There is a shorter way")}>
        <p>
          {sayWith(
            "Make a <pagelink>Personal project</pagelink> with that account, turn on the APIs above, and paste its Client ID and secret below. No other account can sign in with it, and it can’t be changed later. For several accounts, or a work or school one, follow the steps.",
            { pagelink: (c) => <PageLink href={GOOGLE_PAGES.personal}>{c}</PageLink> },
          )}
        </p>
      </SectionInfo>
      <SectionInfo title={say("More than one Google account?")}>
        <p>
          {sayWith(
            "Every account uses the same Client ID and secret. Add each one’s email under <span>Audience → Test users</span>, then press <span2>Add a Google account</span2> in PM and sign in with it. A separate project is only needed if you’d rather keep accounts fully apart.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
            },
          )}
        </p>
        <p>
          {sayWith(
            "<span>Advanced Protection</span> accounts can’t use a shared project at all. Connect each one with <span2>“Advanced Protection account? Use its own project”</span2> under the Drive, Calendar or Gmail connect button, pasting a Client ID and secret from a project that account owns: one project for each such account.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
            },
          )}
        </p>
      </SectionInfo>
      <SectionInfo title={say("A sign-in failed?")}>
        <p>
          {sayWith(
            "<span>“…isn’t turned on in your Google Cloud project” (403)</span>: the API in step 2 is still off. Enable it, then wait about a minute.",
            { span: (c) => <span className={said}>{c}</span> },
          )}
        </p>
        <p>
          {sayWith(
            "<span>“Access blocked… developer-approved testers” (403)</span>: the account isn’t under <span2>Audience → Test users</span2> (step 3).",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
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
            "<span>Signed out every 7 days</span>: that is Test mode. To avoid it, use <span2>Audience → Publish app</span2>. It makes your consent screen public, though only your saved client secret can actually use it.",
            {
              span: (c) => <span className={said}>{c}</span>,
              span2: (c) => <span className={said}>{c}</span>,
            },
          )}
        </p>
      </SectionInfo>
    </>
  );
}
