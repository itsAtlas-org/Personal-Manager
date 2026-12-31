// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The duplicate check (#282): ask PM to look for documents you hold twice, read what it found, and
// decide. It only ever reports — deleting is a separate, explicit act on one named document.
//
// Both of PM's signals produce false pairs by construction (a template shares an opening; a run of
// invoices reads alike), so the design is built around the user being the judge:
//
//   * every pair says WHY it was flagged, in plain words, because "starts identically" and "reads
//     very alike" are different claims and deserve different amounts of trust;
//   * both documents are always shown side by side and openable — nothing is actionable without
//     having been readable first;
//   * "Remove" acts on ONE named document, never on "the duplicate", so there is no way to click
//     the wrong side by accident;
//   * a scan that could not run its full method says so, rather than reporting a clean result it
//     did not earn.

import { Fragment, useCallback, useState } from "react";

import {
  deleteDocument,
  dismissDuplicatePair,
  duplicateSnapshot,
  restoreDuplicateDismissals,
  scanDuplicates,
} from "../lib/ipc";
import { formatDateTime, formatNumber } from "../lib/format";
import { provenanceParts } from "../lib/sourceLabel";
import { sourceFacts } from "../lib/sourceFacts";
import { useReader } from "../lib/reader";
import type { DuplicatePair, DuplicateReport, Document } from "../lib/types";
import { DocumentPlaces } from "./DocumentPlaces";
import { Button, ConfirmDialog, SectionInfo } from "./ui";
import { say, sayCount, sayWith } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

/** How a pair was found, as a sentence rather than a score. The wording carries the confidence: an
 *  identical opening is a fact about the text, similarity is a judgement with a threshold behind it.
 *
 *  The two signals TOGETHER used to get a third sentence of their own ("…and read the same
 *  throughout"). It said nothing the first sentence didn't: an identical opening is already the
 *  strongest thing on offer, and adding a second clause per card cost a line on every row to
 *  restate confidence the reader had no way to act on differently. */
function whyFlagged(pair: DuplicatePair): string {
  if (pair.same_opening) {
    return say("These start identically — the same opening, ignoring formatting.");
  }
  return say("These read very alike, though they don't start the same way.");
}

/** Why a renamed copy still matches, said once rather than left to be inferred.
 *
 *  Both signals read the BODY — the opening key folds body text, and the similarity signal compares
 *  first-leaf vectors. Neither ever looks at the title. So two documents with the same contents and
 *  different names are duplicates by design and PM is right to flag them; what was missing is that
 *  nothing said so, which makes a correct flag read as a false positive.
 *
 *  It belongs beside "looks for documents you have twice", NOT on each card: it describes how the
 *  check works, which is true of the whole panel and identical on every row. Repeated per pair it
 *  read as a note about THAT pair, and pushed the two documents — the only per-row content that
 *  differs — further down every card. */
const NAMES_ARE_NOT_COMPARED = say(
  "PM compares what is inside a document, not what it is called — so a renamed copy still matches, and two files with the same name but different contents do not.",
);

/** A document's origin in the words the rest of the app uses. */
function originOf(doc: Document): string {
  switch (doc.source_type) {
    case "index_only":
      return say("Not stored here — indexed from a connected account");
    case "chat":
      return say("A saved conversation");
    case "photo":
      return say("A photo");
    case "spreadsheet":
      return say("A spreadsheet");
    default:
      return say("In your vault");
  }
}

