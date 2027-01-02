// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's page: ProseMirror's view over the session's state (#1135). Forked from the
// Pinboard's RichNoteEditor. The text, its history and what was last saved live in the session
// (lib/docEditor/session.ts), so this can be unmounted and mounted again without losing a key press.
//
// The clipboard's HTML never reaches ProseMirror (INVARIANTS.md I-23): `paste`, a `drop` from
// elsewhere, and any `beforeinput` that brings one without the other are all taken over here, and
// lib/docEditor/clipboard.ts says what they put in the document.

import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import type { Node as PMNode } from "prosemirror-model";
import {
  type Command,
  type EditorState,
  NodeSelection,
  Selection,
  TextSelection,
} from "prosemirror-state";
import { CellSelection, isInTable } from "prosemirror-tables";
import { EditorView, type NodeView } from "prosemirror-view";

import { openContextMenu, type MenuItem } from "../../lib/contextMenu";
import {
  copiedText,
  copySerializer,
  pasted,
  type PasteInto,
  pastedSlice,
  rememberCopy,
} from "../../lib/docEditor/clipboard";
import { fitting } from "../../lib/docEditor/editing";
import { canOpenLink } from "../../lib/docEditor/links";
import { documentLinkName } from "../../lib/documentLinks";
import { openDocumentLink } from "../../lib/openDocumentLink";
import { itemAt } from "../../lib/docEditor/lists";
import { isCode } from "../../lib/docEditor/schema";
import { leaveBlock, TABLE_ACTIONS, TABLE_COMMANDS } from "../../lib/docEditor/tables";
import { openLink } from "../../lib/linkFailure";
import { picturesPasted } from "../../lib/pictures";
import { IS_MAC, MOD } from "../../lib/setupGuide";
import { say } from "../../kit/lib/words";
import { PictureView } from "./pictureView";

/** A list item. One with a checkbox gets it drawn beside its text; it is not part of the text. */
class ItemView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private box: HTMLElement | null = null;

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
  ) {
    this.dom = document.createElement("li");
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "pm-doc-item";
    this.dom.append(this.contentDOM);
    this.draw();
  }

  private draw(): void {
    const checked = this.node.attrs.checked as boolean | null;
    if (checked == null) {
      this.box?.remove();
      this.box = null;
      delete this.dom.dataset.checked;
      return;
    }
    if (!this.box) {
      this.box = document.createElement("span");
      this.box.contentEditable = "false";
      this.box.className = "pm-doc-box";
      this.box.setAttribute("role", "checkbox");
      // On the press, before the browser moves the cursor to it.
      this.box.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const pos = this.getPos();
        if (e.button !== 0 || pos == null) return;
        const now = this.node.attrs.checked as boolean;
        this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, "checked", !now));
      });
      this.dom.prepend(this.box);
    }
    // Named by the item's own words, not those of the items under it.
    const words = this.node.firstChild?.textContent.trim() ?? "";
    this.box.setAttribute("aria-label", words.slice(0, 100) || say("Empty item"));
    this.box.setAttribute("aria-checked", String(checked));
    this.dom.dataset.checked = String(checked);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.draw();
    return true;
  }

  stopEvent(e: Event): boolean {
    return !!this.box?.contains(e.target as globalThis.Node);
  }

  ignoreMutation(m: MutationRecord | { type: "selection"; target: globalThis.Node }): boolean {
    // Drawing the checkbox is ours; everything else is ProseMirror's to read.
    if (this.box?.contains(m.target)) return true;
    return m.type !== "selection" && m.target === this.dom;
  }
}

function tableItems(view: EditorView): MenuItem[] {
  return TABLE_ACTIONS.flatMap(({ action, label }): MenuItem[] => [
    ...(action === "deleteRow" ? [{ kind: "separator" } as const] : []),
    {
      label,
      danger: action.startsWith("delete"),
      disabled: !TABLE_COMMANDS[action](view.state),
      onSelect: () => {
        TABLE_COMMANDS[action](view.state, view.dispatch, view);
        view.focus();
      },
    },
  ]);
}

