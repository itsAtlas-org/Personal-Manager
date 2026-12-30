// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it, vi } from "vitest";
import type { Document, Watch, Watching } from "./types";

vi.mock("./ipc", () => ({}));
import { sourceFolderOf, watchItem } from "./watching";

const doc = (over: Partial<Document>) =>
  ({
    id: 1,
    title: "List",
    source_type: "index_only",
    source_parent_folder_id: null,
    ...over,
  }) as Document;
const watch = (over: Partial<Watch>) => ({ id: 9, document: null, folder: null, ...over }) as Watch;
const watching = (...watches: Watch[]): Watching => ({ on: true, watches });

describe("watchItem", () => {
  it("offers to watch a document, and to stop once it is watched", () => {
    const ask = vi.fn();
    const begin = watchItem(doc({}), watching(), ask);
    expect(begin).toMatchObject({ label: "Watch for additions…" });
    (begin as { onSelect: () => void }).onSelect();
    expect(ask).toHaveBeenCalledWith({ begin: "document", document: 1, name: "List" });

    const own = watch({ document: 1 });
    const stop = watchItem(doc({}), watching(own), ask);
    expect(stop).toMatchObject({ label: "Stop watching…" });
    (stop as { onSelect: () => void }).onSelect();
    expect(ask).toHaveBeenLastCalledWith({ stop: own });
  });

  it("offers nothing where there is nothing to watch, or the folder is what to stop", () => {
    expect(watchItem(doc({ source_type: "chat" }), watching(), vi.fn())).toBeNull();
    expect(watchItem(doc({}), null, vi.fn())).toBeNull();
    const inFolder = doc({ source_parent_folder_id: "f" });
    expect(watchItem(inFolder, watching(watch({ folder: "f" })), vi.fn())).toBeNull();
  });
});

describe("sourceFolderOf", () => {
  const at = (id: string | null) => doc({ source_parent_folder_id: id });
  it("names a folder only when all the files are in the one", () => {
    expect(sourceFolderOf([at("f"), at("f")])).toBe("f");
    expect(sourceFolderOf([at("f"), at("g")])).toBeNull();
    expect(sourceFolderOf([at(null)])).toBeNull();
    expect(sourceFolderOf([])).toBeNull();
  });
});
