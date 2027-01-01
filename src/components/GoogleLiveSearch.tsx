// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Google → Search Google Drive live: the accounts whose Drive an answer may
// search at Google itself, beside what PM has indexed. It has a client of its own, which Google wants to
// be marked as an AI agent's, and is off until an account is linked.

import { useCallback, useEffect, useState } from "react";
import {
  checkGoogleLive,
  googleLiveStatus,
  linkGoogleLive,
  setGoogleLive,
  unlinkGoogleLive,
} from "../lib/ipc";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { GOOGLE_PAGES } from "../lib/providerPages";
import type { GoogleLiveAccount, GoogleLiveStatus } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { PageLink, SetupStep, SetupSteps } from "./connectors/SignInSetup";
import { Button, Callout, ConfirmDialog, Explain, Input, SectionInfo, Toggle } from "./ui";
import { say, sayWith } from "../kit/lib/words";

const STATE: Record<GoogleLiveAccount["state"], string> = {
  ok: say("Ready"),
  unreachable: say("PM is signed out."),
  error: say("Google refused the last search. Press Check to see why."),
};

export function GoogleLiveSearch({
  grantOutcome,
  onGrantOutcome,
}: {
  grantOutcome: GoogleGrantOutcome | null;
  onGrantOutcome: (outcome: GoogleGrantOutcome | null) => void;
}) {
  const [status, setStatus] = useState<GoogleLiveStatus | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [works, setWorks] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const { busy, error, run: runBusy } = useBusyRun();

  const refresh = useCallback(async () => {
    try {
      setStatus(await googleLiveStatus());
      setReadError(null);
    } catch (e) {
      setReadError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = (label: string, fn: () => Promise<void>) => {
    onGrantOutcome(null);
    setWorks(null);
    return runBusy(label, async () => {
      try {
        await fn();
      } finally {
        // A check that fails is kept with its account too.
        await refresh();
      }
    });
  };
  const check = async (email: string) => {
    await checkGoogleLive(email);
    setWorks(email);
  };
  const link = (reconnect?: string) =>
    run(reconnect ?? "link", async () => {
      const pasted = clientId.trim() !== "";
      const email = await linkGoogleLive({
        ...(pasted && { clientId: clientId.trim(), clientSecret: clientSecret.trim() }),
        reconnect,
      });
      setClientId("");
      setClientSecret("");
      // Linked and still without the service turned on at Google: said now, not in the next answer.
      await check(email);
    });
  const unlink = (email: string) =>
    run(`remove:${email}`, async () => {
      const out = await unlinkGoogleLive(email);
      onGrantOutcome({
        service: "live",
        email,
        keptFor: out.kept_for,
        contactsWrite: out.contacts_write,
      });
    });

  const accounts = status?.accounts ?? [];
  const needsClient = status !== null && !status.has_client;
  const halfPasted = needsClient && (!clientId.trim() || !clientSecret.trim());

  return (
    <div data-help="connectors-google-live">
      <div className="conn-row">
        <span className="flex items-center gap-1">
          <h4 className="text-sm font-semibold text-ink">{say("Search Google Drive live")}</h4>
          <Explain title={say("What does searching live do?")}>
            <p>
              {say(
                "When you ask something, PM also searches your Google Drive at Google, so an answer can use files you never chose for syncing and what changed a minute ago. What you sync stays as it is.",
              )}
            </p>
            <p>
              {say(
                "The words of your question that name something go to Google. PM reads the best files for that answer and keeps nothing of them but the title and link under the answer. It can’t change anything in your Drive.",
              )}
            </p>
            <p>
              {say(
                "It is used where an answer may see your files, and not in a project’s chat, which keeps to the project.",
              )}
            </p>
          </Explain>
        </span>
        {accounts.length > 0 && (
          <Toggle
            ariaLabel={say("Search Google Drive live")}
            checked={status?.on ?? false}
            disabled={busy !== null}
            onChange={(on) => void run("switch", () => setGoogleLive(on))}
          />
        )}
      </div>

      {accounts.map((a) => (
        <div key={a.email} className="conn-row">
          <span className="min-w-0">
            <span className="block break-words text-sm text-ink2">{a.email}</span>
            <span className={`block text-xs ${a.state === "ok" ? "text-ink3" : "text-st-due"}`}>
              {works === a.email ? say("It works: Google answered.") : STATE[a.state]}
            </span>
          </span>
          <span className="flex items-center gap-2">
            {a.state === "unreachable" && (
              <Button
                size="sm"
                disabled={busy !== null}
                aria-label={say("Reconnect {address}", { address: a.email })}
                onClick={() => void link(a.email)}
              >
                {busy === a.email ? say("Waiting for Google…") : say("Reconnect")}
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy !== null}
              aria-label={say("Check {address}", { address: a.email })}
              onClick={() => void run(`check:${a.email}`, () => check(a.email))}
            >
              {busy === `check:${a.email}` ? say("Checking…") : say("Check")}
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              disabled={busy !== null}
              aria-label={say("Disconnect {address}", { address: a.email })}
              onClick={() => setRemoving(a.email)}
            >
              {say("Disconnect")}
            </Button>
          </span>
        </div>
      ))}

      {needsClient && (
        <>
          <p className="mt-1 text-xs text-ink3">
            {say(
              "Off. It takes a client of its own in Google Cloud, because Google wants to know which ones are used by AI.",
            )}
          </p>
          <SectionInfo title={say("How to set it up")}>
            <ClientSteps />
          </SectionInfo>
          <div className="conn-fields">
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
          </div>
        </>
      )}
      {status !== null && (
        <Button
          size="sm"
          className="mt-2"
          disabled={busy !== null || halfPasted}
          onClick={() => void link()}
        >
          {busy === "link"
            ? say("Waiting for Google…")
            : accounts.length > 0
              ? say("Link another account")
              : say("Link a Google account")}
        </Button>
      )}

      {(error ?? readError) && (
        <Callout as="p" className="mt-2">
          {error ?? readError}
        </Callout>
      )}
      <GoogleGrantNote outcome={grantOutcome?.service === "live" ? grantOutcome : null} />

      <ConfirmDialog
        open={removing !== null}
        title={say("Stop searching this Google Drive live?")}
        danger
        confirmLabel={say("Disconnect")}
        onConfirm={() => {
          const email = removing;
          setRemoving(null);
          if (email !== null) void unlink(email);
        }}
        onClose={() => setRemoving(null)}
      >
        {accounts.length === 1
          ? say(
              "PM forgets its sign-in for {removing}, and the Client ID and secret you pasted here. What you sync from Google stays as it is.",
              { removing },
            )
          : say(
              "PM forgets its sign-in for {removing}. What you sync from Google stays as it is.",
              { removing },
            )}
      </ConfirmDialog>
    </div>
  );
}

/** How to make the client, once. */
function ClientSteps() {
  const strong = (c: React.ReactNode) => <span className="text-ink2">{c}</span>;
  return (
    <SetupSteps>
      <SetupStep name={say("Turn on the service")}>
        {sayWith(
          "With a project selected, open <pagelink>both on one page</pagelink> and press <span>Enable</span>: the Google Drive API and the Google Drive MCP API. The project of your other Google connections will do, and so will a new one.",
          {
            pagelink: (c) => <PageLink href={GOOGLE_PAGES.driveLiveApis}>{c}</PageLink>,
            span: strong,
          },
        )}
      </SetupStep>
      <SetupStep name={say("Create the client")}>
        {sayWith(
          "Under <pagelink>Clients</pagelink> press <span>Create client</span>, choose <span2>Desktop app</span2> and tick <span3>Use this client for an AI-powered agent</span3>. Make a new one even if you have a client for PM already.",
          {
            pagelink: (c) => <PageLink href={GOOGLE_PAGES.clients}>{c}</PageLink>,
            span: strong,
            span2: strong,
            span3: strong,
          },
        )}
      </SetupStep>
      <SetupStep name={say("Say who may sign in")}>
        {sayWith(
          "In a new project, add the account under <pagelink>Audience → Test users</pagelink>. Publish the app there, or Google signs PM out every 7 days.",
          { pagelink: (c) => <PageLink href={GOOGLE_PAGES.audience}>{c}</PageLink> },
        )}
      </SetupStep>
      <SetupStep name={say("Paste it here")}>
        {say(
          "Copy the Client ID and Client secret into the fields below before you close Google’s window: it shows the whole secret only once.",
        )}
      </SetupStep>
    </SetupSteps>
  );
}
