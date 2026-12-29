// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The inspector: it reads only when asked, passes on what was picked, and shows the text exactly.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantPart } from "../../lib/types";

const bundle = vi.fn<(...args: unknown[]) => Promise<AssistantPart[]>>();
vi.mock("../../lib/ipc", () => ({ assistantBundle: (...args: unknown[]) => bundle(...args) }));

import { AssistantPanel } from "./AssistantPanel";

const part = (over: Partial<AssistantPart> = {}): AssistantPart => ({
  project: null,
  sections: [
    {
      kind: "tasks",
      title: "Tasks",
      lines: ["Water the plants"],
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
      note: "PM doesn't read mail yet",
    },
  ],
  text: "Today is Tuesday.\n\u001f\n## Tasks\n- Water the plants\n(3 more left out)\n\u001f",
  tokens: 1234,
  room: 12000,
  ...over,
});

beforeEach(() => {
  bundle.mockReset();
  bundle.mockResolvedValue([part()]);
});
afterEach(cleanup);

const show = () => fireEvent.click(screen.getByRole("button", { name: "Show it" }));

describe("AssistantPanel", () => {
  it("reads nothing until asked, then shows the exact text, the sizes and what was cut", async () => {
    render(<AssistantPanel />);
    expect(bundle).not.toHaveBeenCalled();
    show();
    const text = await screen.findByLabelText("The exact text");
    expect(text.textContent).toBe(
      "Today is Tuesday.\n␟\n## Tasks\n- Water the plants\n(3 more left out)\n␟",
    );
    const rows = within(screen.getByRole("table", { name: "Sections" })).getAllByRole("row");
    expect(rows[1].textContent).toBe("Tasks1312");
    expect(rows[2].textContent).toContain("PM doesn't read mail yet");
    expect(screen.getByText(/tokens used/).textContent).toMatch(/1.?234.*12.?000/);
  });

  it("asks for the mode, the model's size and the last look that were picked", async () => {
    render(<AssistantPanel />);
    fireEvent.change(screen.getByLabelText("Read"), { target: { value: "everything" } });
    fireEvent.change(screen.getByLabelText("For"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Last look"), { target: { value: "3" } });
    show();
    await screen.findByLabelText("The exact text");
    expect(bundle).toHaveBeenCalledWith("everything", 4096, null);
    fireEvent.change(screen.getByLabelText("Last look"), { target: { value: "0" } });
    show();
    await screen.findByLabelText("The exact text");
    const since = Date.parse(bundle.mock.calls[1][2] as string);
    expect(Math.abs(Date.now() - since - 86_400_000)).toBeLessThan(60_000);
  });

  it("shows one text at a time when there is one for each project", async () => {
    bundle.mockResolvedValue([part(), part({ project: "Garden", text: "About the garden" })]);
    render(<AssistantPanel />);
    show();
    fireEvent.change(await screen.findByLabelText(/Text/), { target: { value: "1" } });
    expect(screen.getByLabelText("The exact text").textContent).toBe("About the garden");
  });

  it("says why when PM refuses, and shows no text", async () => {
    bundle.mockRejectedValue("The assistant is off on this computer.");
    render(<AssistantPanel />);
    show();
    expect((await screen.findByRole("alert")).textContent).toContain("off on this computer");
    expect(screen.queryByLabelText("The exact text")).toBeNull();
  });
});
