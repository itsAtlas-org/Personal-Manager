// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM keeps of a document that is edited both here and in the cloud, in the reader: an edit that
// isn't there yet and what can be done about it, the question whose change stays, and earlier versions.

import { useCallback, useEffect, useId, useState } from "react";
import {
  deleteDocumentVersion,
  documentVersions,
  endDocumentLink,
  keepDocumentVersion,
  onDocumentEdit,
  sendDocumentEdit,
  viewDocumentVersion,
} from "../../lib/ipc";
import type {
  Document,
  DocumentVersions,
  EarlierVersion,
  EditClash,
  EditSide,
} from "../../lib/types";
import type { VersionView } from "../../lib/docView";
import { keptWords, placeOf } from "../../lib/docEditor/keptEdit";
import { followAgain } from "../../lib/docEditor/shown";
import { OriginalNote } from "./OriginalNote";
import { announceWritten } from "../../lib/documentWrites";
import { formatWhen } from "../../lib/format";
import { useDocumentsLeft } from "../../lib/documentWrites";
import { Button, Callout, ConfirmDialog, Dialog } from "../ui";
import { DocView } from "./DocView";
import { say, sayCount } from "../../kit/lib/words";

export interface Held {
  of: DocumentVersions | null;
  /** Counts what became of its edits while the reader shows it: a new number reads the document again. */
  moved: number;
  take: (next: DocumentVersions) => void;
}

