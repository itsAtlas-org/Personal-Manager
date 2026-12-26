// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The line under a local folder's tree must not say the whole folder is indexed beside an exclusion.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FolderPicker } from "./FolderPicker";

afterEach(cleanup);

const none = () => Promise.resolve([]);

it.each([
  [[], "The whole folder is indexed. Uncheck a subfolder to skip it."],
  [["Minutes"], "Everything in this folder is indexed, except the subfolders you unchecked."],
])("says what is indexed with %j excluded", async (excluded, line) => {
  render(
    <FolderPicker
      loadChildren={none}
      selected={[]}
      excluded={excluded}
      rootIncluded
      onChange={() => {}}
    />,
  );
  await screen.findByText("No subfolders.");
  expect(screen.getByText(line)).toBeTruthy();
});
