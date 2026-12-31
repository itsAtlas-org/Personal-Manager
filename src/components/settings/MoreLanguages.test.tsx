// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setWords } from "../../kit/lib/words";
import { takeLanguagePlace } from "../../lib/changeLanguage";
import { offerMoreLanguages, setAppLanguage } from "../../lib/ipc";
import { moreLanguages, setMoreLanguages } from "../../lib/moreLanguages";
import { HowMuchStep } from "../onboarding/HowMuchStep";
import { MoreLanguages } from "./MoreLanguages";

vi.mock("../../lib/ipc", () => ({
  offerMoreLanguages: vi.fn(() => Promise.resolve()),
  setAppLanguage: vi.fn(() => Promise.resolve()),
}));
const editorHolds = vi.hoisted(() => ({ text: false }));
vi.mock("../../lib/docEditor/shown", () => ({
  beforeLosingText: (_by: string, go: () => void) => {
    if (!editorHolds.text) go();
  },
}));

beforeEach(() => {
  vi.mocked(offerMoreLanguages).mockReset().mockResolvedValue();
  vi.mocked(setAppLanguage).mockClear();
  editorHolds.text = false;
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  setMoreLanguages(false);
  setWords("en", {});
});

const toggle = () => screen.getByRole("switch", { name: "Test more languages" });
const german = () => screen.queryByRole("button", { name: "Deutsch" });

it("offers the languages once it is on, and remembers where one was chosen", async () => {
  render(<MoreLanguages />);
  expect(german()).toBeNull();
  fireEvent.click(toggle());
  expect(offerMoreLanguages).toHaveBeenCalledWith(true);
  await waitFor(() => expect(german()).not.toBeNull());
  // Still English, so nothing is loaded again.
  expect(takeLanguagePlace()).toBeNull();
  fireEvent.click(german()!);
  expect(setAppLanguage).toHaveBeenCalledWith("de");
  expect(takeLanguagePlace()).toBe("developer");
});

it("asks about unsaved text before it goes from another language back to English", async () => {
  setWords("de", {});
  setMoreLanguages(true);
  editorHolds.text = true;
  render(<MoreLanguages />);
  fireEvent.click(toggle());
  expect(offerMoreLanguages).not.toHaveBeenCalled();
  editorHolds.text = false;
  fireEvent.click(toggle());
  expect(offerMoreLanguages).toHaveBeenCalledWith(false);
  await waitFor(() => expect(moreLanguages()).toBe(false));
  expect(takeLanguagePlace()).toBe("developer");
});

it("stays as it was and says why when the switch can't be kept", async () => {
  vi.mocked(offerMoreLanguages).mockRejectedValue("The disk is full.");
  render(<MoreLanguages />);
  fireEvent.click(toggle());
  await waitFor(() => expect(screen.getByText("The disk is full.")).toBeTruthy());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(german()).toBeNull();
});

it("decides whether setup asks for the language", () => {
  render(
    <HowMuchStep again={false} level="quick" onLevel={() => {}} stepsOf={() => 5} resume={null} />,
  );
  expect(german()).toBeNull();
  act(() => setMoreLanguages(true));
  expect(german()).not.toBeNull();
});
