// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Export… button and its menu, in the header and in the selection bar: a vCard file (the
// export dialog) or "Copy as table". The table's rows are read as the menu opens, so the click can
// write the clipboard at once: two of PM's web engines refuse a write that waited for an answer.

import { useEffect, useRef, useState } from "react";
import { copyRich } from "../../lib/copyRich";
import { peopleTableRows } from "../../lib/ipc";
import { clipboardTable } from "../../lib/peopleTable";
import { peopleCount } from "../../lib/peopleTransfer";
import type { PeopleTableRow } from "../../lib/types";
import { Button, Popover } from "../ui";
import { say } from "../../kit/lib/words";

interface Props {
  /** Who "Copy as table" copies, in the list's order: those ticked, else everyone it shows. Empty
   *  while there is nobody, or the list isn't the answer to what was asked yet. */
  ids: readonly number[];
  /** Why `ids` is empty though there may be people: the list is still being read, or couldn't be. */
  unready?: "reading" | "failed";
  /** Whether those are the ticked people (the menu says which). */
  ticked: boolean;
  size: "md" | "xs";
  onVcard: () => void;
  onCopied: (people: number) => void;
  onFailed: () => void;
}

const ITEM =
  "rounded-[var(--radius-sm)] px-2 py-1.5 text-left text-sm text-ink2 hover:bg-surface hover:text-ink disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-ink2";

const UNREADY = {
  reading: say("Reading your people…"),
  failed: say("PM couldn't read your people"),
};

export function ExportMenu({ ids, unready, ticked, size, onVcard, onCopied, onFailed }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    // Inline, not portalled, as Import… is: the panel follows the button in the tab order.
    <Popover
      align={size === "md" ? "right" : "left"}
      ariaLabel={say("Export people")}
      rootClassName="shrink-0"
      trigger={({ open, toggle }) => (
        <Button
          variant="secondary"
          size={size}
          ref={button}
          data-help="people-export"
          aria-haspopup="true"
          aria-expanded={open}
          onClick={toggle}
        >
          {say("Export…")}
        </Button>
      )}
    >
      {({ close }) => {
        // The picked item goes with the menu, so focus returns to the button: a dialog gives it
        // back to whatever held it when it opened.
        const done = () => {
          close();
          button.current?.focus();
        };
        return (
          <div className="flex flex-col" data-help="people-export">
            <button
              type="button"
              className={ITEM}
              onClick={() => {
                done();
                onVcard();
              }}
            >
              <span className="block">{say("To a vCard file…")}</span>{" "}
              <span className="block text-xs text-ink3">
                {say("For an address book or a phone")}
              </span>
            </button>
            <CopyTable
              ids={ids}
              unready={unready}
              ticked={ticked}
              onDone={done}
              onCopied={onCopied}
              onFailed={onFailed}
            />
          </div>
        );
      }}
    </Popover>
  );
}

function CopyTable({
  ids,
  unready,
  ticked,
  onDone,
  onCopied,
  onFailed,
}: Pick<Props, "ids" | "unready" | "ticked" | "onCopied" | "onFailed"> & { onDone: () => void }) {
  const key = ids.join(",");
  // The rows read for `key`; null rows is a read that failed.
  const [read, setRead] = useState<{ key: string; rows: PeopleTableRow[] | null } | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  useEffect(() => {
    if (idsRef.current.length === 0) return;
    let cancelled = false;
    void peopleTableRows([...idsRef.current]).then(
      (rows) => {
        if (!cancelled) setRead({ key, rows });
      },
      () => {
        if (!cancelled) setRead({ key, rows: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  const current = read?.key === key ? read : null;
  const nobody = ids.length === 0 || current?.rows?.length === 0;

  async function copy() {
    const rows = current?.rows;
    if (!rows) {
      onDone();
      onFailed();
      return;
    }
    const { html, text } = clipboardTable(rows);
    // Started before the menu closes, while the click is still being handled.
    const copied = copyRich(html, text);
    onDone();
    if (await copied) onCopied(rows.length);
    else onFailed();
  }

  return (
    <button
      type="button"
      className={ITEM}
      disabled={nobody || current === null}
      onClick={() => void copy()}
    >
      <span className="block">{say("Copy as table")}</span>{" "}
      <span className="block text-xs text-ink3">
        {ids.length === 0
          ? unready
            ? UNREADY[unready]
            : say("Nobody to copy")
          : ticked
            ? say("{n} ticked, for a spreadsheet or a note", { n: peopleCount(ids.length) })
            : say("{n} shown, for a spreadsheet or a note", { n: peopleCount(ids.length) })}
      </span>
    </button>
  );
}
