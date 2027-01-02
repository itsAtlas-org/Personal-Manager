// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is inside the document editor, in its window or on its page (#1135, #1137): the title, the project and the dates, the text (as
// a page or as Markdown), and under it the toolbar beside Close and Save. The text and every write are the session's
// (lib/docEditor/session.ts); this shows them and asks the questions.
//
// Nothing typed is lost: Close, Escape, a press outside and "Open original" all come through `leave`, which
// has it written down first (lib/docEditor/drafts.ts). Only "Discard" throws it away.

import { deleteSelection } from "prosemirror-commands";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as pick } from "@tauri-apps/plugin-dialog";
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { apiOff } from "../../lib/docEditor/apiOff";
import {
  changePicture,
  closeLinkPanel,
  COMMANDS,
  formatState,
  insertPictures,
  linkTarget,
  openLinkPanel,
  pictureSelected,
  removeLink,
  setColour,
  setLink,
} from "../../lib/docEditor/editing";
import {
  plainColour,
  type PlainLink,
  plainLinkTarget,
  plainPictures,
  plainState,
  plainTable,
  removePlainLink,
  setPlainLink,
} from "../../lib/docEditor/plainEditing";
import {
  finding,
  goToSpot,
  type Query,
  replaceSpots,
  setQuery,
  spotAt,
  spotFrom,
  spotsIn,
} from "../../lib/docEditor/find";
import { type DocumentSession, noEngine } from "../../lib/docEditor/session";
import {
  beforeLosingText,
  closeEditor,
  discardTyped,
  editingSignIn,
  editorHoldsText,
  setEditorPlace,
  takeDrops,
  turnDocument,
  useEditorPlace,
  useUnsavedAsk,
} from "../../lib/docEditor/shown";
import { providerOf } from "../../lib/docEditor/keptEdit";
import { canTurn } from "../../lib/docEditor/turning";
import { useDocZoom } from "../../lib/docZoom";
import { isAnyDialogOpen } from "../../lib/useDialogLayer";
import { insertTable } from "../../lib/docEditor/tables";
import { addPictures, PICTURE_ENDINGS } from "../../lib/pictures";
import { IS_MAC, PLATFORM } from "../../lib/setupGuide";
import { stopSignInsFor } from "../../lib/signInPages";
import { LinkPanel } from "../calendar/edit/LinkPanel";
import { SignInWait } from "../SignInWait";
import { ZoomControl } from "../ZoomControl";
import { Button, Callout, ConfirmDialog, IconButton, Toggle, VisuallyHidden } from "../ui";
import { DocumentFacts, DocumentTitle } from "./DocumentFacts";
import { EngineNote } from "./EngineNote";
import { EditorToolbar, type ToolbarHandle, type ToolbarKey } from "./EditorToolbar";
import { FindPanel } from "./FindPanel";
import { PlaceIcon } from "./icons";
import { IntoView } from "./IntoView";
import { PicturePanel } from "./PicturePanel";
import { type PlainDocHandle, PlainDocEditor } from "./PlainDocEditor";
import { Refusal } from "./Refusal";
import { type RichDocHandle, RichDocEditor } from "./RichDocEditor";
import { SaveAsDialog } from "./SaveAsDialog";
import { openToolbarMenu } from "./toolbarMenus";
import { say, sayCount } from "../../kit/lib/words";

const NO_PICTURES = say("PM can't add a picture to this file. It can to documents written in PM.");

const TOO_LONG = say(
  "This is over 2 MB of text, which is the most PM can save in one document. Take some out, or move part of it to another document.",
);

/** What a save on its way has goes on without the window (`closeEditor`). */
function leave(session: DocumentSession): void {
  // Nothing is being written yet: the wait for the provider ends, and the text is asked about.
  if (session.permitting) stopSignInsFor(editingSignIn(session.permitting));
  beforeLosingText("close", closeEditor);
}

const ARIA_MOD = IS_MAC ? say("Meta") : say("Control");

