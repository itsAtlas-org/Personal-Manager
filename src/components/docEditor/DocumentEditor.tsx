// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is inside the document editor's dialog (#1135): the title, the project and the dates, the text (as
// a page or as Markdown), and under it the toolbar beside Close and Save. The text and every write are the session's
// (lib/docEditor/session.ts); this shows them and asks the questions.
//
// Nothing typed is lost without being asked about: Close, Escape, a press outside and "Open original" all
// come through `leave`. The question itself is UnsavedQuestion's, which a quit asks too.

import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  closeLinkPanel,
  COMMANDS,
  formatState,
  linkTarget,
  openLinkPanel,
  removeLink,
  setLink,
} from "../../lib/docEditor/editing";
import {
  type PlainLink,
  plainLinkTarget,
  plainState,
  plainTable,
  removePlainLink,
  setPlainLink,
} from "../../lib/docEditor/plainEditing";
import { type DocumentSession, noEngine } from "../../lib/docEditor/session";
import {
  beforeLosingText,
  closeEditor,
  editorHoldsText,
  useUnsavedAsk,
} from "../../lib/docEditor/shown";
import { insertTable } from "../../lib/docEditor/tables";
import { IS_MAC } from "../../lib/setupGuide";
import { LinkPanel } from "../calendar/edit/LinkPanel";
import { Button, Callout, ConfirmDialog, IconButton, Toggle, VisuallyHidden } from "../ui";
import { DocumentFacts, DocumentTitle } from "./DocumentFacts";
import { EngineNote } from "./EngineNote";
import { EditorToolbar, type ToolbarHandle, type ToolbarKey } from "./EditorToolbar";
import { IntoView } from "./IntoView";
import { type PlainDocHandle, PlainDocEditor } from "./PlainDocEditor";
import { type RichDocHandle, RichDocEditor } from "./RichDocEditor";
import { SaveAsDialog } from "./SaveAsDialog";

const TOO_LONG =
  "This is over 2 MB of text, which is the most PM can save in one document. Take some out, or move part of it to another document.";
const STILL_SAVING = "PM is still saving this. Try again in a moment.";

const ARIA_MOD = IS_MAC ? "Meta" : "Control";

