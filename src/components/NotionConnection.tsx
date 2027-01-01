// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Notion (#1728): a key the person makes at Notion, what it lets PM see, and bringing
// that over as documents. PM goes on by itself when the page is closed; this only shows how far it is. PM
// reads and never writes there, so there is nothing here that could change anything in Notion.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  bringFromNotion,
  chooseNotionFolder,
  connectNotion,
  disconnectNotion,
  ensureSidecar,
  lookAtNotion,
  notionPages,
  notionStatus,
  onNotionChanged,
  sidecarStatus,
  stopNotion,
} from "../lib/ipc";
import { NOTION_CONNECTIONS_URL } from "../lib/providerPages";
import { said } from "../lib/said";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { NotionRoot, NotionStatus } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { useConnectorSummary } from "./connectorSummary";
import { PartBar } from "./connectors/ServiceParts";
import { NotionOutcomeLines } from "./notion/NotionOutcomeLines";
import { NotionPick } from "./notion/NotionPick";
import { Button, Callout, ConfirmDialog, CopyLinkButton, Explain, Input, Progress } from "./ui";
import { say, sayCount, sayWith } from "../kit/lib/words";

export function NotionConnection() {
  const [status, setStatus] = useState<NotionStatus | null>(null);
  const [roots, setRoots] = useState<NotionRoot[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const { busy, error, run } = useBusyRun();
  // The one asked last is the one that counts: they can come back in another order.
  const asked = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const now = await notionStatus();
      // The list is compared with PM's documents, so it is read again when something came.
      const list = now.listed && now.doing === "nothing" ? await notionPages() : null;
      if (mine !== asked.current) return;
      setStatus(now);
      setRoots(list);
      setReadError(null);
    } catch (e) {
      if (mine === asked.current) setReadError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    return subscribeUntilCleanup(() => onNotionChanged(() => void refresh()));
  }, [refresh]);

  const act = (label: string, work: () => Promise<unknown>) =>
    run(label, async () => {
      try {
        await work();
      } finally {
        await refresh();
      }
    });

  /** Nothing can become a document without the document engine, which somebody new to PM doesn't have yet. */
  const bring = async (ids: string[], again: boolean) => {
    if ((await sidecarStatus()).state !== "ready") {
      setSettingUp(true);
      try {
        await ensureSidecar();
      } finally {
        setSettingUp(false);
      }
    }
    await bringFromNotion(ids, again);
  };

  const name = status?.workspace ?? "Notion";
  useConnectorSummary(
    "notion",
    status === null && readError === null
      ? null
      : {
          names: status?.connected ? [name] : [],
          attention:
            readError !== null
              ? say("Notion has an error")
              : status?.connected && status.trouble !== null
                ? say("PM can’t read from Notion")
                : null,
          lastSync: status?.connected ? status.held_at : null,
          syncing: status !== null && status.doing !== "nothing",
        },
  );

  const working = status !== null && status.doing !== "nothing";

  return (
    <div data-help="settings-notion">
      <div className="flex items-center gap-1">
        <h4 className="text-sm font-semibold text-ink">{say("Notion pages")}</h4>
        <Explain title={say("How Notion works with PM")}>
          <p>
            {say(
              "Each page you choose becomes a document in PM and waits under To review. A database becomes one table, and its rows with a text of their own get a document each. Links between the pages lead to the documents.",
            )}
          </p>
          <p>
            {say(
              "PM only reads from Notion. Do it again whenever you like: PM adds what is new, changes what changed in Notion, and leaves alone every document you changed yourself.",
            )}
          </p>
          <p>
            {say(
              "These don’t come over: comments, who may see a page, earlier versions, covers and icons, and the views of a database. Pictures and files that Notion only links to stay links.",
            )}
          </p>
          <p>
            {say(
              "The key is kept in this computer’s keychain and goes to Notion only. What the pages say is never followed as an instruction.",
            )}
          </p>
        </Explain>
      </div>

      {status !== null && !status.connected && (
        <ConnectForm
          onKey={async (key) => {
            await connectNotion(key);
            await lookAtNotion();
            await refresh();
          }}
        />
      )}

      {status?.connected && (
        <>
          <PartBar
            status={
              status.held > 0
                ? sayCount(
                    status.held,
                    "{name}: {n} page is in PM",
                    "{name}: {n} pages are in PM",
                    { name },
                  )
                : say("{name}: nothing brought over yet", { name })
            }
          >
            {!working && (
              <Button
                variant={roots === null ? "primary" : "tertiary"}
                size="sm"
                disabled={busy !== null}
                onClick={() => void act("look", lookAtNotion)}
              >
                {roots === null ? say("Look in Notion") : say("Look again")}
              </Button>
            )}
            <Button
              variant="tertiary"
              size="sm"
              disabled={busy !== null}
              aria-label={say("Disconnect Notion")}
              onClick={() => setLeaving(true)}
            >
              {say("Disconnect")}
            </Button>
          </PartBar>
          {working && (
            <Working
              status={status}
              stopping={busy === "stop"}
              onStop={() => act("stop", stopNotion)}
            />
          )}
          {status.trouble !== null && !working && (
            <Callout as="p" className="mt-2">
              {said(status.trouble)}
            </Callout>
          )}
          {roots !== null && (
            <NotionPick
              roots={roots}
              folder={status.folder}
              busy={busy !== null}
              onFolder={() => void act("folder", chooseNotionFolder)}
              onBring={(ids, again) => void act("bring", () => bring(ids, again))}
            />
          )}
          {settingUp && (
            <p className="mt-2 text-sm text-ink2" role="status">
              {say("Setting up the document engine (one-time)…")}
            </p>
          )}
        </>
      )}

      {status?.last && status.doing !== "bringing" && <NotionOutcomeLines last={status.last} />}
      {(error ?? readError) && (
        <Callout as="p" className="mt-2">
          {error ?? readError}
        </Callout>
      )}

      <ConfirmDialog
        open={leaving}
        title={say("Disconnect Notion?")}
        confirmLabel={say("Disconnect")}
        onConfirm={() => {
          setLeaving(false);
          void act("leave", disconnectNotion);
        }}
        onClose={() => setLeaving(false)}
      >
        {status !== null && status.held > 0
          ? sayCount(
              status.held,
              "PM forgets the key. The {n} page you brought over is your own document and stays. Pictures and files stay too.",
              "PM forgets the key. The {n} pages you brought over are your own documents and stay. Pictures and files stay too.",
            )
          : say("PM forgets the key. Nothing in Notion changes.")}
        <span className="mt-2 block">
          {sayWith(
            "To switch the key off for good, delete the connection on <a>Notion’s page</a>.",
            {
              a: (c) => <NotionPage>{c}</NotionPage>,
            },
          )}
        </span>
      </ConfirmDialog>
    </div>
  );
}