/** What can be done about a page Markdown can't say (a `misread` notice). Changing it is the third. */
function MisreadChoices({ session, onLook }: { session: DocumentSession; onLook: () => void }) {
  return (
    <>
      <Button variant="secondary" size="xs" onClick={onLook}>
        {say("Look at the Markdown")}
      </Button>
      <Button variant="tertiary" size="xs" onClick={() => void session.save(true)}>
        {say("Save anyway")}
      </Button>
    </>
  );
}

interface Props {
  session: DocumentSession;
  /** The id the dialog is named by. */
  titleId: string;
  /** Filled with what Escape and a press outside the dialog should do. */
  closeRef: RefObject<(() => void) | null>;
  /** Show a document in the reader. */
  onRead: (id: number) => void;
}

export function DocumentEditor({ session, titleId, closeRef, onRead }: Props) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const editor = useRef<RichDocHandle>(null);
  const plain = useRef<PlainDocHandle>(null);
  const toolbar = useRef<ToolbarHandle>(null);
  // The text takes focus when the editor opens. After the Markdown switch, focus stays on the switch.
  const [switched, setSwitched] = useState(false);
  /** Said to a screen reader about the text itself, where nothing else would. `n` counts, so the same
   *  words twice ("Ticked", down a checklist) are another element, and said twice. */
  const [said, setSaid] = useState({ text: "", n: 0 });
  const saying = useCallback((text: string) => setSaid(({ n }) => ({ text, n: n + 1 })), []);
  const zoom = useDocZoom(session);
  const [savingAs, setSavingAs] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const page = useEditorPlace() === "page";
  /** "Discard changes?" is up (UnsavedQuestion). */
  const leaving = useUnsavedAsk() != null;

  const { rich, notice, saving } = session;
  const link = rich && linkTarget(rich.state);
  /** The same in the Markdown: where the cursor is, and what the link panel was opened on. It is about
   *  the text as it was then, so the next change to that closes it. */
  const [cursor, setCursor] = useState({ from: 0, to: 0 });
  const [asked, setAsked] = useState<{ at: PlainLink; of: string } | null>(null);
  const plainLink = !rich && asked?.of === session.plain ? asked.at : null;
  const linking = link != null || plainLink != null;
  // The box shows every line end as one character.
  const shownPlain = useMemo(() => session.plain.replace(/\r\n?/g, "\n"), [session.plain]);
  const richState = rich?.state;
  const now = useMemo(
    () => (richState ? formatState(richState) : plainState(shownPlain, cursor.from, cursor.to)),
    [richState, shownPlain, cursor],
  );
  /** Find and replace is open, with these words to start with; and what it looks for. `n` counts the
   *  openings: asked for again, it starts afresh. */
  const [search, setSearch] = useState<{ words: string; n: number } | null>(null);
  const [sought, setSought] = useState<Query>({ words: "", matchCase: false });
  const spots = useMemo(() => {
    if (!search) return [];
    return richState ? (finding.getState(richState)?.spots ?? []) : spotsIn(shownPlain, sought);
  }, [search, richState, shownPlain, sought]);
  const nth = spotAt(spots, richState ? richState.selection : cursor) + 1;
  const isNew = session.id == null;
  const title = session.shownTitle;
  const busy = saving != null || session.reloading;

  useLayoutEffect(() => {
    closeRef.current = () => leave(session);
    return () => {
      closeRef.current = null;
    };
  }, [closeRef, session]);

  // A reload of the page itself, where the engine asks for us.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (editorHoldsText()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const asking = savingAs || reloading || discarding || leaving;
  // Going on with the document means going on in its text. A question gives focus back to whatever had
  // it, which can be outside the editor (a press on the window's own Close takes it there) or a button
  // that has gone with what it was about (Reload, "Set it up now"), and then focus is on nothing, or on
  // the frame.
  const engine = session.engine.state;
  const settled = useRef({ asking, notice, engine });
  useEffect(() => {
    const was = settled.current;
    settled.current = { asking, notice, engine };
    if (asking) return;
    if (was.asking === asking && was.notice === notice && was.engine === engine) return;
    const dialog = document.getElementById(titleId)?.closest("[role=dialog], [data-editor-page]");
    const at = document.activeElement;
    if (at === dialog || !dialog?.contains(at)) (editor.current ?? plain.current)?.focus();
  }, [asking, notice, engine, titleId]);

  const { holdsPictures } = session;
  /** Why a picture wasn't added. */
  const [refused, setRefused] = useState<string | null>(null);
  const picture = rich && pictureSelected(rich.state);

  /** Put these where the cursor is, once the vault has them. */
  async function addThem(from: readonly (Blob | string)[]) {
    if (!from.length) return;
    setRefused(null);
    if (!holdsPictures) {
      setRefused(NO_PICTURES);
      return;
    }
    const added = await addPictures(from);
    setRefused(added.refused);
    if (!added.names.length) return;
    if (session.rich) editor.current?.run(insertPictures(added.names));
    else plain.current?.run((_text, from, to) => plainPictures(from, to, added.names));
    saying(sayCount(added.names.length, "Picture added", "{n} pictures added"));
  }
  async function choosePictures() {
    const chosen = await pick({
      multiple: true,
      filters: [{ name: say("Pictures"), extensions: PICTURE_ENDINGS }],
    }).catch(() => null);
    if (chosen?.length) await addThem(chosen);
    else (editor.current ?? plain.current)?.focus();
  }

  // Files dropped on the window. Tauri has them, and the page never hears of them.
  const taking = holdsPictures && !asking;
  const onDropped = useEffectEvent((paths: string[], at: { x: number; y: number }) => {
    if (!taking || !paths.length) return;
    // Only Windows counts in the screen's own pixels.
    const scale = PLATFORM === "windows" ? window.devicePixelRatio : 1;
    editor.current?.cursorAt(at.x / scale, at.y / scale);
    void addThem(paths);
  });
  useEffect(() => {
    takeDrops(taking);
    return () => takeDrops(false);
  }, [taking]);
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "drop") onDropped(payload.paths, payload.position);
    });
    return () => void unlisten.then((stop) => stop());
  }, []);

  const canSave = session.canSave;
  // Nothing to make a document of yet.
  const nothing = isNew && session.empty();
  const mayCreate = !session.tooLong && !nothing;
  const maySave = mayCreate && !session.nameTooLong;

  const saveAs = useCallback(() => {
    if (mayCreate && session.saving == null) setSavingAs(true);
  }, [mayCreate, session]);
  const save = useCallback(() => {
    if (!canSave) saveAs();
    else if (maySave) void session.save();
  }, [canSave, maySave, saveAs, session]);

  const openFind = useCallback(() => {
    const { rich } = session;
    let words = "";
    if (rich) {
      const { from, to, $from, $to } = rich.state.selection;
      if ($from.sameParent($to)) words = rich.state.doc.textBetween(from, to);
    } else {
      plain.current?.run((all, from, to) => {
        words = all.slice(from, to);
        return null;
      });
    }
    // Words over several lines are a passage to work on, not something to look for.
    if (words.includes("\n")) words = "";
    setSearch((was) => ({ words, n: (was?.n ?? 0) + 1 }));
  }, [session]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.shiftKey || e.key.toLowerCase() !== "f" || asking) return;
      // On a page, another dialog can be over it.
      if (page && isAnyDialogOpen()) return;
      // Never the browser's own, which would look through the whole window.
      e.preventDefault();
      if (!e.repeat) openFind();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asking, openFind, page]);

  // On the window: a press on the dialog's own background leaves focus outside this component.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.key.toLowerCase() !== "s") return;
      // Never the browser's own Save, also while a question is up.
      e.preventDefault();
      if (e.repeat || asking || (page && isAnyDialogOpen())) return;
      // A new document is one to begin with.
      if (!e.shiftKey || session.id == null) save();
      else saveAs();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asking, page, save, saveAs, session]);

  function toggleLink() {
    if (rich) editor.current?.run(link ? closeLinkPanel : openLinkPanel);
    else if (plainLink) closeLink();
    else {
      plain.current?.run((text, from, to) => {
        const can = plainState(text, from, to).canLink;
        if (can) setAsked({ at: plainLinkTarget(text, from, to), of: session.plain });
        return null;
      });
    }
  }
  function closeLink() {
    setAsked(null);
    if (rich) editor.current?.run(closeLinkPanel);
    else plain.current?.focus();
  }

  function look(to: Query) {
    setSought(to);
    if (rich) {
      editor.current?.apply(setQuery(to));
      editor.current?.apply(goToSpot(0));
    } else {
      const spot = spotFrom(spotsIn(shownPlain, to), cursor, 0);
      if (spot) plain.current?.show(spot);
    }
  }
  // A page put in the place of the one that was looked through (Reload) is looked through too.
  const unlooked = search != null && rich != null && finding.getState(rich.state) == null;
  useEffect(() => {
    if (unlooked) editor.current?.apply(setQuery(sought));
  }, [unlooked, sought]);
  function goTo(dir: 1 | -1) {
    if (rich) editor.current?.apply(goToSpot(dir));
    else {
      const spot = spotFrom(spots, cursor, dir);
      if (spot) plain.current?.show(spot);
    }
  }
  function replace(words: string, all: boolean) {
    if (rich) {
      editor.current?.apply(replaceSpots(words, all));
      if (!all) editor.current?.apply(goToSpot(0));
      return;
    }
    const at = all ? spots : spots.slice(nth - 1, nth);
    if (!at.length) return;
    const [from, to] = [at[0].from, at[at.length - 1].to];
    let insert = "";
    let done = from;
    for (const s of at) {
      insert += shownPlain.slice(done, s.from) + words;
      done = s.to;
    }
    const end = from + insert.length;
    plain.current?.put({ from, to, insert, select: [end, end] });
    if (all) return;
    const after = shownPlain.slice(0, from) + insert + shownPlain.slice(to);
    const next = spotFrom(spotsIn(after, sought), { from: end, to: end }, 0);
    if (next) plain.current?.show(next);
  }
  function closeFind() {
    setSearch(null);
    if (rich) editor.current?.run(setQuery(null));
    else plain.current?.focus();
  }

  function press(key: ToolbarKey, button: HTMLElement) {
    if (key === "link") toggleLink();
    else if (key === "find") {
      if (search) closeFind();
      else openFind();
    } else if (key === "styles" || key === "colour" || key === "highlight" || key === "side") {
      openToolbarMenu(key, button, now, {
        format: (what) => (rich ? editor.current?.run(COMMANDS[what]) : plain.current?.press(what)),
        colour: (which, colour) =>
          rich
            ? editor.current?.run(setColour(which, colour))
            : plain.current?.run((text, from, to) => plainColour(text, from, to, which, colour)),
      });
    } else if (key === "picture") void choosePictures();
    else if (key === "table") editor.current?.tableMenu(button);
    else if (rich) editor.current?.run(COMMANDS[key]);
    else plain.current?.press(key);
  }

  function addTable(cols: number, rows: number) {
    if (rich) editor.current?.run(insertTable(cols, rows));
    else plain.current?.run((text, _from, to) => plainTable(text, to, cols, rows));
  }

  const toText = () => (editor.current ?? plain.current)?.focus();

  function showMarkdown(on: boolean) {
    if (link) editor.current?.run(closeLinkPanel);
    setAsked(null);
    if (search) closeFind();
    setCursor({ from: 0, to: 0 });
    session.showMarkdown(on);
  }

  /** The file becomes a document of PM's, with what was typed: that is saved first. */
  async function turn() {
    if (session.dirty()) {
      await session.save();
      if (session.dirty() || !session.landed) return;
    }
    const { row } = session;
    closeEditor();
    if (row) await turnDocument(row, "editor");
  }

  const status =
    saving != null
      ? say("Saving…")
      : session.reloading
        ? say("Reloading…")
        : session.tooLong
          ? TOO_LONG
          : notice
            ? (apiOff(notice.text)?.words ?? notice.text)
            : (session.plainOnly ?? "");
  // "Saved" alone is said at the top.
  const told = notice?.kind === "saved" && notice.text !== "Saved" ? notice : null;
  // The engine's own note says this one, and has the way out of it.
  const warning =
    notice && notice.kind !== "saved" && !(engine !== "ready" && noEngine(notice)) ? notice : null;

  return (
    <>
      <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-3">
        <div className="min-w-0 flex-1" data-help="document-editor-title">
          <DocumentTitle session={session} titleId={titleId} onEnter={toText} />
          <DocumentFacts session={session} cursor={cursor} />
        </div>
        <div className="flex shrink-0 items-center gap-2" data-help="document-editor-markdown">
          <div className="mr-2" data-help="document-editor-zoom">
            <ZoomControl zoom={zoom.zoom} setZoom={zoom.setZoom} />
          </div>
          {session.elsewhere && canTurn(session.policy.elsewhere) && (
            <Button
              variant="secondary"
              size="xs"
              data-help="document-turn"
              disabled={busy}
              onClick={() => void turn()}
            >
              {say("Turn into a PM document…")}
            </Button>
          )}
          {!session.elsewhere && !session.onlyText && (
            <>
              <span id={`${titleId}-md`} className="text-sm text-ink3">
                {say("Markdown")}
              </span>
              <Toggle
                aria-labelledby={`${titleId}-md`}
                checked={!rich}
                disabled={session.longText}
                title={session.longText ? (session.plainOnly ?? undefined) : undefined}
                onChange={(on) => {
                  setSwitched(true);
                  showMarkdown(on);
                }}
              />
            </>
          )}
          <IconButton
            label={page ? say("Show in a window") : say("Full page")}
            variant="subtle"
            className="ml-2"
            data-help="document-editor-place"
            onClick={() => setEditorPlace(page ? "window" : "page")}
          >
            <PlaceIcon page={page} />
          </IconButton>
          <IconButton label={say("Close")} variant="subtle" onClick={() => leave(session)}>
            ✕
          </IconButton>
        </div>
      </div>

      {/* The text takes what is left and scrolls. In a window too small for that this scrolls instead,
          with room kept for the text, so the title and Save are always in view. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {(session.plainOnly ?? session.note) && (
          <p className="shrink-0 border-b border-border px-5 py-2 text-xs text-ink3">
            {session.plainOnly ?? session.note}
          </p>
        )}
        {session.resumed && session.dirty() && (
          <p className="shrink-0 border-b border-border px-5 py-2 text-xs text-ink2">
            {session.why ??
              (isNew
                ? say("You typed this before and didn’t save it yet.")
                : say(
                    "This has what you typed before and didn’t save. The saved document is still without it.",
                  ))}
          </p>
        )}

        {rich ? (
          <div
            ref={zoom.scroller}
            className="min-h-40 flex-1 overflow-auto"
            style={{ "--pm-zoom": zoom.zoom } as CSSProperties}
            data-help="document-editor"
          >
            <RichDocEditor
              ref={editor}
              session={session}
              label={title}
              autoFocus={!switched}
              onToolbar={() => toolbar.current?.focus()}
              onLink={() => editor.current?.run(openLinkPanel)}
              onPictures={(pasted) => void pasted.then(addThem)}
              onSay={saying}
            />
          </div>
        ) : (
          <div ref={zoom.scroller} className="flex min-h-40 flex-1 p-3" data-help="document-editor">
            <PlainDocEditor
              ref={plain}
              session={session}
              label={session.onlyText ? title : say("{title}, as Markdown", { title })}
              autoFocus={!switched}
              onToolbar={() => toolbar.current?.focus()}
              onLink={toggleLink}
              onPictures={(pasted) => void pasted.then(addThem)}
              zoom={zoom.zoom}
              found={spots.length ? { text: shownPlain, spots, now: nth - 1 } : null}
              onSelect={(from, to) =>
                setCursor((was) => (was.from === from && was.to === to ? was : { from, to }))
              }
            />
          </div>
        )}

        {session.permitting && (
          <div className="shrink-0 border-t border-border px-5 py-3">
            <SignInWait
              label={editingSignIn(session.permitting)}
              provider={providerOf(session.permitting)}
              onCancel={() => stopSignInsFor(editingSignIn(session.permitting!))}
            />
          </div>
        )}

        {refused && (
          <div className="shrink-0 border-t border-border px-5 py-3">
            <IntoView when={refused}>
              <Callout tone="warning" body="ink" className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 basis-64">{refused}</span>
                <Button variant="tertiary" size="xs" onClick={() => setRefused(null)}>
                  {say("Dismiss")}
                </Button>
              </Callout>
            </IntoView>
          </div>
        )}

        {(session.tooLong || warning || engine !== "ready") && (
          <div className="flex shrink-0 flex-col gap-2 border-t border-border px-5 py-3">
            <EngineNote session={session} />
            {session.tooLong && (
              <IntoView>
                <Callout live={false}>{TOO_LONG}</Callout>
              </IntoView>
            )}
            {warning && (
              <IntoView when={warning}>
                {/* The status line below says it to a screen reader. */}
                <Callout
                  tone={warning.kind === "failed" ? "danger" : "warning"}
                  body="ink"
                  live={false}
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="min-w-0 flex-1 basis-64">
                    <Refusal text={warning.text} />
                  </span>
                  {(warning.kind === "kept" ||
                    (warning.kind === "refused" &&
                      ["stale", "gone", "not_editable"].includes(warning.because))) && (
                    <Button variant="secondary" size="xs" onClick={() => setSavingAs(true)}>
                      {say("Save as…")}
                    </Button>
                  )}
                  {warning.kind === "refused" && warning.because === "stale" && (
                    <Button
                      variant="tertiary"
                      size="xs"
                      onClick={() => (session.dirty() ? setReloading(true) : void session.reload())}
                    >
                      {say("Reload…")}
                    </Button>
                  )}
                  {warning.kind === "refused" && warning.because === "looks_different" && (
                    <Button variant="secondary" size="xs" onClick={() => void session.save(true)}>
                      {say("Save anyway")}
                    </Button>
                  )}
                  {warning.kind === "refused" && warning.because === "needs_permission" && (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => void session.allowAndSave()}
                    >
                      {say("Ask, then save")}
                    </Button>
                  )}
                  {warning.kind === "misread" && (
                    <MisreadChoices session={session} onLook={() => showMarkdown(true)} />
                  )}
                </Callout>
              </IntoView>
            )}
          </div>
        )}
      </div>

      <VisuallyHidden role="status" aria-live="polite">
        {status}
      </VisuallyHidden>
      <VisuallyHidden aria-live="polite">
        <span key={said.n}>{said.text}</span>
      </VisuallyHidden>

      {linking && (
        <div className="shrink-0 border-t border-border px-5 py-2">
          <div className="max-w-md">
            {link ? (
              <LinkPanel
                key={link.n}
                text={link.text}
                href={(link.old?.attrs.href as string | undefined) ?? ""}
                editing={link.old != null}
                // An address left as it was stays, whatever kind it is.
                keep={(href) => href}
                onApply={(words, href) => editor.current?.run(setLink(words, href))}
                onRemove={() => editor.current?.run(removeLink)}
                onCancel={closeLink}
              />
            ) : (
              <LinkPanel
                key={`${plainLink!.from}-${plainLink!.to}`}
                text={plainLink!.text}
                href={plainLink!.href}
                editing={plainLink!.href !== ""}
                keep={(href) => href}
                onApply={(words, href) =>
                  plain.current?.run(() => setPlainLink(plainLink!, words, href))
                }
                onRemove={() => plain.current?.run(() => removePlainLink(plainLink!))}
                onCancel={closeLink}
              />
            )}
          </div>
        </div>
      )}

      {picture && !link && (
        <PicturePanel
          key={`${picture.pos} ${picture.node.attrs.name}`}
          alt={picture.node.attrs.alt as string}
          width={picture.node.attrs.width as number | null}
          onAlt={(alt, more) => editor.current?.apply(changePicture({ alt }, more))}
          onWidth={(width) => editor.current?.run(changePicture({ width }))}
          onDelete={() => editor.current?.run(deleteSelection)}
          onLeave={toText}
        />
      )}

      {search && (
        <FindPanel
          key={search.n}
          words={search.words}
          count={spots.length}
          nth={nth}
          onQuery={look}
          onGo={goTo}
          onReplace={replace}
          onClose={closeFind}
        />
      )}

      {told && (
        <div className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-2 text-sm text-ink3">
          <span aria-hidden="true" className="min-w-0">
            {told.text}
          </span>
          {told.original && (
            <Button
              variant="tertiary"
              size="xs"
              className="shrink-0 whitespace-nowrap"
              title={told.original.title}
              onClick={() => {
                const { id } = told.original!;
                beforeLosingText("close", () => {
                  closeEditor();
                  onRead(id);
                });
              }}
            >
              {say("Open original")}
            </Button>
          )}
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-5 py-3">
        <div className="min-w-0 flex-1 basis-80">
          <EditorToolbar
            ref={toolbar}
            set={session.onlyText ? "words" : "all"}
            pictures={holdsPictures}
            now={now}
            linking={linking}
            finding={search != null}
            onPress={press}
            onTable={addTable}
            onLeave={toText}
          />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2" data-help="document-editor-save">
          {session.dirty() && (
            <Button
              variant="tertiary"
              aria-disabled={busy || undefined}
              onClick={() => !busy && setDiscarding(true)}
            >
              {say("Discard…")}
            </Button>
          )}
          <Button variant="tertiary" onClick={() => leave(session)}>
            {say("Close")}
          </Button>
          {!isNew && !session.elsewhere && (
            <Button
              variant={canSave ? "secondary" : "primary"}
              aria-keyshortcuts={`${ARIA_MOD}+Shift+S`}
              disabled={!mayCreate}
              onClick={saveAs}
            >
              {say("Save as…")}
            </Button>
          )}
          {canSave && (
            // While it saves it is only `aria-disabled`, so it keeps the focus of whoever pressed it; the
            // session itself refuses a second save.
            <Button
              variant="primary"
              aria-keyshortcuts={`${ARIA_MOD}+S`}
              aria-disabled={busy || undefined}
              disabled={!maySave}
              onClick={save}
            >
              {saving != null && !savingAs ? say("Saving…") : say("Save")}
            </Button>
          )}
        </div>
      </div>

      {savingAs && <SaveAsDialog session={session} onClose={() => setSavingAs(false)} />}
      <ConfirmDialog
        open={discarding}
        title={say("Discard what you typed?")}
        confirmLabel={say("Discard")}
        cancelLabel={say("Keep it")}
        danger
        initialFocus="cancel"
        onConfirm={() => {
          setDiscarding(false);
          discardTyped();
        }}
        onClose={() => setDiscarding(false)}
      >
        {isNew
          ? say("“{title}” was never saved, so nothing is left of it after this.", { title })
          : say("“{title}” stays as it was last saved. What you typed after that is lost.", {
              title,
            })}
      </ConfirmDialog>
      <ConfirmDialog
        open={reloading}
        title={say("Reload this document?")}
        confirmLabel={say("Reload")}
        cancelLabel={say("Keep my text")}
        danger
        initialFocus="cancel"
        onConfirm={() => {
          setReloading(false);
          void session.reload();
        }}
        onClose={() => setReloading(false)}
      >
        {say(
          "PM will show the document as it is now, and what you’ve typed here since you last saved will be lost. To keep it, use Save as first.",
        )}
      </ConfirmDialog>
    </>
  );
}
