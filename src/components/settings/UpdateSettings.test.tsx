// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let running = "4.1.0-alpha";
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => running }));

import { alphaReleases, setAlphaReleases } from "../../lib/alphaReleases";
import { UpdateSettings } from "./UpdateSettings";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const toggle = () => screen.getByRole("switch", { name: "Tell me about alpha releases" });

it("is off until it is switched on, and keeps the answer", () => {
  render(<UpdateSettings />);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(alphaReleases()).toBe(true);
});

it("says what becomes of the alpha somebody has when it is off", async () => {
  running = "4.1.0-alpha";
  render(<UpdateSettings />);
  await screen.findByText(
    /You have an alpha, 4\.1\.0-alpha\. You keep it until a newer beta is out/,
  );
  fireEvent.click(toggle());
  expect(screen.queryByText(/You have an alpha/)).toBeNull();
});

it("says that it changes nothing before version 4", async () => {
  running = "3.470.0-alpha";
  setAlphaReleases(true);
  render(<UpdateSettings />);
  await screen.findByText(/Until version 4\.0\.0 everybody is offered every release/);
});

it("has nothing to add on a beta", async () => {
  running = "4.0.0-beta";
  const { container } = render(<UpdateSettings />);
  await Promise.resolve();
  expect(container.textContent).not.toMatch(/Until|You have/);
});
