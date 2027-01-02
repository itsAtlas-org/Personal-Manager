// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Health files: the exports somebody downloaded from Strava, Whoop, Google Fit or
// Fitbit, and the moods from Daylio. Choosing files only reads them: PM says what is in them, and keeps it after a press. Nothing goes
// over the network, and the files stay where they are. PM keeps one of its own only when that is ticked. Strava's and Whoop's rules for apps leave no room for
// a link that keeps anything, so their own export is the way.

import { open as pick } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import {
  healthFiles,
  importHealthFiles,
  keptHealthFiles,
  onHealthChanged,
  previewHealthFiles,
  removeHealthFiles,
} from "../lib/ipc";
import { hasAll, healthParts, newInFile, sourceName } from "../lib/health";
import { EXPORT_PAGES } from "../lib/providerPages";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { HealthFile, HealthHeld, KeptHealthFile } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { formatWhen } from "../lib/format";
import { HealthKeptFiles } from "./HealthKeptFiles";
import { MoodSteps, moodStep, type MoodAnswers } from "./MoodSteps";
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
      <li>
        {say(
          "Daylio, for your moods: in its app, More, Export Entries, CSV. Send the file to this computer.",
        )}
      </li>
    </ul>
  );
}

export function HealthFiles() {
  const [held, setHeld] = useState<HealthHeld[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [look, setLook] = useState<{
    paths: string[];
    /** A folder, which PM can read but not keep. */
    folder: boolean;
    found: HealthFile[];
  } | null>(null);
  const [files, setFiles] = useState<KeptHealthFile[]>([]);
  const [keepFiles, setKeepFiles] = useState(false);
  const [answers, setAnswers] = useState<MoodAnswers>({});
  const [done, setDone] = useState<string | null>(null);
  const [removing, setRemoving] = useState<HealthHeld | null>(null);
  const { busy, error, run } = useBusyRun();
  const onBoard = useOnBoard();

  const refresh = useCallback(async () => {
    try {
      const [held, files] = await Promise.all([healthFiles(), keptHealthFiles()]);
      setHeld(held ?? []);
      setFiles(files ?? []);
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
      setDone(null);
      const picked = folder
        ? await pick({ directory: true })
        : await pick({
            multiple: true,
            filters: [{ name: say("Exported files"), extensions: ["zip", "csv", "json"] }],
          });
      const paths = picked === null ? [] : [picked].flat();
      if (paths.length === 0) return;
      setLook(null);
      setAnswers({});
      // Off at first. Whoever keeps some already is asked no second time.
      setKeepFiles(!folder && files.length > 0);
      setLook({ paths, folder, found: await previewHealthFiles(paths) });
    });
  const moods = look?.found.flatMap((f) => f.mood_names) ?? [];
  const unanswered = moods.some((m) => moodStep(m, answers) === null);
  const add = (paths: string[]) =>
    run("keep", async () => {
      try {
        const steps = moods.flatMap((m) => {
          const step = moodStep(m, answers);
          return step === null ? [] : [{ name: m.name, step }];
        });
        await importHealthFiles(paths, keepFiles, steps);
        setDone(
          keepFiles
            ? say("Added, and PM keeps the files too.")
            : say("Added. Your files are still where they were."),
        );
        setLook(null);
      } finally {
        // The figures can be in when keeping the file failed.
        await refresh();
      }
    });
  const remove = (h: HealthHeld) =>
    run("remove", async () => {
      await removeHealthFiles(h.kind);
      setDone(null);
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

  const corrected = moods.some((m) => m.said && moodStep(m, answers) !== m.step);
  const nothingNew = look?.found.every(hasAll) && !corrected;

  const offersToKeep = look !== null && !look.folder;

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
              <p>
                {say(
                  "From Daylio PM takes your moods, activities and notes. Only the Health mod shows them, and the calendar colours days by them if you turn that on. No search finds them, and no AI model reads them unless you allow the assistant that.",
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
                      {f.mood_names.length > 0 && (
                        <MoodSteps
                          moods={f.mood_names}
                          answers={answers}
                          disabled={busy !== null}
                          onAnswer={(name, step) => setAnswers({ ...answers, [name]: step })}
                        />
                      )}
                    </li>
                  ))}
                </ul>
                {offersToKeep ? (
                  <label className="mt-3 flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5 accent-[var(--accent)]"
                      checked={keepFiles}
                      disabled={busy !== null}
                      onChange={(e) => setKeepFiles(e.target.checked)}
                    />
                    <span>
                      <span className="block text-sm text-ink">
                        {say("Keep the files in PM too")}
                      </span>
                      <span className="block text-xs text-ink3">
                        {say(
                          "Always encrypted, also in a vault that isn’t. Your backups grow by their size. Without it PM keeps only the figures it read.",
                        )}
                      </span>
                    </span>
                  </label>
                ) : (
                  <p className="mt-3 text-xs text-ink3">
                    {say("PM can keep a file you downloaded, but not a whole folder.")}
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  {(!nothingNew || (offersToKeep && keepFiles)) && (
                    <Button
                      size="sm"
                      disabled={busy !== null || unanswered}
                      onClick={() => void add(look.paths)}
                    >
                      {busy === "keep"
                        ? say("Adding…")
                        : nothingNew
                          ? say("Keep the files")
                          : say("Add to PM")}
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
            {done !== null && (
              <p className="mt-2 text-xs text-ink2" role="status">
                {done}
              </p>
            )}
            {(error ?? readError) && (
              <Callout as="p" className="mt-2">
                {error ?? readError}
              </Callout>
            )}
            <HealthKeptFiles
              files={files}
              busy={busy}
              run={run}
              onRead={(found) => {
                setLook(null);
                setDone(
                  found.every(hasAll)
                    ? say("PM has all of it already.")
                    : say("PM read the file again and added what it hadn’t."),
                );
              }}
              onChanged={refresh}
            />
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
        {removing && (
          <>
            {say(
              "PM deletes everything it took from your {service} files. The files stay where they are, and you can add them again.",
              { service: sourceName(removing.kind) },
            )}
            {files.some((f) => f.kinds.includes(removing.kind)) && (
              <span className="mt-2 block">
                {say("The files of it that PM keeps are deleted too.")}
              </span>
            )}
          </>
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
