// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Health files: the exports somebody downloaded from Strava, Whoop, Google Fit or
// Fitbit. Choosing files only reads them: PM says what is in them, and keeps it after a press. Nothing goes
// over the network, and the files stay where they are. Strava's and Whoop's rules for apps leave no room for
// a link that keeps anything, so their own export is the way.

import { open as pick } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import {
  healthFiles,
  importHealthFiles,
  onHealthChanged,
  previewHealthFiles,
  removeHealthFiles,
} from "../lib/ipc";
import { healthParts, newInFile, sourceName } from "../lib/health";
import { EXPORT_PAGES } from "../lib/providerPages";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { HealthFile, HealthHeld } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { formatWhen } from "../lib/format";
import { useConnectorSummary } from "./connectorSummary";
import { useOnBoard } from "./connectors/board";
import { PartBar, ServiceParts, type AccountPart } from "./connectors/ServiceParts";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { Button, Callout, ConfirmDialog } from "./ui";
import { say, sayCount, sayWith } from "../kit/lib/words";

const Page = ({ to, children }: { to: string; children: React.ReactNode }) => (
  <a
    href={to}
    target="_blank"
    rel="noreferrer"
    className="text-accent-text underline hover:brightness-110"
  >
    {children}
  </a>
);

/** Where each service keeps its export. */
function WhereToGetThem() {
  return (
    <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-ink3">
      <li>
        {sayWith(
          "Strava: open <a>your account on strava.com</a>, then Download or Delete Your Account, Get Started, and Request Your Archive. That deletes nothing. The link comes by email.",
          { a: (c) => <Page to={EXPORT_PAGES.strava}>{c}</Page> },
        )}
      </li>
      <li>
        {say(
          "Whoop: in its app, More, Data Export, Create Export. The link comes by email within a day and works for a week.",
        )}
      </li>
      <li>
        {sayWith(
          "Google Fit and Fitbit: open <a>Google Takeout</a>, press Deselect all, then tick Fit and Google Health or Fitbit.",
          { a: (c) => <Page to={EXPORT_PAGES.takeout}>{c}</Page> },
        )}
      </li>
    </ul>
  );
}

