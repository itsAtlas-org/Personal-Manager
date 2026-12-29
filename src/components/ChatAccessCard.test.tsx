// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessAnswer } from "../lib/useChatStream";
import { ChatAccessCard } from "./ChatAccessCard";

afterEach(cleanup);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const tick = (name: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));

function show(areas: ("calendar" | "people")[], project: string | null = null) {
  const onAnswer = vi.fn<(a: AccessAnswer) => Promise<void>>().mockResolvedValue(undefined);
  render(<ChatAccessCard ask={{ areas, project }} onAnswer={onAnswer} />);
  return onAnswer;
}

describe("ChatAccessCard", () => {
  it("names what it asks for and where it goes, and allows it in this chat", () => {
    const onAnswer = show(["calendar"]);
    expect(screen.getByRole("heading").textContent).toBe("Let this chat see your calendar?");
    expect(screen.getByText(/AI model that answers, which may be in the cloud/)).toBeTruthy();
    // One kind has nothing to choose between.
    expect(screen.queryByRole("checkbox", { name: "Calendar" })).toBeNull();
    press("Allow in this chat");
    expect(onAnswer).toHaveBeenCalledWith({ grant: ["calendar"], refuse: [], everyChat: false });
  });

  it("leaves out what is unticked, and can't allow nothing", () => {
    const onAnswer = show(["calendar", "people"]);
    expect(screen.getByRole("heading").textContent).toMatch(/your calendar and your contacts\?/);
    tick(/Contacts/);
    press("Allow in this chat");
    expect(onAnswer).toHaveBeenCalledWith({
      grant: ["calendar"],
      refuse: ["people"],
      everyChat: false,
    });
  });

  it("says no here, or for every chat with the box ticked", async () => {
    const onAnswer = show(["calendar", "people"]);
    tick(/Same for every chat/);
    expect(screen.getByRole("button", { name: "Allow in every chat" })).toBeTruthy();
    press("Never in chats");
    expect(onAnswer).toHaveBeenCalledWith({
      grant: [],
      refuse: ["calendar", "people"],
      everyChat: true,
    });
  });

  it("says that a project's chat sees that project only", () => {
    show(["calendar"], "Garden");
    expect(screen.getByText(/Only what belongs to Garden\./)).toBeTruthy();
  });

  it("stays, with the reason, when PM couldn't keep the answer", async () => {
    const onAnswer = show(["calendar"]);
    onAnswer.mockRejectedValueOnce("The vault is locked.");
    press("Not in this chat");
    await waitFor(() => expect(screen.getByText("The vault is locked.")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Allow in this chat" })).toHaveProperty(
      "disabled",
      false,
    );
  });
});
