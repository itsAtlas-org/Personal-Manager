// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Whether the editor offers to open `href`: the web and mail links PM hands to the computer
 *  (`open_url`), the same two the reader keeps (`safeUrl`). Anything else is drawn as plain text. */
export const canOpenLink = (href: string): boolean => /^(https?:\/\/|mailto:)\S/i.test(href);
