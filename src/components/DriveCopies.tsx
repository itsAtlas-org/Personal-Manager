// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM keeps of a Google Drive or OneDrive account on this computer (Settings › Connectors): which files, how large,
// how much room they get, and what becomes of a document that is edited on both sides. A change is saved as it is made, and what it comes to stands below. The two
// that can't be taken back with the same click ask first: everything, which may be a long download, with
// its size; and nothing, which deletes what is there.

import { useCallback, useEffect, useRef, useState } from "react";
import { deleteFileCopies, fileCopies, setFileCopies } from "../lib/ipc";
import type { CopySettings, FileCopies } from "../lib/types";
import { formatBytes, formatNumber } from "../lib/format";
import { Button, Callout, ConfirmDialog, Select, SettingRow, Toggle } from "./ui";
import { say, sayCommas, sayCount } from "../kit/lib/words";

const GB = 1024;
/** In MB. 0: any size. */
const LARGEST = [25, 100, 500, 0];
const SPACE = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].map((n) => n * GB);
/** How often the numbers are read again while files are still to come. */
const LOOK_AGAIN = 5000;

const sizeOf = (mb: number) => formatBytes(mb * 1024 * 1024);

/** The choices, with the one that is set among them even when PM doesn't offer it any more. */
const withCurrent = (offered: number[], current: number) =>
  offered.includes(current)
    ? offered
    : [...offered, current].sort((a, b) => (a || Infinity) - (b || Infinity));

const files = (n: number) => sayCount(n, "{n} file", "{n} files", { n: formatNumber(n) });

