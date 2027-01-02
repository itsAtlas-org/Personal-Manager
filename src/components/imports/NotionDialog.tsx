// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Documents' "Bring in Notion pages…": the file that Notion exports, and which of its pages become documents.
// Nothing is written before the last button. Everything is ticked at first, since somebody who exports their
// Notion wants all of it.
//
// Rust does the work and says how far it is, so that it goes on when this is closed (`notion/run.rs`).

import { useEffect, useMemo, useState, type ReactNode } from "react";

import { formatNumber } from "../../lib/format";
import {
  bringFromNotion,
  chooseNotionFolder,
  discardNotionExport,
  notionStatus,
  onNotionChanged,
  pickNotionExport,
  stopNotion,
} from "../../lib/ipc";
import { errorWords } from "../../lib/people";
import { said } from "../../lib/said";
import type { NotionExport, NotionRoot, NotionStatus } from "../../lib/types";
import { say, sayCommas, sayCount, sayWith } from "../../kit/lib/words";
import { Button, Callout, Dialog } from "../ui";
import { Progress } from "../ui/Progress";
import { NotionOutcomeLines } from "./NotionOutcomeLines";
import { Section, Ticks, numbered } from "./Ticks";

export function NotionDialog({ onClose }: { onClose: () => void }) {
  const [status, setStatus] = useState<NotionStatus | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  /** What was unticked, and in which export. */
  const [off, setOff] = useState<{ id: string; rows: ReadonlySet<number> }>({
    id: "",
    rows: new Set(),
  });
  /** A run was seen here, so what came of it is the news. */
  const [ran, setRan] = useState(false);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    let gone = false;
    let asked = 0;
    const look = () => {
      const mine = ++asked;
      notionStatus()
        .then((now) => {
          if (gone || mine !== asked) return;
          setStatus(now);
          if (now.doing === "bringing") setRan(true);
          else setStopping(false);
        })
        .catch((err) => {
          if (!gone) setWrong(errorWords(err));
        });
    };
    const heard = onNotionChanged(look);
    look();
    return () => {
      gone = true;
      heard.then((off) => off()).catch(() => {});
      discardNotionExport().catch(() => {});
    };
  }, []);

  /** Do something, and look how things are then. */
  async function then(what: () => Promise<unknown>) {
    setWrong(null);
    try {
      await what();
      setStatus(await notionStatus());
    } catch (err) {
      setWrong(errorWords(err));
    }
  }
  const pick = (folder: boolean) =>
    then(async () => {
      if (await pickNotionExport(folder)) setRan(false);
    });

  const found = status?.doing === "nothing" ? status.export : null;
  const ticked = useMemo(
    () =>
      new Set(
        numbered(found?.pages ?? [])
          .filter(([n, p]) => p.there < p.documents && !(off.id === found?.id && off.rows.has(n)))
          .map(([n]) => n),
      ),
    [found, off],
  );
  const doing = status?.doing ?? "nothing";
  const finished = doing === "nothing" && found === null && ran && status?.last != null;

  const close = (words: string) => (
    <Button variant="tertiary" onClick={onClose}>
      {words}
    </Button>
  );
  let footer: ReactNode = close(say("Cancel"));
  if (finished)
    footer = (
      <Button variant="primary" onClick={onClose}>
        {say("Done")}
      </Button>
    );
  else if (found !== null)
    footer = (
      <>
        {close(say("Cancel"))}
        <Button
          variant="primary"
          disabled={ticked.size === 0}
          onClick={() => {
            const pages = [...ticked].map((n) => found.pages[n].n);
            void then(async () => {
              await bringFromNotion(found.id, pages);
              setRan(true);
            });
          }}
        >
          {say("Bring into PM")}
        </Button>
      </>
    );
  else if (doing === "bringing")
    footer = (
      <>
        <Button
          variant="tertiary"
          disabled={stopping}
          onClick={() => {
            setStopping(true);
            stopNotion().catch(() => setStopping(false));
          }}
        >
          {stopping ? say("Stopping after this page…") : say("Stop after this page")}
        </Button>
        <Button variant="primary" onClick={onClose}>
          {say("Close")}
        </Button>
      </>
    );
  else if (doing === "nothing" && status !== null)
    footer = (
      <>
        {close(say("Cancel"))}
        <Button variant="secondary" onClick={() => void pick(true)}>
          {say("Choose a folder…")}
        </Button>
        <Button variant="primary" onClick={() => void pick(false)}>
          {say("Choose the file")}
        </Button>
      </>
    );

  return (
    <Dialog
      open
      onClose={onClose}
      title={finished ? say("Import finished") : say("Bring in Notion pages")}
      helpId="documents-notion"
      widthClassName="max-w-xl"
      footer={footer}
    >
      <div className="mt-3 space-y-4 text-sm leading-relaxed text-ink2">
        {wrong !== null && <Callout tone="danger">{wrong}</Callout>}
        {status !== null && doing === "nothing" && (
          <>
            {status.trouble !== null && <Callout tone="danger">{said(status.trouble)}</Callout>}
            {found !== null ? (
              <Pages
                found={found}
                ticked={ticked}
                onTick={(now) =>
                  setOff({
                    id: found.id,
                    rows: new Set([...found.pages.keys()].filter((n) => !now.has(n))),
                  })
                }
                folder={status.folder}
                onFolder={() => void then(chooseNotionFolder)}
              />
            ) : (
              <>
                {status.last !== null && <NotionOutcomeLines last={status.last} />}
                {!finished && <HowTo />}
              </>
            )}
          </>
        )}
        {status !== null && doing !== "nothing" && <Working status={status} />}
      </div>
    </Dialog>
  );
}