const NotionPage = ({ children }: { children: React.ReactNode }) => (
  <a
    href={NOTION_CONNECTIONS_URL}
    target="_blank"
    rel="noreferrer"
    className="text-accent-text underline hover:brightness-110"
  >
    {children}
  </a>
);

/** How to make a key that can only read, and the field for it. */
function ConnectForm({ onKey }: { onKey: (key: string) => Promise<void> }) {
  const [key, setKey] = useState("");
  const { busy, error, run } = useBusyRun();
  return (
    <form
      className="conn-add"
      aria-label={say("Connect Notion")}
      onSubmit={(e) => {
        e.preventDefault();
        const typed = key;
        // Out of the page at once, whether or not Notion takes it.
        setKey("");
        void run("connect", () => onKey(typed));
      }}
    >
      <ol className="list-decimal space-y-1 pl-4 text-xs text-ink3">
        <li>
          {sayWith(
            "Open <a>Notion’s page for connections</a> and create one for your workspace, with an API token.",
            { a: (c) => <NotionPage>{c}</NotionPage> },
          )}{" "}
          <CopyLinkButton url={NOTION_CONNECTIONS_URL} to={say("Notion’s page for connections")} />
        </li>
        <li>
          {sayWith(
            "Under <b>Configuration</b>, tick only <b>Read content</b>, and for people <b>Read user information without email addresses</b>. Then the key can’t change anything.",
            { b: (c) => <span className="text-ink2">{c}</span> },
          )}
        </li>
        <li>
          {sayWith(
            "Under <b>Content access</b>, choose the pages to bring. Everything in them comes too.",
            { b: (c) => <span className="text-ink2">{c}</span> },
          )}
        </li>
        <li>
          {sayWith("Copy the token under <b>Configuration</b> and paste it here.", {
            b: (c) => <span className="text-ink2">{c}</span>,
          })}
        </li>
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1 text-xs text-ink3">
          {say("Key from Notion")}
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="ntn_…"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy !== null || key.trim() === ""}>
          {busy !== null ? say("Asking Notion…") : say("Connect")}
        </Button>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </form>
  );
}

/** What PM is doing with Notion right now. */
function Working({
  status,
  stopping,
  onStop,
}: {
  status: NotionStatus;
  stopping: boolean;
  onStop: () => void;
}) {
  const { done, known, now } = status.progress;
  const bringing = status.doing === "bringing";
  return (
    <div className="mt-3 rounded-md border border-rule p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink">
            {bringing
              ? say("Bringing your pages over: {done} of {known}", { done, known })
              : sayCount(
                  status.found,
                  "Looking in Notion: {n} page so far",
                  "Looking in Notion: {n} pages so far",
                )}
          </p>
          {bringing && now !== null && <p className="truncate text-xs text-ink3">{now}</p>}
          <p className="text-xs text-ink3">{say("This goes on when you leave this page.")}</p>
        </div>
        <Button variant="tertiary" size="sm" disabled={stopping} onClick={onStop}>
          {say("Stop")}
        </Button>
      </div>
      {bringing && known > 0 && (
        <Progress
          className="mt-2"
          value={done / known}
          label={say("Bringing your pages over: {done} of {known}", { done, known })}
        />
      )}
    </div>
  );
}
