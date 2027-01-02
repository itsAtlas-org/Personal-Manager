// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  fileChoices,
  installOptionalOcr,
  installPhotoDescriber,
  onDescriberInstall,
  onOcrInstall,
  onReadingAgain,
  setFileChoices,
} from "../../lib/ipc";
import type { FileChoices, FileReadingChoices, KeepOfFiles } from "../../lib/types";
import { say } from "../../kit/lib/words";
import { Button, Callout, Explain, SegmentedControl, SettingRow, Toggle } from "../ui";
import { ResetLink } from "./ResetControls";

const KEEPS: readonly KeepOfFiles[] = ["nothing", "words", "text"];

/** For how many of 100 questions the right passage is found with these choices, on PM's test files. */
function foundWith(state: FileChoices, choices: FileReadingChoices): number {
  return state.found[Number(choices.scans)][Number(choices.sheet_rows)][
    KEEPS.indexOf(choices.keep)
  ];
}

/** What a choice still needs, with the button that downloads it. `done` is how far that is, 0 to 1. */
function Needs({
  what,
  done,
  onDownload,
}: {
  what: string;
  done: number | null;
  onDownload: () => void;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-ink3">{what}</p>
      <Button
        variant="secondary"
        aria-disabled={done !== null ? true : undefined}
        onClick={() => {
          if (done === null) onDownload();
        }}
      >
        {done === null ? say("Download") : say("Downloading, {n}%", { n: Math.round(done * 100) })}
      </Button>
    </div>
  );
}

/** Settings > Search > Your files: which files PM reads in full, and what it keeps of connected ones.
 *  Each choice says how well PM is estimated to find things with it, the others staying as they are. */