/** `both`: the document can have any. */
export function useDocumentEdits(docId: number, both: boolean, written: number): Held {
  const [got, setGot] = useState<{ doc: number; of: DocumentVersions } | null>(null);
  const [moved, setMoved] = useState(0);
  const take = useCallback((of: DocumentVersions) => setGot({ doc: docId, of }), [docId]);
  useEffect(() => {
    if (!both) return;
    let gone = false;
    // The document opens without this too.
    documentVersions(docId)
      .then((of) => void (!gone && take(of)))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [docId, both, written, moved, take]);
  useEffect(() => {
    if (!both) return;
    let gone = false;
    let stop: (() => void) | undefined;
    void onDocumentEdit((id) => {
      if (id === docId) setMoved((n) => n + 1);
    }).then((off) => (gone ? off() : (stop = off)));
    return () => {
      gone = true;
      stop?.();
    };
  }, [docId, both]);
  // Its account may be out now.
  useDocumentsLeft(() => setMoved((n) => n + 1));
  return { of: got?.doc === docId ? got.of : null, moved, take };
}

/** The strip over the document: nothing, unless PM keeps something of it. */
export function DocumentEdits({ doc, held }: { doc: Document; held: Held }) {
  const [asking, setAsking] = useState<"choose" | "discard" | "versions" | "end" | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: "danger" | "info"; text: string } | null>(null);
  const edit = held.of?.edit ?? null;
  const linked = held.of?.linked ?? null;
  const versions = held.of?.versions ?? [];
  const place = placeOf(held.of?.home);
  const lost = versions.filter((v) => v.what === "lost").length;

  const run = async (act: () => Promise<DocumentVersions | string>) => {
    setBusy(true);
    setSaid(null);
    try {
      const answer = await act();
      if (typeof answer === "string") setSaid({ tone: "info", text: answer });
      else held.take(answer);
    } catch (e) {
      setSaid({ tone: "danger", text: String(e) });
    }
    setBusy(false);
  };
  const keep = (id: string | null, title: string) =>
    run(async () => {
      const made = await keepDocumentVersion(doc.id, id, title);
      if (made.status === "refused") throw made.message;
      announceWritten(made.document, doc.id);
      return say("“{title}” is a document of its own in PM now.", { title: made.document.title });
    });
  const remove = (id: string | null) => run(() => deleteDocumentVersion(doc.id, id));

  const end = () =>
    run(async () => {
      await endDocumentLink(doc.id);
      return documentVersions(doc.id);
    });

  if (!edit && !linked && versions.length === 0 && !said) return null;
  return (
    <div className="shrink-0 space-y-2 border-b border-rule px-4 py-2" data-help="document-edits">
      {linked && held.of && (
        <OriginalNote
          of={linked}
          home={held.of.home}
          onFollow={() => followAgain(doc, held.of!.home)}
          onEnd={() => setAsking("end")}
        />
      )}
      {edit && (
        <Callout tone={edit.state === "waiting" ? "info" : "warning"} body="ink" live={false}>
          <p>{keptWords(edit, held.of?.home)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {edit.state === "asks" ? (
              <Button size="xs" variant="secondary" onClick={() => setAsking("choose")}>
                {say("Choose…")}
              </Button>
            ) : (
              edit.why !== "gone" && (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void run(() => sendDocumentEdit(doc.id, null))}
                >
                  {busy ? say("Sending…") : say("Send now")}
                </Button>
              )
            )}
            {edit.state !== "waiting" && (
              <Button
                size="xs"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void keep(null, say("{title} (edited in PM)", { title: shorter(doc.title) }))
                }
              >
                {say("Make it a document of its own")}
              </Button>
            )}
            <Button
              size="xs"
              variant="tertiary"
              disabled={busy}
              onClick={() => setAsking("discard")}
            >
              {say("Throw my edit away…")}
            </Button>
          </div>
        </Callout>
      )}
      {said && (
        <Callout as="p" tone={said.tone} body="ink" live>
          {said.text}
        </Callout>
      )}
      {versions.length > 0 && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-ink3">
          {lost > 0 && (
            <span>
              {sayCount(
                lost,
                "This was changed in PM and in {place} at once. {n} version that isn’t in it any more is kept.",
                "This was changed in PM and in {place} at once. {n} versions that aren’t in it any more are kept.",
                { place },
              )}
            </span>
          )}
          <button
            type="button"
            className="text-accent-text hover:brightness-110"
            onClick={() => setAsking("versions")}
          >
            {say("Earlier versions")}
          </button>
        </p>
      )}

      {asking === "choose" && edit?.state === "asks" && (
        <WhichStays
          clashes={edit.clashes}
          place={place}
          onClose={() => setAsking(null)}
          onChosen={(sides) => {
            setAsking(null);
            void run(() => sendDocumentEdit(doc.id, { clashes: edit.clashes, sides }));
          }}
        />
      )}
      <ConfirmDialog
        open={asking === "discard"}
        title={say("Throw your edit away?")}
        confirmLabel={say("Throw it away")}
        danger
        onConfirm={() => {
          setAsking(null);
          void remove(null);
        }}
        onClose={() => setAsking(null)}
      >
        <p>
          {linked
            ? say(
                "“{title}” goes back to what it was when it was last in step with {place}. The document in {place} stays as it is.",
                { title: doc.title, place },
              )
            : say(
                "What you changed in “{title}” is only on this computer. The document in {place} stays as it is.",
                { title: doc.title, place },
              )}
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === "end"}
        title={say("End the link to {place}?", { place })}
        confirmLabel={say("End the link")}
        onConfirm={() => {
          setAsking(null);
          void end();
        }}
        onClose={() => setAsking(null)}
      >
        <p>
          {say(
            "“{title}” then lives in PM alone. The one in {place} stays there as it is, and changes in one don’t reach the other any more. This can’t be undone.",
            { title: doc.title, place },
          )}
        </p>
        {edit && (
          <p className="mt-2">
            {say("Your last edit isn’t in {place} yet, and won’t get there.", { place })}
          </p>
        )}
      </ConfirmDialog>
      {asking === "versions" && versions.length > 0 && (
        <Versions
          doc={doc}
          versions={versions}
          place={place}
          busy={busy}
          said={said}
          onKeep={keep}
          onDelete={remove}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

/** Room for what comes after it (`ingest::edit::MAX_TITLE_CHARS`). */
const shorter = (title: string) => [...title].slice(0, 170).join("");

/** Whose change stays, for each place both had changed. */
function WhichStays({
  clashes,
  place,
  onChosen,
  onClose,
}: {
  clashes: EditClash[];
  place: string;
  onChosen: (sides: EditSide[]) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [sides, setSides] = useState<(EditSide | null)[]>(() => clashes.map(() => null));
  const all = (side: EditSide) => setSides(clashes.map(() => side));
  const open = sides.filter((side) => side == null).length;
  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Which change stays?")}
      subtitle={say(
        "You and somebody in {place} changed the same. Everything else is joined already, and the version that isn’t chosen is kept.",
        { place },
      )}
      widthClassName="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button disabled={open > 0} onClick={() => onChosen(sides as EditSide[])}>
            {say("Save")}
          </Button>
        </>
      }
    >
      {clashes.length > 1 && (
        <div className="mb-3 mt-3 flex flex-wrap gap-2">
          <Button size="xs" variant="secondary" onClick={() => all("here")}>
            {say("Mine everywhere")}
          </Button>
          <Button size="xs" variant="secondary" onClick={() => all("there")}>
            {say("{place}’s everywhere", { place })}
          </Button>
        </div>
      )}
      <ol className="max-h-[50vh] space-y-3 overflow-y-auto">
        {clashes.map((clash, n) => (
          <li key={n}>
            <fieldset>
              <legend className="mb-1 text-xs text-ink3">
                {clash.base
                  ? say("It was: {text}", { text: clash.base })
                  : say("New on both sides")}
              </legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(["here", "there"] as const).map((side) => (
                  <label
                    key={side}
                    htmlFor={`${id}-${n}-${side}`}
                    className={`flex cursor-pointer items-start gap-2 rounded-[var(--radius-sm)] border p-2 text-sm ${
                      sides[n] === side ? "border-accent" : "border-border"
                    }`}
                  >
                    <input
                      id={`${id}-${n}-${side}`}
                      type="radio"
                      name={`${id}-${n}`}
                      checked={sides[n] === side}
                      onChange={() => setSides(sides.map((was, i) => (i === n ? side : was)))}
                      className="mt-0.5 shrink-0"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs text-ink3">
                        {side === "here" ? say("Yours") : say("In {place}", { place })}
                      </span>
                      <span className="whitespace-pre-wrap break-words text-ink">
                        {clash[side] || <em className="text-ink3">{say("Deleted")}</em>}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

function whichOne({ what, side }: EarlierVersion, place: string): string {
  if (what === "before") return say("Before an edit of yours");
  return side === "here"
    ? say("Yours, where {place}’s stands now", { place })
    : say("{place}’s, where yours stands now", { place });
}

function Versions({
  doc,
  versions,
  place,
  busy,
  said,
  onKeep,
  onDelete,
  onClose,
}: {
  doc: Document;
  versions: EarlierVersion[];
  place: string;
  busy: boolean;
  said: { tone: "danger" | "info"; text: string } | null;
  onKeep: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [seen, setSeen] = useState<{ id: string; view: VersionView | string | null } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const look = (id: string) => {
    if (seen?.id === id) return setSeen(null);
    setSeen({ id, view: null });
    const answer = (view: VersionView | string) =>
      setSeen((now) => (now?.id === id ? { id, view } : now));
    viewDocumentVersion(id).then(answer, (e: unknown) => answer(String(e)));
  };
  return (
    <Dialog
      open
      onClose={onClose}
      chrome="bar"
      title={say("Earlier versions")}
      subtitle={doc.title}
      widthClassName="max-w-3xl"
    >
      <div className="max-h-[70vh] overflow-y-auto">
        {said && (
          <Callout as="p" tone={said.tone} body="ink" className="mb-2">
            {said.text}
          </Callout>
        )}
        <ul className="divide-y divide-rule">
          {versions.map((version) => {
            const when = formatWhen(version.made_at);
            const view = seen?.id === version.id ? seen.view : undefined;
            return (
              <li key={version.id} className="py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 basis-56 text-sm">
                    <span className="text-ink">{when}</span>
                    <span className="block text-xs text-ink3">{whichOne(version, place)}</span>
                  </span>
                  <Button
                    size="xs"
                    variant="secondary"
                    aria-expanded={view !== undefined}
                    onClick={() => look(version.id)}
                  >
                    {view === undefined ? say("Look") : say("Hide")}
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void onKeep(version.id, `${shorter(doc.title)} (${when})`)}
                  >
                    {say("Make it a document of its own")}
                  </Button>
                  <Button
                    size="xs"
                    variant="tertiary"
                    disabled={busy}
                    onClick={() => setDeleting(version.id)}
                  >
                    {say("Delete…")}
                  </Button>
                </div>
                {view !== undefined && (
                  <div className="mt-2 rounded-[var(--radius-sm)] border border-border p-3">
                    <OneVersion view={view} doc={doc} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <ConfirmDialog
        open={deleting != null}
        title={say("Delete this version?")}
        confirmLabel={say("Delete it")}
        danger
        onConfirm={() => {
          void onDelete(deleting!);
          setDeleting(null);
        }}
        onClose={() => setDeleting(null)}
      >
        <p>{say("The document stays as it is. Only this version goes, for good.")}</p>
      </ConfirmDialog>
    </Dialog>
  );
}

function OneVersion({ view, doc }: { view: VersionView | string | null; doc: Document }) {
  if (view == null) return <p className="text-sm text-ink3">{say("Opening…")}</p>;
  if (typeof view === "string") return <p className="text-sm text-st-due">{view}</p>;
  if (view.view) return <DocView view={view.view} docId={doc.id} title={doc.title} zoom={1} />;
  return <div className="whitespace-pre-wrap break-words text-sm">{view.text}</div>;
}
