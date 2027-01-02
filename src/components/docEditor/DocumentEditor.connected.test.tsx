// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A connected document in the editor's window: the question before the first one, and what is there to
// press for a file that is somebody's own.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { EditBlock } from "../../lib/docEditor/connectedTypes";
import type { ConnectedOpened, Document } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  listDocumentDrafts: vi.fn(async () => ({ store: "here", drafts: [] })),
  // Nothing can be written down here, so everything that would lose the text asks (Drafts.test.tsx has
  // the other half).
  keepDocumentDraft: vi.fn(async () => Promise.reject(new Error("The vault is changing."))),
  allowConnectedEditing: vi.fn(),
  cancelSignIn: vi.fn(async () => {}),
  documentEditPolicy: vi.fn(),
  openConnectedDocument: vi.fn(),
  saveConnectedDocument: vi.fn(),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc, getPref: vi.fn(async () => null) };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      target[prop] ??= /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      return target[prop];
    },
  });
});

import { CapabilityProvider } from "../../lib/capabilities";
import { dropAllText, editDocument, editorShown } from "../../lib/docEditor/shown";
import { ReaderProvider } from "../../lib/reader";
import { signInClosed, signInOpened } from "../../lib/signInPages";
import { ThemeProvider } from "../../theme";
import { DocumentEditorHost } from "./DocumentEditorHost";

const row = {
  id: 7,
  title: "Beds",
  project: "Garden",
  linked_projects: [],
  tags: [],
  source_type: "index_only",
  source_id: "drive:x:y",
  ingested_at: "2026-07-30T09:00:00Z",
} as unknown as Document;

const GOOGLE_DOC: ConnectedOpened = {
  kind: "google_doc",
  mark: "m1",
  body: null,
  page: {
    blocks: [
      { t: "p", k: 1, s: "h1", look: { f: 20 }, r: [{ x: "Beds" }] },
      { t: "p", k: 2, r: [{ x: "Dig here " }, { at: 1, what: "picture" }] },
    ],
    pictures: [],
  },
};

async function open(opened: ConnectedOpened, allowed = true) {
  const elsewhere = { kind: opened.kind, home: "google_drive", allowed };
  const policy = { mode: "in_place", reason: "Saving changes the file.", elsewhere };
  ipc.documentEditPolicy.mockResolvedValue(policy);
  ipc.allowConnectedEditing.mockResolvedValue(policy);
  ipc.openConnectedDocument.mockResolvedValue({ status: "open", title: "Beds", policy, ...opened });
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="documents">
          <DocumentEditorHost view="documents" onView={() => {}} />
        </ReaderProvider>
      </CapabilityProvider>
    </ThemeProvider>,
  );
  await act(async () => {
    await editDocument(row);
  });
}
const page = () => screen.findByRole("textbox", { name: "Beds, text" }, { timeout: 5000 });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
  document.elementFromPoint ??= () => null;
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  act(dropAllText);
  cleanup();
});

it("asks before Google is asked, then opens the document", async () => {
  await open(GOOGLE_DOC, false);
  expect(screen.getByRole("dialog", { name: "Beds" }).textContent).toMatch(
    /Google has to let PM change them.*only when you press Save/,
  );
  expect(ipc.allowConnectedEditing).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(button("Ask Google")));
  expect(ipc.allowConnectedEditing).toHaveBeenCalledWith(7);
  expect((await page()).textContent).toContain("Dig here");
});

it("is closed by a no", async () => {
  await open(GOOGLE_DOC, false);
  fireEvent.click(button("Cancel"));
  expect(editorShown().state).toBe("closed");
  expect(ipc.allowConnectedEditing).not.toHaveBeenCalled();
});

const googlesPage = {
  id: 3,
  url: "https://accounts.google.com/o/oauth2/v2/auth?state=x",
  provider: "Google",
  label: "Google Drive editing",
  opened: true,
};

