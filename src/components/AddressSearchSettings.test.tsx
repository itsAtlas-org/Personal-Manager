// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings → Connectors → Address search: the off switch, the service address (checked in Rust, whose
// words show under the box), the default one press away, and this computer's yes taken back.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaceSearchState } from "../lib/types";

const ipc = vi.hoisted(() => ({
  getPlaceSearch: vi.fn(),
  setPlaceSearch: vi.fn(),
  setPlaceLookup: vi.fn(),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = { ...ipc };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) target[prop] = vi.fn(async () => []);
      return target[prop];
    },
  });
});

import { resetPlaceSearchState } from "../lib/placeSearchState";
import { ThemeProvider } from "../theme";
import { AddressSearchSettings } from "./AddressSearchSettings";

const DEFAULT = "https://photon.komoot.io";
const state = (over: Partial<PlaceSearchState> = {}): PlaceSearchState => ({
  on: true,
  service: DEFAULT,
  default_service: DEFAULT,
  is_default: true,
  agreed: true,
  ...over,
});

const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function show() {
  render(
    <ThemeProvider>
      <AddressSearchSettings />
    </ThemeProvider>,
  );
  await tick();
}

const box = () => screen.getByLabelText("Service address") as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetPlaceSearchState();
  ipc.getPlaceSearch.mockResolvedValue(state());
  ipc.setPlaceSearch.mockImplementation(async (on: boolean, service: string) =>
    state({ on, service: service || DEFAULT, is_default: (service || DEFAULT) === DEFAULT }),
  );
  ipc.setPlaceLookup.mockResolvedValue(false);
});
afterEach(cleanup);

describe("Address search settings", () => {
  it("shows the switch on, the default service and the yes", async () => {
    await show();
    expect(
      screen
        .getByRole("switch", { name: "Find places for addresses" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(box().value).toBe(DEFAULT);
    expect(screen.getByText(/allowed to send searches/)).toBeTruthy();
  });

  it("says it can't be read when Rust can't say", async () => {
    ipc.getPlaceSearch.mockRejectedValue("no");
    await show();
    expect(screen.getByText(/couldn't be read/)).toBeTruthy();
    expect(screen.queryByLabelText("Service address")).toBeNull();
  });

  it("turns Find off, keeping the service address", async () => {
    await show();
    fireEvent.click(screen.getByRole("switch", { name: "Find places for addresses" }));
    await tick();
    expect(ipc.setPlaceSearch).toHaveBeenCalledWith(false, DEFAULT);
    expect(
      screen
        .getByRole("switch", { name: "Find places for addresses" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("keeps an address typed but not saved when only the switch is flipped", async () => {
    await show();
    fireEvent.change(box(), { target: { value: "https://maps.example.org" } });
    fireEvent.click(screen.getByRole("switch", { name: "Find places for addresses" }));
    await tick();
    // The switch sent the saved address, not the typed one, and the box still holds what was typed.
    expect(ipc.setPlaceSearch).toHaveBeenCalledWith(false, DEFAULT);
    expect(box().value).toBe("https://maps.example.org");
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
  });

  it("saves a service address of the person's own, and offers the default back", async () => {
    await show();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(box(), { target: { value: "https://maps.example.org" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await tick();
    expect(ipc.setPlaceSearch).toHaveBeenCalledWith(true, "https://maps.example.org");
    expect(box().value).toBe("https://maps.example.org");
    fireEvent.click(screen.getByRole("button", { name: "Use the default" }));
    await tick();
    expect(ipc.setPlaceSearch).toHaveBeenLastCalledWith(true, DEFAULT);
    expect(box().value).toBe(DEFAULT);
    expect(screen.queryByRole("button", { name: "Use the default" })).toBeNull();
  });

  it("shows Rust's words under the box for an address it refuses, and keeps what was typed", async () => {
    ipc.setPlaceSearch.mockRejectedValue(
      "Use https:// for a public server, or http:// only for this computer or a private network address.",
    );
    await show();
    fireEvent.change(box(), { target: { value: "http://example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await tick();
    expect(screen.getByRole("alert").textContent).toMatch(/Use https:\/\//);
    expect(box().value).toBe("http://example.org");
    expect(box().getAttribute("aria-invalid")).toBe("true");
    // Typing again clears it.
    fireEvent.change(box(), { target: { value: "https://x.example.org" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never shows a failure's own text", async () => {
    ipc.setPlaceSearch.mockRejectedValue(new Error("secret detail"));
    await show();
    fireEvent.change(box(), { target: { value: "https://x.example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await tick();
    expect(document.body.textContent).not.toContain("secret detail");
    expect(screen.getByRole("alert").textContent).toBe("PM couldn't save that. Try again.");
  });

  it("asks again: takes this computer's yes back", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Ask me again" }));
    await tick();
    expect(ipc.setPlaceLookup).toHaveBeenCalledWith(false);
    expect(screen.getByText(/hasn't been asked yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask me again" })).toBeNull();
  });

  it("explains what Find sends, to whom and that komoot publishes no terms", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "What does Find send?" }));
    expect(screen.getByText(/publishes no terms/)).toBeTruthy();
  });

  it("says the map position is what stays in PM, not the address", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "What does Find send?" }));
    const words = screen.getByText(/Places come from OpenStreetMap/).textContent;
    expect(words).toContain("That position stays in PM and is never sent to Google or Apple.");
    expect(words).toContain(
      "The address itself is a detail like any other, sent to Google or iCloud if you have turned that on.",
    );
    expect(words).toContain("for the World Map when it comes");
  });
});
