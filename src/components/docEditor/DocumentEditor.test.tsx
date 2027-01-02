// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor on screen (#1135): what each control says and does, the questions it asks before
// anything typed is lost, and that the clipboard's HTML never gets in.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  type EditorState,
  NodeSelection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { type ReactNode, useEffect, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { REVIEW_AI_KEY } from "../../lib/reviewPrefs";
import type {
  Document,
  DocumentEdit,
  DocumentRefusal,
  DocumentWrite,
  ImageData,
  PictureAdded,
  SidecarStatus,
} from "../../lib/types";

const ipc = vi.hoisted(() => ({
  listDocumentDrafts: vi.fn(async () => ({ store: "here", drafts: [] })),
  // Nothing can be written down here, so everything that would lose the text asks (Drafts.test.tsx has
  // the other half).
  keepDocumentDraft: vi.fn(async () => Promise.reject(new Error("The vault is changing."))),
  documentEditText: vi.fn(),
  saveDocumentText: vi.fn(),
  joinDocumentText: vi.fn(async () => null),
  createDocument: vi.fn(),
  getDocument: vi.fn(),
  setDocumentMetadata: vi.fn(),
  openUrl: vi.fn(async () => {}),
  listProjects: vi.fn(async () => ["Kitchen", "Garden", "Unsorted"]),
  listEntities: vi.fn(async () => [{ canonical_name: "Garden", aliases: ["Allotment"] }]),
  sidecarStatus: vi.fn<() => Promise<SidecarStatus>>(async () => ({ state: "ready" })),
  ensureSidecar: vi.fn<() => Promise<void>>(async () => {}),
  setUnsavedText: vi.fn(async () => {}),
  addDocumentPicture: vi.fn<(base64: string) => Promise<PictureAdded>>(),
  addDocumentPictureFile: vi.fn<(path: string) => Promise<PictureAdded>>(),
  readDocumentPicture: vi.fn(async (): Promise<ImageData | null> => ({
    base64: "R0lG",
    mime: "image/gif",
  })),
  answerQuit: vi.fn<(goOn: boolean) => Promise<void>>(async () => {}),
  onQuitHeld: vi.fn<(heard: () => void) => Promise<() => void>>(async () => () => {}),
}));
type Dropped = { payload: { type: string; paths: string[]; position: { x: number; y: number } } };
const tauri = vi.hoisted(() => ({
  drop: null as ((e: Dropped) => void) | null,
  pick: vi.fn<() => Promise<string[] | null>>(async () => null),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (heard: (e: Dropped) => void) => {
      tauri.drop = heard;
      return () => (tauri.drop = null);
    },
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: tauri.pick }));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
    vaultStatus: vi.fn(async () => null),
    documentEditPolicy: vi.fn(async () => ({ mode: "in_place", reason: "" })),
    readDocumentBody: vi.fn(async () => "The body"),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});

import { CapabilityProvider } from "../../lib/capabilities";
import { closeContextMenu } from "../../lib/contextMenu";
import type { DocumentSession } from "../../lib/docEditor/session";
import {
  answerUnsavedAsk,
  beforeLosingText,
  dropAllText,
  dropsAreTheEditors,
  editDocument,
  editorShown,
  newDocument,
} from "../../lib/docEditor/shown";
import { formatDateTime } from "../../lib/format";
import { ReaderProvider, useReader } from "../../lib/reader";
import { setVaultChange } from "../../lib/vaultChange";
import { ThemeProvider } from "../../theme";
import { ContextMenuHost } from "../ui";
import { VaultChangeCover } from "../VaultChange";
import { DocumentEditorHost } from "./DocumentEditorHost";
import { UnsavedQuestion } from "./UnsavedQuestion";

const row = (over: Partial<Document> = {}) =>
  ({
    id: 7,
    title: "Notes",
    project: "Kitchen",
    linked_projects: [],
    tags: [],
    source_type: "vault",
    source_id: null,
    ingested_at: "2026-07-30T09:00:00Z",
    ...over,
  }) as unknown as Document;
const edit = (over: Partial<DocumentEdit> = {}): DocumentEdit => ({
  id: 7,
  title: "Notes",
  policy: { mode: "in_place", reason: "Saving changes PM's copy." },
  body: "Hello there\n\n- [ ] to do\n\n| A | B |\n|---|---|\n| 1 | 2 |",
  base_hash: "h1",
  ...over,
});
const saved = (over: Partial<Document> = {}): DocumentWrite => ({
  status: "saved",
  document: row(over),
  base_hash: "h2",
  changed: true,
  original_gone: false,
});

const refusal = (because: DocumentRefusal, message: string): DocumentWrite => ({
  status: "refused",
  because,
  message,
});

let reading: Document | null = null;
function Reading() {
  reading = useReader().current;
  return null;
}

/** Takes the editor off the screen, as App does when the vault goes to another account. */
let gone: (() => void) | null = null;
function Curtain({ children }: { children: ReactNode }) {
  const [down, setDown] = useState(false);
  useEffect(() => {
    gone = () => setDown(true);
  }, []);
  return down ? null : children;
}

async function mount() {
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="documents">
          <button type="button">Opener</button>
          <Reading />
          <Curtain>
            <DocumentEditorHost view="documents" onView={() => {}} />
          </Curtain>
        </ReaderProvider>
      </CapabilityProvider>
      <ContextMenuHost />
      <UnsavedQuestion />
    </ThemeProvider>,
  );
  await act(async () => {});
}

async function openDocument(over: Partial<DocumentEdit> = {}, doc = row()) {
  ipc.documentEditText.mockResolvedValue(edit(over));
  await mount();
  screen.getByText("Opener").focus();
  await act(async () => {
    await editDocument(doc);
  });
  // The editor is a chunk of its own.
  await screen.findByRole("button", { name: "Close", hidden: false, description: "" }, WAIT);
}
const WAIT = { timeout: 5000 };

const session = (): DocumentSession => {
  const shown = editorShown();
  if (shown.state !== "open") throw new Error(`the editor is ${shown.state}`);
  return shown.session;
};
const page = () => screen.getByRole("textbox", { name: /, text$/ });
/** Type at the start of the page, as the view's own transactions do. */
function type(words: string) {
  act(() => {
    const s = session();
    const { state } = s.rich!;
    s.setState(state.apply(state.tr.insertText(words, 1)));
  });
}
const press = (key: string, mods: object = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...mods });
const footer = (name: string) => screen.getAllByRole("button", { name }).pop()!;

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  // jsdom lays nothing out; ProseMirror asks where things are.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.elementFromPoint ??= () => null;
});
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  act(() => {
    closeContextMenu();
    answerUnsavedAsk(false);
    dropAllText();
  });
  cleanup();
});

