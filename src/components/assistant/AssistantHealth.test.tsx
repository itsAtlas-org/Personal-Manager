// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's yes to the health figures: off until it is switched on, and then one switch for each company in
// the assistant's list, off too, with that company's name on it.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthCompany, HealthYes } from "../../lib/types";

const read = vi.fn<() => Promise<HealthYes>>();
const turn = vi.fn<(on: boolean) => Promise<HealthYes>>();
const moods = vi.fn<(on: boolean) => Promise<HealthYes>>();
const allow = vi.fn<(company: HealthCompany, on: boolean) => Promise<HealthYes>>();
const routes = vi.fn();
vi.mock("../../lib/ipc", () => ({
  assistantHealth: () => read(),
  setAssistantHealth: (on: boolean) => turn(on),
  setAssistantMoods: (on: boolean) => moods(on),
  setAssistantHealthCompany: (company: HealthCompany, on: boolean) => allow(company, on),
  routeStatus: () => routes(),
  onRouteChanged: () => Promise.resolve(() => {}),
}));

import { localRow, orRow, routeView } from "../../lib/routeFixture";
import { AssistantHealth } from "./AssistantHealth";

const lists = (entries: ReturnType<typeof localRow>[]) =>
  routes.mockResolvedValue({ chat: routeView([]), assistant: routeView(entries) });

beforeEach(() => {
  for (const f of [read, turn, moods, allow, routes]) f.mockReset();
  read.mockResolvedValue({ on: false, moods: false, companies: [] });
  lists([localRow(), orRow("acme/large")]);
});
afterEach(cleanup);

const main = () => screen.getByRole("switch", { name: "Let the assistant see your health" });
const checked = (el: HTMLElement) => el.getAttribute("aria-checked");

describe("AssistantHealth", () => {
  it("is off at first, and names no company until it is on", async () => {
    render(<AssistantHealth on />);
    await waitFor(() => expect(main().hasAttribute("disabled")).toBe(false));
    expect(checked(main())).toBe("false");
    expect(screen.getAllByRole("switch")).toHaveLength(1);
  });

  it("covers the person's own model alone, and each company on a switch with its name", async () => {
    turn.mockResolvedValue({ on: true, moods: false, companies: [] });
    allow.mockResolvedValue({ on: true, moods: false, companies: ["openrouter"] });
    render(<AssistantHealth on />);
    await waitFor(() => expect(main().hasAttribute("disabled")).toBe(false));
    fireEvent.click(main());
    expect(turn).toHaveBeenCalledWith(true);
    const company = await screen.findByRole("switch", {
      name: "Also send your health figures to OpenRouter",
    });
    expect(checked(company)).toBe("false");
    // The person's own model can answer.
    expect(screen.queryByText(/Nobody can answer about your health yet/)).toBeNull();
    fireEvent.click(company);
    expect(allow).toHaveBeenCalledWith("openrouter", true);
    await waitFor(() => expect(checked(company)).toBe("true"));
  });

  it("lets it see the moods on a switch of their own", async () => {
    read.mockResolvedValue({ on: true, moods: false, companies: [] });
    moods.mockResolvedValue({ on: true, moods: true, companies: [] });
    render(<AssistantHealth on />);
    const own = await screen.findByRole("switch", { name: "Let it see your moods too" });
    expect(checked(own)).toBe("false");
    fireEvent.click(own);
    expect(moods).toHaveBeenCalledWith(true);
    await waitFor(() => expect(checked(own)).toBe("true"));
  });

  it("says when nobody in the list may answer, a model in Ollama's cloud included", async () => {
    read.mockResolvedValue({ on: true, moods: false, companies: [] });
    lists([localRow({ model: "big:cloud" })]);
    allow.mockResolvedValue({ on: true, moods: false, companies: ["ollama"] });
    render(<AssistantHealth on />);
    const ollama = await screen.findByRole("switch", {
      name: "Also send your health figures to Ollama's cloud",
    });
    expect(screen.getByText(/Nobody can answer about your health yet/)).toBeTruthy();
    fireEvent.click(ollama);
    expect(allow).toHaveBeenCalledWith("ollama", true);
    await waitFor(() =>
      expect(screen.queryByText(/Nobody can answer about your health yet/)).toBeNull(),
    );
  });

  it("can't be switched while the assistant is off, and says why a change failed", async () => {
    read.mockResolvedValue({ on: true, moods: false, companies: [] });
    const page = render(<AssistantHealth on={false} />);
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(main().hasAttribute("disabled")).toBe(true);
    expect(checked(main())).toBe("false");
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    page.rerender(<AssistantHealth on />);
    await waitFor(() => expect(checked(main())).toBe("true"));
    turn.mockRejectedValue("The store is locked.");
    fireEvent.click(main());
    expect(await screen.findByText(/locked/)).toBeTruthy();
    expect(checked(main())).toBe("true");
  });
});