export function DriveCopies({
  account,
  place,
  company,
  shared,
}: {
  /** The account's id (`DriveAccount.id`). */
  account: string;
  /** What its files are in, and whose that is. */
  place: string;
  company: string;
  /** PM reads files there that others shared with the account. */
  shared: boolean;
}) {
  const [state, setState] = useState<FileCopies | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What "everything" would come to, while PM asks whether to. */
  const [everything, setEverything] = useState<FileCopies | null>(null);
  const [deleting, setDeleting] = useState<"nothing" | "opened" | null>(null);
  // Only the newest answer counts: a look that was on its way mustn't undo a choice made meanwhile.
  const asked = useRef(0);

  const take = useCallback(async (answer: Promise<FileCopies>) => {
    const turn = ++asked.current;
    try {
      const next = await answer;
      if (turn !== asked.current) return;
      setState(next);
      setError(null);
    } catch (e) {
      if (turn === asked.current) setError(String(e));
    }
  }, []);

  useEffect(() => void take(fileCopies(account)), [account, take]);
  const coming = (state?.sizes.waiting ?? 0) > 0;
  useEffect(() => {
    if (!coming) return;
    const timer = setInterval(() => void take(fileCopies(account)), LOOK_AGAIN);
    return () => clearInterval(timer);
  }, [coming, account, take]);

  if (!state)
    return (
      <p className="mt-2 text-xs text-ink4" role={error ? "alert" : undefined}>
        {error ?? say("Loading…")}
      </p>
    );

  const { settings, sizes } = state;
  const save = (change: Partial<CopySettings>) => {
    const next = { ...settings, ...change };
    setState({ ...state, settings: next });
    void take(setFileCopies(account, next));
  };

  const choose = async (keep: CopySettings["keep"]) => {
    if (keep === "nothing" && sizes.kept.files > 0) return setDeleting("nothing");
    if (keep !== "everything") return save({ keep });
    try {
      setEverything(await fileCopies(account, { ...settings, keep }));
    } catch (e) {
      setError(String(e));
    }
  };

  // Of files only opened ones are kept, so the rest isn't left out.
  const all = settings.keep === "everything";
  const leftOut = [
    all &&
      sizes.too_large > 0 &&
      sayCount(sizes.too_large, "{n} too large", "{n} too large", {
        n: formatNumber(sizes.too_large),
      }),
    all &&
      sizes.media > 0 &&
      sayCount(sizes.media, "{n} picture or video", "{n} pictures and videos", {
        n: formatNumber(sizes.media),
      }),
    all &&
      sizes.shared > 0 &&
      sayCount(sizes.shared, "{n} shared with you", "{n} shared with you", {
        n: formatNumber(sizes.shared),
      }),
    sizes.refused > 0 &&
      sayCount(sizes.refused, "{n} {company} doesn’t give out", "{n} {company} doesn’t give out", {
        company,
        n: formatNumber(sizes.refused),
      }),
  ].filter((part): part is string => part !== false);

  const on = settings.keep !== "nothing";

  return (
    <div className="mt-2" data-help="settings-drive-copies">
      <p className="text-xs text-ink3">
        {say(
          "PM keeps encrypted copies of files on this computer, so that they open at once and without the internet. When a file changes in {place}, PM updates its copy.",
          { place },
        )}
      </p>
      <SettingRow label={say("Keep copies of")}>
        {(a11y) => (
          <Select
            {...a11y}
            compact
            value={settings.keep}
            onChange={(e) => void choose(e.target.value as CopySettings["keep"])}
          >
            <option value="nothing">{say("Nothing")}</option>
            <option value="opened">{say("Files I open in PM")}</option>
            <option value="everything">{say("Everything PM syncs")}</option>
          </Select>
        )}
      </SettingRow>
      {on && (
        <>
          <SettingRow label={say("Largest file")}>
            {(a11y) => (
              <Select
                {...a11y}
                compact
                value={settings.largest_mb}
                onChange={(e) => save({ largest_mb: Number(e.target.value) })}
              >
                {withCurrent(LARGEST, settings.largest_mb).map((mb) => (
                  <option key={mb} value={mb}>
                    {mb === 0 ? say("No limit") : sizeOf(mb)}
                  </option>
                ))}
              </Select>
            )}
          </SettingRow>
          <SettingRow label={say("Pictures and videos too")}>
            {(a11y) => (
              <Toggle {...a11y} checked={settings.media} onChange={(media) => save({ media })} />
            )}
          </SettingRow>
          {shared && (
            <SettingRow label={say("Files shared with me too")}>
              {(a11y) => (
                <Toggle
                  {...a11y}
                  checked={settings.shared}
                  onChange={(on) => save({ shared: on })}
                />
              )}
            </SettingRow>
          )}
          <SettingRow
            label={say("Space for copies")}
            description={say("PM stops when it is full. With less space, copies of old files go.")}
          >
            {(a11y) => (
              <Select
                {...a11y}
                compact
                value={settings.space_mb}
                onChange={(e) => save({ space_mb: Number(e.target.value) })}
              >
                {withCurrent(SPACE, settings.space_mb).map((mb) => (
                  <option key={mb} value={mb}>
                    {sizeOf(mb)}
                  </option>
                ))}
              </Select>
            )}
          </SettingRow>
          <SettingRow label={say("When a file is deleted in {place}", { place })}>
            {(a11y) => (
              <Select
                {...a11y}
                compact
                value={settings.gone}
                onChange={(e) => save({ gone: e.target.value as CopySettings["gone"] })}
              >
                <option value="at_once">{say("Delete the copy too")}</option>
                <option value="a_month">{say("Keep the copy for 30 days")}</option>
                <option value="for_good">{say("Keep the copy")}</option>
              </Select>
            )}
          </SettingRow>
          <div className="mt-3 space-y-1 text-xs text-ink3" aria-live="polite">
            <p>
              {sizes.kept.files === 0
                ? say("No copies yet.")
                : say("On this computer: {files}, {size}.", {
                    files: files(sizes.kept.files),
                    size: formatBytes(sizes.kept.bytes),
                  })}
            </p>
            {coming && (
              <p>
                {state.on_battery
                  ? say(
                      "{files} still to come. PM waits while this computer is on battery or PM saves power.",
                      {
                        files: files(sizes.waiting),
                      },
                    )
                  : say("{files} still to come, one at a time in the background.", {
                      files: files(sizes.waiting),
                    })}
              </p>
            )}
            {leftOut.length > 0 && (
              <p>{say("Left out: {parts}.", { parts: sayCommas(leftOut) })}</p>
            )}
          </div>
          {sizes.no_room > 0 && (
            <Callout tone="warning" body="ink" className="mt-2">
              <p className="text-xs">
                {say(
                  "There was no room for {files}: the space for copies or this computer’s disk is full.",
                  {
                    files: files(sizes.no_room),
                  },
                )}
              </p>
            </Callout>
          )}
          {settings.keep === "opened" && sizes.kept.files > 0 && (
            <Button
              size="sm"
              variant="tertiary"
              className="mt-2"
              onClick={() => setDeleting("opened")}
            >
              {say("Delete these copies")}
            </Button>
          )}
        </>
      )}
      <div className="mt-4">
        <SettingRow
          label={say("When you and somebody in {place} change the same document", { place })}
          description={say(
            "PM sends what you edit to {place}, offline edits once you are online. A change that doesn’t stay is always kept with the document, until you delete it.",
            { place },
          )}
        >
          {(a11y) => (
            <Select
              {...a11y}
              compact
              value={settings.both_changed}
              onChange={(e) =>
                save({ both_changed: e.target.value as CopySettings["both_changed"] })
              }
            >
              <option value="join">{say("Join both, the later one wins")}</option>
              <option value="latest">{say("The later version, all of it")}</option>
              <option value="apart">{say("Keep both as two documents")}</option>
              <option value="ask">{say("Ask me")}</option>
            </Select>
          )}
        </SettingRow>
        <SettingRow
          label={say("Turn documents I edit into PM documents")}
          description={
            company === "Google"
              ? say(
                  "A Google Doc or Word file you edit becomes a document of PM’s own that stays in step with the one in {place}. PM asks first if the file has something PM’s documents can’t hold.",
                  { place },
                )
              : say(
                  "A Word file you edit becomes a document of PM’s own that stays in step with the one in {place}. PM asks first if the file has something PM’s documents can’t hold.",
                  { place },
                )
          }
        >
          {(a11y) => (
            <Toggle {...a11y} checked={settings.turn} onChange={(turn) => save({ turn })} />
          )}
        </SettingRow>
        <SettingRow label={say("Keep what a document said before my edits")}>
          {(a11y) => (
            <Select
              {...a11y}
              compact
              value={settings.earlier}
              onChange={(e) => save({ earlier: e.target.value as CopySettings["earlier"] })}
            >
              <option value="a_month">{say("For 30 days")}</option>
              <option value="three_months">{say("For 90 days")}</option>
              <option value="for_good">{say("Until I delete it")}</option>
            </Select>
          )}
        </SettingRow>
      </div>
      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}

      <ConfirmDialog
        open={everything != null}
        title={say("Keep a copy of everything PM syncs?")}
        confirmLabel={say("Keep everything")}
        onConfirm={() => {
          setEverything(null);
          save({ keep: "everything" });
        }}
        onClose={() => setEverything(null)}
      >
        {everything && (
          <WhatItTakes company={company} of={everything.sizes} space={settings.space_mb} />
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={deleting != null}
        title={say("Delete PM’s copies of this account’s files?")}
        danger
        confirmLabel={say("Delete the copies")}
        onConfirm={() => {
          const what = deleting;
          setDeleting(null);
          if (what === "nothing") save({ keep: "nothing" });
          else void take(deleteFileCopies(account));
        }}
        onClose={() => setDeleting(null)}
      >
        <p>
          {say(
            "This deletes {files} ({size}) from this computer. The files in {place} stay as they are, and PM still finds them. Without a copy, they open only with the internet.",
            { files: files(sizes.kept.files), size: formatBytes(sizes.kept.bytes), place },
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}

/** What "everything" comes to, before it is chosen. */
function WhatItTakes({
  of,
  space,
  company,
}: {
  of: FileCopies["sizes"];
  space: number;
  company: string;
}) {
  const tooMuch = of.everything.bytes > space * 1024 * 1024;
  return (
    <>
      <p>
        {say(
          "That is {files}, about {size}. PM downloads them one at a time in the background, the newest first, and waits while the computer runs on battery.",
          { files: files(of.everything.files), size: formatBytes(of.everything.bytes) },
        )}
      </p>
      {of.unknown > 0 && (
        <p className="mt-2">
          {say("{company} doesn’t say how large they all are: {files} of unknown size.", {
            files: files(of.unknown),
            company,
          })}
        </p>
      )}
      {tooMuch && (
        <p className="mt-2">
          {say(
            "You allow {space}, so PM keeps the newest files until that is full. You can change it below.",
            { space: sizeOf(space) },
          )}
        </p>
      )}
    </>
  );
}
