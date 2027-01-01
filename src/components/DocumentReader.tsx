// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChunkSpan,
  CopyInstead,
  Document,
  DocumentEditPolicy,
  DocumentLocation,
  ImageData,
} from "../lib/types";
import { Button, IconButton, Modal, Popover } from "./ui";
import { GrowIcon, InfoIcon } from "./ui/ActionIcons";
import { intoPanel, outOfPanel } from "./ui/panelKeys";
import {
  documentChunkSpans,
  documentEditPolicy,
  documentLocations,
  fetchIndexOnlyBody,
  followOriginal,
  openSource,
  readDocumentBody,
  readDocumentImage,
  reindexIndexOnly,
} from "../lib/ipc";
import { Markdown } from "../lib/markdown";
import { VaultPicture } from "./docEditor/VaultPicture";
import { parentGroupStarts, segmentByLeaves, shadeLeaves } from "../lib/chunkOverlay";
import { useDocZoom } from "../lib/docZoom";
import { formatDate, formatWhen } from "../lib/format";
import { isPlainText } from "../lib/docView";
import { isMeeting, isPinboardNote } from "../lib/documentFolders";
import { placeToOpen } from "../lib/placeToOpen";
import { sourceFacts } from "../lib/sourceFacts";
import { DocumentBreadcrumb } from "./DocumentBreadcrumb";
import { DocumentPlaces } from "./DocumentPlaces";
import { DocumentVersion } from "./DocumentVersion";
import { DocView } from "./docView/DocView";
import { DocumentCopy } from "./docView/DocumentCopy";
import { DocumentEdits, useDocumentEdits } from "./docView/DocumentEdits";
import { useDocumentView } from "./docView/useDocumentView";
import { ViewBar, type Shown } from "./docView/ViewBar";
import { SpeakerNames } from "./meetings/SpeakerNames";
import { useDepth } from "../theme";
import { useDevMode } from "../lib/capabilities";
import { editDocument, hasOriginal, turnDocument } from "../lib/docEditor/shown";
import { canTurn } from "../lib/docEditor/turning";
import { isAnyDialogOpen } from "../lib/useDialogLayer";
import { say } from "../kit/lib/words";
import { projectName } from "../lib/projectName";

// The document reader: a read-only, docked view onto already-indexed state. It dispatches on
// `source_type` (a new type later = a new case) and shows it in one of two ways: with its formatting, as
// its file has it (components/docView, for the kinds of file that have any), or as the text PM took from
// it, through the app's single sanitizing Markdown boundary. Over the text — for power users — it paints
// the splitter's chunk boundaries.
// It never mutates the store itself: no re-chunking, no boundary editing, and its Edit opens the document
// editor (components/docEditor), which does the writing. The speakers of a meeting get their names above its
// text (meetings/SpeakerNames), which saves as the editor does. Mounted once at app scope (see
// lib/reader.tsx) and opened from the Documents tab, a project's file list, or a chat citation; the Meetings
// page has one of its own beside its list (`DocumentPane` there).

// The live source types the reader can render. Anything else falls to a graceful placeholder rather than
// raw bytes or a broken view.
const KNOWN_TYPES = new Set(["vault", "index_only", "chat", "photo", "spreadsheet"]);
const TYPE_LABEL: Record<string, string> = {
  vault: say("Document"),
  index_only: say("Indexed"),
  chat: say("Conversation"),
  photo: say("Image"),
  spreadsheet: say("Spreadsheet"),
};

interface Props {
  doc: Document;
  /** Vault-level retrieval-config staleness (one global signal — never per-document). */
  stale: boolean;
  /** Counts the editor's writes to the document shown: a new number reads it again. */
  written?: number;
  onClose: () => void;
  /** Navigate to the document's project — renders the project name as a link when provided. */
  onOpenProject?: (project: string) => void;
  /** Go to the Pinboard, where a note's document is really edited. Absent when that tab isn't there. */
  onOpenPinboard?: () => void;
  /** Read another document here instead: the newer version of an old one. */
  onOpenDocument?: (id: number) => void;
  /** It fills the place it is put in, and doesn't dock at the window's side. */
  inPlace?: boolean;
}

// The reader is a resizable right dock. It never grows past half the window (the reading pane should
// never crowd out the surface it was opened from) and never shrinks below a comfortable column. The
// last width is remembered across opens.
const READER_MIN_WIDTH = 340;
const READER_DEFAULT_WIDTH = 480;
const READER_WIDTH_KEY = "pm.reader.width";

/** Clamp a candidate panel width to [min, half the window], reading the live viewport width. */
function clampReaderWidth(w: number): number {
  const max = Math.round(window.innerWidth * 0.5);
  const min = Math.min(READER_MIN_WIDTH, max);
  return Math.max(min, Math.min(max, w));
}

/** How many readers are docked at the window's side. */
let docked = 0;

