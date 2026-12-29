// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Marking a document as replaced by another (#1452), as the reader offers it: the mark goes on the
// document that is open and names the one picked, and comes off where it was put on.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onDocumentWritten } from "../lib/documentWrites";
import { listDocuments, setDocumentReplacedBy } from "../lib/ipc";
import type { Document } from "../lib/types";
import { DocumentVersion, newerCandidates } from "./DocumentVersion";

vi.mock("../lib/ipc", () => ({ listDocuments: vi.fn(), setDocumentReplacedBy: vi.fn() }));

vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", depth: "standard" }),
}));

const doc = (id: number, title: string, over: Partial<Document> = {}) =>
  ({ id, title, project: "Home", source_type: "vault", newer_version: null, ...over }) as Document;

const OLD = doc(1, "Lease 2024");
const NEW = doc(2, "Lease 2025");
const PLAN = doc(3, "Garden plan");
const CHAT = doc(4, "Lease chat", { source_type: "chat" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("newerCandidates", () => {
  it("offers every other document but chats, the most alike first", () => {
    expect(newerCandidates(OLD, [OLD, PLAN, CHAT, NEW], "").map((d) => d.id)).toEqual([2, 3]);
  });

  it("narrows by every word typed, in any case", () => {
    expect(newerCandidates(OLD, [PLAN, NEW], "2025 LEASE").map((d) => d.id)).toEqual([2]);
    expect(newerCandidates(OLD, [PLAN, NEW], "invoice")).toEqual([]);
  });
});

describe("DocumentVersion", () => {
  it("marks the open document as replaced by the one picked, and tells the lists", async () => {
    vi.mocked(listDocuments).mockResolvedValue([OLD, NEW, PLAN]);
    const marked = doc(1, "Lease 2024", { newer_version: { id: 2, title: "Lease 2025" } });
    vi.mocked(setDocumentReplacedBy).mockResolvedValue(marked);
    const heard = vi.fn();
    const stop = onDocumentWritten(heard);
    render(<DocumentVersion doc={OLD} />);

    fireEvent.click(screen.getByRole("button", { name: "Replaced by a newer document…" }));
    const confirm = screen.getByRole("button", { name: "Mark as old version" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await screen.findByRole("radio", { name: /Lease 2025/ }));
    // Hidden by what is typed, the one picked is not marked by a button that no longer shows it.
    const find = screen.getByRole("textbox", { name: "Find the newer document" });
    fireEvent.change(find, { target: { value: "garden" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(find, { target: { value: "" } });
    fireEvent.click(confirm);

    await waitFor(() => expect(heard).toHaveBeenCalledWith(marked, null));
    expect(setDocumentReplacedBy).toHaveBeenCalledWith(1, 2);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    stop();
  });

  it("names the newer one, opens it, and takes the mark off", async () => {
    const marked = doc(1, "Lease 2024", { newer_version: { id: 2, title: "Lease 2025" } });
    vi.mocked(setDocumentReplacedBy).mockResolvedValue(OLD);
    const open = vi.fn();
    render(<DocumentVersion doc={marked} onOpen={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Lease 2025" }));
    expect(open).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "Not an old version" }));
    await waitFor(() => expect(setDocumentReplacedBy).toHaveBeenCalledWith(1, null));
  });

  it("says why a mark was refused, and keeps the question open", async () => {
    vi.mocked(listDocuments).mockResolvedValue([OLD, NEW]);
    vi.mocked(setDocumentReplacedBy).mockRejectedValue("Take that mark off first.");
    render(<DocumentVersion doc={OLD} />);
    fireEvent.click(screen.getByRole("button", { name: "Replaced by a newer document…" }));
    fireEvent.click(await screen.findByRole("radio", { name: /Lease 2025/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as old version" }));
    expect(await screen.findByText("Take that mark off first.")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("has nothing to offer on a chat", () => {
    const { container } = render(<DocumentVersion doc={CHAT} />);
    expect(container.innerHTML).toBe("");
  });
});