function SideCard({
  doc,
  onOpen,
  onRemove,
  busy,
}: {
  doc: Document;
  onOpen: () => void;
  onRemove: () => void;
  busy: boolean;
}) {
  const provenance = provenanceParts(doc);
  return (
    <div className="flex-1 rounded-md border border-border p-3">
      <button
        type="button"
        onClick={onOpen}
        className="block w-full text-left text-sm font-medium text-ink hover:underline"
      >
        {doc.title}
      </button>
      <p className="mt-1 text-xs text-ink3">{originOf(doc)}</p>
      {/* Where it actually came from. `originOf` reads from `source_type` alone, so every connector
          collapses to one sentence and two copies of a file — one per connected account, say —
          rendered byte-identically on the one screen that asks you to delete one of them. All of
          this was already on the row and simply not read. */}
      {provenance.length > 0 && (
        <p className="mt-0.5 break-words text-xs text-ink3">{provenance.join(" · ")}</p>
      )}
      <p className="mt-0.5 text-xs text-ink3">
        {/* The full timestamp, not the date: two rows created milliseconds apart in one sync pass
            — exactly what a cross-account duplicate is — render identically under a date. */}
        {say("{project} · added {ingestedAt}", {
          project: projectName(doc.project),
          ingestedAt: formatDateTime(doc.ingested_at),
        })}
      </p>
      {/* What the SOURCE knows (#701) — the thing that actually tells two copies apart when
          everything PM measured about them is identical. A definition list rather than a run-on
          sentence, because the two cards sit side by side and the labels have to line up; all four
          rows always render, so an unknown on one side never shifts the other out of step. */}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {sourceFacts(doc).map((fact) => (
          <Fragment key={fact.key}>
            <dt className="text-ink3" title={fact.note}>
              {fact.label}
            </dt>
            <dd className={`break-words ${fact.known ? "text-ink2" : "text-ink3"}`}>
              {fact.value}
            </dd>
          </Fragment>
        ))}
      </dl>
      {/* Where this document's file actually lives — plural since #711, and the reason a pair can
          now look like one document rather than two. Folded away: on the surface that asks you to
          delete something, the detail has to be reachable without being in the way. */}
      <DocumentPlaces docId={doc.id} />
      <div className="mt-2 flex gap-2">
        <Button variant="tertiary" onClick={onOpen}>
          {say("Open")}
        </Button>
        {/* Named, not "remove the duplicate": the button says which document it acts on, so there is
            no way to click the wrong side of a pair. */}
        <Button variant="tertiary" onClick={onRemove} disabled={busy}>
          {say("Remove this one")}
        </Button>
      </div>
    </div>
  );
}

