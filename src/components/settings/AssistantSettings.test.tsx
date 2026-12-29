// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's switches: they show what PM said back, the contacts switch follows the assistant's, and
// the notice about contacts and the cloud is on screen before anything is switched on.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantSwitches } from "../../lib/types";

const state = vi.fn<() => Promise<AssistantSwitches>>();
const setOn = vi.fn<(on: boolean) => Promise<AssistantSwitches>>();
const setContacts = vi.fn<(on: boolean) => Promise<AssistantSwitches>>();
vi.mock("../../lib/ipc", () => ({
  assistantState: () => state(),
  setAssistantOn: (on: boolean) => setOn(on),
  setAssistantContacts: (on: boolean) => setContacts(on),
}));

import { AssistantSettings } from "./AssistantSettings";

beforeEach(() => {
  for (const f of [state, setOn, setContacts]) f.mockReset();
  state.mockResolvedValue({ on: false, contacts: true });
});
afterEach(cleanup);

const assistant = () => screen.getByRole("switch", { name: "Assistant" });
const contacts = () => screen.getByRole("switch", { name: "Let the assistant read contacts" });
const checked = (el: HTMLElement) => el.getAttribute("aria-checked");

describe("AssistantSettings", () => {
  it("says before it is on that contacts are read and may go to the cloud", async () => {
    render(<AssistantSettings />);
    await waitFor(() => expect(assistant().hasAttribute("disabled")).toBe(false));
    expect(checked(assistant())).toBe("false");
    const notice = screen.getByText(/your contacts too/);
    expect(notice.textContent).toMatch(/cloud/);
    expect(notice.textContent).toMatch(/Nothing is sent yet/);
    // Contacts can't be switched while there is no assistant to read them.
    expect(contacts().hasAttribute("disabled")).toBe(true);
    expect(checked(contacts())).toBe("false");
  });

  it("switches the assistant on with contacts, and contacts off on their own", async () => {
    setOn.mockResolvedValue({ on: true, contacts: true });
    setContacts.mockResolvedValue({ on: true, contacts: false });
    render(<AssistantSettings />);
    await waitFor(() => expect(assistant().hasAttribute("disabled")).toBe(false));
    fireEvent.click(assistant());
    expect(setOn).toHaveBeenCalledWith(true);
    await waitFor(() => expect(checked(assistant())).toBe("true"));
    expect(checked(contacts())).toBe("true");
    fireEvent.click(contacts());
    expect(setContacts).toHaveBeenCalledWith(false);
    await waitFor(() => expect(checked(contacts())).toBe("false"));
    expect(checked(assistant())).toBe("true");
  });

  it("stays where it was and says why when PM refuses", async () => {
    setOn.mockRejectedValue("Turn on developer mode first.");
    render(<AssistantSettings />);
    await waitFor(() => expect(assistant().hasAttribute("disabled")).toBe(false));
    fireEvent.click(assistant());
    expect((await screen.findByRole("alert")).textContent).toContain("developer mode");
    expect(checked(assistant())).toBe("false");
  });
});