/** A right-click in a table: the cursor goes to the cell, and PM's menu of rows and columns opens.
 *  Shift and a right-click still gives the system's, with its spelling suggestions. */
function tableMenu(view: EditorView, e: MouseEvent): boolean {
  if (e.shiftKey || !(e.target instanceof Element)) return false;
  let cell = e.target.closest("td, th");
  // From the keyboard the event is aimed at the whole editor: the cursor says which cell.
  if (!cell && e.target === view.dom && isInTable(view.state)) {
    const at = view.domAtPos(view.state.selection.from).node;
    cell = (at instanceof Element ? at : at.parentElement)?.closest("td, th") ?? null;
  }
  if (!cell || !view.dom.contains(cell)) return false;
  const { state } = view;
  const start = view.posAtDOM(cell, 0);
  const { selection } = state;
  const here = state.doc.resolve(start).parent;
  const covered =
    selection.$from.parent === here ||
    (selection instanceof CellSelection &&
      selection.ranges.some((r) => r.$from.pos <= start && start <= r.$to.pos));
  if (!covered) view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, start)));
  view.focus();
  openContextMenu(e, say("Table"), tableItems(view));
  return true;
}

/** A click in the empty space under the last block, when it isn't a paragraph, starts a new one there.
 *  Otherwise there'd be no way to write under a table or a list with the mouse. */
function clickUnder(view: EditorView, e: MouseEvent): boolean {
  if (e.button !== 0) return false;
  const { doc } = view.state;
  const last = doc.lastChild!;
  if (last.type.name === "paragraph") return false;
  const pos = doc.content.size - last.nodeSize;
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement) || e.clientY <= dom.getBoundingClientRect().bottom)
    return false;
  e.preventDefault();
  leaveBlock(view.state, view.dispatch, pos, last, 1);
  view.focus();
  return true;
}

/** What a middle-click on Linux pastes is the text last selected, and only the browser can read it: the
 *  paste event holds the clipboard instead, and the `beforeinput` after it has lost the line ends. So
 *  for that one paste a plain box takes the browser's place to put it, and hands the text over. */
function catchPaste(view: EditorView, done: (text: string) => void): void {
  const box = document.createElement("textarea");
  box.className = "sr-only";
  box.tabIndex = -1;
  view.dom.parentElement!.append(box);
  box.focus({ preventScroll: true });
  setTimeout(() => {
    const text = box.value;
    box.remove();
    if (view.isDestroyed) return;
    view.focus();
    done(text);
  });
}

/** The session's new state, on the page. While a button has focus, ProseMirror leaves the browser's own
 *  selection alone, and one that was in a block drawn again falls out of the text. WebKit types where that
 *  selection is, whatever has focus. */
function update(view: EditorView, state: EditorState): void {
  const chosen = document.getSelection();
  const held = !view.hasFocus() && !!chosen && view.dom.contains(chosen.anchorNode);
  view.updateState(state);
  if (!held) return;
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return chosen.removeAllRanges();
  const [from, to] = [view.domAtPos(selection.anchor), view.domAtPos(selection.head)];
  chosen.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
}

export interface RichDocHandle {
  focus: () => void;
  run: (command: Command) => void;
  /** The same, with focus left where it is: in the find line. */
  apply: (command: Command) => void;
  /** Open the rows-and-columns menu at a button. */
  tableMenu: (button: HTMLElement) => void;
  /** Put the cursor at this place on the screen, if the text is there. */
  cursorAt: (x: number, y: number) => void;
}

/** What is being written: a document's session, or a person's notes. */
export interface PageSession {
  /** Null while a document is shown as Markdown. */
  rich: { state: EditorState } | null;
  setState: (state: EditorState) => void;
  subscribe: (tell: () => void) => () => void;
  /** As `PasteInto.lines`. */
  lines?: boolean;
}

