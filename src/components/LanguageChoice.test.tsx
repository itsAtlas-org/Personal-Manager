// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setWords } from "../kit/lib/words";
import { takeLanguagePlace } from "../lib/changeLanguage";
import { setAppLanguage } from "../lib/ipc";
import { LanguageChoice } from "./LanguageChoice";

vi.mock("../lib/ipc", () => ({ setAppLanguage: vi.fn(() => Promise.resolve()) }));
const editorHolds = vi.hoisted(() => ({ text: false }));
vi.mock("../lib/docEditor/shown", () => ({
  beforeLosingText: (_by: string, go: () => void) => {
    if (!editorHolds.text) go();
  },
}));

beforeEach(() => {
  vi.mocked(setAppLanguage).mockReset().mockResolvedValue();
  editorHolds.text = false;
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  setWords("en", {});
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("has each language by its own name, and the one in use pressed", () => {
  setWords("hi", {});
  render(<LanguageChoice from="settings" />);
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "English",
    "Deutsch",
    "हिन्दी",
    "简体中文",
  ]);
  expect(screen.getByRole("button", { name: "हिन्दी" }).getAttribute("aria-pressed")).toBe("true");
});

it("changes it, and remembers where that was, once", () => {
  render(<LanguageChoice from="setup-again" />);
  press("Deutsch");
  expect(setAppLanguage).toHaveBeenCalledWith("de");
  expect(takeLanguagePlace()).toBe("setup-again");
  expect(takeLanguagePlace()).toBeNull();
});

it("does nothing for the language PM is in, or while unsaved text is asked about", () => {
  render(<LanguageChoice from="settings" />);
  press("English");
  editorHolds.text = true;
  press("Deutsch");
  expect(setAppLanguage).not.toHaveBeenCalled();
  expect(takeLanguagePlace()).toBeNull();
});

it("says why a choice wasn't kept, and forgets the place", async () => {
  vi.mocked(setAppLanguage).mockRejectedValue("The disk is full.");
  render(<LanguageChoice from="settings" />);
  press("Deutsch");
  await waitFor(() => expect(screen.getByText("The disk is full.")).toBeTruthy());
  expect(takeLanguagePlace()).toBeNull();
});