function HowTo() {
  const b = (c: ReactNode) => <strong className="font-semibold text-ink">{c}</strong>;
  return (
    <>
      <p>
        {say(
          "PM reads the export on this computer and has no connection to Notion. You see what is in it first, and only what you tick is kept.",
        )}
      </p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          {sayWith(
            "In Notion, open Settings, then General, and choose <b>Export all workspace content</b>. For a single page, open its menu and choose <b>Export</b>.",
            { b },
          )}
        </li>
        <li>
          {sayWith(
            "Choose the format <b>HTML</b> and all content, with files and images. Turn on subpages and comments where Notion offers them.",
            { b },
          )}
        </li>
        <li>
          {say(
            "Choose the file here. It can stay zipped, and you can choose several at once. If your browser has unpacked it, choose the folder.",
          )}
        </li>
      </ol>
      <p className="text-xs text-ink3">
        {say(
          "Notion leaves the history of a page and who may see it out of its export. PM leaves covers and icons out.",
        )}
      </p>
    </>
  );
}

function Working({ status }: { status: NotionStatus }) {
  if (status.doing === "reading")
    return (
      <>
        <p role="status">
          {status.of === 0
            ? say("PM opens the export…")
            : say("PM reads what is in the export: {done} of {all} pages.", {
                done: formatNumber(status.read),
                all: formatNumber(status.of),
              })}
        </p>
        <Progress
          value={status.of === 0 ? null : status.read / status.of}
          label={say("Reading the export")}
        />
      </>
    );
  const p = status.progress;
  return (
    <>
      <div role="status">
        <p>
          {say("Bringing in pages: {done} of {all}.", {
            done: formatNumber(p.done),
            all: formatNumber(p.known),
          })}
        </p>
        {p.now !== null && <p className="truncate text-xs text-ink3">{p.now}</p>}
      </div>
      <Progress
        value={p.known === 0 ? null : p.done / p.known}
        label={say("Bringing in Notion pages")}
      />
      <p className="text-xs text-ink3">
        {say("You can close this window. PM goes on, and you can look here again.")}
      </p>
    </>
  );
}

const pageWords = (p: NotionRoot): string => p.title;

function pageLine(p: NotionRoot) {
  const about = p.database ? [say("Database")] : [];
  about.push(sayCount(p.documents, "{n} document", "{n} documents"));
  if (p.rows > 0) about.push(sayCount(p.rows, "{n} row in a table", "{n} rows in tables"));
  const all = p.there === p.documents;
  if (all) about.push(say("in PM already"));
  else if (p.there > 0) about.push(sayCount(p.there, "{n} in PM already", "{n} in PM already"));
  return { title: p.title, about: sayCommas(about), off: all };
}

function Pages({
  found,
  ticked,
  onTick,
  folder,
  onFolder,
}: {
  found: NotionExport;
  ticked: ReadonlySet<number>;
  onTick: (ticked: ReadonlySet<number>) => void;
  folder: string | null;
  onFolder: () => void;
}) {
  const rows = useMemo(() => numbered(found.pages), [found]);
  return (
    <>
      <Section title={say("Pages")}>
        <p>
          {say(
            "Each page becomes a document that waits under To review, with everything that is in it. Links between them lead to the documents. PM's AI can read them like your other documents, and so can an online model if you use one.",
          )}
        </p>
        <Ticks
          title={say("In this export")}
          rows={rows}
          ticked={ticked}
          onTick={onTick}
          words={pageWords}
          line={pageLine}
        />
        {found.unnamed > 0 && (
          <p className="text-xs text-ink3">
            {sayCount(
              found.unnamed,
              "{n} file in the export is on none of its pages and stays there.",
              "{n} files in the export are on none of its pages and stay there.",
            )}
          </p>
        )}
      </Section>
      <Section title={say("Files")}>
        <p>{say("Pictures go into the documents. Other files go into a folder:")}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-0 break-all text-xs text-ink3">
            {folder ?? say("No folder is chosen yet.")}
          </p>
          <Button variant="tertiary" size="sm" onClick={onFolder}>
            {folder === null ? say("Choose a folder…") : say("Change…")}
          </Button>
        </div>
      </Section>
    </>
  );
}
