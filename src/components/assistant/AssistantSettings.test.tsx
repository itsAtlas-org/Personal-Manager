// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings, Assistant: its switches show what PM said back, the contacts switch follows the assistant's, and
// the notice about contacts and the cloud is on screen before anything is switched on.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantEntry, AssistantPart, AssistantSwitches } from "../../lib/types";

const state = vi.fn<() => Promise<AssistantSwitches>>();
const setOn = vi.fn<(on: boolean) => Promise<AssistantSwitches>>();
const bundle = vi.fn<(...args: unknown[]) => Promise<AssistantPart[]>>();
const setContacts = vi.fn<(on: boolean) => Promise<AssistantSwitches>>();
const setSmall = vi.fn<(atOnce: boolean) => Promise<AssistantSwitches>>();
const waiting = vi.fn<() => Promise<AssistantEntry[]>>();
const routes = vi.fn();
vi.mock("../../lib/ipc", () => ({
  assistantAppTalk: async () => [],
  assistantState: () => state(),
  setAssistantOn: (on: boolean) => setOn(on),
  setAssistantContacts: (on: boolean) => setContacts(on),
  assistantBundle: (...args: unknown[]) => bundle(...args),
  setAssistantSmall: (atOnce: boolean) => setSmall(atOnce),
  assistantWaiting: () => waiting(),
  assistantLog: async () => ({ entries: [], standing: 0 }),
  onAssistantChanged: async () => () => {},
  watchList: async () => ({ on: false, watches: [] }),
  onWatchChanged: async () => () => {},
  chatAccess: () => Promise.resolve([]),
  assistantHealth: async () => ({ on: false, companies: [] }),
  routeStatus: () => routes(),
  onRouteChanged: () => Promise.resolve(() => {}),
}));
let devMode = false;
vi.mock("../../lib/capabilities", () => ({ useDevMode: () => ({ devMode }) }));

// Its own tests are in DailyPlan.test.tsx.
vi.mock("./DailyPlan", () => ({ DailyPlan: () => null }));

import { localRow, orRow, routeView } from "../../lib/routeFixture";
import { AssistantSettings } from "./AssistantSettings";

beforeEach(() => {
  devMode = false;
  for (const f of [state, setOn, setContacts, setSmall]) f.mockReset();
  bundle.mockReset().mockResolvedValue([]);
  waiting.mockReset().mockResolvedValue([]);
  state.mockResolvedValue({ on: false, contacts: true, small: "not_said" });
  routes.mockReset().mockRejectedValue(new Error("not in this test"));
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
    expect(notice.textContent).toMatch(/Nothing is sent until you press Plan my day/);
    // Contacts can't be switched while there is no assistant to read them.
    expect(contacts().hasAttribute("disabled")).toBe(true);
    expect(checked(contacts())).toBe("false");
    // Nothing is read while it is off; the tab only names what would be.
    expect(
      screen.getByRole("heading", { name: "What the assistant reads once it is on" }),
    ).toBeTruthy();
    expect(bundle).not.toHaveBeenCalled();
  });

  it("switches the assistant on with contacts, and contacts off on their own", async () => {
    setOn.mockResolvedValue({ on: true, contacts: true, small: "not_said" });
    setContacts.mockResolvedValue({ on: true, contacts: false, small: "not_said" });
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
    // The notice stays while it is on, and it reads again without them.
    expect(screen.getByText(/your contacts too/).textContent).toMatch(/cloud/);
    await waitFor(() => expect(bundle).toHaveBeenCalledTimes(2));
  });

  it("stays where it was and says why when PM refuses", async () => {
    setOn.mockRejectedValue("The store is locked.");
    render(<AssistantSettings />);
    await waitFor(() => expect(assistant().hasAttribute("disabled")).toBe(false));
    fireEvent.click(assistant());
    expect((await screen.findByRole("alert")).textContent).toContain("locked");
    expect(checked(assistant())).toBe("false");
  });

  it("keeps the choice about small changes, which asks until it is changed", async () => {
    state.mockResolvedValue({ on: true, contacts: true, small: "not_said" });
    setSmall.mockResolvedValue({ on: true, contacts: true, small: "at_once" });
    render(<AssistantSettings />);
    const atOnce = await screen.findByRole("button", { name: "Just do it" });
    await waitFor(() => expect(atOnce.hasAttribute("disabled")).toBe(false));
    const pressed = (el: HTMLElement) => el.getAttribute("aria-pressed");
    expect(pressed(screen.getByRole("button", { name: "Ask first" }))).toBe("true");
    fireEvent.click(atOnce);
    expect(setSmall).toHaveBeenCalledWith(true);
    await waitFor(() => expect(pressed(atOnce)).toBe("true"));
  });

  it("shows what it changed while it is off, and asks about nothing", async () => {
    render(<AssistantSettings />);
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "What it changed" })).toBeTruthy();
    expect(waiting).not.toHaveBeenCalled();
  });

  it("offers the try-out in developer mode only", async () => {
    state.mockResolvedValue({ on: true, contacts: true, small: "ask" });
    const { unmount } = render(<AssistantSettings />);
    await waitFor(() => expect(waiting).toHaveBeenCalled());
    expect(screen.queryByText("Try the changes")).toBeNull();
    unmount();
    devMode = true;
    render(<AssistantSettings />);
    expect(await screen.findByText("Try the changes")).toBeTruthy();
  });

  it("names the model the assistant uses, and links to where it is changed", async () => {
    const cloud = routeView([orRow("a/one")]);
    routes.mockResolvedValue({
      chat: cloud,
      background: cloud,
      assistant: routeView([localRow({ model: "llama3.2" })]),
      assistant_own: true,
    });
    const open = vi.fn();
    render(<AssistantSettings onOpenModels={open} />);
    expect(await screen.findByText("llama3.2 on this computer")).toBeTruthy();
    expect(screen.getByText(/stays on this computer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Change it in AI & Models/ }));
    expect(open).toHaveBeenCalled();
  });
});