interface Props {
  session: PageSession;
  /** The accessible name: the document's title. */
  label: string;
  /** Take focus as it mounts. */
  autoFocus: boolean;
  /** F10: put focus in the toolbar. */
  onToolbar: () => void;
  /** Ctrl or Cmd and K. */
  onLink: () => void;
  /** Something was pasted that has no words: the pictures in it, if it has any. Left out where the page
   *  holds none. */
  onPictures?: (pasted: Promise<Blob[]>) => void;
  /** Tell a screen reader about something that only shows. */
  onSay: (words: string) => void;
  ref?: Ref<RichDocHandle>;
}

const KEYS_HINT = say(
  "{keys} ticks a checkbox. F10 goes to the toolbar. In a list or a table, Tab moves the item or goes to the next cell.",
  { keys: `${MOD}Enter` },
);

export function RichDocEditor(props: Props) {
  const { session, label, autoFocus, onToolbar, onLink, onPictures, onSay, ref } = props;
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef({ label, autoFocus, onToolbar, onLink, onPictures, onSay });
  useLayoutEffect(() => {
    latest.current = { label, autoFocus, onToolbar, onLink, onPictures, onSay };
  });

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    run: (command) => {
      const view = viewRef.current;
      if (!view) return;
      command(view.state, view.dispatch, view);
      view.focus();
    },
    apply: (command) => {
      const view = viewRef.current;
      if (view) command(view.state, view.dispatch, view);
    },
    tableMenu: (button) => {
      const view = viewRef.current;
      if (!view) return;
      const { left, bottom } = button.getBoundingClientRect();
      const at = { clientX: left, clientY: bottom + 4, preventDefault: () => {} };
      openContextMenu(at, say("Table"), tableItems(view));
    },
    cursorAt: (x, y) => {
      const view = viewRef.current;
      const hit = view?.posAtCoords({ left: x, top: y });
      if (!view || !hit) return;
      const { tr, doc } = view.state;
      view.dispatch(tr.setSelection(Selection.near(doc.resolve(hit.pos))));
    },
  }));

  useEffect(() => {
    if (!session.rich) return;
    // Which paste this is: Ctrl+Shift+V asks for the words as they are.
    let shift = false;
    // Where the middle button was last pressed, until something else is.
    let middle: { left: number; top: number } | null = null;

    const paste = (view: EditorView, from: DataTransfer | string | null, e: Event) => {
      const plain = shift;
      shift = false;
      const pictures = typeof from === "string" ? null : picturesPasted(from);
      if (pictures) return latest.current.onPictures?.(pictures);
      const { text, html } = typeof from === "string" ? { text: from, html: "" } : pasted(from);
      if (!text) return;
      const { $from } = view.state.selection;
      if (isCode($from.parent)) {
        view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, "\n")).scrollIntoView());
        return;
      }
      pasting = {
        plain,
        cell: isInTable(view.state),
        among: $from.parent.content.size > 0,
        to: session,
        lines: session.lines,
        html,
      };
      // With text and nothing else, ProseMirror asks `clipboardTextParser` below and never its parser.
      view.pasteText(text, e as ClipboardEvent);
    };
    let pasting: PasteInto = { plain: false, cell: false, among: false };

    // (A view that begins with a picture or a line selected doesn't draw it as selected.)
    const { state } = session.rich;
    if (state.selection instanceof NodeSelection) {
      session.setState(state.apply(state.tr.setSelection(Selection.near(state.selection.$to))));
    }
    const view = new EditorView(host.current!, {
      state: session.rich.state,
      dispatchTransaction(tr) {
        const next = view.state.apply(tr);
        // Ticked with the cursor beside it: the box is out of the text, so nothing else says so.
        const was = itemAt(view.state)?.node;
        const now = itemAt(next)?.node;
        if (tr.docChanged && was && now?.content.eq(was.content)) {
          const { checked } = now.attrs;
          if (checked != null && was.attrs.checked != null && checked !== was.attrs.checked) {
            latest.current.onSay(checked ? say("Ticked") : say("Unticked"));
          }
        }
        view.updateState(next);
        session.setState(next);
      },
      nodeViews: {
        list_item: (node, v, getPos) => new ItemView(node, v, getPos),
        picture: (node, v, getPos) => new PictureView(node, v, getPos),
      },
      attributes: () => ({
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": say("{label}, text", { label: latest.current.label }),
        "aria-description": KEYS_HINT,
        spellcheck: "true",
        tabindex: "0",
      }),
      clipboardTextParser: (text, _at, _plain, to) => fitting(to.state, pastedSlice(text, pasting)),
      clipboardTextSerializer: copiedText,
      clipboardSerializer: copySerializer,
      handleKeyDown: (_view, e) => {
        const mod = IS_MAC ? e.metaKey : e.ctrlKey;
        middle = null;
        shift = e.shiftKey && mod && e.key.toLowerCase() === "v";
        // Alt+F10 is what other editors use, and GNOME keeps it for itself. Shift+F10 is the menu's.
        if (e.key === "F10" && !e.shiftKey && !mod) {
          latest.current.onToolbar();
          return true;
        }
        if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
          // Not the command palette's: the key is the link's while the cursor is in the text.
          e.stopPropagation();
          latest.current.onLink();
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        // Escape is the dialog's: it closes the editor, or asks. ProseMirror would keep it, with or
        // without a use for it, and the dialog leaves a key alone that something else has taken.
        keydown: (_view, e) => e.key === "Escape",
        contextmenu: tableMenu,
        copy: (v) => {
          rememberCopy(v.state.selection.content(), session);
          return false;
        },
        cut: (v) => {
          rememberCopy(v.state.selection.content(), session);
          return false;
        },
        paste: (v, e) => {
          if (middle) {
            const hit = v.posAtCoords(middle);
            middle = null;
            catchPaste(v, (text) => {
              if (hit)
                v.dispatch(v.state.tr.setSelection(Selection.near(v.state.doc.resolve(hit.pos))));
              paste(v, text, e);
            });
            return true;
          }
          e.preventDefault();
          paste(v, e.clipboardData, e);
          return true;
        },
        beforeinput: (v, e) => {
          // A paste or a drop that made no event of its own.
          if (!/^insertFrom(Paste|PasteAsQuotation|Yank|Drop)$/.test(e.inputType)) return false;
          e.preventDefault();
          if (e.inputType !== "insertFromDrop") paste(v, e.dataTransfer, e);
          return true;
        },
        drop: (v, e) => {
          // Something dragged within the text is ProseMirror's own to move.
          if ((v as { dragging?: unknown }).dragging) return false;
          e.preventDefault();
          const hit = v.posAtCoords({ left: e.clientX, top: e.clientY });
          if (!hit || !pasted(e.dataTransfer).text) return true;
          v.dispatch(v.state.tr.setSelection(Selection.near(v.state.doc.resolve(hit.pos))));
          paste(v, e.dataTransfer, e);
          v.focus();
          return true;
        },
        // A link opens with Ctrl or Cmd held. A plain click puts the cursor in it.
        mousedown: (v, e) => {
          middle = e.button === 1 ? { left: e.clientX, top: e.clientY } : null;
          const link = (e.target as Element).closest?.("[data-href]");
          const href = link?.getAttribute("data-href");
          if (!href || !(IS_MAC ? e.metaKey : e.ctrlKey)) return clickUnder(v, e);
          e.preventDefault();
          const name = documentLinkName(href);
          if (name !== null) void openDocumentLink(name);
          else if (canOpenLink(href)) openLink(href);
          return true;
        },
      },
    });
    viewRef.current = view;
    if (latest.current.autoFocus) view.focus();
    // A document taken again from the vault, or given a new text some other way.
    const stop = session.subscribe(() => {
      const now = session.rich?.state;
      if (now && now !== view.state) update(view, now);
    });
    return () => {
      stop();
      viewRef.current = null;
      view.destroy();
    };
  }, [session]);

  // Saved as a new document, the same page is another one: ProseMirror reads its name again.
  useEffect(() => {
    viewRef.current?.setProps({});
  }, [label]);

  return <div ref={host} className="pm-doc-page pm-markdown" />;
}
