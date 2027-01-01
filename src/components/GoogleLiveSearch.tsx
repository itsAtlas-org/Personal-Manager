// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Google → Search Google live: the accounts an answer may search at Google itself,
// and which of Google Drive, Gmail and Google Calendar, beside what PM has synced. It has a client of its
// own, which Google wants to be marked as an AI agent's, and is off until an account is linked.

import { useCallback, useEffect, useState } from "react";
import {
  checkGoogleLive,
  googleLiveStatus,
  leaveOutGoogleLive,
  linkGoogleLive,
  setGoogleLive,
  unlinkGoogleLive,
} from "../lib/ipc";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { GOOGLE_PAGES } from "../lib/providerPages";
import type { GoogleLiveAccount, GoogleLivePart, GoogleLiveStatus } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { GoogleGrantNote } from "./GoogleGrantNote";
import { PageLink, SetupStep, SetupSteps } from "./connectors/SignInSetup";
import { Button, Callout, ConfirmDialog, Explain, Input, SectionInfo, Toggle } from "./ui";
import { say, sayWith } from "../kit/lib/words";

const PARTS: readonly GoogleLivePart[] = ["drive", "gmail", "calendar"];
const TITLE: Record<GoogleLivePart, string> = {
  drive: "Google Drive",
  gmail: "Gmail",
  calendar: "Google Calendar",
};

const partsOf = (account: GoogleLiveAccount) => account.parts.map((p) => p.part);
const isSignedOut = (account: GoogleLiveAccount) =>
  account.parts.some((p) => p.state === "unreachable");

