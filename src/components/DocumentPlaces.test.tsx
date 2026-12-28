// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each place names its folder, or else its address, once (#745): the account on the first line and
// the rest under it. Where the crumbs can name no folder, the address goes under them.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentLocation } from "../lib/types";
import { ThemeProvider } from "../theme";

const documentLocations = vi.hoisted(() => vi.fn());
vi.mock("../lib/ipc", () => ({
  documentLocations,
  getPref: async () => null,
  setPref: async () => {},
}));

import { DocumentPlaces } from "./DocumentPlaces";

const place = (source_id: string, over: Partial<DocumentLocation> = {}): DocumentLocation => ({
  source_id,
  state: "ok",
  external_ref: null,
  source_modified_at: null,
  source_parent_folder_name: null,
  source_folder_path: null,
  anchor: false,
  ...over,
});

async function open(places: DocumentLocation[]) {
  documentLocations.mockResolvedValue(places);
  await act(
    async () =>
      void render(
        <ThemeProvider>
          <DocumentPlaces docId={7} />
        </ThemeProvider>,
      ),
  );
  fireEvent.click(screen.getByText(`In ${places.length} places`));
  return screen.getAllByRole("listitem").map((li) => li.textContent);
}

afterEach(cleanup);

describe("a document's places", () => {
  it("names each folder once when there is no trail", async () => {
    const rows = await open([
      place("gdrive:a@example.org:f1", {
        source_parent_folder_name: "Plans",
        external_ref: "https://drive.example/one",
      }),
      place("gdrive:b@example.org:f1", {
        source_parent_folder_name: "Inbox",
        external_ref: "https://drive.example/two",
      }),
    ]);
    expect(rows).toEqual([
      "Google Drive · a@example.orgPlans",
      "Google Drive · b@example.orgInbox",
    ]);
  });

  it("shows each address once when there is no folder either", async () => {
    const rows = await open([
      place("gdrive:a@example.org:f1", { external_ref: "https://drive.example/one" }),
      place("onedrive:b@example.org:f1", { external_ref: "https://onedrive.example/two" }),
    ]);
    expect(rows).toEqual([
      "Google Drive · a@example.orghttps://drive.example/one",
      "OneDrive · b@example.orghttps://onedrive.example/two",
    ]);
  });

  it("gives the address when the crumbs can name no folder", async () => {
    const rows = await open([
      place("gdrive:swm:r1:f1", { external_ref: "https://drive.example/shared" }),
      place("local:k:1", { external_ref: "/home/someone/notes.txt", source_folder_path: [] }),
    ]);
    expect(rows).toEqual([
      "Google Drive · shared with youShared with youhttps://drive.example/shared",
      "This deviceThis device/home/someone/notes.txt",
    ]);
  });

  it("still names the folder of a file at the top of a tracked folder", async () => {
    const rows = await open([
      place("local:k:1", {
        source_parent_folder_name: "Notes",
        source_folder_path: [],
        external_ref: "/home/someone/Notes/a.txt",
      }),
      place("local:k:2", { source_parent_folder_name: "Archive", source_folder_path: [] }),
    ]);
    expect(rows).toEqual(["This deviceThis device›Notes", "This deviceThis device›Archive"]);
  });
});