/** What can be done about a page Markdown can't say (a `misread` notice). Changing it is the third. */
function MisreadChoices({ session, onLook }: { session: DocumentSession; onLook: () => void }) {
  return (
    <>
      <Button variant="secondary" size="xs" onClick={onLook}>
        Look at the Markdown
      </Button>
      <Button variant="tertiary" size="xs" onClick={() => void session.save(true)}>
        Save anyway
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
  const say = useCallback((text: string) => setSaid(({ n }) => ({ text, n: n + 1 })), []);
  const [savingAs, setSavingAs] = useState(false);
  const [reloading, setReloading] = useState(false);
  /** "Discard changes?" is up (UnsavedQuestion). */
  const leaving = useUnsavedAsk() != null;
  const [wait, setWait] = useState(false);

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
  const isNew = session.id == null;
  const title = session.shownTitle;
  const busy = saving != null || session.reloading;

  useEffect(() => {
    if (!busy) setWait(false);
  }, [busy]);

  const leave = useCallback(
    (then: () => void) => {
      if (session.saving != null) setWait(true);
      else beforeLosingText("close", then);
    },
    [session],
  );

  useLayoutEffect(() => {
    closeRef.current = () => leave(closeEditor);
    return () => {
      closeRef.current = null;
    };
  }, [closeRef, leave]);

  // A reload of the page itself, where the engine asks for us.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (editorHoldsText()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const asking = savingAs || reloading || leaving;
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
    const dialog = document.getElementById(titleId)?.closest("[role=dialog]");
    const at = document.activeElement;
    if (at === dialog || !dialog?.contains(at)) (editor.current ?? plain.current)?.focus();
  }, [asking, notice, engine, titleId]);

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

  // On the window: a press on the dialog's own background leaves focus outside this component.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.key.toLowerCase() !== "s") return;
      // Never the browser's own Save, also while a question is up.
      e.preventDefault();
      if (e.repeat || asking) return;
      // A new document is one to begin with.
      if (!e.shiftKey || session.id == null) save();
      else saveAs();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asking, save, saveAs, session]);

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

  function press(key: ToolbarKey, button: HTMLElement) {
    if (key === "link") toggleLink();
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
    setCursor({ from: 0, to: 0 });
    session.showMarkdown(on);
  }

  const status =
    saving != null
      ? "Saving…"
      : session.reloading
        ? "Reloading…"
        : session.tooLong
          ? TOO_LONG
          : (notice?.text ?? session.plainOnly ?? "");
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
          <DocumentFacts session={session} />
        </div>
        <div className="flex shrink-0 items-center gap-2" data-help="document-editor-markdown">
          <span id={`${titleId}-md`} className="text-sm text-ink3">
            Markdown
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
          <IconButton
            label="Close"
            variant="subtle"
            className="ml-2"
            onClick={() => leave(closeEditor)}
          >
            ✕
          </IconButton>
        </div>
      </div>

      {/* The text takes what is left and scrolls. In a window too small for that this scrolls instead,
          with room kept for the text, so the title and Save are always in view. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {session.plainOnly && (
          <p className="shrink-0 border-b border-border px-5 py-2 text-xs text-ink3">
            {session.plainOnly}
          </p>
        )}

        {rich ? (
          <div className="min-h-40 flex-1 overflow-auto" data-help="document-editor">
            <RichDocEditor
              ref={editor}
              session={session}
              label={title}
              autoFocus={!switched}
              onToolbar={() => toolbar.current?.focus()}
              onLink={() => editor.current?.run(openLinkPanel)}
              onSay={say}
            />
          </div>
        ) : (
          <div className="flex min-h-40 flex-1 p-3" data-help="document-editor">
            <PlainDocEditor
              ref={plain}
              session={session}
              label={`${title}, as Markdown`}
              autoFocus={!switched}
              onToolbar={() => toolbar.current?.focus()}
              onLink={toggleLink}
              onSelect={(from, to) =>
                setCursor((was) => (was.from === from && was.to === to ? was : { from, to }))
              }
            />
          </div>
        )}

        {(session.tooLong || warning || engine !== "ready") && (
          <div className="flex shrink-0 flex-col gap-2 border-t border-border px-5 py-3">
            <EngineNote session={session} />
            {session.tooLong && (
              <IntoView>
                <Callout tone="warning" body="ink">
                  {TOO_LONG}
                </Callout>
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
                  <span className="min-w-0 flex-1 basis-64">{warning.text}</span>
                  {warning.kind === "refused" &&
                    ["stale", "gone", "not_editable"].includes(warning.because) && (
                      <Button variant="secondary" size="xs" onClick={() => setSavingAs(true)}>
                        Save as…
                      </Button>
                    )}
                  {warning.kind === "refused" && warning.because === "stale" && (
                    <Button
                      variant="tertiary"
                      size="xs"
                      onClick={() => (session.dirty() ? setReloading(true) : void session.reload())}
                    >
                      Reload…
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
        {wait ? STILL_SAVING : status}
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

      {(wait || told) && (
        <div className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-2 text-sm text-ink3">
          <span aria-hidden="true" className="min-w-0">
            {wait ? STILL_SAVING : told!.text}
          </span>
          {told?.original && (
            <Button
              variant="tertiary"
              size="xs"
              className="shrink-0 whitespace-nowrap"
              title={told.original.title}
              onClick={() => {
                const { id } = told.original!;
                leave(() => {
                  closeEditor();
                  onRead(id);
                });
              }}
            >
              Open original
            </Button>
          )}
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-5 py-3">
        <div className="min-w-0 flex-1 basis-80">
          <EditorToolbar
            ref={toolbar}
            now={now}
            linking={linking}
            onPress={press}
            onTable={addTable}
            onLeave={toText}
          />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2" data-help="document-editor-save">
          <Button variant="tertiary" onClick={() => leave(closeEditor)}>
            Close
          </Button>
          {!isNew && (
            <Button
              variant={canSave ? "secondary" : "primary"}
              aria-keyshortcuts={`${ARIA_MOD}+Shift+S`}
              disabled={!mayCreate}
              onClick={saveAs}
            >
              Save as…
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
              {saving != null && !savingAs ? "Saving…" : "Save"}
            </Button>
          )}
        </div>
      </div>

      {savingAs && <SaveAsDialog session={session} onClose={() => setSavingAs(false)} />}
      <ConfirmDialog
        open={reloading}
        title="Reload this document?"
        confirmLabel="Reload"
        cancelLabel="Keep my text"
        danger
        initialFocus="cancel"
        onConfirm={() => {
          setReloading(false);
          void session.reload();
        }}
        onClose={() => setReloading(false)}
      >
        PM will show the document as it is now, and what you’ve typed here since you last saved will
        be lost. To keep it, use Save as first.
      </ConfirmDialog>
    </>
  );
}
