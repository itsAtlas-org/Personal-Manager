// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An account's own folders, one in another, as the desktop draws them (src/lib/mailFolders.ts): a name with
// a slash in it stands under the folder that the part before the slash names, also when there is no such
// folder of its own.

/** `Work/2026` as its parts. One that isn't made that way (`a//b`, `/a`) is one name. */
const parts = (name) => {
  const all = name.split("/");
  return all.some((p) => !p.trim()) ? [name] : all;
};
export const folderEnd = (name) => parts(name).at(-1);
/** The folders it stands in, "Work / 2026". Empty for one that stands in none. */
export const folderAbove = (name) => parts(name).slice(0, -1).join(" / ");

/** `{path, name, folder, inside}`; `folder` is missing on one that only holds others. */
export function treeOf(folders) {
  const top = [];
  const all = new Map();
  const at = (way) => {
    const path = way.join("/");
    let node = all.get(path);
    if (!node) {
      node = { path, name: way.at(-1), inside: [] };
      all.set(path, node);
      (way.length > 1 ? at(way.slice(0, -1)).inside : top).push(node);
    }
    return node;
  };
  for (const f of folders) at(parts(f.name)).folder = f;
  return top;
}
/** Its unread mail, and that of what is in it. */
export const unreadIn = (n) =>
  n.inside.reduce((sum, x) => sum + unreadIn(x), n.folder?.unread ?? 0);
