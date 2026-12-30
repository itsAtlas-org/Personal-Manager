// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { clearGoogleClient, setGoogleClient } from "../lib/ipc";
import { GOOGLE_PAGES } from "../lib/providerPages";
import { useBusyRun } from "../lib/useBusyRun";
import { Button, Callout, ConfirmDialog, Explain, Input } from "./ui";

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
  const [showSetup, setShowSetup] = useState(false);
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
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h4 className="text-sm font-semibold text-ink">Google sign-in (one-time setup)</h4>
          <Explain title="What is the Google sign-in?">
            <p>
              A “Desktop app” client that you make in your own Google Cloud project. You paste it
              once and Calendar, Drive, Contacts and Gmail all use it.
            </p>
            <p>
              PM ships no Google secret: you supply your own, and it stays in your keychain. Setting
              it up connects nothing on its own.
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
            You’ll make your own project in Google Cloud: a handful of steps, some of them
            technical.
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
              placeholder="Client ID (…apps.googleusercontent.com)"
            />
            <Input
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder="Client secret"
            />
            <Button
              onClick={saveCreds}
              disabled={busy != null || !clientId.trim() || !clientSecret.trim()}
            >
              {busy === "save" ? "Saving…" : "Save credentials"}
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
            Clear credentials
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
  const link = "text-accent-text underline hover:brightness-110";
  return (
    <div className="mt-2 space-y-2 rounded-[var(--radius)] bg-surface px-3 py-2 text-xs text-ink3">
      <p>
        Only ever one Google account? Google has a{" "}
        <a href={GOOGLE_PAGES.personal} target="_blank" rel="noreferrer" className={link}>
          shorter way
        </a>
        : make a <span className="text-ink2">Personal</span> project with that account, turn on the
        APIs in step 2, and paste its Client ID + secret below. No other account can sign in with
        it, and it can’t be changed later. For several, or a work or school account:
      </p>
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>
          Open the{" "}
          <a href={GOOGLE_PAGES.project} target="_blank" rel="noreferrer" className={link}>
            Google Cloud Console
          </a>{" "}
          and create a project (or reuse one).
        </li>
        <li>
          <span className="text-ink2">Enable the API</span> for each service you’ll use:{" "}
          <a href={GOOGLE_PAGES.driveApi} target="_blank" rel="noreferrer" className={link}>
            Google Drive API
          </a>{" "}
          ,{" "}
          <a href={GOOGLE_PAGES.gmailApi} target="_blank" rel="noreferrer" className={link}>
            Gmail API
          </a>{" "}
          ,{" "}
          <a href={GOOGLE_PAGES.calendarApi} target="_blank" rel="noreferrer" className={link}>
            Google Calendar API
          </a>{" "}
          ,{" "}
          <a href={GOOGLE_PAGES.peopleApi} target="_blank" rel="noreferrer" className={link}>
            Google People API
          </a>{" "}
          (that is Google Contacts) and/or{" "}
          <a href={GOOGLE_PAGES.sheetsApi} target="_blank" rel="noreferrer" className={link}>
            Google Sheets API
          </a>{" "}
          (select your project, then <span className="text-ink2">Enable</span>). Sheets is what lets
          Drive read a spreadsheet’s tab names and column headers rather than just its filename.
          Skipping this is what causes the “isn’t turned on in your Google Cloud project” error.
        </li>
        <li>
          Configure the{" "}
          <a href={GOOGLE_PAGES.audience} target="_blank" rel="noreferrer" className={link}>
            OAuth consent screen
          </a>{" "}
          (User type <span className="text-ink2">External</span>), then under{" "}
          <span className="text-ink2">Audience → Test users</span> add the exact Google account
          you’ll sign in with.
        </li>
        <li>
          Under{" "}
          <a
            href="https://console.cloud.google.com/apis/credentials"
            target="_blank"
            rel="noreferrer"
            className={link}
          >
            Credentials
          </a>{" "}
          → <span className="text-ink2">Create credentials</span> →{" "}
          <span className="text-ink2">OAuth client ID</span>, choose application type{" "}
          <span className="text-ink2">Desktop app</span>.
        </li>
        <li>
          Copy the Client ID + Client secret and paste them below. Do it before you close Google’s
          window: it shows the whole secret only once.
        </li>
        <li>
          <span className="text-ink2">More than one Google account?</span> You don’t need a new
          project or new credentials: reuse the same Client ID + secret (it stays saved here, shared
          by every account). For each extra account, add its email under{" "}
          <span className="text-ink2">Audience → Test users</span> (step 3), then in PM use{" "}
          <span className="text-ink2">Add another account</span> and sign in with it. (A separate
          project is only needed if you’d rather keep accounts fully isolated.)
        </li>
      </ol>
      <p>
        If a sign-in fails:{" "}
        <span className="text-ink2">“…isn’t turned on in your Google Cloud project” (403)</span>{" "}
        means you skipped step 2. Enable it, then wait about a minute.{" "}
        <span className="text-ink2">“Access blocked… developer-approved testers” (403)</span> means
        the signed-in account isn’t under <span className="text-ink2">Audience → Test users</span>{" "}
        (step 3). The “unverified app” screen is expected: continue past it. Test mode signs you out
        every 7 days; to avoid that you can <span className="text-ink2">Publish app</span> (Audience
        → Publish app), which makes your consent screen public, though only your saved client secret
        can actually use it. <span className="text-ink2">Advanced Protection</span> accounts can’t
        use a shared project at all. Connect each one with{" "}
        <span className="text-ink2">“Advanced Protection account? Use its own project”</span> under
        the Drive, Calendar or Gmail connect button, pasting a Client ID + secret from a project
        that account owns (one project per such account; it can’t be shared).
      </p>
    </div>
  );
}
