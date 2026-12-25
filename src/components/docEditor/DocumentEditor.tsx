// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is inside the document editor's dialog (#1135): the title, the toolbar, the text (as a page or as
// Markdown) and the footer that saves it. The text and every write are the session's
// (lib/docEditor/session.ts); this shows them and asks the questions.
//
// Nothing typed is lost without being asked about: Close, Escape, a press outside and "Open original" all
// come through `leave`. The question itself is UnsavedQuestion's, which a quit asks too.

import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  closeLinkPanel,
  COMMANDS,
  linkTarget,
  newTable,
  openLinkPanel,
  removeLink,
  setLink,
} from "../../lib/docEditor/editing";
import { type DocumentSession, noEngine } from "../../lib/docEditor/session";
import {
  beforeLosingText,
  closeEditor,
  editorHoldsText,
  useUnsavedAsk,
} from "../../lib/docEditor/shown";
import { IS_MAC } from "../../lib/setupGuide";
import { LinkPanel } from "../calendar/edit/LinkPanel";
import {
  Button,
  Callout,
  ConfirmDialog,
  IconButton,
  Textarea,
  Toggle,
  VisuallyHidden,
} from "../ui";
import { EngineNote } from "./EngineNote";
import { EditorToolbar, type ToolbarHandle, type ToolbarKey } from "./EditorToolbar";
import { IntoView } from "./IntoView";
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
  const plain = useRef<HTMLTextAreaElement>(null);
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
  const isNew = session.id == null;
  const title = isNew ? "New document" : session.title;
  const dirty = session.dirty();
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

  const save = useCallback(() => {
    if (canSave) void session.save();
    else if (mayCreate && session.saving == null) setSavingAs(true);
  }, [canSave, mayCreate, session]);

  // On the window: a press on the dialog's own background leaves focus outside this component.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey || e.key.toLowerCase() !== "s") return;
      // Never the browser's own Save, also while a question is up.
      e.preventDefault();
      if (e.repeat || asking) return;
      if (!e.shiftKey) save();
      else if (mayCreate && session.saving == null) setSavingAs(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asking, save, mayCreate, session]);

  function press(key: ToolbarKey, button: HTMLElement) {
    if (key === "link") {
      editor.current?.run(link ? closeLinkPanel : openLinkPanel);
    } else if (key === "table") {
      if (button.getAttribute("aria-haspopup") === "menu") editor.current?.tableMenu(button);
      else editor.current?.run(newTable);
    } else editor.current?.run(COMMANDS[key]);
  }

  function showMarkdown(on: boolean) {
    if (link) editor.current?.run(closeLinkPanel);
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
  // The engine's own note says this one, and has the way out of it.
  const warning =
    notice && notice.kind !== "saved" && !(engine !== "ready" && noEngine(notice)) ? notice : null;

  return (
    <>
      <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-3">
        <div className="min-w-0 flex-1">
          <h1
            id={titleId}
            className="truncate font-head text-lg font-semibold text-ink"
            title={title}
          >
            {title}
          </h1>
          <p className="text-xs text-ink4">
            {dirty ? "Not saved yet" : isNew ? "Nothing written yet" : "Saved"}
            {session.policy.reason && ` · ${session.policy.reason}`}
          </p>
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
        {rich ? (
          <div className="shrink-0 border-b border-border px-5 py-2">
            <EditorToolbar
              ref={toolbar}
              state={rich.state}
              linking={link != null}
              onPress={press}
              onLeave={() => editor.current?.focus()}
            />
            {link && (
              <div className="mt-2 max-w-md">
                <LinkPanel
                  key={link.n}
                  text={link.text}
                  href={(link.old?.attrs.href as string | undefined) ?? ""}
                  editing={link.old != null}
                  // An address left as it was stays, whatever kind it is.
                  keep={(href) => href}
                  onApply={(words, href) => editor.current?.run(setLink(words, href))}
                  onRemove={() => editor.current?.run(removeLink)}
                  onCancel={() => editor.current?.run(closeLinkPanel)}
                />
              </div>
            )}
          </div>
        ) : (
          session.plainOnly && (
            <p className="shrink-0 border-b border-border px-5 py-2 text-xs text-ink4">
              {session.plainOnly}
            </p>
          )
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
            <Textarea
              ref={plain}
              aria-label={`${title}, as Markdown`}
              autoFocus={!switched}
              spellCheck
              className="h-full font-mono"
              value={session.plain}
              onChange={(e) => session.setPlain(e.target.value)}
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

      <div
        className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-5 py-3"
        data-help="document-editor-save"
      >
        <VisuallyHidden role="status" aria-live="polite">
          {wait ? STILL_SAVING : status}
        </VisuallyHidden>
        <VisuallyHidden aria-live="polite">
          <span key={said.n}>{said.text}</span>
        </VisuallyHidden>
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-ink3">
          {wait ? (
            <span aria-hidden="true">{STILL_SAVING}</span>
          ) : (
            notice?.kind === "saved" && (
              <span aria-hidden="true" className="min-w-0">
                {notice.text}
              </span>
            )
          )}
          {notice?.kind === "saved" && notice.original && (
            <Button
              variant="tertiary"
              size="xs"
              className="shrink-0 whitespace-nowrap"
              title={notice.original.title}
              onClick={() => {
                const { id } = notice.original!;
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
        <Button variant="tertiary" onClick={() => leave(closeEditor)}>
          Close
        </Button>
        {!isNew && (
          <Button
            variant={canSave ? "secondary" : "primary"}
            aria-keyshortcuts={`${ARIA_MOD}+Shift+S`}
            disabled={!mayCreate}
            onClick={() => {
              if (!busy) setSavingAs(true);
            }}
          >
            Save as…
          </Button>
        )}
        {(canSave || isNew) && (
          // While it saves it is only `aria-disabled`, so it keeps the focus of whoever pressed it; the
          // session itself refuses a second save.
          <Button
            variant="primary"
            aria-keyshortcuts={`${ARIA_MOD}+S`}
            aria-disabled={busy || undefined}
            disabled={!mayCreate}
            onClick={save}
          >
            {saving === "save" ? "Saving…" : isNew ? "Save…" : "Save"}
          </Button>
        )}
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