export function FileChoicesSettings() {
  const [state, setState] = useState<FileChoices | null>(useLastRead("search.files", null));
  useKeepRead("search.files", state);
  const [error, setError] = useState<string | null>(null);
  // How far each download is, 0 to 1, while it runs: the text recognition, and the model that describes.
  const [installing, setInstalling] = useState<number | null>(null);
  const [fetching, setFetching] = useState<number | null>(null);
  // The newest change, so an older answer doesn't put back what it replaced.
  const newest = useRef(0);

  const load = useCallback(async () => {
    const mine = newest.current;
    try {
      const read = await fileChoices();
      if (mine === newest.current) setState(read);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const again = onReadingAgain((reading_again) =>
      setState((s) => (s ? { ...s, reading_again } : s)),
    );
    const install = onOcrInstall((e) => setInstalling((was) => (was === null ? was : e.fraction)));
    const fetch = onDescriberInstall((e) =>
      setFetching((was) => (was === null ? was : e.fraction)),
    );
    return () => {
      void again.then((stop) => stop());
      void install.then((stop) => stop());
      void fetch.then((stop) => stop());
    };
  }, [load]);

  async function change(part: Partial<FileReadingChoices>) {
    if (!state) return;
    const choices = { ...state.choices, ...part };
    newest.current += 1;
    setError(null);
    setState({ ...state, choices });
    try {
      await setFileChoices(choices);
    } catch (e) {
      setError(String(e));
    }
    await load();
  }

  async function install(download: () => Promise<void>, show: (done: number | null) => void) {
    setError(null);
    show(0);
    try {
      await download();
    } catch (e) {
      setError(String(e));
    } finally {
      show(null);
      await load();
    }
  }

  if (!state) return error ? <Callout className="mt-3">{error}</Callout> : null;
  const { choices, unset, reading_again: again } = state;
  // Without its text recognition PM reads no scans, whatever was chosen.
  const now = { ...choices, scans: choices.scans && state.can_read_scans };
  const about = (part: Partial<FileReadingChoices>) =>
    say("about {n} of 100", { n: foundWith(state, { ...now, ...part }) });
  const keepNames: Record<KeepOfFiles, string> = {
    nothing: say("Only a summary"),
    words: say("The words"),
    text: say("The whole text"),
  };
  const keepMeans: Record<KeepOfFiles, string> = {
    nothing: say(
      "PM keeps its search index and a short summary of each file. Names and numbers deep in a file are harder to find.",
    ),
    words: say(
      "PM also keeps which words are in each file and where, so it finds names and numbers. It can't show you the file from them, but somebody with the key to PM's database could piece much of the text together.",
    ),
    text: say(
      "PM also keeps the text of each file, packed small. Answers come sooner and work offline, because PM doesn't have to fetch the file again.",
    ),
  };

  return (
    <div data-help="settings-file-choices">
      {error && <Callout className="mt-3">{error}</Callout>}
      <SettingRow
        label={say("Read scanned PDFs")}
        emphasis="strong"
        explain={
          <Explain title={say("What is a scanned PDF?")}>
            <p>
              {say(
                "A PDF whose pages are pictures, such as a letter that was scanned or photographed. PM reads the words in the pictures on this computer. A page takes a second or more, so the first time can take a while.",
              )}
            </p>
            <p>{say("If you turn this off, scans PM has already read stay as they are.")}</p>
          </Explain>
        }
        aside={
          choices.scans !== unset.scans && (
            <ResetLink onReset={() => void change({ scans: unset.scans })} />
          )
        }
      >
        {(a11y) => (
          <Toggle {...a11y} checked={choices.scans} onChange={(scans) => void change({ scans })} />
        )}
      </SettingRow>
      <SettingRow
        label={say("Read text in photos")}
        emphasis="strong"
        explain={
          <Explain title={say("Which photos does PM read?")}>
            <p>
              {say(
                "The ones in Google Drive, OneDrive and the folders you linked: receipts, screenshots, signs, whiteboards. PM reads the words in them on this computer. A photo takes a second or two, so the first time can take long if you have thousands.",
              )}
            </p>
            <p>
              {say(
                "Only photos with words in them show up in PM, and PM keeps those words, unless you choose to keep only a summary. If you turn this off, photos PM has already read stay as they are. Photos you add to PM itself are always read.",
              )}
            </p>
          </Explain>
        }
        aside={
          choices.photos !== unset.photos && (
            <ResetLink onReset={() => void change({ photos: unset.photos })} />
          )
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={choices.photos}
            onChange={(photos) => void change({ photos })}
          />
        )}
      </SettingRow>
      {(choices.scans || choices.photos) && !state.can_read_scans && (
        <Needs
          what={say("For this PM needs its text recognition, a download of about 40 MB.")}
          done={installing}
          onDownload={() => void install(installOptionalOcr, setInstalling)}
        />
      )}
      <SettingRow
        label={say("Describe what photos show")}
        emphasis="strong"
        explain={
          <Explain title={say("What does a description do?")}>
            <p>
              {say(
                "A small AI model on this computer writes a few sentences about each photo, so you can find it by what is on it: “the beach with the dog”. No photo leaves this computer. It takes some seconds for each photo, and the sentences are in English.",
              )}
            </p>
            <p>
              {say(
                "It describes the photos you add to PM, and the ones in your connected accounts and linked folders while “Read text in photos” is on. Those show up in PM even with no words in them. It can be wrong, so a description always says that AI wrote it.",
              )}
            </p>
            <p>{say("If you turn this off, the descriptions PM has already written stay.")}</p>
          </Explain>
        }
        aside={
          choices.describe !== unset.describe && (
            <ResetLink onReset={() => void change({ describe: unset.describe })} />
          )
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={choices.describe !== "off"}
            onChange={(on) => void change({ describe: on ? "new" : "off" })}
          />
        )}
      </SettingRow>
      {choices.describe !== "off" && !state.can_describe && (
        <Needs
          what={say("For this PM needs a model that describes photos, a download of about 280 MB.")}
          done={fetching}
          onDownload={() => void install(installPhotoDescriber, setFetching)}
        />
      )}
      {choices.describe !== "off" && state.can_describe && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-ink3">
            {choices.describe === "all"
              ? say("PM describes new photos, and goes through the older ones in the background.")
              : say("PM describes new photos. The ones it already has stay as they are.")}
          </p>
          {choices.describe === "new" && (
            <Button variant="secondary" onClick={() => void change({ describe: "all" })}>
              {say("Describe older photos too")}
            </Button>
          )}
        </div>
      )}

      <SettingRow
        label={say("Read the rows of Google Sheets")}
        emphasis="strong"
        explain={
          <Explain title={say("What does PM read in a Google Sheet?")}>
            <p>
              {say(
                "With this on, every row, so you can ask about what is in the table. With it off, only the names of the tabs and columns.",
              )}
            </p>
          </Explain>
        }
        aside={
          choices.sheet_rows !== unset.sheet_rows && (
            <ResetLink onReset={() => void change({ sheet_rows: unset.sheet_rows })} />
          )
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={choices.sheet_rows}
            onChange={(sheet_rows) => void change({ sheet_rows })}
          />
        )}
      </SettingRow>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-1 text-sm font-medium text-ink2">
          {say("What PM keeps of connected files")}
          <Explain title={say("Which files is this about?")}>
            <p>
              {say(
                "The files in Google Drive, OneDrive and the folders you linked. Files you added to PM itself are always kept whole.",
              )}
            </p>
            <p>
              {say(
                "What PM keeps is on this computer, in its encrypted database. When you choose less, PM deletes the rest at once. When you choose more, it reads your files again in the background.",
              )}
            </p>
          </Explain>
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {choices.keep !== unset.keep && (
            <ResetLink onReset={() => void change({ keep: unset.keep })} />
          )}
          <SegmentedControl
            ariaLabel={say("What PM keeps of connected files")}
            value={choices.keep}
            onChange={(keep) => void change({ keep })}
            options={KEEPS.map((keep) => ({
              value: keep,
              label: keepNames[keep],
              title: about({ keep }),
            }))}
          />
        </span>
      </div>
      <p className="mt-1 text-xs text-ink3">{keepMeans[choices.keep]}</p>

      <div className="mt-3 rounded-[var(--radius-sm)] border border-rule p-3">
        <p role="status" className="text-sm text-ink2">
          {say("With these choices PM finds the right passage for about {n} of 100 questions.", {
            n: foundWith(state, now),
          })}
        </p>
        <ul className="mt-1 space-y-0.5 text-xs text-ink3">
          <li>
            {now.scans
              ? say("Without scanned PDFs: {found}", { found: about({ scans: false }) })
              : say("With scanned PDFs: {found}", { found: about({ scans: true }) })}
          </li>
          <li>
            {choices.sheet_rows
              ? say("Without the rows of Google Sheets: {found}", {
                  found: about({ sheet_rows: false }),
                })
              : say("With the rows of Google Sheets: {found}", {
                  found: about({ sheet_rows: true }),
                })}
          </li>
          {KEEPS.filter((keep) => keep !== choices.keep).map((keep) => (
            <li key={keep}>
              {say("Keeping “{choice}”: {found}", {
                choice: keepNames[keep],
                found: about({ keep }),
              })}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink4">
          {say(
            "An estimate, measured on made-up files of every kind, about one in ten of them a scan. With your own files it can be more or less.",
          )}
        </p>
      </div>

      {again.running && again.total > 0 && (
        <p className="mt-2 text-xs text-ink3">
          {say("Reading files and photos again: {done} of {total}. You can go on working.", {
            done: again.done,
            total: again.total,
          })}
        </p>
      )}
    </div>
  );
}