export function DuplicatesPanel({
  report,
  onReport,
  onClose,
}: {
  /** The last check's findings, background or on demand. Owned by the Documents view because its
   *  toolbar button shows the count — a background result nobody can see is not a result. */
  report: DuplicateReport | null;
  onReport: (r: DuplicateReport | null) => void;
  onClose: () => void;
}) {
  const { openReader } = useReader();
  const setReport = onReport;
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<Document | null>(null);
  const [removing, setRemoving] = useState(false);

  // Both actions below re-read the backend snapshot rather than hiding the pair in component state.
  // Local sets gave the same instant feedback, but they lived and died with this component — and
  // since the report became a backend-owned snapshot the panel re-reads on mount, leaving the two
  // out of step meant a tab switch resurrected every decision the user had just made. The backend
  // now prunes the pair as part of the action, so one read is the whole update, and `dismissed`
  // comes back already counting what it hid.
  async function keepBoth(pair: DuplicatePair) {
    setError(null);
    try {
      await dismissDuplicatePair(pair.a.id, pair.b.id);
      setReport(await duplicateSnapshot());
    } catch (e) {
      setError(String(e));
    }
  }

  async function unhideAll() {
    setError(null);
    try {
      await restoreDuplicateDismissals();
      await scan();
    } catch (e) {
      setError(String(e));
    }
  }

  const scan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      setReport(await scanDuplicates());
    } catch (e) {
      setError(String(e));
      setReport(null);
    } finally {
      setScanning(false);
    }
  }, [setReport]);

  async function confirmRemove() {
    if (!pendingRemove) return;
    setRemoving(true);
    try {
      await deleteDocument(pendingRemove.id);
      setPendingRemove(null);
      setReport(await duplicateSnapshot());
    } catch (e) {
      setError(String(e));
    } finally {
      setRemoving(false);
    }
  }

  const visible = report?.pairs ?? [];
  // Everything the report is not showing, so a narrowed result is never presented as a whole one.
  const hiddenCount = report?.dismissed ?? 0;

  return (
    <div className="mt-4 border-y border-rule py-4" data-help="documents-duplicates">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="pm-h2">{say("Duplicate check")}</h3>
          <p className="mt-1 text-xs text-ink3">
            {say(
              "Looks for documents you have twice. It shows you both and never removes anything on its own.",
            )}
          </p>
          <SectionInfo title={say("How are duplicates found?")}>
            <p>{NAMES_ARE_NOT_COMPARED}</p>
          </SectionInfo>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" onClick={() => void scan()} disabled={scanning}>
            {scanning ? say("Checking…") : say("Check the whole library")}
          </Button>
          <Button variant="tertiary" onClick={onClose}>
            {say("Close")}
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-xs text-[var(--st-due)]">
          {error}
        </p>
      )}

      {report && !scanning && (
        <div className="mt-3">
          <p className="text-xs text-ink3">
            {visible.length === 0
              ? say(
                  "Nothing looks duplicated across your {scanned} documents. Checked {checkedAt}.",
                  { scanned: report.scanned, checkedAt: formatDateTime(report.checked_at) },
                )
              : sayCount(
                  visible.length,
                  "{n} possible pair across your {scanned} documents. Checked {checkedAt}.",
                  "{n} possible pairs across your {scanned} documents. Checked {checkedAt}.",
                  { scanned: report.scanned, checkedAt: formatDateTime(report.checked_at) },
                )}
          </p>
          {/* A narrower scan reported as a whole one is a clean bill of health PM has not earned —
              the same rule as the skipped-similarity line below. A background check compares what
              arrived against the library, so anything already there and already duplicated when it
              ran was never asked about. */}
          {report.incremental && (
            <p className="mt-1 text-xs text-ink3">
              {say(
                "This covers what has arrived since PM last looked. Check the whole library to compare everything against everything.",
              )}
            </p>
          )}
          {/* A partial method must never be reported as a clean result. */}
          {report.similarity_skipped && (
            <p className="mt-1 text-xs text-[var(--st-due)]">
              {say(
                "Your library is past {similarityLimit} documents, so PM compared openings only this time — pairs that differ in wording won’t be here.",
                { similarityLimit: formatNumber(report.similarity_limit) },
              )}
            </p>
          )}
        </div>
      )}

      {report !== null && hiddenCount > 0 && (
        <p className="mt-2 text-xs text-ink3">
          {sayCount(
            hiddenCount,
            "{n} pair you chose to keep is hidden.",
            "{n} pairs you chose to keep are hidden.",
          )}{" "}
          <button
            className="underline underline-offset-2 hover:text-ink"
            onClick={() => void unhideAll()}
          >
            {say("Show them again")}
          </button>
        </p>
      )}

      {visible.length > 0 && (
        <ul className="mt-3 space-y-3">
          {visible.map((pair) => (
            <li key={`${pair.a.id}-${pair.b.id}`} className="border-t border-rule pt-3">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-semibold text-ink2">{whyFlagged(pair)}</p>
                {/* The third answer. Until now the only choices were "delete one" or "leave it and
                    be asked again forever" — the report recomputes from scratch every scan and
                    wrote nothing back, so a decision already made was re-offered indefinitely. */}
                <Button
                  variant="tertiary"
                  className="shrink-0"
                  disabled={removing}
                  onClick={() => void keepBoth(pair)}
                >
                  {say("Keep both")}
                </Button>
              </div>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <SideCard
                  doc={pair.a}
                  busy={removing}
                  onOpen={() => openReader(pair.a)}
                  onRemove={() => setPendingRemove(pair.a)}
                />
                <SideCard
                  doc={pair.b}
                  busy={removing}
                  onOpen={() => openReader(pair.b)}
                  onRemove={() => setPendingRemove(pair.b)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={pendingRemove !== null}
        title={say("Remove this document?")}
        confirmLabel={say("Remove")}
        danger
        busy={removing}
        onConfirm={() => void confirmRemove()}
        onClose={() => setPendingRemove(null)}
      >
        <p>
          {sayWith(
            "<span>{title}</span> will be removed from PM, along with everything it contributes to search.",
            { span: (c) => <span className="font-medium">{c}</span>, title: pendingRemove?.title },
          )}
        </p>
        {pendingRemove?.source_type === "index_only" ? (
          <p>
            {say(
              "The file itself stays where it is in your connected account — PM only drops its own pointer to it.",
            )}
          </p>
        ) : (
          <p>{say("Its file in your vault goes too. This can’t be undone.")}</p>
        )}
        <p>{say("The other document in the pair is left alone.")}</p>
      </ConfirmDialog>
    </div>
  );
}
