// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: every source can be turned on and off, and each says where it stands.

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { INTERNET_OFF } from "../lib/permissions";
import { SOURCES } from "../news/sources";
import type { NewsState } from "../news/types";
import { fakeSources, fakeStore } from "./fakeStore";
import { button, renderNews } from "./testRender";

afterEach(cleanup);

const open = (state: Partial<NewsState> = {}) => {
  const store = fakeStore(state);
  renderNews(store);
  fireEvent.click(button("Sources"));
  return store;
};
const toggle = (name: string) => screen.getByRole("switch", { name });
const rowOf = (name: string) => toggle(name).parentElement?.textContent;

describe("Sources", () => {
  it("has a switch for every source, with its credit and its terms", () => {
    const store = open();
    for (const source of SOURCES) {
      expect(toggle(source.name).getAttribute("aria-checked")).toBe("true");
      expect(rowOf(source.name)).toContain(source.credit);
    }
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(
      SOURCES.map((s) => s.terms.url),
    );
    fireEvent.click(toggle("EFF"));
    expect(store.asked).toEqual([["setSource", "eff", false]]);
    expect(toggle("EFF").getAttribute("aria-checked")).toBe("false");
  });

  it("says where each one stands", () => {
    const { settings } = fakeStore().get();
    open({
      settings: { ...settings, sources: settings.sources.filter((id) => id !== "pib") },
      sources: fakeSources({
        "global-voices": { loading: true },
        "gov-uk": { error: "GOV.UK answered with an error (500)." },
        eff: { checkedAt: null, error: "EFF sent something News can't read." },
        "tldr-ai": { checkedAt: null },
        // Off, so what went wrong before is nobody's concern now.
        pib: { error: "PIB answered with an error (500)." },
      }),
    });
    expect(rowOf("Global Voices")).toContain("Checking…");
    expect(rowOf("GOV.UK")).toMatch(/Checked 5 min ago.*GOV.UK answered with an error \(500\)\./);
    expect(rowOf("EFF")).toMatch(/Couldn't check.*EFF sent something News can't read\./);
    expect(rowOf("TLDR AI")).toContain("Not checked yet");
    expect(rowOf("Press Information Bureau")).toContain("Off");
    expect(rowOf("Press Information Bureau")).not.toContain("answered");
  });

  it("has no box under any source for the internet being off, which the top of the page says", () => {
    open({
      internetOff: true,
      sources: fakeSources({ eff: { error: "EFF asked News to wait." } }, null),
    });
    expect(screen.getAllByText(INTERNET_OFF)).toHaveLength(1);
    expect(rowOf("GOV.UK")).toContain("Couldn't check");
    expect(rowOf("GOV.UK")).not.toContain("internet");
    // What only one source has to say stays with it.
    expect(rowOf("EFF")).toContain("EFF asked News to wait.");
  });

  it("offers briefings by themselves only once briefings are on", () => {
    const store = open();
    const auto = "Write them by themselves when I open News";
    expect(screen.queryByRole("switch", { name: auto })).toBeNull();
    fireEvent.click(toggle("Show briefings in Today and This week"));
    fireEvent.click(toggle(auto));
    expect(store.asked).toEqual([
      ["setBriefings", true],
      ["setAutoBriefings", true],
    ]);
  });

  it("changes nothing while the stored choices can't be read, and says why", () => {
    const { settings } = fakeStore().get();
    open({
      settings: { ...settings, started: false, sources: [] },
      locked: { settings: true, saved: false },
    });
    expect(screen.getByText(/couldn't read your choices/)).toBeTruthy();
    for (const each of screen.getAllByRole("switch")) expect(each).toHaveProperty("disabled", true);
  });
});
