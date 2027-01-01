// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// PM's own list of documents: the likely ones first, and what is handed over is what was ticked, to the frame that
// asked, and only when the button is pressed.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BRITISH, setRegionLocale } from "../../kit/lib/region";
import type { ModDocument } from "../../lib/modsTypes";
import {
  DOCUMENTS_MAX,
  ModPageHooksContext,
  type ModPageHooks,
  type ModSource,
  readDocumentsWanted,
} from "./modPageHooks";
import { ModPageHooksHost } from "./ModPageHooksHost";
import { PROMPT_GUARD_MS } from "./ModPermissionPrompt";

const modDocuments = vi.fn();
const modHandDocuments = vi.fn();
const modHandDocumentText = vi.fn();
vi.mock("../../lib/ipc", () => ({
  listTasks: async () => [],
  modBookings: async () => [],
  modDocuments: (...args: unknown[]) => modDocuments(...args),
  modHandDocuments: (...args: unknown[]) => modHandDocuments(...args),
  modHandDocumentText: (...args: unknown[]) => modHandDocumentText(...args),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../tasks/TaskEditor", () => ({ TaskEditor: () => null }));

const TRAVEL: ModSource = { modId: "atlas.travel", name: "Travel", tier: "first" };
const WANTED = { sure: ["QX7RTZ"], words: ["Lisbon"] };
const doc = (key: string, title: string, over: Partial<ModDocument> = {}): ModDocument => ({
  ...{ key, title, source_type: "vault", source_id: null, folder: null },
  ...{ day: "2026-05-12", has: null },
  ...over,
});

let hooks: ModPageHooks = {};
function Probe() {
  hooks = useContext(ModPageHooksContext);
  return null;
}

beforeEach(() => {
  setRegionLocale(BRITISH);
  vi.useFakeTimers({ now: new Date("2026-07-10T12:00:00") });
  modDocuments.mockReset().mockResolvedValue([
    doc("a", "Scan 0231", {
      source_type: "index_only",
      source_id: "gdrive:sam@example.org:f1",
      folder: "Tickets",
      has: "QX7RTZ",
    }),
    doc("b", "Lisbon ideas", { source_type: "photo", has: "Lisbon" }),
    doc("c", "Rent"),
  ]);
  modHandDocuments.mockReset().mockResolvedValue(true);
  modHandDocumentText.mockReset().mockResolvedValue(true);
  render(
    <ModPageHooksHost onOpenEngineSetup={vi.fn()} onOpenPerson={vi.fn()}>
      <Probe />
    </ModPageHooksHost>,
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setRegionLocale(null);
});

async function ask(session = "session-1") {
  let opened: boolean | undefined;
  await act(async () => void (opened = hooks.pickDocuments!(TRAVEL, session, WANTED)));
  return opened;
}
const tick = (title: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name: title }));
const wait = () => act(async () => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Hand over/ });
const press = (one: HTMLElement) => act(async () => one.click());
const list = () => screen.queryByRole("dialog", { name: "Choose documents" });
const boxes = (group: string) =>
  within(screen.getByRole("region", { name: group })).getAllByRole("checkbox");
const search = (words: string) =>
  fireEvent.change(screen.getByLabelText("Search by title or folder"), {
    target: { value: words },
  });

describe("PM's list of documents", () => {
  it("has the likely ones first, and hands over the ticked ones to the frame that asked", async () => {
    expect(await ask()).toBe(true);
    expect(modDocuments.mock.calls).toEqual([[WANTED]]);
    const lines = (group: string) => boxes(group).map((b) => b.closest("label")?.textContent);
    expect(lines("These may be the ones")).toEqual([
      "Scan 023112-05 · Google Drive · sam@example.org · Tickets · Has “QX7RTZ”",
      "Lisbon ideas12-05 · Photo · Has “Lisbon”",
    ]);
    expect(lines("Your other documents")).toEqual(["Rent12-05"]);
    tick(/^Scan/);
    tick(/^Rent/);
    tick(/^Rent/);
    expect(button().disabled).toBe(true);
    await wait();
    await press(button());
    expect(modHandDocuments.mock.calls).toEqual([["session-1", ["a"]]]);
    expect(list()).toBeNull();
  });

  it("draws some of a long list, finds the rest by title, and holds to the most", async () => {
    modDocuments.mockResolvedValue(
      Array.from({ length: 120 }, (_, i) => doc(`d${i}`, i === 119 ? "Old pass" : `Note ${i}`)),
    );
    await ask();
    await wait();
    expect(boxes("Your documents")).toHaveLength(50);
    await press(screen.getByRole("button", { name: "Show more" }));
    expect(boxes("Your documents")).toHaveLength(100);
    search(" old PASS");
    expect(boxes("Your documents")).toHaveLength(1);
    tick(/^Old pass/);
    search("nowhere");
    expect(screen.getByText("None of them has those words.")).toBeTruthy();
    search("");
    for (const box of boxes("Your documents")) fireEvent.click(box);
    expect(screen.getByText(new RegExp(`more than ${DOCUMENTS_MAX} in one go`))).toBeTruthy();
    expect(button().disabled).toBe(true);
    tick(/^Note 0/);
    expect(button().textContent).toBe("Hand over 50");
  });

  it("tells the mod nothing when it is closed, and is for one frame and one list at a time", async () => {
    await ask();
    expect(await ask("session-2")).toBe(false);
    expect(hooks.pickBookings!(TRAVEL, "session-1", [])).toBe(false);
    tick(/^Rent/);
    await press(screen.getByRole("button", { name: "Cancel" }));
    expect(list()).toBeNull();
    expect(modHandDocuments).not.toHaveBeenCalled();
  });

  it("is for one document when the mod asked for a text, and says that it gets it", async () => {
    await act(async () => void hooks.pickDocumentText!(TRAVEL, "session-1", WANTED));
    expect(screen.getByRole("dialog", { name: "Choose a document" })).toBeTruthy();
    expect(
      screen.getByText(/^Travel gets the title of the one you tick here and what is/),
    ).toBeTruthy();
    tick(/^Scan/);
    tick(/^Rent/);
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /^Scan/ }).checked).toBe(false);
    await wait();
    expect(button().textContent).toBe("Hand over");
    await press(button());
    expect(modHandDocumentText.mock.calls).toEqual([["session-1", "c"]]);
    expect(modHandDocuments).not.toHaveBeenCalled();
  });

  it("says when the mod isn't there any more, when there are none and when it fails", async () => {
    modHandDocuments.mockResolvedValue(false);
    await ask();
    tick(/^Rent/);
    await wait();
    await press(button());
    expect(screen.getByText(/^Travel isn't open any more/)).toBeTruthy();
    await press(screen.getByRole("button", { name: "Cancel" }));
    modDocuments.mockResolvedValue([]);
    await ask();
    expect(screen.getByText(/^You have no documents in PM yet/)).toBeTruthy();
    await press(screen.getByRole("button", { name: "Cancel" }));
    modDocuments.mockRejectedValue("The vault is locked.");
    await ask();
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
  });
});

it("what the documents are wanted for is words and nothing else", () => {
  expect(readDocumentsWanted(WANTED)).toEqual(WANTED);
  for (const wrong of [null, {}, { sure: [1], words: [] }, { sure: "x", words: [] }]) {
    expect(() => readDocumentsWanted(wrong)).toThrow("not words to look for");
  }
});