export function HealthFiles() {
  const [held, setHeld] = useState<HealthHeld[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [look, setLook] = useState<{ paths: string[]; found: HealthFile[] } | null>(null);
  const [kept, setKept] = useState<HealthFile[] | null>(null);
  const [removing, setRemoving] = useState<HealthHeld | null>(null);
  const { busy, error, run } = useBusyRun();
  const onBoard = useOnBoard();

  const refresh = useCallback(async () => {
    try {
      setHeld((await healthFiles()) ?? []);
      setReadError(null);
    } catch (e) {
      setReadError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    return subscribeUntilCleanup(() => onHealthChanged(() => void refresh()));
  }, [refresh]);

  const choose = (folder: boolean) =>
    run("choose", async () => {
      setKept(null);
      const picked = folder
        ? await pick({ directory: true })
        : await pick({
            multiple: true,
            filters: [{ name: say("Exported files"), extensions: ["zip", "csv", "json"] }],
          });
      const paths = picked === null ? [] : [picked].flat();
      if (paths.length === 0) return;
      setLook(null);
      setLook({ paths, found: await previewHealthFiles(paths) });
    });
  const keep = (paths: string[]) =>
    run("keep", async () => {
      setKept(await importHealthFiles(paths));
      setLook(null);
      await refresh();
    });
  const remove = (h: HealthHeld) =>
    run("remove", async () => {
      await removeHealthFiles(h.kind);
      setKept(null);
      await refresh();
    });

  const all = held ?? [];
  useConnectorSummary(
    "health-files",
    held === null && readError === null
      ? null
      : {
          names: all.map((h) => sourceName(h.kind)),
          attention: readError !== null ? say("Health files have an error") : null,
        },
  );

  const parts: AccountPart[] | null =
    held === null
      ? readError === null
        ? null
        : []
      : held.map((h) => ({
          account: sourceName(h.kind),
          status: say("From a file"),
          tone: "ok",
          body: (
            <>
              <PartBar
                status={
                  h.read_at === null
                    ? say("From a file")
                    : say("Last file read {when}", {
                        when: formatWhen(new Date(h.read_at * 1000).toISOString()),
                      })
                }
              >
                <Button
                  variant="tertiary"
                  size="sm"
                  disabled={busy !== null}
                  aria-label={say("Remove what came from {service}", {
                    service: sourceName(h.kind),
                  })}
                  onClick={() => setRemoving(h)}
                >
                  {say("Remove")}
                </Button>
              </PartBar>
              <p className="mt-2 text-xs text-ink3">{healthParts(h)}</p>
            </>
          ),
        }));

  const nothingNew = look?.found.every((f) => f.taken.new + f.taken.changed + f.taken.days === 0);

  return (
    <div
      id={onBoard ? undefined : CONNECTOR_ANCHORS.healthFiles}
      data-settings-section={onBoard ? undefined : true}
      data-help="settings-health-files"
    >
      <ServiceParts
        service="health"
        title={say("Health files")}
        about={{
          title: say("How health files work"),
          body: (
            <>
              <p>
                {say(
                  "Strava and Whoop don’t let an app keep what it reads from them, so PM doesn’t link to them. The file you download yourself is yours, and PM reads that on this computer.",
                )}
              </p>
              <p>
                {say(
                  "Choose a newer file whenever you like: PM adds what is new and counts nothing twice. PM leaves out the routes, and what you wrote in Whoop’s journal or in Strava’s notes.",
                )}
              </p>
            </>
          ),
        }}
        parts={parts}
        add={() => (
          <>
            <WhereToGetThem />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={busy !== null} onClick={() => void choose(false)}>
                {busy === "choose" ? say("Reading…") : say("Choose files…")}
              </Button>
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy !== null}
                onClick={() => void choose(true)}
              >
                {say("Choose a folder…")}
              </Button>
              <p className="text-xs text-ink3">{say("The .zip as you downloaded it is best.")}</p>
            </div>
          </>
        )}
        notes={
          <>
            {look && (
              <div className="mt-3 rounded-md border border-rule p-3" aria-live="polite">
                <ul className="space-y-2">
                  {look.found.map((f) => (
                    <li key={f.kind}>
                      <p className="text-sm text-ink">{sourceName(f.kind)}</p>
                      <p className="text-xs text-ink3">{healthParts(f)}</p>
                      <p className="text-xs text-ink2">{newInFile(f)}</p>
                      <Unread n={f.unread + f.taken.left_out} />
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex gap-2">
                  {!nothingNew && (
                    <Button
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void keep(look.paths)}
                    >
                      {busy === "keep" ? say("Adding…") : say("Add to PM")}
                    </Button>
                  )}
                  <Button
                    variant="tertiary"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => setLook(null)}
                  >
                    {nothingNew ? say("Close") : say("Cancel")}
                  </Button>
                </div>
              </div>
            )}
            {kept && (
              <p className="mt-2 text-xs text-ink2" role="status">
                {say("Added. Your files are still where they were.")}
              </p>
            )}
            {(error ?? readError) && (
              <Callout as="p" className="mt-2">
                {error ?? readError}
              </Callout>
            )}
          </>
        }
      />

      <ConfirmDialog
        open={removing !== null}
        title={say("Remove this health data from PM?")}
        danger
        confirmLabel={say("Remove")}
        onConfirm={() => {
          const one = removing;
          setRemoving(null);
          if (one !== null) void remove(one);
        }}
        onClose={() => setRemoving(null)}
      >
        {removing &&
          say(
            "PM deletes everything it took from your {service} files. The files stay where they are, and you can add them again.",
            { service: sourceName(removing.kind) },
          )}
      </ConfirmDialog>
    </div>
  );
}

function Unread({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <p className="text-xs text-ink3">
      {sayCount(n, "PM couldn’t read {n} line of it.", "PM couldn’t read {n} lines of it.")}
    </p>
  );
}
