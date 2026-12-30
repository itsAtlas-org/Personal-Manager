// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Edit in the reader's header (#1135): there where the policy allows it, a reason where it doesn't, the
// Pinboard for a note's own copy; and the reader follows what the editor saves.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, DocumentEditPolicy } from "../lib/types";

const data = vi.hoisted(() => ({
  policy: { mode: "in_place", reason: "" } as DocumentEditPolicy,
  body: "First words",
}));
const ipc = vi.hoisted(() => ({ readDocumentBody: vi.fn(async () => data.body) }));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    documentEditPolicy: vi.fn(async () => data.policy),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
    vaultStatus: vi.fn(async () => null),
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
const editDocument = vi.hoisted(() => vi.fn());
vi.mock("../lib/docEditor/shown", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  editDocument,
}));

import { CapabilityProvider } from "../lib/capabilities";
import { announceWritten } from "../lib/documentWrites";
import { ReaderProvider, useReader } from "../lib/reader";
import { ThemeProvider } from "../theme";
import { Modal } from "./ui";

const row = (over: Partial<Document> = {}) =>
  ({
    id: 7,
    title: "Notes",
    project: "Kitchen",
    linked_projects: [],
    tags: [],
    source_type: "vault",
    source_id: null,
    external_ref: null,
    ingested_at: "2026-07-30T09:00:00Z",
    ...over,
  }) as unknown as Document;

const onOpenPinboard = vi.fn();
function Open({ doc }: { doc: Document }) {
  const { openReader } = useReader();
  return <button onClick={() => openReader(doc)}>Read</button>;
}

async function read(doc = row(), over: { policy?: DocumentEditPolicy; dialog?: boolean } = {}) {
  data.policy = over.policy ?? { mode: "in_place", reason: "You wrote this in PM." };
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="documents" onOpenPinboard={onOpenPinboard}>
          <Open doc={doc} />
          {over.dialog && (
            <Modal open label="On top" onClose={() => {}}>
              <button type="button">In it</button>
            </Modal>
          )}
        </ReaderProvider>
      </CapabilityProvider>
    </ThemeProvider>,
  );
  await act(async () => void fireEvent.click(screen.getByText("Read")));
}

// jsdom has no ResizeObserver, which a panel that escapes clipping watches itself with.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

beforeEach(() => {
  vi.clearAllMocks();
  data.body = "First words";
});
afterEach(cleanup);

describe("Edit in the reader", () => {
  it("opens the editor on the document, and says what a save changes", async () => {
    await read();
    const edit = screen.getByRole("button", { name: "Edit" });
    expect(edit.title).toBe("You wrote this in PM.");
    fireEvent.click(edit);
    expect(editDocument).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  });

  it("is Edit a copy when PM won't write over the document", async () => {
    await read(row(), { policy: { mode: "copy_only", reason: "It came out of a PDF." } });
    expect(screen.getByRole("button", { name: "Edit a copy" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("isn't there when it can't be edited, with the reason only where it helps", async () => {
    const policy = { mode: "none", reason: "This file lives in Google Drive." } as const;
    await read(row({ source_type: "index_only", source_id: "gdrive:a:b" }), { policy });
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    const about = () => screen.getByRole("button", { name: "Information about this document" });
    fireEvent.click(about());
    expect(screen.getByText(policy.reason)).toBeTruthy();
    cleanup();
    await read(row({ source_type: "chat" }), { policy: { mode: "none", reason: "A chat." } });
    fireEvent.click(about());
    expect(screen.queryByText("A chat.")).toBeNull();
  });

  it("goes to the Pinboard for a note's own copy, and not for an answer saved from a chat", async () => {
    const policy = { mode: "copy_only", reason: "From a note." } as const;
    await read(row({ source_id: "note:w1" }), { policy });
    fireEvent.click(screen.getByRole("button", { name: "Edit on the Pinboard" }));
    expect(onOpenPinboard).toHaveBeenCalledOnce();
    cleanup();
    await read(row({ source_id: "note:chat-4" }), { policy });
    expect(screen.queryByRole("button", { name: "Edit on the Pinboard" })).toBeNull();
  });
});

describe("after the editor saves", () => {
  it("shows the new title and reads the text again", async () => {
    await read();
    expect(screen.getByText("First words")).toBeTruthy();
    data.body = "Second words";
    await act(async () => announceWritten(row({ title: "Notes 2" })));
    expect(screen.getByText("Notes 2")).toBeTruthy();
    expect(screen.getByText("Second words")).toBeTruthy();
  });

  it("goes on with a copy, and leaves another document alone", async () => {
    await read();
    await act(async () => announceWritten(row({ id: 9, title: "Mine" }), 7));
    expect(screen.getByText("Mine")).toBeTruthy();
    await act(async () => announceWritten(row({ id: 12, title: "Other" }), 7));
    expect(screen.queryByText("Other")).toBeNull();
  });
});

describe("the full address", () => {
  const external_ref = "https://drive.example/file/abc";
  async function caret() {
    await read(row({ source_type: "index_only", source_id: "gdrive:a:b", external_ref }));
    return screen.getByRole("button", { name: "Show the full address" });
  }
  const copy = () => screen.queryByRole("button", { name: "Copy" });

  it("opens outside the reader's scrolling body, so a narrow reader can't cut it off", async () => {
    fireEvent.click(await caret());
    const panel = screen.getByRole("group", { name: "Full source address" });
    expect(panel.parentElement).toBe(document.body);
  });

  it("takes focus when opened from the keyboard, and Escape gives it back", async () => {
    const button = await caret();
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(copy());
    fireEvent.keyDown(copy()!, { key: "Escape" });
    expect(copy()).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(screen.getByText("Notes")).toBeTruthy();
  });

  it("is next after its caret for Tab, and closes as Tab leaves it", async () => {
    const button = await caret();
    fireEvent.click(button, { detail: 1 });
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(button, { key: "Tab" });
    expect(document.activeElement).toBe(copy());
    fireEvent.keyDown(copy()!, { key: "Tab" });
    expect(copy()).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});

describe("Escape", () => {
  it("closes the reader, but not from under a dialog over it", async () => {
    await read(row(), { dialog: true });
    fireEvent.keyDown(screen.getByText("In it"), { key: "Escape" });
    expect(screen.getByText("Notes")).toBeTruthy();
    cleanup();
    await read();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText("Notes")).toBeNull();
  });
});
