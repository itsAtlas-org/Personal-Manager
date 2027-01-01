// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ReadWhat, type Reads } from "./ReadWhat";

afterEach(cleanup);

const open = (reads: Reads) => {
  const onChange = vi.fn();
  const what = (now: Reads) => (
    <ReadWhat
      label="What PM reads"
      reads={now}
      onChange={onChange}
      all="All of it"
      allLine="Every file"
      nothingLine="No file"
    >
      <p>the folders</p>
    </ReadWhat>
  );
  const { rerender } = render(what(reads));
  return { onChange, now: (next: Reads) => rerender(what(next)) };
};
const on = () =>
  screen
    .getAllByRole<HTMLInputElement>("radio")
    .filter((r) => r.checked)
    .map((r) => r.getAttribute("aria-label"));

it("shows the folders as soon as they are what is chosen, with none picked yet", () => {
  const { onChange, now } = open("nothing");
  expect(on()).toEqual(["Nothing for now"]);
  expect(screen.queryByText("the folders")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Folders I choose" }));
  expect(onChange).toHaveBeenCalledWith("folders");
  // What is saved with no folder picked is the same as nothing.
  now("nothing");
  expect(on()).toEqual(["Folders I choose"]);
  expect(screen.getByText("the folders")).toBeTruthy();
});

it("follows what is saved for all of it", () => {
  const { onChange, now } = open("all");
  expect(on()).toEqual(["All of it"]);
  fireEvent.click(screen.getByRole("radio", { name: "Nothing for now" }));
  expect(onChange).toHaveBeenCalledWith("nothing");
  now("nothing");
  expect(on()).toEqual(["Nothing for now"]);
});
