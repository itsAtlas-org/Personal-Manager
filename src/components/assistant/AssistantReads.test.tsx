// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the assistant reads: PM is asked when it opens and when a choice changes, a part shows as PM writes
// things, and the exact text shows as it is.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantPart } from "../../lib/types";

const bundle = vi.fn<(...args: unknown[]) => Promise<AssistantPart[]>>();
vi.mock("../../lib/ipc", () => ({ assistantBundle: (...args: unknown[]) => bundle(...args) }));

import { AssistantReads } from "./AssistantReads";

const part = (over: Partial<AssistantPart> = {}): AssistantPart => ({
  project: null,
  sections: [
    {
      kind: "tasks",
      title: "Tasks",
      lines: ["water the plants, due 2026-12-31"],
      tokens: 12,
      budget: 400,
      left_out: 3,
      note: null,
    },
    {
      kind: "mail",
      title: "Mail",
      lines: [],
      tokens: 0,
      budget: 0,
      left_out: 0,
      note: "The assistant can't see mail yet",
    },
  ],
  text: "Today is Tuesday.\n\u001f\n## Tasks\n- water the plants, due 2026-12-31\n(3 more left out)\n\u001f",
  tokens: 1234,
  room: 12000,
  ...over,
});

beforeEach(() => {
  bundle.mockReset();
  bundle.mockResolvedValue([part()]);
});
afterEach(cleanup);

const open = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));
const exact = async () => {
  await screen.findByRole("button", { name: /^Tasks/ });
  open("The exact text");
  return screen.getByLabelText("The exact text", { selector: "pre" });
};

describe("AssistantReads", () => {
  it("reads when it opens and shows a part's lines, and how many were left out", async () => {
    render(<AssistantReads contacts />);
    const list = await screen.findByRole("list", { name: "Tasks" });
    expect(bundle).toHaveBeenCalledTimes(1);
    // The day first, as on every page of PM.
    expect(list.textContent).toBe("Water the plants, due 31-12-2026");
    expect(screen.getByRole("button", { name: /^Tasks/ }).textContent).toBe("Tasks1");
    expect(screen.getByText(/3 more left out/)).toBeTruthy();
    // The assistant can't see mail, so there is no row for it to open.
    expect(screen.queryByRole("button", { name: /Mail/ })).toBeNull();
  });

  it("shows the exact text a model would get, as it is, and how much room it takes", async () => {
    render(<AssistantReads contacts />);
    expect((await exact()).textContent).toBe(
      "Today is Tuesday.\n␟\n## Tasks\n- water the plants, due 2026-12-31\n(3 more left out)\n␟",
    );
    expect(screen.getByText(/tokens used/).textContent).toMatch(/1.?234.*12.?000/);
  });

  it("reads again for the mode, the model's size and the time that were picked", async () => {
    render(<AssistantReads contacts />);
    await exact();
    const since = Date.parse(bundle.mock.calls[0][2] as string);
    expect(Math.abs(Date.now() - since - 86_400_000)).toBeLessThan(60_000);
    open("Everything");
    fireEvent.change(screen.getByLabelText("For a"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("New since"), { target: { value: "3" } });
    await waitFor(() => expect(bundle).toHaveBeenLastCalledWith("everything", 4096, null));
  });

  it("reads again when contacts are switched, and says when they are left out", async () => {
    const { rerender } = render(<AssistantReads contacts />);
    await screen.findByRole("list", { name: "Tasks" });
    const people = {
      ...part().sections[0],
      kind: "people",
      title: "People",
      lines: [],
      left_out: 0,
      note: "the user hasn't let the assistant read their contacts",
    };
    bundle.mockResolvedValue([part({ sections: [people] })]);
    rerender(<AssistantReads contacts={false} />);
    await screen.findByRole("button", { name: /^Contacts/ });
    open(/^Contacts/);
    expect(screen.getByText("You haven't let the assistant read your contacts.")).toBeTruthy();
  });

  it("shows one project at a time when there is a text for each", async () => {
    bundle.mockResolvedValue([part(), part({ project: "Garden", text: "About the garden" })]);
    render(<AssistantReads contacts />);
    const text = await exact();
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "1" } });
    expect(text.textContent).toBe("About the garden");
  });

  it("says why when PM refuses, and shows no text", async () => {
    bundle.mockRejectedValue("The assistant is off on this computer.");
    render(<AssistantReads contacts />);
    expect((await screen.findByRole("alert")).textContent).toContain("off on this computer");
    expect(screen.queryByRole("button", { name: "The exact text" })).toBeNull();
  });
});
