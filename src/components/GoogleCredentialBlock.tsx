// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { clearGoogleClient, setGoogleClient } from "../lib/ipc";
import { GOOGLE_PAGES } from "../lib/providerPages";
import { useBusyRun } from "../lib/useBusyRun";
import { PageLink, SetupStep, SetupSteps, SignInSetup } from "./connectors/SignInSetup";
import { Button, ConfirmDialog, Input, SectionInfo } from "./ui";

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

  // The host refresh rides inside the mutation so its failure surfaces on the same error line.
  const saveCreds = () =>
    run("save", async () => {
      await setGoogleClient(clientId.trim(), clientSecret.trim());
      setClientId("");
      setClientSecret("");
      await onChange();
    });

  const clearCreds = () =>
    run("clear", async () => {
      await clearGoogleClient();
      await onChange();
    });

  return (
    <div data-help="connectors-google-client">
      <SignInSetup
        company="Google"
        about={
          <>
            <p>
              A “Desktop app” client that you make in your own Google Cloud project. You paste it
              once and Calendar, Drive, Contacts and Gmail all use it.
            </p>
            <p>
              PM ships no Google secret: you supply your own, and it stays in your keychain. Setting
              it up connects nothing on its own.
            </p>
          </>
        }
        effort="You’ll make your own project in Google Cloud: a handful of steps, some of them technical."
        steps={<ClientSetupGuide />}
        configured={configured}
        clearLabel="Clear credentials"
        busy={busy != null}
        error={error}
        onClear={() => setConfirmClear(true)}
      >
        <Input
          data-dictation="off"
          type="text"
          autoComplete="off"
          aria-label="Client ID"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="Client ID (…apps.googleusercontent.com)"
        />
        <Input
          type="password"
          autoComplete="off"
          aria-label="Client secret"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          placeholder="Client secret"
        />
        <Button
          variant="primary"
          onClick={saveCreds}
          disabled={busy != null || !clientId.trim() || !clientSecret.trim()}
        >
          {busy === "save" ? "Saving…" : "Save credentials"}
        </Button>
      </SignInSetup>

      <ConfirmDialog
        open={confirmClear}
        title="Clear Google credentials?"
        danger
        confirmLabel="Clear"
        onConfirm={() => {
          setConfirmClear(false);
          void clearCreds();
        }}
        onClose={() => setConfirmClear(false)}
      >
        This forgets your Google client ID + secret and signs out every connected Google service
        (Calendar, Drive, Contacts, Gmail), clearing its mirrored data. Google Drive backups are
        turned off and their sign-in is removed; the backups already in your Drive are kept. Your
        people stay in PM. They keep their links to their Google contacts, shown as Not syncing.
        Calendar subscriptions (iCal) are unaffected. You can re-enter the credentials anytime.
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
        <SetupStep name="Make a project">
          Open the <PageLink href={GOOGLE_PAGES.project}>Google Cloud Console</PageLink> and create
          a project, or reuse one.
        </SetupStep>
        <SetupStep name="Turn on what you’ll use">
          With your project selected, open{" "}
          <PageLink href={GOOGLE_PAGES.allApis}>all six on one page</PageLink> and press{" "}
          <span className={said}>Enable</span>. Or turn on only the ones you want:{" "}
          <PageLink href={GOOGLE_PAGES.calendarApi}>Google Calendar API</PageLink>,{" "}
          <PageLink href={GOOGLE_PAGES.peopleApi}>Google People API</PageLink> (that is Contacts),{" "}
          <PageLink href={GOOGLE_PAGES.driveApi}>Google Drive API</PageLink>,{" "}
          <PageLink href={GOOGLE_PAGES.sheetsApi}>Google Sheets API</PageLink> (lets Drive read a
          spreadsheet’s tabs and column headers, not just its name),{" "}
          <PageLink href={GOOGLE_PAGES.docsApi}>Google Docs API</PageLink> (lets you edit a Google
          Doc in PM) and <PageLink href={GOOGLE_PAGES.gmailApi}>Gmail API</PageLink>.
        </SetupStep>
        <SetupStep name="Say who may sign in">
          On the <PageLink href={GOOGLE_PAGES.audience}>OAuth consent screen</PageLink> choose user
          type <span className={said}>External</span>. Then add the exact Google account you’ll sign
          in with under <span className={said}>Audience → Test users</span>.
        </SetupStep>
        <SetupStep name="Create the client">
          Under{" "}
          <PageLink href="https://console.cloud.google.com/apis/credentials">Credentials</PageLink>{" "}
          press <span className={said}>Create credentials → OAuth client ID</span> and choose{" "}
          <span className={said}>Desktop app</span>.
        </SetupStep>
        <SetupStep name="Paste it here">
          Copy the Client ID and Client secret into the fields below before you close Google’s
          window: it shows the whole secret only once.
        </SetupStep>
      </SetupSteps>
      <SectionInfo title="Only ever one Google account? There is a shorter way">
        <p>
          Make a <PageLink href={GOOGLE_PAGES.personal}>Personal project</PageLink> with that
          account, turn on the APIs above, and paste its Client ID and secret below. No other
          account can sign in with it, and it can’t be changed later. For several accounts, or a
          work or school one, follow the steps.
        </p>
      </SectionInfo>
      <SectionInfo title="More than one Google account?">
        <p>
          Every account uses the same Client ID and secret. Add each one’s email under{" "}
          <span className={said}>Audience → Test users</span>, then press{" "}
          <span className={said}>Add a Google account</span> in PM and sign in with it. A separate
          project is only needed if you’d rather keep accounts fully apart.
        </p>
        <p>
          <span className={said}>Advanced Protection</span> accounts can’t use a shared project at
          all. Connect each one with{" "}
          <span className={said}>“Advanced Protection account? Use its own project”</span> under the
          Drive, Calendar or Gmail connect button, pasting a Client ID and secret from a project
          that account owns: one project for each such account.
        </p>
      </SectionInfo>
      <SectionInfo title="A sign-in failed?">
        <p>
          <span className={said}>“…isn’t turned on in your Google Cloud project” (403)</span>: the
          API in step 2 is still off. Enable it, then wait about a minute.
        </p>
        <p>
          <span className={said}>“Access blocked… developer-approved testers” (403)</span>: the
          account isn’t under <span className={said}>Audience → Test users</span> (step 3).
        </p>
        <p>
          <span className={said}>“Unverified app”</span>: expected with your own app. Continue past
          it.
        </p>
        <p>
          <span className={said}>Signed out every 7 days</span>: that is Test mode. To avoid it, use{" "}
          <span className={said}>Audience → Publish app</span>. It makes your consent screen public,
          though only your saved client secret can actually use it.
        </p>
      </SectionInfo>
    </>
  );
}