describe("the dialog", () => {
  it("is named for the document, puts focus in the text and hands it back on Close", async () => {
    await openDocument();
    expect(screen.getByRole("dialog", { name: "Notes" })).toBeTruthy();
    expect(screen.getByText(/Saving changes PM's copy/)).toBeTruthy();
    expect(document.activeElement).toBe(page());
    expect(page().getAttribute("aria-multiline")).toBe("true");
    fireEvent.click(footer("Close"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("Opener"));
  });

  it("says why a document can't be edited, and nothing more", async () => {
    ipc.documentEditText.mockResolvedValue(
      edit({ body: null, policy: { mode: "none", reason: "This is a chat." } }),
    );
    await mount();
    await act(async () => {
      await editDocument(row());
    });
    expect(screen.getByText("This is a chat.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("the toolbar", () => {
  it("is one Tab stop with the arrow keys inside, and Escape goes back to the text", async () => {
    await openDocument();
    const bar = screen.getByRole("toolbar", { name: "Formatting" });
    const buttons = within(bar).getAllByRole("button");
    expect(buttons.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    // Alone, since GNOME keeps Alt+F10; with Shift it is the menu key's.
    fireEvent.keyDown(page(), { key: "F10", shiftKey: true });
    expect(document.activeElement).toBe(page());
    fireEvent.keyDown(page(), { key: "F10" });
    expect(document.activeElement).toBe(buttons[0]);
    press("ArrowRight");
    expect(document.activeElement).toBe(buttons[1]);
    press("End");
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
    press("ArrowRight");
    expect(document.activeElement).toBe(buttons[0]);
    press("Escape");
    expect(document.activeElement).toBe(page());
    expect(screen.getByRole("dialog", { name: "Notes" })).toBeTruthy();
  });

  it("names every button, and shows which are on", async () => {
    await openDocument();
    const bold = screen.getByRole("button", { name: "Bold" });
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    expect(bold.getAttribute("aria-keyshortcuts")).toBe("Control+B");
    fireEvent.click(bold);
    expect(bold.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Large heading" }));
    expect(session().text()).toMatch(/^# Hello there/);
  });

  it("Ctrl+K opens the link panel on the words selected", async () => {
    await openDocument();
    act(() => {
      const s = session();
      const { state } = s.rich!;
      s.setState(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 6))));
    });
    fireEvent.keyDown(page(), { key: "k", ctrlKey: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Link" }), {
      target: { value: "example.org" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(session().text()).toMatch(/^\[Hello\]\(https:\/\/example\.org\/?\) there/);
  });

  it("the link panel stays on the words it was opened on while the cursor goes elsewhere", async () => {
    await openDocument({ body: "Hello there\n\nexample.org/page" });
    const select = (from: number, to: number) =>
      act(() => {
        const s = session();
        const { state } = s.rich!;
        s.setState(state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to))));
      });
    select(1, 6);
    fireEvent.keyDown(page(), { key: "k", ctrlKey: true });
    expect(page().querySelector(".pm-doc-linking")!.textContent).toBe("Hello");
    // The address is copied from further down.
    select(14, 30);
    const address = screen.getByRole<HTMLInputElement>("textbox", { name: "Link" });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Text" }).value).toBe("Hello");
    fireEvent.change(address, { target: { value: "example.org/page" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(session().text()).toBe("[Hello](https://example.org/page) there\n\nexample.org/page");
    expect(screen.queryByRole("textbox", { name: "Link" })).toBeNull();
  });

  it("Ctrl+K does nothing in code, where Link is off", async () => {
    await openDocument({ body: "```\ncode\n```" });
    expect(screen.getByRole("button", { name: "Link" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(page(), { key: "k", ctrlKey: true });
    expect(screen.queryByRole("textbox", { name: "Link" })).toBeNull();
  });

  it("adds a table, and inside one offers its rows and columns", async () => {
    await openDocument();
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    // Escape puts the squares away, and only those.
    const grid = () => screen.queryByRole("slider", { name: "Table size, columns by rows" });
    expect(document.activeElement).toBe(grid());
    press("Escape");
    expect(grid()).toBeNull();
    expect(screen.getByRole("dialog", { name: "Notes" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(grid()!.getAttribute("aria-valuetext")).toBe("3 columns, 3 rows");
    press("ArrowRight");
    press("Enter");
    expect(session().text()).toContain("|     |     |     |     |\n| --- | --- | --- | --- |");
    const button = screen.getByRole("button", { name: "Table: rows and columns" });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete table" }));
    expect(session().text()).toBe(edit().body);
  });
});

describe("pictures", () => {
  const A = `${"a".repeat(32)}.png`;
  const B = `${"b".repeat(32)}.gif`;
  const kept = (name: string): PictureAdded => ({ status: "kept", name });
  const pictures = () => [...page().querySelectorAll<HTMLElement>(".pm-doc-picture")];
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:one");
    URL.revokeObjectURL = vi.fn();
    ipc.addDocumentPicture.mockResolvedValue(kept(A));
    ipc.addDocumentPictureFile.mockImplementation(async (path) => kept(/b\./.test(path) ? B : A));
  });
  /** Everything waiting on the vault, and the page after it. */
  const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
  const clipboard = (words: string) => ({
    types: ["Files"],
    getData: (kind: string) => (kind === "text/plain" ? words : ""),
    files: [new File(["GIF"], "image.png", { type: "image/png" })],
  });

  it("come from the clipboard, unless it has words too", async () => {
    await openDocument();
    fireEvent.paste(page(), { clipboardData: clipboard("") });
    await settle();
    expect(ipc.addDocumentPicture).toHaveBeenCalledWith(btoa("GIF"));
    expect(session().text()).toMatch(`![](pictures/${A})Hello there`);
    expect(pictures()[0].querySelector("img")!.src).toBe("blob:one");
    fireEvent.paste(page(), { clipboardData: clipboard("words ") });
    await settle();
    expect(ipc.addDocumentPicture).toHaveBeenCalledTimes(1);
    expect(session().text()).toMatch(`![](pictures/${A})words Hello there`);
  });

  it("come from the clipboard itself where the paste doesn't have them", async () => {
    const read = vi.fn(async () => [
      { types: ["image/png"], getType: async () => new Blob(["GIF"], { type: "image/png" }) },
    ]);
    Object.defineProperty(navigator, "clipboard", { value: { read }, configurable: true });
    await openDocument();
    const nothing = { ...clipboard(""), types: [], files: [] };
    fireEvent.paste(page(), { clipboardData: nothing });
    await settle();
    expect(ipc.addDocumentPicture).toHaveBeenCalledWith(btoa("GIF"));
    expect(session().text()).toMatch(`![](pictures/${A})Hello there`);
    read.mockRejectedValueOnce(new Error("not allowed"));
    fireEvent.paste(page(), { clipboardData: nothing });
    await settle();
    expect(ipc.addDocumentPicture).toHaveBeenCalledTimes(1);
  });

  it("come from files, chosen or dropped, in the Markdown too", async () => {
    await openDocument();
    tauri.pick.mockResolvedValueOnce(["/p/a.png"]);
    fireEvent.click(screen.getByRole("button", { name: "Picture" }));
    await settle();
    expect(dropsAreTheEditors()).toBe(true);
    act(() =>
      tauri.drop!({ payload: { type: "drop", paths: ["/p/b.gif"], position: { x: 1, y: 1 } } }),
    );
    await settle();
    expect(session().text()).toMatch(`![](pictures/${B})![](pictures/${A})Hello there`);
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Notes, as Markdown" });
    box.setSelectionRange(0, 0);
    fireEvent.paste(box, { clipboardData: clipboard("") });
    await settle();
    expect(session().text()).toMatch(`![](pictures/${A})![](pictures/${B})![](pictures/${A})`);
    fireEvent.click(footer("Close"));
    await settle();
    expect(dropsAreTheEditors()).toBe(false);
  });

  it("says why one wasn't added, and adds the others", async () => {
    await openDocument();
    ipc.addDocumentPictureFile.mockResolvedValueOnce({ status: "unknown_kind" });
    tauri.pick.mockResolvedValueOnce(["/p/x.svg", "/p/b.gif"]);
    fireEvent.click(screen.getByRole("button", { name: "Picture" }));
    await settle();
    expect(session().text()).toMatch(`![](pictures/${B})Hello`);
    expect(screen.getByText(/PNG, JPEG, GIF and WebP/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/PNG, JPEG, GIF and WebP/)).toBeNull();
  });

  it("have a description and a size, and go with Delete", async () => {
    await openDocument({ body: `Hello ![](pictures/${A}) there` });
    const select = () =>
      act(() => {
        const s = session();
        const { state } = s.rich!;
        s.setState(state.apply(state.tr.setSelection(NodeSelection.create(state.doc, 7))));
      });
    select();
    const panel = within(screen.getByRole("group", { name: "Picture" }));
    const box = panel.getByRole<HTMLInputElement>("textbox", { name: "What the picture shows" });
    for (const value of ["a", "a ", "a [spade]"]) fireEvent.change(box, { target: { value } });
    expect(box.value).toBe("a [spade]");
    fireEvent.click(panel.getByRole("button", { name: "Medium" }));
    expect(session().text()).toBe(`Hello ![a spade|400](pictures/${A}) there`);
    const img = pictures()[0].querySelector("img")!;
    expect(img.alt).toBe("a spade");
    expect(img.style.getPropertyValue("--picture-width")).toBe("400px");
    expect(panel.getByRole("button", { name: "Medium" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(panel.getByRole("button", { name: "Delete" }));
    expect(session().text()).toBe("Hello  there");
    expect(screen.queryByRole("group", { name: "Picture" })).toBeNull();
  });

  it("says so where one is missing", async () => {
    ipc.readDocumentPicture.mockResolvedValueOnce(null);
    await openDocument({ body: `![a fork](pictures/${"c".repeat(32)}.png)` });
    await settle();
    expect(pictures()[0].dataset.missing).toBe("Picture not found: a fork");
  });
});

describe("the text", () => {
  it("ticks a checkbox with a press and with Ctrl+Enter, and changes only its line", async () => {
    await openDocument();
    // Named by its item's words.
    const box = screen.getByRole("checkbox", { name: "to do" });
    fireEvent.mouseDown(box, { button: 0 });
    expect(box.getAttribute("aria-checked")).toBe("true");
    expect(session().text()).toBe(edit().body!.replace("[ ]", "[x]"));
    act(() => {
      const s = session();
      const { state } = s.rich!;
      s.setState(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 17))));
    });
    fireEvent.keyDown(page(), { key: "Enter", ctrlKey: true });
    expect(box.getAttribute("aria-checked")).toBe("false");
    // Focus is in the text, not on the box, so the change is said.
    expect(screen.getByText("Unticked")).toBeTruthy();
    fireEvent.keyDown(page(), { key: "Enter", ctrlKey: true });
    expect(screen.getByText("Ticked")).toBeTruthy();
  });

  it("says Ticked again for the next box down the list", async () => {
    await openDocument({ body: "- [ ] one\n- [ ] two" });
    const tick = (at: number) => {
      act(() => {
        const s = session();
        const { state } = s.rich!;
        s.setState(state.apply(state.tr.setSelection(TextSelection.create(state.doc, at))));
      });
      fireEvent.keyDown(page(), { key: "Enter", ctrlKey: true });
      return screen.getByText("Ticked");
    };
    // Another element: a live region says what is added to it, not what was there.
    const first = tick(4);
    const second = tick(11);
    expect(session().text()).toBe("- [x] one\n- [x] two");
    expect(second).not.toBe(first);
  });

  it("leaves Tab to the browser outside lists and tables", async () => {
    await openDocument();
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    page().dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("takes nothing but words and formatting from a paste, a drop and a middle-click", async () => {
    await openDocument({ body: "Hello" });
    const data = {
      types: ["text/plain", "text/html"],
      getData: (kind: string) =>
        kind === "text/html" ? '<img src=x onerror="alert(1)">' : "pasted ",
    };
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    fireEvent.paste(page(), { clipboardData: data });
    expect(session().text()).toBe("pasted Hello");
    const middle = new Event("beforeinput", { bubbles: true, cancelable: true });
    Object.assign(middle, { inputType: "insertFromPaste", dataTransfer: data });
    act(() => void page().dispatchEvent(middle));
    expect(middle.defaultPrevented).toBe(true);
    expect(session().text()).toBe("pasted pasted Hello");
    fireEvent.drop(page(), { dataTransfer: data });
    expect(page().innerHTML).not.toContain("onerror");
    expect(parse).not.toHaveBeenCalled();
  });

  it("keeps the formatting of a paste, here and as Markdown, unless Shift is held", async () => {
    await openDocument({ body: "Hello" });
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    const data = (types: string[]) => ({
      types,
      getData: (kind: string) =>
        kind === "text/html" ? "<h2>Head</h2><ul><li><b>bold</b></li></ul>" : "Head\nbold",
    });
    const both = { clipboardData: data(["text/plain", "text/html"]) };
    fireEvent.paste(page(), both);
    expect(session().text()).toBe("## Head\n\n- **bold**Hello");
    // A code editor's copy is its text.
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Notes, as Markdown" });
    box.setSelectionRange(0, box.value.length);
    fireEvent.paste(box, both);
    expect(box.value).toBe("## Head\n\n- **bold**");
    expect(fireEvent.paste(box, { clipboardData: data(["vscode-editor-data"]) })).toBe(true);
    fireEvent.keyDown(box, { key: "V", ctrlKey: true, shiftKey: true });
    expect(fireEvent.paste(box, both)).toBe(true);
    expect(fireEvent.paste(box, both)).toBe(false);
    expect(parse).not.toHaveBeenCalled();
  });

  it("is shown larger and smaller, in both views, with nothing changed in it", async () => {
    await openDocument();
    const shown = () => screen.getByTitle("Back to 100%").textContent;
    const size = () =>
      page().closest<HTMLElement>("[data-help]")!.style.getPropertyValue("--pm-zoom");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect([shown(), size()]).toEqual(["125%", "1.25"]);
    fireEvent.keyDown(page(), { key: "+", ctrlKey: true });
    expect(size()).toBe("1.5");
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Notes, as Markdown" });
    expect(box.style.fontSize).toBe(`${0.875 * 1.5}rem`);
    const wheel = new WheelEvent("wheel", {
      deltaY: 100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => void box.dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(true);
    expect(shown()).toBe("136%");
    fireEvent.keyDown(box, { key: "0", ctrlKey: true });
    expect(shown()).toBe("100%");
    expect(session().dirty()).toBe(false);
  });

  it("takes a middle-click's text from the browser, which the paste event doesn't have", async () => {
    await openDocument({ body: "Hello" });
    fireEvent.mouseDown(page(), { button: 1 });
    const clipboard = { getData: () => "what was copied" };
    // Not prevented: the browser goes on and puts the text it has where focus now is.
    expect(fireEvent.paste(page(), { clipboardData: clipboard })).toBe(true);
    const box = document.activeElement as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");
    box.value = "one\n\n- two\n\n";
    await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
    expect(box.isConnected).toBe(false);
    expect(document.activeElement).toBe(page());
    expect(session().text()).toMatch(/^one\n\n- two/);
    expect(session().text()).not.toContain("copied");
  });

  it("opens a link with Ctrl and a click, and never on a plain one", async () => {
    await openDocument({ body: "See [this](https://example.org)." });
    const link = screen.getByText("this");
    fireEvent.mouseDown(link);
    expect(ipc.openUrl).not.toHaveBeenCalled();
    fireEvent.mouseDown(link, { ctrlKey: true });
    expect(ipc.openUrl).toHaveBeenCalledWith("https://example.org");
    expect(page().querySelector("a")).toBeNull();
  });

  it("switches to the same document's Markdown and back, focus staying on the switch", async () => {
    await openDocument();
    const toggle = screen.getByRole("switch", { name: "Markdown" });
    toggle.focus();
    fireEvent.click(toggle);
    const box = screen.getByRole("textbox", { name: "Notes, as Markdown" });
    expect((box as HTMLTextAreaElement).value).toBe(edit().body);
    expect(document.activeElement).toBe(toggle);
    fireEvent.change(box, { target: { value: "# New" } });
    fireEvent.click(toggle);
    expect(within(page()).getByRole("heading", { name: "New" })).toBeTruthy();
  });

  it("opens a long document as Markdown with one line saying so", async () => {
    await openDocument({ body: "word ".repeat(70_000).trim() });
    expect(screen.getAllByText(/This is a long document/).length).toBeGreaterThan(0);
    // It has its buttons all the same.
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("switch", { name: "Markdown" }).disabled).toBe(true);
  });

  it("says it is too long to save while it is being typed", async () => {
    await openDocument({ body: "x".repeat(2 * 1024 * 1024) });
    expect(screen.queryByText(/over 2 MB/)).toBeNull();
    act(() => session().setPlain(`${session().plain}y`));
    expect(screen.getAllByText(/over 2 MB/).length).toBeGreaterThan(0);
    expect((footer("Save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says so over what a save was refused for", async () => {
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "No." });
    await openDocument({ body: "x".repeat(2 * 1024 * 1024) });
    act(() => session().setPlain(`${session().plain.slice(1)}y`));
    await act(async () => void press("s", { ctrlKey: true }));
    const status = screen.getAllByRole("status").pop()!;
    expect(status.textContent).toBe("No.");
    act(() => session().setPlain(`${session().plain}y`));
    expect(status.textContent).toMatch(/over 2 MB/);
  });
});

describe("saving", () => {
  it("Ctrl+S saves, says so politely, and shows it is saving", async () => {
    let give!: (w: DocumentWrite) => void;
    ipc.saveDocumentText.mockReturnValue(new Promise((r) => (give = r)));
    await openDocument();
    type("Oh. ");
    expect(screen.getByText(/Not saved yet/)).toBeTruthy();
    press("s", { ctrlKey: true });
    const status = screen.getAllByRole("status").pop()!;
    expect(status.textContent).toBe("Saving…");
    press("s", { ctrlKey: true });
    fireEvent.click(footer("Saving…"));
    await act(async () => give(saved()));
    expect(ipc.saveDocumentText).toHaveBeenCalledTimes(1);
    expect(status.textContent).toBe("Saved");
    expect(footer("Save")).toBeTruthy();
  });

  it("a save by another hand offers Save as and Reload, and Reload asks before it discards", async () => {
    ipc.saveDocumentText.mockResolvedValue({
      status: "refused",
      because: "stale",
      message: "This document has changed since you opened it.",
    });
    await openDocument();
    type("Mine. ");
    await act(async () => void press("s", { ctrlKey: true }));
    expect(screen.getAllByText(/has changed since/).length).toBeGreaterThan(0);
    expect(session().text()).toMatch(/^Mine\. /);
    const reload = screen.getByRole("button", { name: "Reload…" });
    reload.focus();
    fireEvent.click(reload);
    const ask = screen.getByRole("dialog", { name: "Reload this document?" });
    ipc.documentEditText.mockResolvedValue(edit({ body: "Newer" }));
    await act(
      async () => void fireEvent.click(within(ask).getByRole("button", { name: "Reload" })),
    );
    expect(page().textContent).toBe("Newer");
    // The button that was pressed has gone, and the text has its focus.
    expect(document.activeElement).toBe(page());
  });

  it("Save as from that notice goes on in the text", async () => {
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "No." });
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine" }));
    await openDocument();
    type("Mine. ");
    await act(async () => void press("s", { ctrlKey: true }));
    const [inNotice] = screen.getAllByRole("button", { name: "Save as…" });
    inNotice.focus();
    fireEvent.click(inNotice);
    const form = screen.getByRole("dialog", { name: "Save as a new document" });
    await act(async () => void fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    expect(screen.getByRole("dialog", { name: "Mine" })).toBeTruthy();
    expect(document.activeElement).toBe(page());
  });

  it("what was saved stops being said at the next key, and never hides that it is too long", async () => {
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine" }));
    await openDocument({ body: "x".repeat(2 * 1024 * 1024) });
    fireEvent.click(footer("Save as…"));
    const form = screen.getByRole("dialog", { name: "Save as a new document" });
    await act(async () => void fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    expect(screen.getAllByText(/^Saved as “Mine”/).length).toBeGreaterThan(0);
    act(() => session().setPlain(`${session().plain}y`));
    expect(screen.queryByText(/^Saved as “Mine”/)).toBeNull();
    expect(screen.getByText(/^Not saved yet/)).toBeTruthy();
    expect(screen.getAllByRole("status").pop()!.textContent).toMatch(/over 2 MB/);
  });

  it("Ctrl+S never reaches the browser, a question up or not", async () => {
    await openDocument();
    type("Mine. ");
    press("Escape");
    expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
    // `fireEvent` says false for an event that was prevented.
    expect(press("s", { ctrlKey: true })).toBe(false);
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
  });

  it("what Markdown can't say isn't saved unasked: it offers the Markdown, and Save anyway", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    await openDocument({ body: "<!-- note -->\n\nAfter" });
    act(() => {
      const { state } = session().rich!;
      session().setState(state.apply(state.tr.delete(11, 14)));
    });
    await act(async () => void press("s", { ctrlKey: true }));
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    expect(screen.getAllByText(/^PM hasn't saved this: Markdown can't say/).length).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Look at the Markdown" }));
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Notes, as Markdown" }).value,
    ).toBe("<!-- note \n\nAfter");
    expect(screen.queryByRole("button", { name: "Save anyway" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    await act(async () => void press("s", { ctrlKey: true }));
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Save anyway" })),
    );
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(7, "h1", "<!-- note \n\nAfter");
    expect(session().dirty()).toBe(false);
  });

  it("brings what it has to say into view each time, with what can be done about it", async () => {
    const shown: string[] = [];
    const into = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      how,
    ) {
      expect(how).toEqual({ block: "nearest" });
      // As much room below it as the part it scrolls in has, or it lands against the footer.
      expect(this.classList.contains("scroll-my-3")).toBe(true);
      shown.push(this.textContent!);
    });
    const said = () => shown.splice(0);
    await openDocument({ body: "First\n\n<!-- note -->\n\nAfter" });
    ipc.saveDocumentText.mockResolvedValue(refusal("stale", "No."));
    type("Mine. ");
    said();
    const save = () => act(async () => void press("s", { ctrlKey: true }));
    await save();
    expect(said()).toEqual(["No.Save as…Reload…"]);
    await save();
    expect(said()).toEqual(["No.Save as…Reload…"]);
    ipc.saveDocumentText.mockResolvedValue(refusal("engine_not_ready", "Not set up."));
    await save();
    expect(said()).toEqual([expect.stringMatching(/isn’t set up.*Set it up now$/)]);
    await save();
    expect(said()).toEqual([expect.stringMatching(/isn’t set up.*Set it up now$/)]);
    act(() => {
      const { state } = session().rich!;
      session().setState(state.apply(state.tr.delete(24, 27)));
    });
    said();
    const misread = expect.stringMatching(
      /^PM hasn't saved this.*Look at the MarkdownSave anyway$/,
    ) as string;
    await save();
    expect(said()).toEqual([misread]);
    await save();
    expect(said()).toEqual([misread]);
    into.mockRestore();
  });

  it("a deleted one offers Save as, and no Reload", async () => {
    ipc.saveDocumentText.mockResolvedValue({
      status: "refused",
      because: "gone",
      message: "This document has been deleted.",
    });
    await openDocument();
    type("Mine. ");
    await act(async () => void press("s", { ctrlKey: true }));
    expect(screen.queryByRole("button", { name: "Reload…" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Save as…" })).toHaveLength(2);
  });
});

describe("Save as", () => {
  const box = () => screen.getByRole("dialog", { name: "Save as a new document" });

  it("starts from the title and the project, says what empty means, and goes on with the copy", async () => {
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine", project: "Unsorted" }));
    ipc.getDocument.mockResolvedValue(row());
    await openDocument();
    press("S", { ctrlKey: true, shiftKey: true });
    await act(async () => {});
    const title = within(box()).getByRole<HTMLInputElement>("textbox", { name: "Title" });
    const project = within(box()).getByRole<HTMLInputElement>("combobox", { name: "Project" });
    expect(title.value).toBe("Notes (copy)");
    expect(document.activeElement).toBe(title);
    expect(project.value).toBe("Kitchen");
    fireEvent.change(project, { target: { value: "Attic" } });
    expect(within(box()).getByText("PM makes a new project called “Attic”.")).toBeTruthy();
    // Another name PM was taught for a project it has.
    fireEvent.change(project, { target: { value: "Allotment" } });
    expect(
      within(box()).getByText("“Allotment” is another name for “Garden”, so it goes there."),
    ).toBeTruthy();
    // Suggestions are off, as they are to begin with.
    fireEvent.change(project, { target: { value: "" } });
    expect(
      within(box()).getByText(
        "Empty means Unsorted: it waits under To review in Documents for you to file it.",
      ),
    ).toBeTruthy();
    localStorage.setItem(REVIEW_AI_KEY, "true");
    fireEvent.change(project, { target: { value: " " } });
    expect(within(box()).getByText(/where PM suggests a project/)).toBeTruthy();
    fireEvent.change(project, { target: { value: "" } });
    fireEvent.change(title, { target: { value: "Mine" } });
    await act(
      async () => void fireEvent.click(within(box()).getByRole("button", { name: "Save" })),
    );
    expect(ipc.createDocument).toHaveBeenCalledWith("Mine", "", edit().body, 7);
    expect(screen.getByRole("dialog", { name: "Mine" })).toBeTruthy();
    expect(page().getAttribute("aria-label")).toBe("Mine, text");
    expect(
      screen.getAllByText("Saved as “Mine”. The original is unchanged.").length,
    ).toBeGreaterThan(0);
    // In a small window it is the words beside it that wrap (jsdom lays nothing out to measure).
    expect(footer("Open original").className).toMatch(/shrink-0 whitespace-nowrap/);
    await act(async () => void fireEvent.click(footer("Open original")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.getDocument).toHaveBeenCalledWith(7);
    expect(reading?.id).toBe(7);
  });

  it("keeps the form and the text when it is refused", async () => {
    ipc.createDocument.mockResolvedValue({
      status: "refused",
      because: "rebuilding",
      message: "PM is rebuilding.",
    });
    await openDocument();
    fireEvent.click(footer("Save as…"));
    await act(
      async () => void fireEvent.click(within(box()).getByRole("button", { name: "Save" })),
    );
    expect(within(box()).getByText("PM is rebuilding.")).toBeTruthy();
  });

  it.each([
    [
      "a refusal",
      () => ipc.createDocument.mockResolvedValue(refusal("rebuilding", "PM is rebuilding.")),
      "PM is rebuilding.",
    ],
    ["an error", () => ipc.createDocument.mockRejectedValue("Disk full."), "Disk full."],
  ])("shows %s while the document engine isn't there too", async (_what, answer, words) => {
    ipc.sidecarStatus.mockResolvedValueOnce({ state: "not_installed" });
    await openDocument();
    fireEvent.click(footer("Save as…"));
    answer();
    const save = () => within(box()).getByRole("button", { name: "Save" });
    await act(async () => void fireEvent.click(save()));
    expect(within(box()).getByText(words)).toBeTruthy();
    // The one the engine's note says is said once.
    ipc.createDocument.mockResolvedValue(refusal("engine_not_ready", "Not set up."));
    await act(async () => void fireEvent.click(save()));
    expect(within(box()).queryByText(words)).toBeNull();
    expect(screen.queryByText("Not set up.")).toBeNull();
    expect(within(box()).getByText(/isn’t set up/)).toBeTruthy();
  });

  it("says what Markdown can't say before a second press saves it, engine or none", async () => {
    ipc.sidecarStatus.mockResolvedValueOnce({ state: "not_installed" });
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine" }));
    await openDocument({ body: "<!-- note -->\n\nAfter" });
    act(() => {
      const { state } = session().rich!;
      session().setState(state.apply(state.tr.delete(11, 14)));
    });
    fireEvent.click(footer("Save as…"));
    const save = () => within(box()).getByRole("button", { name: "Save" });
    await act(async () => void fireEvent.click(save()));
    expect(ipc.createDocument).not.toHaveBeenCalled();
    expect(within(box()).getByText(/Press Save again to save it anyway\.$/)).toBeTruthy();
    await act(async () => void fireEvent.click(save()));
    expect(ipc.createDocument).toHaveBeenCalledOnce();
  });

  it("knows the projects without their other names, and the other way round", async () => {
    ipc.listEntities.mockRejectedValueOnce("No.");
    await openDocument();
    fireEvent.click(footer("Save as…"));
    await act(async () => {});
    expect([...box().querySelectorAll("option")].map((o) => o.value)).toEqual([
      "Kitchen",
      "Garden",
    ]);
    // It may be another name for one, so PM doesn't say it is new.
    const project = within(box()).getByRole("combobox", { name: "Project" });
    fireEvent.change(project, { target: { value: "Allotment" } });
    expect(within(box()).queryByText(/PM makes a new project/)).toBeNull();
    fireEvent.click(within(box()).getByRole("button", { name: "Cancel" }));
    ipc.listProjects.mockRejectedValueOnce("No.");
    fireEvent.click(footer("Save as…"));
    await act(async () => {});
    fireEvent.change(within(box()).getByRole("combobox", { name: "Project" }), {
      target: { value: "Allotment" },
    });
    expect(within(box()).getByText(/is another name for “Garden”/)).toBeTruthy();
  });

  it("says a title or a project's name is too long beside its own box", async () => {
    await openDocument();
    fireEvent.click(footer("Save as…"));
    const long = { target: { value: "x".repeat(201) } };
    const save = () => within(box()).getByRole<HTMLButtonElement>("button", { name: "Save" });
    const title = within(box()).getByRole("textbox", { name: "Title" });
    fireEvent.change(title, long);
    expect(within(box()).getByRole("alert").textContent).toMatch(/^That title is too long/);
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(save().disabled).toBe(true);
    fireEvent.change(title, { target: { value: "Mine" } });
    expect(save().disabled).toBe(false);
    fireEvent.change(within(box()).getByRole("combobox", { name: "Project" }), long);
    expect(within(box()).getByRole("alert").textContent).toMatch(/^That project name is too long/);
    expect(save().disabled).toBe(true);
  });

  it("is the only save for a document PM won't write over, with the reason in view", async () => {
    await openDocument({
      policy: { mode: "copy_only", reason: "PM took this text out of a PDF." },
    });
    expect(screen.getByText(/took this text out of a PDF/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    press("s", { ctrlKey: true });
    await act(async () => {});
    expect(box()).toBeTruthy();
  });
});

describe("with the document engine not set up", () => {
  const setUp = (within_: HTMLElement = document.body) =>
    within(within_).getByRole("button", { name: "Set it up now" });

  it("says so as the editor opens, and sets it up with the text kept", async () => {
    ipc.sidecarStatus.mockResolvedValueOnce({ state: "not_installed" });
    let ready!: () => void;
    ipc.ensureSidecar.mockReturnValueOnce(new Promise((r) => (ready = r)));
    await openDocument();
    expect(screen.getByText(/document engine isn’t set up/)).toBeTruthy();
    type("Mine. ");
    fireEvent.click(setUp());
    expect(screen.getByRole("button", { name: "Setting up…" })).toBeTruthy();
    expect(screen.getByText(/You can go on writing/)).toBeTruthy();
    await act(async () => ready());
    expect(screen.queryByText(/document engine isn’t set up/)).toBeNull();
    expect(screen.getAllByText("The document engine is ready. You can save now.")).toBeTruthy();
    expect(session().text()).toMatch(/^Mine\. /);
  });

  it("says a set-up failed, without its raw error, and opens the guide to why", async () => {
    const error = "pip install requirements failed";
    ipc.sidecarStatus.mockResolvedValue({ state: "error", message: error, kind: "pip_failed" });
    await openDocument();
    expect(screen.getByText(/couldn’t set up its document engine/)).toBeTruthy();
    expect(screen.queryByText(error)).toBeNull();
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Troubleshoot" })),
    );
    fireEvent.click(screen.getByRole("button", { name: "Technical details" }));
    expect(screen.getByText(error)).toBeTruthy();
    let ready!: () => void;
    ipc.ensureSidecar.mockReturnValueOnce(new Promise((r) => (ready = r)));
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Retry setup" })),
    );
    expect(ipc.ensureSidecar).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Setting up…" }));
    await act(async () => ready());
    expect(document.activeElement).toBe(page());
    expect(screen.queryByText(/couldn’t set up its document engine/)).toBeNull();
    expect(screen.getByRole("dialog", { name: "Notes" })).toBeTruthy();
    ipc.sidecarStatus.mockResolvedValue({ state: "ready" });
  });

  it("goes on in the text when it is ready, also under a reason that stays", async () => {
    ipc.sidecarStatus.mockResolvedValueOnce({ state: "not_installed" });
    ipc.saveDocumentText.mockResolvedValue(refusal("stale", "No."));
    await openDocument();
    type("Mine. ");
    await act(async () => void press("s", { ctrlKey: true }));
    setUp().focus();
    await act(async () => void fireEvent.click(setUp()));
    expect(screen.getAllByText("No.").length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(page());
  });

  it("offers it where a save was refused for it", async () => {
    ipc.saveDocumentText.mockResolvedValue({
      status: "refused",
      because: "engine_not_ready",
      message: "PM's document engine isn't set up yet, so nothing was saved.",
    });
    await openDocument();
    type("Mine. ");
    await act(async () => void press("s", { ctrlKey: true }));
    await act(async () => void fireEvent.click(setUp()));
    expect(ipc.ensureSidecar).toHaveBeenCalledOnce();
    ipc.saveDocumentText.mockResolvedValue(saved());
    await act(async () => void press("s", { ctrlKey: true }));
    expect(screen.getAllByRole("status").pop()!.textContent).toBe("Saved");
  });

  it("offers it in the Save form, which keeps what was typed there", async () => {
    ipc.createDocument.mockResolvedValue({
      status: "refused",
      because: "engine_not_ready",
      message: "PM's document engine isn't set up yet, so nothing was saved.",
    });
    await openDocument();
    fireEvent.click(footer("Save as…"));
    const form = screen.getByRole("dialog", { name: "Save as a new document" });
    const title = within(form).getByRole<HTMLInputElement>("textbox", { name: "Title" });
    fireEvent.change(title, { target: { value: "Mine" } });
    const save = () =>
      act(async () => void fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    await save();
    const button = setUp(form);
    button.focus();
    await act(async () => void fireEvent.click(button));
    // The button has gone with its note. The form says why, and has the focus.
    expect(within(form).getByText("The document engine is ready. You can save now.")).toBeTruthy();
    expect(document.activeElement).toBe(within(form).getByRole("button", { name: "Save" }));
    expect(title.value).toBe("Mine");
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Mine" }));
    await save();
    expect(screen.getByRole("dialog", { name: "Mine" })).toBeTruthy();
  });
});

describe("closing with something unsaved", () => {
  it.each([
    ["Escape", () => press("Escape")],
    ["Close", () => fireEvent.click(footer("Close"))],
  ])("%s asks, and keeps the text unless told to discard it", async (_how, leave) => {
    await openDocument();
    type("Mine. ");
    leave();
    expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Keep editing");
    press("Escape");
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
    expect(session().text()).toMatch(/^Mine\. /);
    leave();
    const ask = await screen.findByRole("dialog", { name: "Discard changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    expect(editorShown().state).toBe("closed");
  });

  // With its key code, as an engine sends it: ProseMirror keeps the key by that, in any block.
  it.each(["Hello", "- one\n  - two", "| A |\n|---|\n| 1 |", "> ```\n> code\n> ```"])(
    "Escape with the cursor in the text of %j asks once, and closes when nothing was typed",
    async (body) => {
      await openDocument({ body });
      const escape = (init: object = {}) =>
        fireEvent.keyDown(page(), { key: "Escape", code: "Escape", keyCode: 27, ...init });
      const change = (to: (state: EditorState) => Transaction) =>
        act(() => {
          const { state } = session().rich!;
          session().setState(state.apply(to(state)));
        });
      change(({ tr, doc }) => tr.setSelection(TextSelection.atEnd(doc)));
      expect(document.activeElement).toBe(page());
      change(({ tr }) => tr.insertText("Mine"));
      // It drops what an input method is composing, and nothing else: here while it composes, and in
      // WebKit after it has.
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
        escape(init);
        expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
      }
      escape();
      expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
      press("Escape");
      expect(document.activeElement).toBe(page());
      change(({ tr, selection: { from } }) => tr.delete(from - 4, from));
      escape();
      expect(editorShown().state).toBe("closed");
    },
  );

  it("keeps the text while the curtain is up over it", async () => {
    await openDocument();
    type("Mine. ");
    cleanup();
    await mount();
    await screen.findByRole("textbox", { name: "Notes, text" }, WAIT);
    expect(page().textContent).toContain("Mine. ");
  });
});

describe("a quit the backend holds", () => {
  const quit = () => act(async () => ipc.onQuitHeld.mock.lastCall![0]());
  const questions = () => screen.queryAllByRole("dialog", { name: "Discard changes?" });
  const answers = () => ipc.answerQuit.mock.calls.map(([goOn]) => goOn);

  it("tells the backend when there is text to lose, and when there no longer is", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved());
    await openDocument();
    expect(ipc.setUnsavedText).not.toHaveBeenCalled();
    type("Mine. ");
    type("More. ");
    await act(async () => {});
    expect(ipc.setUnsavedText.mock.calls).toEqual([[true]]);
    await act(async () => void press("s", { ctrlKey: true }));
    expect(ipc.setUnsavedText.mock.calls).toEqual([[true], [false]]);
  });

  it("answers at once, and asks once however often PM is told to quit", async () => {
    await openDocument();
    type("Mine. ");
    screen.getByText("Opener").focus();
    await quit();
    await quit();
    expect(answers()).toEqual([false, false]);
    expect(questions()).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe("Keep editing");
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(questions()).toHaveLength(0);
    expect(answers()).toEqual([false, false]);
    expect(session().text()).toMatch(/^Mine\. /);
    // The window's own button had focus. The text has it now.
    expect(document.activeElement).toBe(page());
    await quit();
    fireEvent.click(screen.getByRole("button", { name: "Discard and quit PM" }));
    expect(answers()).toEqual([false, false, false, true]);
  });

  it("takes the place of the question about closing the document", async () => {
    await openDocument();
    type("Mine. ");
    press("Escape");
    await quit();
    expect(questions()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Discard and quit PM" }));
    expect(answers()).toEqual([false, true]);
    expect(editorShown().state).toBe("open");
  });

  it("asks inside the Save as form, and Escape goes back to the form", async () => {
    await openDocument();
    type("Mine. ");
    fireEvent.click(footer("Save as…"));
    await quit();
    const form = screen.getByRole("dialog", { name: "Save as a new document" });
    expect(form.contains(questions()[0])).toBe(true);
    press("Escape");
    expect(questions()).toHaveLength(0);
    expect(form.isConnected).toBe(true);
  });

  it("waits for a save on its way and then quits, or asks if told to quit again", async () => {
    let give!: (v: DocumentWrite) => void;
    ipc.saveDocumentText.mockImplementation(() => new Promise((r) => (give = r)));
    await openDocument();
    type("Mine. ");
    press("s", { ctrlKey: true });
    await quit();
    expect(questions()).toHaveLength(0);
    await act(async () => give(saved()));
    expect(answers()).toEqual([false, true]);
    type("More. ");
    press("s", { ctrlKey: true });
    await quit();
    await quit();
    expect(questions()).toHaveLength(1);
  });

  it("asks when the save it waited for is refused", async () => {
    ipc.saveDocumentText.mockResolvedValue({ status: "refused", because: "stale", message: "No." });
    await openDocument();
    type("Mine. ");
    press("s", { ctrlKey: true });
    await quit();
    expect(questions()).toHaveLength(1);
    expect(answers()).toEqual([false]);
  });

  it("asks with no editor on screen too, and offers the text before PM starts again", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await openDocument();
    type("Mine. ");
    cleanup();
    // The curtain, say: App draws nothing else.
    render(
      <ThemeProvider>
        <UnsavedQuestion />
      </ThemeProvider>,
    );
    await quit();
    expect(questions()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    const go = vi.fn();
    await act(async () => beforeLosingText("restart", go));
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Copy my text" })),
    );
    expect(writeText.mock.calls[0][0]).toMatch(/^Mine\. /);
    expect(screen.getByText("Copied")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard and go on" }));
    expect(go).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("moves onto the cover over a changing vault, and back when that goes", async () => {
    await openDocument();
    type("Mine. ");
    await quit();
    const asked = questions()[0];
    await act(async () => setVaultChange("closing"));
    render(
      <ThemeProvider>
        <VaultChangeCover />
      </ThemeProvider>,
    );
    await act(async () => {});
    const cover = screen.getByRole("alertdialog", { name: "PM closes when this is done" });
    expect(asked.isConnected).toBe(false);
    expect(questions()).toHaveLength(1);
    expect(cover.contains(questions()[0])).toBe(true);
    await act(async () => setVaultChange("still"));
    expect(questions()).toHaveLength(1);
    expect(questions()[0].closest("[inert]")).toBeNull();
    // Answered there, too: a quit isn't kept waiting for the change.
    await act(async () => setVaultChange("closing"));
    expect(questions()).toHaveLength(1);
    const discard = screen.getByRole("button", { name: "Discard and quit PM" });
    await act(async () => void fireEvent.click(discard));
    expect(answers()).toEqual([false, true]);
    await act(async () => setVaultChange("still"));
  });

  it("asks again without the screen it was asked over, when that goes", async () => {
    await openDocument();
    type("Mine. ");
    await quit();
    // The vault goes to another account: App takes the editor down.
    await act(async () => gone?.());
    expect(questions()).toHaveLength(1);
    expect(questions()[0].isConnected).toBe(true);
  });
});

describe("a new document", () => {
  const start = async () => {
    ipc.createDocument.mockResolvedValue(saved({ id: 9, title: "Hello", project: "Garden" }));
    await mount();
    await act(async () => {
      await newDocument("Garden");
    });
    await screen.findByRole("textbox", { name: "New document, text" }, WAIT);
  };
  const title = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Title" });

  it("is saved from the window itself, with the title and project at its top", async () => {
    await start();
    ipc.saveDocumentText.mockResolvedValue(saved({ id: 9, title: "Mine", project: "Garden" }));
    expect((footer("Save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save as…" })).toBeNull();
    expect(title().value).toBe("");
    expect(title().placeholder).toBe("New document");
    expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Project" }).value).toBe(
      "Garden",
    );
    type("Hello");
    // The same key as Save as makes no second one.
    await act(async () => void press("S", { ctrlKey: true, shiftKey: true }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    // Without a title it is called by its first line, which PM says.
    expect(ipc.createDocument).toHaveBeenCalledWith("", "Garden", "Hello", null);
    expect(title().value).toBe("Hello");
    expect(document.activeElement).toBe(page());
    fireEvent.change(title(), { target: { value: "Mine" } });
    await act(async () => void press("s", { ctrlKey: true }));
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(9, "h2", "Hello", "Mine");
  });

  it("says it is the person's own, and when it was made once it is", async () => {
    await start();
    const made = "2026-07-30T09:00:00Z";
    expect(screen.getByText("Author").textContent).toBe("Author You");
    expect(screen.queryByText("Created")).toBeNull();
    ipc.createDocument.mockResolvedValue(
      saved({ id: 9, source_id: "doc:x", ingested_at: made, pm_refreshed_at: null }),
    );
    type("Hello");
    await act(async () => void press("s", { ctrlKey: true }));
    expect(screen.getByText("Created").textContent).toBe(`Created ${formatDateTime(made)}`);
    expect(screen.getByText("Last edited").textContent).toBe(`Last edited ${formatDateTime(made)}`);
    expect(screen.getByText("Author").textContent).toBe("Author You");
  });

  it("asks what Markdown can't say in the window, and Save anyway makes it", async () => {
    await start();
    act(() => session().setPlain(""));
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    act(() => session().setPlain("<!-- note -->\n\nAfter"));
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    act(() => {
      const { state } = session().rich!;
      session().setState(state.apply(state.tr.delete(11, 14)));
    });
    await act(async () => void press("s", { ctrlKey: true }));
    expect(ipc.createDocument).not.toHaveBeenCalled();
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Save anyway" })),
    );
    expect(ipc.createDocument).toHaveBeenCalledWith("", "Garden", "<!-- note \n\nAfter", null);
  });
});

describe("the title and the project", () => {
  const title = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Title" });
  const project = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Project" });

  it("changes the title where it stands, with Enter on to the text", async () => {
    ipc.saveDocumentText.mockResolvedValue(saved({ title: "Plans" }));
    await openDocument();
    fireEvent.change(title(), { target: { value: "Plans" } });
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Plans" })).toBeTruthy();
    title().focus();
    press("Enter", { isComposing: true });
    expect(document.activeElement).toBe(title());
    press("Enter");
    expect(document.activeElement).toBe(page());
    await act(async () => void fireEvent.click(footer("Save")));
    expect(ipc.saveDocumentText).toHaveBeenCalledWith(7, "h1", edit().body, "Plans");
    expect(screen.getAllByText("Saved").length).toBeGreaterThan(0);
  });

  it("puts back a title that was only emptied", async () => {
    await openDocument();
    title().focus();
    fireEvent.change(title(), { target: { value: " " } });
    fireEvent.blur(title());
    expect(title().value).toBe("Notes");
    expect(session().dirty()).toBe(false);
  });

  it("files the document somewhere else, and says what a new name does", async () => {
    ipc.getDocument.mockResolvedValue(row());
    ipc.setDocumentMetadata.mockResolvedValue(row({ project: "Attic" }));
    await openDocument();
    expect(project().value).toBe("Kitchen");
    fireEvent.change(project(), { target: { value: "Attic" } });
    expect(screen.getByText("PM makes a new project called “Attic”.")).toBeTruthy();
    await act(async () => void press("s", { ctrlKey: true }));
    // The text is as it was, so only the filing is written.
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    expect(ipc.setDocumentMetadata).toHaveBeenCalledWith(7, "Attic", [], [], undefined);
    expect(session().dirty()).toBe(false);
  });

  it("offers every project there is, whatever is in the box", async () => {
    await openDocument();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Choose a project" }));
    expect(screen.getAllByRole("menuitemradio").map((i) => i.textContent)).toEqual([
      "Unsorted",
      "✓Kitchen",
      "Garden",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Garden" }));
    expect(project().value).toBe("Garden");
    expect(session().refiled).toBe(true);
  });

  it("a press on the project chooses all of it, and a second one puts the cursor there", async () => {
    await openDocument();
    /** Whether the end of the press is left to the browser, which puts the cursor there. */
    const press = () => {
      fireEvent.mouseDown(project());
      project().focus();
      return fireEvent.mouseUp(project());
    };
    expect(press()).toBe(false);
    expect(project().selectionEnd! - project().selectionStart!).toBe("Kitchen".length);
    expect(press()).toBe(true);
  });

  it("says a name is too long beside its own box, and saves nothing", async () => {
    await openDocument();
    fireEvent.change(title(), { target: { value: "x".repeat(201) } });
    expect(screen.getByRole("alert").textContent).toMatch(/^That title is too long/);
    expect((footer("Save") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => void press("s", { ctrlKey: true }));
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();
    fireEvent.change(title(), { target: { value: "Notes" } });
    fireEvent.change(project(), { target: { value: "x".repeat(201) } });
    expect(screen.getByRole("alert").textContent).toMatch(/^That project name is too long/);
  });

  it("only shows them where PM won't write over the document", async () => {
    await openDocument({ policy: { mode: "copy_only", reason: "From a PDF." } });
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy();
    expect(screen.getByText("Project").textContent).toBe("Project Kitchen");
  });
});

describe("the menus of the toolbar", () => {
  const choose = (button: string, item: string) => {
    fireEvent.click(screen.getByRole("button", { name: button }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: item }));
  };
  const markdown = () => {
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /, as Markdown$/ });
    box.focus();
    box.setSelectionRange(0, 3);
    fireEvent.select(box);
  };
  const select = () =>
    act(() => {
      const { state } = session().rich!;
      session().setState(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 4))));
    });

  it.each([
    ["on the page", select],
    ["in the Markdown", markdown],
  ])(
    "colour, highlight, align and set the style of the words chosen, %s",
    async (_where, start) => {
      await openDocument({ body: "one two" });
      start();
      choose("Text colour", "Red");
      expect(session().text()).toBe('<span style="color:#c5221f">one</span> two');
      choose("Text colour", "Automatic");
      choose("Highlight", "Yellow");
      expect(session().text()).toBe("<mark>one</mark> two");
      choose("Highlight", "None");
      choose("More text styles", "Heading 5");
      choose("Align", "Centre");
      expect(session().text()).toBe('<div align="center">\n\n##### one two\n\n</div>');
      fireEvent.click(screen.getByRole("button", { name: "More text styles" }));
      const now = screen.getByRole("menuitemradio", { name: "Heading 5" });
      expect(now.getAttribute("aria-checked")).toBe("true");
      // Chosen again it stays: only its own button takes a heading off.
      fireEvent.click(now);
      expect(session().text()).toContain("##### one");
    },
  );
});

describe("find and replace", () => {
  const find = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Find" });
  const status = () => within(screen.getByRole("search")).getByRole("status").textContent;
  const markdown = () => fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));

  it.each([
    ["on the page", () => {}],
    ["in the Markdown", markdown],
  ])("goes from one to the next and changes them, %s", async (_where, start) => {
    await openDocument({ body: "red one\n\nred two\n\nRed three" });
    start();
    press("f", { ctrlKey: true });
    expect(document.activeElement).toBe(find());
    fireEvent.change(find(), { target: { value: "red" } });
    expect(status()).toBe("1 of 3");
    press("Enter");
    expect(status()).toBe("2 of 3");
    press("Enter", { shiftKey: true });
    press("Enter", { shiftKey: true });
    expect(status()).toBe("3 of 3");
    fireEvent.click(screen.getByRole("checkbox", { name: "Match case" }));
    expect(status()).toBe("1 of 2");
    const other = screen.getByRole("textbox", { name: "Replace with" });
    fireEvent.change(other, { target: { value: "blue" } });
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(session().text()).toBe("blue one\n\nred two\n\nRed three");
    expect(status()).toBe("1 of 1");
    fireEvent.click(screen.getByRole("button", { name: "Replace all" }));
    expect(session().text()).toBe("blue one\n\nblue two\n\nRed three");
    expect(status()).toBe("1 replaced");
  });

  it("Escape closes it, not the document, and goes back to the text", async () => {
    await openDocument();
    fireEvent.click(screen.getByRole("button", { name: "Find and replace" }));
    fireEvent.change(find(), { target: { value: "nowhere" } });
    expect(status()).toBe("Not found");
    press("Escape");
    expect(screen.queryByRole("search")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Notes" })).toBeTruthy();
    expect(document.activeElement).toBe(page());
  });

  it("looks through the document again when it is reloaded", async () => {
    await openDocument({ body: "red" });
    press("f", { ctrlKey: true });
    fireEvent.change(find(), { target: { value: "red" } });
    ipc.documentEditText.mockResolvedValue(edit({ body: "red red" }));
    await act(() => session().reload());
    expect(status()).toMatch(/of 2$/);
  });
});

describe("the length of the text", () => {
  it("is said at the top, and how much of it is chosen", async () => {
    await openDocument({ body: "one two **three**" });
    expect(screen.getByText("3 words").title).toBe("13 characters");
    act(() => {
      const { state } = session().rich!;
      session().setState(state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 8))));
    });
    expect(screen.getByText("2 of 3 words").title).toBe("7 characters selected");
  });
});

describe("the Markdown view", () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: /, as Markdown$/ });
  const start = async (body: string, from: number, to = from) => {
    await openDocument({ body });
    fireEvent.click(screen.getByRole("switch", { name: "Markdown" }));
    box().focus();
    box().setSelectionRange(from, to);
    fireEvent.select(box());
  };
  const chosen = () => box().value.slice(box().selectionStart, box().selectionEnd);

  it("has the same buttons, which write the marks and show which are on", async () => {
    await start("one two", 4, 7);
    const bold = screen.getByRole("button", { name: "Bold" });
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(bold);
    expect(box().value).toBe("one **two**");
    expect(session().text()).toBe("one **two**");
    expect(chosen()).toBe("two");
    expect(document.activeElement).toBe(box());
    expect(bold.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Checklist" }));
    expect(box().value).toBe("- [ ] one **two**");
  });

  it("types into the box where the engine lets it, so its own Undo knows", async () => {
    const typed = vi.fn(() => true);
    document.execCommand = typed;
    try {
      await start("one two", 4, 7);
      fireEvent.click(screen.getByRole("button", { name: "Large heading" }));
      expect(typed).toHaveBeenCalledWith("insertText", false, "# ");
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      expect(typed).toHaveBeenLastCalledWith("undo");
    } finally {
      delete (document as { execCommand?: unknown }).execCommand;
    }
  });

  it("has the same keys", async () => {
    await start("- a", 3);
    press("Enter", { keyCode: 13 });
    expect(box().value).toBe("- a\n- ");
    press("Tab", { keyCode: 9 });
    expect(box().value).toBe("- a\n  - ");
    // The first item has nowhere to go, and the key stays the list's.
    box().setSelectionRange(3, 3);
    expect(press("Tab", { keyCode: 9 })).toBe(false);
    box().setSelectionRange(2, 3);
    press("b", { ctrlKey: true });
    expect(box().value).toBe("- **a**\n  - ");
    press("F10");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Undo" }));
    press("Escape");
    expect(document.activeElement).toBe(box());
  });

  it("makes a link of the words chosen, until the text under the panel changes", async () => {
    await start("one two", 4, 7);
    press("k", { ctrlKey: true });
    const address = () => screen.queryByRole("textbox", { name: "Link" });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Text" }).value).toBe("two");
    fireEvent.change(address()!, { target: { value: "example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(box().value).toBe("one [two](https://example.org)");
    expect(address()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    expect(address()).toBeTruthy();
    act(() => session().setPlain("other"));
    expect(address()).toBeNull();
  });

  it("adds a table of the size chosen", async () => {
    await start("one", 1);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const grid = screen.getByRole("slider", { name: "Table size, columns by rows" });
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    fireEvent.keyDown(grid, { key: "ArrowUp" });
    fireEvent.keyDown(grid, { key: "Enter" });
    expect(screen.queryByRole("slider")).toBeNull();
    expect(box().value).toBe("one\n\n|     |     |\n| --- | --- |\n|     |     |");
  });
});
