// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A document with its formatting in the reader: which of the two ways it opens in, what is asked for and
// when, and that nothing a file says reaches the page unchecked.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentView, DocView, FlowDoc } from "../lib/docView";
import type { Document } from "../lib/types";

const data = vi.hoisted(() => ({
  view: (async () => ({ view: null, changed: false, note: null })) as () => Promise<unknown>,
}));
const ipc = vi.hoisted(() => ({
  viewDocument: vi.fn(() => data.view()),
  viewDocumentPages: vi.fn(async (...[, pages]: [number, number[], number]) => ({
    pages: pages.map((n) => ({
      n,
      mime: "image/png",
      data: "AAAA",
      w: 10,
      h: 10,
      text: [[0.1, 0.1, 0.5, 0.05, `Words of page ${n + 1}`]],
      links: [
        [0, 0, 0.1, 0.1, "https://example.org/"],
        [0, 0, 0.1, 0.1, "javascript:alert(1)"],
      ],
    })),
  })),
  closeDocumentView: vi.fn(async () => {}),
  readDocumentBody: vi.fn(async () => "The plain words"),
  readDocumentImage: vi.fn(async () => null as unknown),
  fetchIndexOnlyBody: vi.fn(async () => ({ body: "The live words", aligned: true })),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    documentEditPolicy: vi.fn(async (id: number) => ({
      mode: id === 8 ? "in_place" : "none",
      reason: "",
    })),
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

import { CapabilityProvider } from "../lib/capabilities";
import { ThemeProvider } from "../theme";
import { DocumentReader } from "./DocumentReader";

const row = (over: Partial<Document> = {}) =>
  ({
    id: 7,
    title: "Kitchen plan.docx",
    project: "Kitchen",
    linked_projects: [],
    tags: [],
    ext: "docx",
    source_type: "vault",
    source_id: null,
    external_ref: null,
    pm_refreshed_at: null,
    ingested_at: "2026-07-30T09:00:00Z",
    ...over,
  }) as unknown as Document;

const flow = (over: Partial<FlowDoc> = {}): FlowDoc => ({
  kind: "flow",
  pictures: [],
  blocks: [{ t: "p", s: "h1", r: [{ x: "Kitchen plan" }] }],
  ...over,
});
const answers = (view: DocView | null, over: Partial<DocumentView> = {}) => {
  data.view = async () => ({ view, changed: false, note: null, ...over });
};
const reader = (doc: Document) => (
  <ThemeProvider>
    <CapabilityProvider>
      <DocumentReader doc={doc} stale={false} onClose={() => {}} />
    </CapabilityProvider>
  </ThemeProvider>
);
async function read(doc = row()) {
  let out!: ReturnType<typeof render>;
  await act(async () => {
    out = render(reader(doc));
  });
  return out;
}
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));

globalThis.ResizeObserver = class {
  constructor(private readonly tell: () => void) {}
  observe() {
    this.tell();
  }
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

beforeEach(() => {
  vi.clearAllMocks();
  answers(null);
});
afterEach(cleanup);

describe("a document with its formatting", () => {
  it("opens formatted, and reads the text only when it is asked for", async () => {
    answers(flow());
    await read();
    expect(screen.getByRole("heading", { level: 1, name: "Kitchen plan" })).toBeTruthy();
    expect(ipc.readDocumentBody).not.toHaveBeenCalled();
    await press("Text");
    expect(screen.getByText("The plain words")).toBeTruthy();
    await press("Formatted");
    await press("Text");
    expect(ipc.readDocumentBody).toHaveBeenCalledOnce();
  });

  it("says who wrote it where PM knows, and nothing where it doesn't", async () => {
    answers(flow());
    await read(row({ id: 8, source_id: "note:chat-8", written_by: "ai" }));
    expect(screen.getByText(/Written by an AI/)).toBeTruthy();
    for (const written_by of [null, undefined, "user"] as const) {
      cleanup();
      await read(row({ id: 9, written_by }));
      expect(screen.queryByText(/Written by/)).toBeNull();
    }
  });

  it("has the speakers above the text of a meeting, and of nothing else", async () => {
    ipc.readDocumentBody.mockResolvedValue("**Speaker 1** (0:04) Hello.");
    await read(row({ id: 8, source_id: "mod:atlas.meetings:20260701-100000" }));
    expect(screen.getByRole("button", { name: "Name them" })).toBeTruthy();
    cleanup();
    await read(row({ id: 8, source_id: "doc:1" }));
    expect(screen.queryByRole("button", { name: "Name them" })).toBeNull();
    ipc.readDocumentBody.mockResolvedValue("The plain words");
  });

  it("is the text when the file has no formatting, with nothing to choose", async () => {
    await read();
    expect(screen.getByText("The plain words")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Formatted" })).toBeNull();
  });

  it("is the text with the reason when the file can't be shown", async () => {
    answers(null, { note: "The file has moved." });
    await read();
    expect(screen.getByText("The file has moved.")).toBeTruthy();
    cleanup();
    data.view = () => Promise.reject(new Error("no"));
    await read();
    expect(screen.getByText(/couldn't show this file with its formatting/)).toBeTruthy();
    expect(screen.getByText("The plain words")).toBeTruthy();
  });

  it("opens with the text when that was changed in PM, and says which is which", async () => {
    answers(flow(), { changed: true });
    await read();
    expect(screen.getByText("The plain words")).toBeTruthy();
    await press("Formatted");
    expect(screen.getByText(/This is the file you added/)).toBeTruthy();
  });

  it("can be left for the text while the file is still on its way", async () => {
    data.view = () => new Promise(() => {});
    await read(
      row({ source_type: "index_only", source_id: "gdrive:a:b", external_ref: "https://d" }),
    );
    expect(ipc.fetchIndexOnlyBody).not.toHaveBeenCalled();
    await press("Show only the text");
    expect(screen.getByText("The live words")).toBeTruthy();
  });

  it("never shows one document's file under another's name", async () => {
    answers(flow());
    const { rerender } = await read();
    data.view = () => new Promise(() => {});
    await act(async () => rerender(reader(row({ id: 8, title: "Other" }))));
    expect(screen.queryByRole("heading", { name: "Kitchen plan" })).toBeNull();
    expect(screen.getByText(/Opening/)).toBeTruthy();
  });

  it("lets go of the file when it closes", async () => {
    answers(flow());
    const { unmount } = await read();
    expect(ipc.closeDocumentView).not.toHaveBeenCalled();
    unmount();
    expect(ipc.closeDocumentView).toHaveBeenCalledOnce();
  });

  it("asks for no file of a meeting, and leaves another reader's alone", async () => {
    answers(flow());
    const { unmount } = await read(row({ source_id: "mod:atlas.meetings:20260730-090000" }));
    expect(screen.getByText("The plain words")).toBeTruthy();
    unmount();
    expect(ipc.viewDocument).not.toHaveBeenCalled();
    expect(ipc.closeDocumentView).not.toHaveBeenCalled();
  });

  it("closes one reader for each Escape, the docked one first", async () => {
    answers(null);
    const closed: string[] = [];
    const both = (docked: boolean) => (
      <ThemeProvider>
        <CapabilityProvider>
          <input aria-label="Beside" />
          <DocumentReader doc={row()} stale={false} inPlace onClose={() => closed.push("page")} />
          {docked && (
            <DocumentReader
              doc={row({ id: 8 })}
              stale={false}
              onClose={() => closed.push("docked")}
            />
          )}
        </CapabilityProvider>
      </ThemeProvider>
    );
    let out!: ReturnType<typeof render>;
    await act(async () => void (out = render(both(true))));
    const escape = (at: Element, how = {}) => fireEvent.keyDown(at, { key: "Escape", ...how });
    escape(document.body);
    expect(closed).toEqual(["docked"]);
    await act(async () => out.rerender(both(false)));
    // Written in a field beside it, or a word the input method is still making.
    escape(screen.getByLabelText("Beside"));
    escape(document.body, { isComposing: true });
    expect(closed).toEqual(["docked"]);
    escape(document.body);
    expect(closed).toEqual(["docked", "page"]);
  });

  it("takes only web and mail links, plain colours and pictures from a file", async () => {
    answers(
      flow({
        pictures: [
          { mime: "image/svg+xml", data: "AAAA", w: 1, h: 1 },
          { mime: "image/png", data: "AAAA", w: 1, h: 1 },
        ],
        blocks: [
          {
            t: "p",
            bg: "url(https://example.org/x)",
            r: [
              { x: "good", href: "https://example.org/" },
              { x: "bad", href: "javascript:alert(1)" },
              { x: "near", href: "//example.org/x" },
              { x: "red", c: "red;background:url(x)" },
              { img: 0, alt: "Drawing" },
              { img: 1, alt: "Photo" },
            ],
          },
        ],
      }),
    );
    const { container } = await read();
    const paper = container.querySelector<HTMLElement>(".pm-view-paper")!;
    expect(within(paper).getAllByRole("link")).toHaveLength(1);
    expect(paper.innerHTML).not.toMatch(/url\(|javascript/);
    expect(within(paper).getAllByRole("img")).toHaveLength(1);
    expect(within(paper).getByText("Drawing").tagName).toBe("SPAN");
  });
});

describe("other kinds of file", () => {
  it("draws a PDF's pages as they are reached, with their words and links", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 500 });
    answers({
      kind: "pages",
      pages: [
        [600, 800],
        [600, 800],
        [600, 800],
      ],
    });
    await read();
    await act(async () => new Promise((r) => setTimeout(r, 5)));
    // Without a way to see what is near, the first two.
    expect(ipc.viewDocumentPages).toHaveBeenCalledWith(7, [0, 1], 600);
    const first = screen.getByRole("group", { name: "Page 1 of 3" });
    expect(within(first).getByText("Words of page 1")).toBeTruthy();
    expect(within(first).getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Page 3 of 3" }).textContent).toBe("");
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  it("shows a workbook as a grid, one sheet at a time", async () => {
    answers({
      kind: "sheets",
      styles: [{ b: true }],
      sheets: [
        {
          name: "Costs",
          rows: [
            [["Item", 0, 0], "Price"],
            ["Paint", ["£12.50", -1, 1]],
          ],
          merges: [[0, 0, 1, 1]],
        },
        { name: "Rooms", rows: [["Hall"]] },
      ],
    });
    await read();
    expect(screen.getByRole("columnheader", { name: "B" })).toBeTruthy();
    expect(screen.getByText("Item").style.fontWeight).toBe("600");
    expect(screen.getByText("£12.50").className).toContain("pm-view-number");
    await press("Rooms");
    expect(screen.getByText("Hall")).toBeTruthy();
    expect(screen.queryByText("Paint")).toBeNull();
  });

  it("puts a slide's boxes at their places", async () => {
    answers({
      kind: "slides",
      ratio: 1.78,
      pictures: [],
      slides: [
        {
          shapes: [{ x: 10, y: 20, w: 50, h: 10, ps: [{ r: [{ x: "Kitchen", f: 5 }] }] }],
          notes: "Say hello",
        },
      ],
    });
    await read();
    const slide = screen.getByRole("group", { name: "Slide 1 of 1" });
    const box = slide.querySelector<HTMLElement>(".pm-view-shape")!;
    expect([box.style.left, box.style.top, box.style.width]).toEqual(["10%", "20%", "50%"]);
    expect(screen.getByText("Say hello")).toBeTruthy();
  });

  it("shows a photo, and the words in it under Text", async () => {
    answers({ kind: "image", mime: "image/jpeg", data: "AAAA" });
    await read(row({ source_type: "photo", title: "Wall" }));
    expect(screen.getByRole("img", { name: "Wall" })).toBeTruthy();
    await press("Text");
    expect(screen.getByText("The plain words")).toBeTruthy();
    expect(ipc.readDocumentImage).not.toHaveBeenCalled();
  });

  it("keeps the lines of a plain text file, until it is edited in PM", async () => {
    const { container } = await read(row({ ext: "txt" }));
    expect(container.querySelector("pre")?.textContent).toBe("The plain words");
    cleanup();
    const edited = await read(row({ ext: "txt", pm_refreshed_at: "2026-08-01T09:00:00Z" }));
    expect(edited.container.querySelector("pre")).toBeNull();
  });
});

describe("how large and how wide", () => {
  it("zooms by its buttons, by Ctrl and the wheel, and by Ctrl and the keys", async () => {
    answers(flow());
    const { container } = await read();
    await press("Zoom in");
    expect(screen.getByText("125%")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByText("125%")));
    expect(screen.getByText("100%")).toBeTruthy();
    const paper = container.querySelector(".pm-view-paper")!;
    const wheel = (init: WheelEventInit) =>
      act(async () => void fireEvent.wheel(paper, { deltaY: -100, ...init }));
    await wheel({});
    expect(screen.getByText("100%")).toBeTruthy();
    await wheel({ ctrlKey: true });
    expect(screen.getByText("110%")).toBeTruthy();
    await act(async () => void fireEvent.keyDown(window, { key: "-", ctrlKey: true }));
    expect(screen.getByText("100%")).toBeTruthy();
    await act(async () => void fireEvent.keyDown(window, { key: "=", ctrlKey: true }));
    await act(async () => void fireEvent.keyDown(window, { key: "0", ctrlKey: true }));
    expect(screen.getByText("100%")).toBeTruthy();
  });

  it("opens in a window of its own, and Escape puts it back at the side", async () => {
    answers(flow());
    await read();
    expect(screen.queryByRole("dialog")).toBeNull();
    await press("Open in a window");
    expect(screen.getByRole("dialog").querySelector(".pm-view-paper")).toBeTruthy();
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Resize reader")).toBeTruthy();
  });

  it("keeps what it knows about the document behind a button", async () => {
    answers(flow());
    await read();
    expect(screen.queryByText("Added to PM")).toBeNull();
    await press("Information about this document");
    expect(screen.getByText("Added to PM")).toBeTruthy();
    await press("Information about this document");
    expect(screen.queryByText("Added to PM")).toBeNull();
  });
});