/** How the last searches of an account went. */
function stateOf(account: GoogleLiveAccount): string {
  if (isSignedOut(account)) return say("PM is signed out.");
  const refused = account.parts.filter((p) => p.state === "error").map((p) => TITLE[p.part]);
  return refused.length > 0
    ? say("Google refused the last search: {services}. Press Check to see why.", {
        services: refused.join(", "),
      })
    : say("Ready");
}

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
  // Of the next account to be linked.
  const [ticked, setTicked] = useState<readonly GoogleLivePart[]>(["drive"]);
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
  const check = async (email: string, parts: readonly GoogleLivePart[]) => {
    const asked = await Promise.allSettled(parts.map((part) => checkGoogleLive(email, part)));
    const refusals = asked.flatMap((a, i) =>
      a.status === "rejected" ? [`${TITLE[parts[i]]}: ${String(a.reason)}`] : [],
    );
    if (refusals.length > 0) return Promise.reject(refusals.join("\n"));
    setWorks(email);
  };
  /** Sign in with leave for `parts`: a new account, or one that is linked. */
  const link = (parts: readonly GoogleLivePart[], reconnect?: string) =>
    run(reconnect ?? "link", async () => {
      const pasted = clientId.trim() !== "";
      const email = await linkGoogleLive({
        parts: [...parts],
        ...(pasted && { clientId: clientId.trim(), clientSecret: clientSecret.trim() }),
        reconnect,
      });
      setClientId("");
      setClientSecret("");
      // Linked and still without the service turned on at Google: said now, not in the next answer.
      await check(email, parts);
    });
  const tick = (account: GoogleLiveAccount, part: GoogleLivePart, on: boolean) => {
    if (on) {
      void link(
        PARTS.filter((p) => p === part || partsOf(account).includes(p)),
        account.email,
      );
    } else {
      void run("switch", () => leaveOutGoogleLive(account.email, part));
    }
  };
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
          <h4 className="text-sm font-semibold text-ink">{say("Search Google live")}</h4>
          <Explain title={say("What does searching live do?")}>
            <p>
              {say(
                "When you ask something, PM also searches your Google Drive, Gmail and Google Calendar at Google, those you tick. So an answer can use files you never chose for syncing, mail from years ago and what changed a minute ago. What you sync stays as it is.",
              )}
            </p>
            <p>
              {say(
                "The words of your question that name something, and its days, go to Google. PM reads the best finds for that answer and keeps nothing of them but a title and a link. It can’t change or send anything.",
              )}
            </p>
            <p>
              {say(
                "It is used where an answer may see your files, mail or calendar, and not in a project’s chat, which keeps to the project.",
              )}
            </p>
          </Explain>
        </span>
        {accounts.length > 0 && (
          <Toggle
            ariaLabel={say("Search Google live")}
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
            <span
              className={`block text-xs ${
                a.parts.every((p) => p.state === "ok") ? "text-ink3" : "text-st-due"
              }`}
            >
              {works === a.email ? say("It works: Google answered.") : stateOf(a)}
            </span>
            <PartTicks
              label={say("What PM may search in {address}", { address: a.email })}
              ticked={partsOf(a)}
              disabled={busy !== null}
              onTick={(part, on) => tick(a, part, on)}
            />
          </span>
          <span className="flex items-center gap-2">
            {isSignedOut(a) && (
              <Button
                size="sm"
                disabled={busy !== null}
                aria-label={say("Reconnect {address}", { address: a.email })}
                onClick={() => void link(partsOf(a), a.email)}
              >
                {busy === a.email ? say("Waiting for Google…") : say("Reconnect")}
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy !== null}
              aria-label={say("Check {address}", { address: a.email })}
              onClick={() => void run(`check:${a.email}`, () => check(a.email, partsOf(a)))}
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
        <PartTicks
          label={say("What PM may search in the account you link")}
          ticked={ticked}
          disabled={busy !== null}
          onTick={(part, on) =>
            setTicked(PARTS.filter((p) => (p === part ? on : ticked.includes(p))))
          }
        />
      )}
      {status !== null && (
        <Button
          size="sm"
          className="mt-2"
          disabled={busy !== null || halfPasted}
          onClick={() => void link(ticked)}
        >
          {busy === "link"
            ? say("Waiting for Google…")
            : accounts.length > 0
              ? say("Link another account")
              : say("Link a Google account")}
        </Button>
      )}

      {(error ?? readError) && (
        <Callout as="p" className="mt-2 whitespace-pre-line">
          {error ?? readError}
        </Callout>
      )}
      <GoogleGrantNote outcome={grantOutcome?.service === "live" ? grantOutcome : null} />

      <ConfirmDialog
        open={removing !== null}
        title={say("Stop searching this account live?")}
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

/** Google Drive, Gmail and Google Calendar, each with a box. One always stays ticked. */
function PartTicks({
  label,
  ticked,
  disabled,
  onTick,
}: {
  label: string;
  ticked: readonly GoogleLivePart[];
  disabled: boolean;
  onTick: (part: GoogleLivePart, on: boolean) => void;
}) {
  return (
    <fieldset className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink2">
      <legend className="sr-only">{label}</legend>
      {PARTS.map((part) => {
        const on = ticked.includes(part);
        return (
          <label key={part} className="flex cursor-pointer items-center gap-1">
            <input
              type="checkbox"
              checked={on}
              disabled={disabled || (on && ticked.length === 1)}
              onChange={(e) => onTick(part, e.target.checked)}
              className="accent-[var(--accent)]"
            />
            {TITLE[part]}
          </label>
        );
      })}
    </fieldset>
  );
}

/** How to make the client, once. */
function ClientSteps() {
  const strong = (c: React.ReactNode) => <span className="text-ink2">{c}</span>;
  return (
    <SetupSteps>
      <SetupStep name={say("Turn on the services")}>
        {sayWith(
          "With a project selected, open <pagelink>all on one page</pagelink> and press <span>Enable</span>: Google Drive, Gmail and Google Calendar, and an MCP API for each. The project of your other Google connections will do, and so will a new one.",
          {
            pagelink: (c) => <PageLink href={GOOGLE_PAGES.liveApis}>{c}</PageLink>,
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
