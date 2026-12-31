// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { SettingsPendingProvider, useRegisterPending, useSettingsPending } from "./settingsPending";

afterEach(cleanup);

let drawn = 0;
const save = vi.fn(async () => {});
let registry: ReturnType<typeof useSettingsPending> = null;

function Control({ dirty }: { dirty: boolean }) {
  // Without this a loop would hang the run instead of failing it.
  if (++drawn > 100) throw new Error("never comes to rest");
  useRegisterPending("keep-last", "backup", dirty, ["Keep last"], save);
  registry = useSettingsPending();
  return null;
}
const page = (dirty: boolean) => (
  <SettingsPendingProvider>
    <Control dirty={dirty} />
  </SettingsPendingProvider>
);

it("holds an edit until it is saved, and comes to rest meanwhile", async () => {
  const { rerender } = render(page(false));
  expect(registry?.labelsForTab("backup")).toEqual([]);
  rerender(page(true));
  await act(async () => {});
  expect(drawn).toBeLessThan(10);
  expect(registry?.labelsForTab("backup")).toEqual(["Keep last"]);
  await registry?.saveTab("backup");
  expect(save).toHaveBeenCalledTimes(1);
  rerender(page(false));
  await act(async () => {});
  expect(registry?.labelsForTab("backup")).toEqual([]);
});