it("can be closed while Google's page is open, and stops waiting for it", async () => {
  await open(GOOGLE_DOC, false);
  ipc.allowConnectedEditing.mockReturnValue(new Promise(() => {}));
  await act(async () => fireEvent.click(button("Ask Google")));
  act(() => signInOpened(googlesPage));
  expect(screen.getByRole("dialog", { name: "Beds" }).textContent).toMatch(/Waiting for Google/);
  button(/Copy link/);
  fireEvent.click(button("Cancel"));
  expect(editorShown().state).toBe("closed");
  expect(ipc.cancelSignIn).toHaveBeenCalledExactlyOnceWith(3);
});

it("can be closed while the document is opening", async () => {
  await open(GOOGLE_DOC, false);
  ipc.openConnectedDocument.mockReturnValue(new Promise(() => {}));
  ipc.documentEditPolicy.mockReturnValue(new Promise(() => {}));
  act(dropAllText);
  act(() => void editDocument(row));
  fireEvent.click(button("Close"));
  expect(editorShown().state).toBe("closed");
  expect(ipc.cancelSignIn).not.toHaveBeenCalled();
});

it("lets go of a save that waits for Google's yes", async () => {
  await open(GOOGLE_DOC);
  await page();
  const shown = editorShown();
  if (shown.state !== "open") throw new Error(shown.state);
  let refuse: (why: string) => void = () => {};
  ipc.allowConnectedEditing.mockReturnValue(new Promise((_, no) => (refuse = no)));
  act(() => void shown.session.allowAndSave());
  act(() => signInOpened(googlesPage));
  ipc.cancelSignIn.mockImplementationOnce(async () => refuse("Google sign-in cancelled."));
  await act(async () => fireEvent.click(button("Cancel")));
  expect(ipc.cancelSignIn).toHaveBeenCalledExactlyOnceWith(3);
  expect(shown.session.saving).toBeNull();
  expect(shown.session.permitting).toBeNull();
  act(() => signInClosed(3));
  expect(screen.getAllByText("Google sign-in cancelled.").length).toBeGreaterThan(0);
});

it("shows the file's own look, and offers only what the file can hold", async () => {
  await open(GOOGLE_DOC);
  const text = await page();
  expect(text.querySelector("h1")!.style.fontSize).toBe("1.818em");
  expect(text.querySelector(".pm-doc-kept-picture")!.textContent).toBe("Picture");
  // Its name is Google's, and there is no Markdown of it.
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).readOnly).toBe(true);
  expect(screen.queryByRole("switch", { name: "Markdown" })).toBeNull();
  expect(button(/^Bold/).disabled || button(/^Bold/).ariaDisabled === "true").toBe(false);
});

it("saves with a different look only after Save anyway", async () => {
  await open(GOOGLE_DOC);
  await page();
  ipc.saveConnectedDocument.mockResolvedValue({
    status: "refused",
    because: "looks_different",
    message: "Some of this would look different.",
  });
  await act(async () => {
    const shown = editorShown();
    if (shown.state !== "open") throw new Error(shown.state);
    const { state } = shown.session.rich!;
    shown.session.setState(state.apply(state.tr.insertText("New ", 1)));
  });
  await act(async () => fireEvent.click(button("Save")));
  await act(async () => fireEvent.click(button("Save anyway")));
  expect(ipc.saveConnectedDocument.mock.calls.map((call) => call[3])).toEqual([false, true]);
});

/** Type `words` at the start of the page, then press Save, which answers with `blocks`. */
async function typeAndSave(words: string, blocks: EditBlock[]) {
  ipc.saveConnectedDocument.mockResolvedValue({
    status: "saved",
    document: row,
    opened: { ...GOOGLE_DOC, mark: "m2", page: { blocks, pictures: [] } },
    changed: true,
    came_back_different: false,
    indexed: true,
    joined: false,
    lost: [],
    apart: false,
  });
  await act(async () => {
    const shown = editorShown();
    if (shown.state !== "open") throw new Error(shown.state);
    const { state } = shown.session.rich!;
    shown.session.setState(state.apply(state.tr.insertText(words, 1)));
  });
  button("Save").focus();
  // A browser leaves its selection in the text when a button is focused; jsdom takes it along.
  document.getSelection()!.collapse((await page()).querySelector("h1")!.firstChild, words.length);
  await act(async () => fireEvent.click(button("Save")));
}

