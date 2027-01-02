// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A link from one of PM's documents to another: `./doc-<its lasting name>.md`, which is where the other one
// lies beside it in the vault, so the link also works in the files themselves (Rust
// `ingest::edit::link_to_written`). The pages brought out of Notion link to each other this way (#1728).
//
// The address is only ever read as a name to look up. Whatever else a text writes there opens nothing.

const LINK = /^\.\/doc-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.md$/;

/** The lasting name of the document `href` leads to. Null: it leads somewhere else. */
export const documentLinkName = (href: string): string | null => LINK.exec(href)?.[1] ?? null;
