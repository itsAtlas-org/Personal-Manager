// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The second line under a permission's words, on every screen where the person says yes to one or looks
// back at what they said (the signed, the stark and the first-open screens, the Mods tab's row). One
// component, so a permission that needs more said says it in all four. PM's words, never the maker's.

import { permissionNote } from "./permissionWords";

export function PermissionNote({ id }: { id: string }) {
  const note = permissionNote(id);
  return note ? <p className="break-words text-xs text-ink2">{note}</p> : null;
}