it("keeps the cursor in the text when a save draws its paragraph again", async () => {
  await open(GOOGLE_DOC);
  const text = await page();
  await typeAndSave("New ", [
    { t: "p", k: 1, s: "h1", look: { f: 26 }, r: [{ x: "New Beds" }] },
    { t: "p", k: 2, r: [{ x: "Dig here " }, { at: 1, what: "picture" }] },
  ]);
  expect(text.querySelector("h1")!.style.fontSize).toBe("2.364em");
  expect(document.activeElement).toBe(button("Save"));
  const at = document.getSelection()!;
  expect([at.anchorNode?.textContent, at.anchorOffset]).toEqual(["New Beds", 4]);
});

it("says that the file was edited just now", async () => {
  await open(GOOGLE_DOC);
  await page();
  await typeAndSave("New ", [{ t: "p", k: 1, s: "h1", r: [{ x: "New Beds" }] }]);
  const shown = editorShown();
  if (shown.state !== "open") throw new Error(shown.state);
  const { source_modified_at } = shown.session.row!;
  expect(Date.now() - Date.parse(source_modified_at!)).toBeLessThan(60_000);
});

it("shows what a table's cells are filled with", async () => {
  const cell = (k: number, x: string, bg?: string) => ({
    k,
    bg,
    b: [{ t: "p" as const, k: k + 1, r: [{ x }] }],
  });
  const table: EditBlock = {
    t: "table",
    k: 1,
    rows: [{ k: 2, c: [cell(3, "a", "#d3dfee"), cell(5, "b")] }],
  };
  await open({ ...GOOGLE_DOC, page: { blocks: [table], pictures: [] } });
  const [a, b] = (await page()).querySelectorAll("td");
  expect(a.style.getPropertyValue("--pm-behind")).toBe("#d3dfee");
  expect(a.className).toBe("pm-highlight");
  expect(b.className).toBe("");
});

it("has no formatting to press for a plain text file", async () => {
  await open({ kind: "text", mark: "m1", body: "a *b*", page: null });
  const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Beds" });
  const bar = screen.getByRole("toolbar");
  expect([...bar.querySelectorAll("button")].map((b) => b.ariaLabel)).toEqual([
    "Undo",
    "Redo",
    "Find and replace",
  ]);
  box.setSelectionRange(0, 1);
  fireEvent.keyDown(box, { key: "b", ctrlKey: true });
  expect(box.value).toBe("a *b*");
  // The browser puts the words in, not the Markdown of them.
  const data = { types: ["text/html"], getData: () => "<b>bold</b>" };
  expect(fireEvent.paste(box, { clipboardData: data })).toBe(true);
});

it("takes from a paste what a Google Doc can hold", async () => {
  await open(GOOGLE_DOC);
  const text = await page();
  const html =
    `<!-- mso- --><p data-key="1:1">In <b style="color:#cc0000">red</b></p><blockquote><p>Said</p></blockquote><hr><pre>a\nb</pre>` +
    `<ul><li><hr></li></ul><table><tr><td align=right>Bed</td><td>Rows</td></tr></table><p>End</p>`;
  const data = {
    types: ["text/plain", "text/html"],
    getData: (kind: string) => (kind === "text/html" ? html : "In red"),
  };
  fireEvent.paste(text, { clipboardData: data });
  ipc.saveConnectedDocument.mockResolvedValue({ status: "refused", because: "stale", message: "" });
  await act(async () => fireEvent.click(button("Save")));
  const { now } = ipc.saveConnectedDocument.mock.calls[0][2] as { now: EditBlock[] };
  const line = (x: string) => ({ t: "p", r: [{ x, code: true }] });
  expect(now.slice(0, 5)).toEqual([
    { t: "p", k: 1, s: "h1", r: [{ x: "In " }, { x: "red", b: true, c: "#cc0000" }] },
    { t: "p", r: [{ x: "Said" }] },
    line("a"),
    line("b"),
    {
      t: "table",
      rows: [
        {
          h: true,
          c: [
            { b: [{ t: "p", a: "right", r: [{ x: "Bed" }] }] },
            { b: [{ t: "p", r: [{ x: "Rows" }] }] },
          ],
        },
      ],
    },
  ]);
  expect(JSON.stringify(now)).not.toContain('"rule"');
});