/** Whether a key was pressed while writing in a field outside of `reader`. */
function inFieldBeside(e: KeyboardEvent, reader: HTMLElement | null): boolean {
  const field =
    e.target instanceof Element ? e.target.closest("input, textarea, [contenteditable]") : null;
  return field !== null && !reader?.contains(field);
}

export function DocumentReader({
  doc,
  stale,
  written = 0,
  onClose,
  onOpenProject,
  onOpenPinboard,
  onOpenDocument,
  inPlace = false,
}: Props) {
  // Two orthogonal axes: `showPower` (density preset) turns the overlay ON; `devMode` (capability)
  // swaps the overlay substrate from rendered Markdown to raw source.
  const { showPower } = useDepth();
  const { devMode } = useDevMode();

  const [body, setBody] = useState<string | null>(null);
  // Whether `body` is the full text the chunk offsets index into. True for local docs and for an
  // index-only doc whose live body we fetched; false when we fell back to the offline summary.
  const [bodyFull, setBodyFull] = useState(false);
  // Set when an index-only full-text fetch failed and we're showing the offline summary instead.
  const [indexOnlyFallback, setIndexOnlyFallback] = useState<string | null>(null);
  const [bodyCopy, setBodyCopy] = useState<CopyInstead | null>(null);
  const [image, setImage] = useState<ImageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showChunks, setShowChunks] = useState(false);
  const [spans, setSpans] = useState<ChunkSpan[] | null>(null);
  // Whether the stored chunk offsets still index the body we're showing. Vault docs are always
  // aligned (their body IS the indexed string); an index-only doc reports it from the live fetch (an
  // exact content-hash identity check). When false, the saved chunk map is stale and the overlay
  // would land in the wrong places — the reader offers Re-index instead of drawing it.
  const [aligned, setAligned] = useState(true);
  // The chunk-spans fetch lifecycle, so "Show chunks" never silently shows nothing: a load in
  // flight, or a failure the user can retry.
  const [spansLoading, setSpansLoading] = useState(false);
  const [spansError, setSpansError] = useState(false);
  // The on-demand Re-index (index-only only): rebuild the stored chunk map against the current body.
  const [reindexing, setReindexing] = useState(false);
  const [reindexError, setReindexError] = useState<string | null>(null);
  // Latest doc id, so a slow chunk-spans fetch that resolves after the reader moved to another
  // document is dropped rather than painted over the new one.
  const docIdRef = useRef(doc.id);
  docIdRef.current = doc.id;
  const [width, setWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(READER_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : READER_DEFAULT_WIDTH;
  });

  const known = KNOWN_TYPES.has(doc.source_type);
  const isIndexOnly = doc.source_type === "index_only";

  // With its formatting, where its file has any; the text is read when it is asked for, or when there is
  // nothing else. Text changed in PM is newer than the file, so that document opens with it.
  const original = hasOriginal(doc);
  const held = useDocumentEdits(doc.id, isIndexOnly || original, written);
  useEffect(() => {
    // What changed there comes as an edit (`held.moved`).
    if (original) void followOriginal(doc.id).catch(() => {});
  }, [doc.id, original]);
  const seen = written + held.moved;
  const viewed = useDocumentView(doc.id, seen, !isMeeting(doc));
  const [choice, setChoice] = useState<{ doc: number; shown: Shown } | null>(null);
  const chosen = choice?.doc === doc.id ? choice.shown : null;
  const shown: Shown =
    viewed.state === "none" ? "text" : (chosen ?? (viewed.changed ? "text" : "formatted"));
  const wantsText = shown === "text";
  // Once asked for it stays: going back and forth doesn't fetch it again.
  const [textOf, setTextOf] = useState<number | null>(null);
  useEffect(() => {
    if (wantsText) setTextOf(doc.id);
  }, [wantsText, doc.id]);
  const readText = textOf === doc.id;
  const viewFailed = viewed.failed;

  // In a window of its own, as large as the editor's, or docked at the side.
  const [windowed, setWindowed] = useState(false);
  // What PM knows about the document takes the height the document needs, so it waits behind a button.
  const [showInfo, setShowInfo] = useState(false);
  const titleId = useId();
  const infoId = useId();
  const zoom = useDocZoom(doc.id);
  const setScroller = zoom.scroller;
  const scroller = useRef<HTMLDivElement | null>(null);
  const atScroller = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      setScroller(el);
    },
    [setScroller],
  );
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [doc.id]);

  // Load the text whenever the selected document changes and its text is wanted.
  useEffect(() => {
    let cancelled = false;
    setBody(null);
    setBodyFull(false);
    setIndexOnlyFallback(null);
    setBodyCopy(null);
    setImage(null);
    setError(null);
    setShowChunks(false);
    setSpans(null);
    setAligned(true);
    setSpansLoading(false);
    setSpansError(false);
    setReindexing(false);
    setReindexError(null);
    setLoading(true);
    void (async () => {
      try {
        if (!known || !readText) return;
        if (doc.source_type === "photo" && viewFailed) {
          // PM couldn't turn it into a picture every computer shows; this one's web engine may.
          const img = await readDocumentImage(doc.id);
          if (cancelled) return;
          if (img) setImage(img);
          // Its text too, for when it doesn't.
        }
        if (isIndexOnly) {
          // Fetch the full live text so it reads like any other document (and so its chunk offsets line
          // up). If the source can't be reached (offline, removed, or access expired) it comes from PM's
          // copy of the file, and without one, fall back to the ~500-char summary PM keeps offline.
          try {
            const res = await fetchIndexOnlyBody(doc.id);
            if (!cancelled) {
              setBody(res.body);
              setBodyFull(true);
              setAligned(res.aligned);
              setBodyCopy(res.copy ?? null);
            }
          } catch (e) {
            const summary = await readDocumentBody(doc.id).catch(() => "");
            if (!cancelled) {
              setBody(summary);
              setBodyFull(false);
              setIndexOnlyFallback(String(e));
            }
          }
          return;
        }
        const text = await readDocumentBody(doc.id);
        if (!cancelled) {
          setBody(text);
          setBodyFull(true);
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc.id, doc.source_type, known, isIndexOnly, seen, readText, viewFailed]);

  // Whether the document can be edited here, and how. The last answer stays up until the next one: the
  // editor hands focus back to the Edit button, so it can't go while the editor is open over it.
  const [policy, setPolicy] = useState<DocumentEditPolicy | null>(null);
  useEffect(() => {
    let gone = false;
    documentEditPolicy(doc.id)
      .then((p) => {
        if (!gone) setPolicy(p);
      })
      .catch(() => {
        if (!gone) setPolicy(null);
      });
    return () => {
      gone = true;
    };
  }, [doc.id, seen]);
  // The reason helps where someone would look for Edit. A photo or a chat says it by being one.
  const whyNot =
    policy?.mode === "none" && ["vault", "index_only", "spreadsheet"].includes(doc.source_type)
      ? policy.reason
      : null;

  // Esc closes the reader (matches the app's other dismissible surfaces), but not from under a dialog
  // that is open over it: the editor's Escape is the editor's. One in the page stays while another is
  // docked over it, and where the Escape is for a field beside it.
  const inPage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inPlace) return;
    docked += 1;
    return () => void (docked -= 1);
  }, [inPlace]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (isAnyDialogOpen() || (inPlace && (docked > 0 || inFieldBeside(e, inPage.current))))
        return;
      e.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, inPlace]);

  // Remember the chosen width across opens (and re-clamp a stored width that no longer fits, e.g. after
  // the window shrank). CSS `max-width: 50vw` caps the live render too, so a stale value is never wrong.
  useEffect(() => {
    localStorage.setItem(READER_WIDTH_KEY, String(width));
  }, [width]);

  // Drag the left edge to resize. The panel is docked to the right, so width = distance from the pointer
  // to the right edge of the window; clamped to [min, half-window]. Pointer capture keeps the drag alive
  // even when the cursor moves faster than the handle.
  function startResize(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const onMove = (ev: globalThis.PointerEvent) => {
      setWidth(clampReaderWidth(window.innerWidth - ev.clientX));
    };
    const onUp = () => {
      handle.releasePointerCapture(e.pointerId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // The overlay only applies where the body is the full text the offsets index — never over an image,
  // and never over an index-only summary fallback (whose text the offsets don't align to).
  const renderedAsMarkdown = body != null && image == null && (!isIndexOnly || bodyFull);
  const canOverlay = viewed.text == null && renderedAsMarkdown && showPower && shown === "text";

  // Load the chunk spans for the current doc, tracking a loading/error state so the overlay panel can
  // say what's happening instead of silently rendering plain text (the old catch just turned the
  // toggle back off). Late resolves for a doc the reader has since left are dropped.
  async function loadSpans() {
    const forDoc = doc.id;
    setSpansLoading(true);
    setSpansError(false);
    try {
      const s = await documentChunkSpans(forDoc);
      if (docIdRef.current === forDoc) setSpans(s);
    } catch {
      if (docIdRef.current === forDoc) setSpansError(true);
    } finally {
      if (docIdRef.current === forDoc) setSpansLoading(false);
    }
  }

  function toggleChunks() {
    const next = !showChunks;
    setShowChunks(next);
    if (next && spans == null && !spansLoading) void loadSpans();
  }

  // Re-index this index-only item against its current live body, then refresh the body + spans so the
  // overlay redraws aligned. Fixes a stale chunk map (offsets left indexing the offline summary).
  async function reindex() {
    const forDoc = doc.id;
    setReindexing(true);
    setReindexError(null);
    try {
      // The command re-embeds and hands back the exact body it indexed (+ aligned), so we redraw
      // against that — no second live fetch, and no window for the source to drift between them.
      const res = await reindexIndexOnly(forDoc);
      if (docIdRef.current !== forDoc) return;
      setBody(res.body);
      setBodyFull(true);
      setAligned(res.aligned);
      setSpans(null);
      await loadSpans();
    } catch (e) {
      if (docIdRef.current === forDoc) setReindexError(String(e));
    } finally {
      if (docIdRef.current === forDoc) setReindexing(false);
    }
  }

  // Everything the body renderers need to draw the chunk overlay — or the right honest note in its
  // place (loading / failed / stale / none), with the fix affordance where one exists.
  const chunk: ChunkPanel = {
    showChunks,
    spans,
    aligned,
    isIndexOnly,
    spansLoading,
    spansError,
    reindexing,
    reindexError,
    onReindex: () => void reindex(),
    onRetrySpans: () => void loadSpans(),
    stale,
    raw: devMode,
  };

  const page = (
    <>
      <div className="flex items-start gap-2 border-b border-rule px-4 py-3">
        <div className="min-w-0 flex-1">
          <div id={titleId} className="pm-h2 truncate" title={doc.title}>
            {doc.title}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-ink3">
            <span>{TYPE_LABEL[doc.source_type] ?? doc.source_type}</span>
            {doc.project &&
              (onOpenProject ? (
                <button
                  type="button"
                  onClick={() => onOpenProject(doc.project)}
                  className="text-accent-text hover:brightness-110"
                  title={say("Open project {project}", { project: projectName(doc.project) })}
                >
                  · {projectName(doc.project)}
                </button>
              ) : (
                <span>· {projectName(doc.project)}</span>
              ))}
            {doc.written_by === "ai" && (
              <span
                title={say("PM tells its AI so too, so that this isn’t taken for your own words.")}
              >
                · {say("Written by an AI")}
              </span>
            )}
            {doc.written_by === "other" && <span>· {say("Written by somebody else")}</span>}
          </div>
          {doc.newer_version && <DocumentVersion key={doc.id} doc={doc} onOpen={onOpenDocument} />}
          {onOpenPinboard && isPinboardNote(doc) && (
            <button
              type="button"
              onClick={onOpenPinboard}
              className="mt-1 text-xs text-accent-text hover:brightness-110"
            >
              {say("Edit on the Pinboard")}
            </button>
          )}
        </div>
        {policy && policy.mode !== "none" && (
          <Button
            size="xs"
            className="shrink-0"
            data-help="document-edit"
            title={policy.reason}
            onClick={() => void editDocument(doc)}
          >
            {policy.mode === "in_place" ? say("Edit") : say("Edit a copy")}
          </Button>
        )}
        {canOverlay && (
          <button
            type="button"
            onClick={() => void toggleChunks()}
            className="shrink-0 text-xs text-accent-text hover:brightness-110"
            title={say("Show the chunk boundaries the splitter placed")}
          >
            {showChunks ? say("Hide chunks") : say("Show chunks")}
          </button>
        )}
        <IconButton
          label={say("Information about this document")}
          variant="subtle"
          aria-expanded={showInfo}
          aria-controls={infoId}
          data-help="document-info"
          onClick={() => setShowInfo(!showInfo)}
          className={showInfo ? "shrink-0 text-accent-text" : "shrink-0"}
        >
          <InfoIcon />
        </IconButton>
        <IconButton
          label={
            !windowed
              ? say("Open in a window")
              : inPlace
                ? say("Back to the page")
                : say("Back to the side")
          }
          variant="subtle"
          onClick={() => setWindowed(!windowed)}
          className="shrink-0"
        >
          <GrowIcon back={windowed} />
        </IconButton>
        <IconButton
          label={say("Close reader")}
          variant="subtle"
          onClick={onClose}
          className="shrink-0"
        >
          ✕
        </IconButton>
      </div>

      {showInfo && (
        <div
          id={infoId}
          role="region"
          aria-label={say("Information about this document")}
          className="max-h-[40%] shrink-0 overflow-y-auto border-b border-rule px-4 py-2"
        >
          {/* What the SOURCE knows (#701), on the surface where there is room to read it properly.
              A wrapping row of label/value pairs rather than a table: the panel is narrow. All four
              always render — an "Unknown" is information, and a field that vanished when empty
              would make the reader look like it renders different things for different files. */}
          <dl className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs">
            <div className="flex items-baseline gap-1">
              <dt className="text-ink3">{say("Added to PM")}</dt>
              <dd className="text-ink2">{formatDate(doc.ingested_at)}</dd>
            </div>
            {sourceFacts(doc).map((fact) => (
              <div key={fact.key} className="flex items-baseline gap-1">
                <dt className="text-ink3" title={fact.note}>
                  {fact.label}
                </dt>
                <dd className={fact.known ? "text-ink2" : "text-ink3"}>{fact.value}</dd>
              </div>
            ))}
          </dl>
          {/* Where the file actually is, as folders (#736). Its own line rather than a fifth pair in
              the `dl` above: those are short values on one wrapping row and a trail would blow it
              out. The URL that used to sit here has moved to the Open source button below, which is
              where it is actually actionable — and stays copyable from the caret beside it. */}
          <DocumentBreadcrumb doc={doc} className="mt-1" />
          {/* Every place this file lives (#710/#711). Renders nothing at all for a document with
              one place, which is nearly all of them — the source line above already said where it
              is, and "In 1 place" beneath it would be chrome restating the header. */}
          <DocumentPlaces docId={doc.id} />
          {isIndexOnly && <DocumentCopy key={doc.id} doc={doc} />}
          {whyNot && <p className="mt-1 text-xs text-ink3">{whyNot}</p>}
          {!doc.newer_version && <DocumentVersion key={doc.id} doc={doc} onOpen={onOpenDocument} />}
        </div>
      )}

      {known && (
        <ViewBar
          shown={viewed.state === "ready" ? shown : undefined}
          photo={viewed.view?.kind === "image"}
          onShown={(next) => setChoice({ doc: doc.id, shown: next })}
          zoom={zoom}
        >
          {isIndexOnly && (
            <span className="flex flex-wrap items-center gap-x-3">
              {canTurn(policy?.elsewhere) && (
                <button
                  type="button"
                  className="text-xs text-accent-text hover:brightness-110"
                  data-help="document-turn"
                  onClick={() => void turnDocument(doc, "reader")}
                >
                  {say("Turn into a PM document…")}
                </button>
              )}
              <SourceButton doc={doc} />
            </span>
          )}
          {original && held.of?.linked && <SourceButton doc={doc} />}
        </ViewBar>
      )}

      {isMeeting(doc) && policy?.mode === "in_place" && (
        <SpeakerNames key={doc.id} docId={doc.id} body={body} />
      )}

      {(isIndexOnly || original) && <DocumentEdits key={doc.id} doc={doc} held={held} />}

      <div
        ref={atScroller}
        className={`min-h-0 flex-1 px-4 py-3 ${
          shown === "formatted" && viewed.view?.kind === "sheets"
            ? "overflow-hidden" // A grid scrolls in itself, under its own headings.
            : "overflow-auto"
        }`}
      >
        {!known ? (
          <Placeholder type={doc.source_type} />
        ) : shown === "formatted" ? (
          viewed.view ? (
            <>
              {viewed.copy && <CopyNote copy={viewed.copy} />}
              {viewed.changed && (
                <p className="mb-2 text-xs text-ink3">
                  {say("This is the file you added. What you changed in PM is under Text.")}
                </p>
              )}
              <DocView
                key={`${doc.id}:${seen}`}
                view={viewed.view}
                docId={doc.id}
                title={doc.title}
                zoom={zoom.zoom}
              />
            </>
          ) : (
            <p className="text-sm text-ink3">
              {say("Opening…")}{" "}
              <button
                type="button"
                className="text-accent-text hover:brightness-110"
                onClick={() => setChoice({ doc: doc.id, shown: "text" })}
              >
                {say("Show only the text")}
              </button>
            </p>
          )
        ) : viewed.text != null ? (
          // An edit that isn't where the file lives yet.
          <div style={{ zoom: zoom.zoom }}>
            <BodyView body={viewed.text} chunk={chunk} plain={isPlainText(doc)} />
          </div>
        ) : loading || !readText ? (
          <p className="text-sm text-ink3">{say("Loading…")}</p>
        ) : error ? (
          <p className="text-sm text-st-due">{error}</p>
        ) : image ? (
          <img
            src={`data:${image.mime};base64,${image.base64}`}
            alt={doc.title}
            className="max-w-full rounded-[var(--radius-sm)]"
            onError={() => setImage(null)}
          />
        ) : body != null ? (
          <div style={{ zoom: zoom.zoom }}>
            {bodyFull && (bodyCopy ?? viewed.copy) && (
              <CopyNote copy={(bodyCopy ?? viewed.copy)!} />
            )}
            {viewed.note && bodyFull && <p className="mb-3 text-xs text-ink3">{viewed.note}</p>}
            {isIndexOnly && !bodyFull ? (
              <>
                <Summary body={body} fallbackReason={indexOnlyFallback} />
                <DocumentCopy key={doc.id} doc={doc} />
              </>
            ) : (
              <BodyView body={body} chunk={chunk} plain={isPlainText(doc)} />
            )}
          </div>
        ) : null}
      </div>
    </>
  );

  if (windowed)
    return (
      <Modal
        open
        onClose={() => setWindowed(false)}
        labelledBy={titleId}
        widthClassName="max-w-7xl"
        heightClassName="h-full"
        overflowClassName="overflow-hidden"
        className="pm-reader flex flex-col"
      >
        {page}
      </Modal>
    );
  if (inPlace)
    return (
      <div ref={inPage} className="flex h-full min-h-0 flex-col">
        {page}
      </div>
    );
  return (
    // Docked to the right, starting *below* the custom title bar (`top-9` = its `h-9`) so its drag
    // region and window controls stay reachable — the reader never covers the window chrome.
    <aside
      className="pm-reader fixed bottom-0 right-0 top-9 z-40 flex flex-col border-l border-border bg-panel shadow-2xl"
      style={{ width, maxWidth: "50vw", minWidth: `${READER_MIN_WIDTH}px` }}
    >
      {/* Left-edge grip: drag to resize up to half the window. */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={say("Resize reader")}
        onPointerDown={startResize}
        className="absolute inset-y-0 left-0 z-10 w-1.5 -translate-x-1/2 cursor-col-resize bg-transparent transition-colors hover:bg-accent-soft"
      />
      {page}
    </aside>
  );
}

/** Everything the body renderers need to draw the chunk overlay — or the right honest note in its
 *  place. `aligned`/`isIndexOnly` decide draw-vs-explain; the loading/error/reindex fields carry the
 *  spans-fetch lifecycle and the index-only Re-index affordance. */
interface ChunkPanel {
  showChunks: boolean;
  spans: ChunkSpan[] | null;
  /** The stored offsets index the shown body exactly (index-only reports this; vault is always true). */
  aligned: boolean;
  isIndexOnly: boolean;
  spansLoading: boolean;
  spansError: boolean;
  reindexing: boolean;
  reindexError: string | null;
  onReindex: () => void;
  onRetrySpans: () => void;
  /** Vault-level retrieval-config staleness (the separate global StaleNote), shown above a live overlay. */
  stale: boolean;
  raw: boolean;
}

/** A rendered document body, overlaid with the splitter's chunk boundaries when the user asks for
 *  them (and they can be drawn honestly). */
function BodyView({ body, chunk, plain }: { body: string; chunk: ChunkPanel; plain: boolean }) {
  if (!chunk.showChunks) {
    if (!plain) return <Markdown picture={VaultPicture}>{body}</Markdown>;
    return (
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink2">
        {body}
      </pre>
    );
  }
  return <ChunkArea body={body} chunk={chunk} />;
}

/** The "Show chunks" surface: draws the overlay when the offsets line up, otherwise the honest note
 *  for whichever state we're in (loading / failed to load / stale map / none recorded), each with the
 *  fix where the user can make one. */
function ChunkArea({ body, chunk }: { body: string; chunk: ChunkPanel }) {
  const { spans, spansLoading, spansError, aligned, isIndexOnly, reindexing, reindexError } = chunk;
  const reindexAction = <ReindexAction reindexing={reindexing} onReindex={chunk.onReindex} />;

  // The spans fetch failed — say so and let them retry, rather than silently reverting to plain text.
  if (spansError) {
    return (
      <>
        <ChunkStatusNote
          title={say("Couldn't load the chunk boundaries")}
          action={<InlineAction label={say("Try again")} onClick={chunk.onRetrySpans} />}
        >
          {say(
            "Something went wrong reading this document's saved chunk map. This is only a view — your document itself is unaffected.",
          )}
        </ChunkStatusNote>
        <Markdown picture={VaultPicture}>{body}</Markdown>
      </>
    );
  }
  // Still loading (or not requested yet).
  if (spans == null || spansLoading) {
    return (
      <>
        <ChunkStatusNote title={say("Loading chunk boundaries…")} />
        <Markdown picture={VaultPicture}>{body}</Markdown>
      </>
    );
  }
  // Index-only item whose saved offsets index a different version than the body shown — Re-index fixes it.
  if (isIndexOnly && !aligned) {
    return (
      <>
        <ChunkStatusNote title={say("Chunk boundaries are out of date")} action={reindexAction}>
          {say(
            "PM's saved chunk map for this item was built from a different version of the source than the copy shown here — most often because the index was rebuilt from the short summary PM keeps offline. Re-index it to rebuild the map from its current text; the boundaries will then line up.",
          )}
        </ChunkStatusNote>
        {reindexError && <p className="mb-3 text-xs text-st-due">{reindexError}</p>}
        <Markdown picture={VaultPicture}>{body}</Markdown>
      </>
    );
  }
  // Aligned, but nothing to draw — no leaf offsets were recorded for this document.
  const hasLeaves = spans.some(
    (s) => s.kind === "leaf" && s.start_offset != null && s.end_offset != null,
  );
  if (!hasLeaves) {
    return (
      <>
        <ChunkStatusNote
          title={say("No chunk boundaries recorded")}
          action={isIndexOnly ? reindexAction : undefined}
        >
          {isIndexOnly
            ? say(
                "This item has no saved chunk boundaries. Re-index it to compute them from its current text.",
              )
            : say(
                "This document was indexed by an older version of PM, before it recorded chunk boundaries. Rebuild the index from the Documents tab (the “Rebuild” button) to add them.",
              )}
        </ChunkStatusNote>
        {isIndexOnly && reindexError && <p className="mb-3 text-xs text-st-due">{reindexError}</p>}
        <Markdown picture={VaultPicture}>{body}</Markdown>
      </>
    );
  }
  // Aligned + has leaves → the real overlay (the global retrieval-staleness note rides above it).
  return (
    <>
      {chunk.stale && <StaleNote />}
      <ChunkOverlayView body={body} spans={spans} raw={chunk.raw} />
    </>
  );
}

/** A small framed note in place of the chunk overlay: a title, an optional explanation, and an
 *  optional action (Re-index / Try again). */
function ChunkStatusNote({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 rounded-[var(--radius-sm)] border border-border2 bg-surface px-3 py-2 text-xs text-ink3">
      <p className="font-medium text-ink2">{title}</p>
      {children && <p className="mt-1">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

function ReindexAction({ reindexing, onReindex }: { reindexing: boolean; onReindex: () => void }) {
  return (
    <button
      type="button"
      onClick={onReindex}
      disabled={reindexing}
      className="rounded-[var(--radius-sm)] bg-accent px-2.5 py-1 text-xs text-accent-ink hover:brightness-110 disabled:opacity-50"
    >
      {reindexing ? say("Re-indexing…") : say("Re-index this item")}
    </button>
  );
}

function InlineAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-[var(--radius-sm)] border border-ink4 px-2.5 py-1 text-xs text-ink2 hover:bg-surface"
    >
      {label}
    </button>
  );
}

/**
 * Open the source, with the exact address it opens tucked behind a caret (#736).
 *
 * A split button rather than a plain one because the breadcrumb above answers "where is this" and
 * deliberately does not answer "what is its address" — and the address is the thing you want when
 * you are sending the file to someone else, which no amount of folder names substitutes for. It sits
 * behind a caret rather than on the page because that is a once-in-a-while need, and a full Drive
 * URL printed under every indexed document is a line of noise on every other read.
 *
 * The copy uses the async Clipboard API with no fallback: this runs in a webview PM controls, on a
 * user gesture, over a same-origin page — the conditions the API requires. A failure is reported in
 * place rather than silently, since "I clicked Copy and pasted the old thing" is the one outcome
 * worth protecting against.
 *
 * The panel is portalled to the end of the page, so the keys put it back after its caret: opened from
 * the keyboard it takes focus, Tab or ↓ goes into it from the caret, and Tab out of it closes it.
 */
function OpenSourceButton({
  docId,
  location,
  label,
  isLocal,
}: {
  docId: number;
  location: string;
  label: string;
  isLocal: boolean;
}) {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const caretRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Opened from the keyboard, the panel takes focus; opened by the pointer, the caret keeps it.
  const byKeyboard = useRef(false);
  return (
    <div className="flex items-stretch">
      <button
        type="button"
        onClick={() => void openSource(docId).catch(() => {})}
        className="rounded-l-[var(--radius-sm)] bg-accent px-2 py-1 text-xs text-accent-ink hover:brightness-110"
      >
        {label}
      </button>
      {/* The reader's body scrolls, so an ordinary panel is cut off on a narrow reader (#745). */}
      <Popover
        align="left"
        escapeClipping
        panelClassName="max-w-[24rem] p-2"
        ariaLabel={isLocal ? say("Full file path") : say("Full source address")}
        trigger={({ open, toggle }) => (
          <button
            ref={caretRef}
            type="button"
            onClick={(e) => {
              // WebKit doesn't focus a button it is clicked on, and the keys below need it to.
              e.currentTarget.focus();
              byKeyboard.current = e.detail === 0;
              toggle();
            }}
            onKeyDown={(e) => {
              if (open) intoPanel(e, panelRef.current);
            }}
            aria-expanded={open}
            aria-label={isLocal ? say("Show the full file path") : say("Show the full address")}
            title={isLocal ? say("Show the full file path") : say("Show the full address")}
            className="ml-px min-w-[var(--tap-min,24px)] rounded-r-[var(--radius-sm)] bg-accent px-1.5 py-1 text-xs text-accent-ink hover:brightness-110"
          >
            <span aria-hidden>▾</span>
          </button>
        )}
      >
        {({ close }) => (
          <div
            ref={panelRef}
            onKeyDown={(e) => outOfPanel(e, panelRef.current, caretRef.current, close)}
          >
            <p className="break-all text-xs text-ink2">{location}</p>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                autoFocus={byKeyboard.current}
                onClick={() => {
                  // `?.`, like every other clipboard call site here. `navigator.clipboard` is
                  // SecureContext-gated and PM is served over a custom scheme on macOS and Linux, so
                  // where it is absent an unguarded property access throws SYNCHRONOUSLY out of the
                  // handler — before any `.catch` exists — and the fallback message below, which is the
                  // whole reason the address is also selectable, would never appear.
                  if (!navigator.clipboard) {
                    setCopied("failed");
                    return;
                  }
                  navigator.clipboard
                    .writeText(location)
                    .then(() => setCopied("done"))
                    .catch(() => setCopied("failed"));
                }}
                className="rounded-[var(--radius-sm)] border border-ink4 px-2 py-1 text-xs text-ink2 hover:bg-surface"
              >
                {say("Copy")}
              </button>
              {copied === "done" && <span className="text-xs text-ink3">{say("Copied")}</span>}
              {copied === "failed" && (
                <span className="text-xs text-st-due">
                  {say("Couldn’t copy — select it above instead")}
                </span>
              )}
            </div>
          </div>
        )}
      </Popover>
    </div>
  );
}

/** The button that opens the real file or page of a document PM only has an index of. */
function SourceButton({ doc }: { doc: Document }) {
  // Where the button goes. The document carries its first copy's address, but a file kept in several
  // places is opened, and read, from one that is still there.
  const [place, setPlace] = useState<DocumentLocation | null>(null);
  useEffect(() => {
    let gone = false;
    setPlace(null);
    documentLocations(doc.id)
      .then((places) => {
        if (!gone) setPlace(placeToOpen(places));
      })
      .catch(() => {}); // The document's own address stands.
    return () => {
      gone = true;
    };
  }, [doc.id]);
  const address = place?.external_ref ?? doc.external_ref;
  const isLocal = (place?.source_id ?? doc.source_id)?.startsWith("local:") ?? false;
  if (!address) return null;
  return (
    <OpenSourceButton
      docId={doc.id}
      location={address}
      label={isLocal ? say("Show in folder") : say("Open source")}
      isLocal={isLocal}
    />
  );
}

/** Says that this isn't what the source has now. */
function CopyNote({ copy }: { copy: CopyInstead }) {
  const when = formatWhen(copy.kept_at);
  return (
    <p className="mb-3 text-xs text-ink3" role="status">
      {copy.gone
        ? say("This file isn’t at its source any more. This is PM’s copy from {when}.", { when })
        : say("PM can’t reach this file right now, so this is its copy from {when}.", { when })}
    </p>
  );
}

/** What PM keeps offline of an index-only document, when its source can't be read right now. */
function Summary({ body, fallbackReason }: { body: string; fallbackReason: string | null }) {
  return (
    <>
      <p className="text-xs text-ink3">
        {fallbackReason
          ? say(
              "PM couldn't fetch the full text right now — the source may be offline, removed, or need re-authorising. Showing the summary it keeps offline.",
            )
          : say("No offline summary is stored for this item.")}
      </p>
      {body && (
        <div className="mt-2">
          <Markdown picture={VaultPicture}>{body}</Markdown>
        </div>
      )}
    </>
  );
}

/** The chunk-boundary overlay: each leaf chunk's source slice as its own block, shaded by parent group,
 *  divided per leaf. Rendered Markdown by default; raw monospace source under dev mode — both draw the
 *  same tiled segments, so neither substrate shows the splitter's chunk overlap twice (`segmentByLeaves`
 *  clips it). A consequence worth knowing when reading the overlay: a heavily-overlapped chunk gets a
 *  shorter band, so band height is not a chunk-size cue. */
function ChunkOverlayView({
  body,
  spans,
  raw,
}: {
  body: string;
  spans: ChunkSpan[];
  raw: boolean;
}) {
  // Alignment + no-leaf handling now live upstream in `ChunkArea`, which only renders this once the
  // stored offsets are known to index `body` exactly and there is at least one leaf to draw.
  const segments = useMemo(() => segmentByLeaves(body, spans), [body, spans]);
  const shades = useMemo(() => shadeLeaves(segments), [segments]);
  const groupStarts = useMemo(() => parentGroupStarts(segments), [segments]);

  if (segments.length === 0) {
    return (
      <p className="text-sm text-ink3">{say("No chunk spans to display for this document.")}</p>
    );
  }

  return (
    <div className="overflow-hidden rounded-[var(--radius-sm)] border border-rule">
      {segments.map((seg, i) => (
        <div
          key={seg.chunkId}
          className={`px-2 py-1 ${
            i === 0
              ? ""
              : groupStarts.has(seg.chunkId)
                ? "border-t-2 border-border" // heavier divider between sibling parent groups
                : "border-t border-rule" // thin divider between leaves within a group
          } ${shades.get(seg.chunkId) === 1 ? "bg-accent-soft" : ""}`}
          // Zero-dep virtualization: off-screen chunk blocks skip layout/paint until scrolled near.
          style={
            {
              contentVisibility: "auto",
              containIntrinsicSize: "auto 3rem",
            } as CSSProperties
          }
          title={
            seg.parentId != null
              ? say("chunk #{ordinal} · parent {parentId}", {
                  ordinal: seg.ordinal,
                  parentId: seg.parentId,
                })
              : say("chunk #{ordinal} · no parent", { ordinal: seg.ordinal })
          }
        >
          {raw ? (
            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink3">
              {seg.text}
            </pre>
          ) : (
            <Markdown picture={VaultPicture}>{seg.text}</Markdown>
          )}
        </div>
      ))}
    </div>
  );
}

function StaleNote() {
  return (
    <div className="mb-3 rounded-[var(--radius-sm)] border border-border2 bg-surface px-3 py-2 text-xs text-ink3">
      {say(
        "These boundaries reflect the last index — the retrieval config has changed since. Rebuild to refresh the vault's chunks.",
      )}
    </div>
  );
}

function Placeholder({ type }: { type: string }) {
  return (
    <div className="rounded-[var(--radius-sm)] border border-dashed border-border2 p-4 text-sm text-ink3">
      {say("No reader for “{type}” documents yet.", { type })}
    </div>
  );
}
