// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM offers the list of towns for photos once, and only where a photo would be found by it.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const photosWantTowns = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("../lib/ipc", () => ({ photosWantTowns }));
vi.mock("./mapData/MapDataWindow", () => ({
  MapDataWindow: ({ onClose }: { onClose: () => void }) => (
    <button onClick={onClose}>Map data</button>
  ),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { PhotoTownsOffer } from "./PhotoTownsOffer";

const offer = () => screen.queryByText(/Some of your photos know where they were taken/);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function appear(busy = false) {
  const shown = render(<PhotoTownsOffer busy={busy} />);
  await act(async () => {});
  return shown;
}

beforeEach(() => {
  localStorage.clear();
  photosWantTowns.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

it("says nothing where no photo would gain by it, or PM can't tell", async () => {
  photosWantTowns.mockResolvedValue(false);
  await appear();
  expect(offer()).toBeNull();
  cleanup();
  photosWantTowns.mockRejectedValue("The vault is locked.");
  await appear();
  expect(offer()).toBeNull();
});

it("looks again once the files are in", async () => {
  const { rerender } = await appear(true);
  expect(photosWantTowns).not.toHaveBeenCalled();
  rerender(<PhotoTownsOffer busy={false} />);
  await act(async () => {});
  expect(offer()).not.toBeNull();
});

it("opens the window the list is downloaded in, and doesn't ask again", async () => {
  await appear();
  press("Get the list");
  expect(offer()).toBeNull();
  press("Map data");
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  await appear();
  expect(offer()).toBeNull();
});

it("takes no for an answer", async () => {
  await appear();
  press("No thanks");
  cleanup();
  await appear();
  expect(screen.queryByRole("button")).toBeNull();
  expect(photosWantTowns).toHaveBeenCalledTimes(1);
});
