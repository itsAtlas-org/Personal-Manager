// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A folder to put mail in, found by typing a few letters of its name: the folders of mail like it come
// first, Enter takes the one that is marked, and a name no folder has can be made one.

import { useId, useState, type KeyboardEvent } from "react";
import { foldersFor } from "../../lib/mail";
import type { MailFolder } from "../../lib/types";
import { Button, Input, Popover, cn, type ButtonSize } from "../ui";

/** How many folders stand in the list at once; more letters find the rest. */
const SHOWN = 8;

export interface PickedFolder {
  id: number;
  name: string;
}

interface Props {
  /** What the button says. */
  label: string;
  /** What it does, for a button whose words are only a folder's name. */
  ariaLabel?: string;
  folders: readonly MailFolder[];
  /** The folders of mail like it, the likeliest first. */
  likely?: readonly number[];
  size?: ButtonSize;
  disabled?: boolean;
  onPick: (folder: PickedFolder) => void;
  /** Make a folder, and give back its id. */
  onMake: (name: string) => Promise<number>;
}

export function FolderPick(p: Props) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();

  const name = typed.trim();
  const hits = foldersFor(p.folders, typed, p.likely).slice(0, SHOWN);
  const isNew = name !== "" && !p.folders.some((f) => f.name.toLowerCase() === name.toLowerCase());
  const count = hits.length + (isNew ? 1 : 0);
  const marked = Math.min(at, count - 1);

  function change(next: boolean) {
    setOpen(next);
    setTyped("");
    setAt(0);
    setError(null);
  }

  async function choose(index: number) {
    if (making) return;
    const folder = hits[index];
    if (folder) {
      change(false);
      p.onPick({ id: folder.id, name: folder.name });
      return;
    }
    if (!isNew) return;
    setMaking(true);
    setError(null);
    try {
      const id = await p.onMake(name);
      change(false);
      p.onPick({ id, name });
    } catch (e) {
      setError(String(e));
    } finally {
      setMaking(false);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (count > 0) void choose(marked);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && count > 0) {
      e.preventDefault();
      setAt((marked + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
    }
  }

  const option = (index: number, label: string, fresh = false) => (
    <li
      key={fresh ? "new" : hits[index].id}
      id={`${listId}-${index}`}
      role="option"
      aria-selected={index === marked}
      // The field keeps the focus, so typing goes on.
      onMouseDown={(e) => e.preventDefault()}
      onMouseMove={() => setAt(index)}
      onClick={() => void choose(index)}
      className={cn(
        "cursor-pointer truncate rounded-[var(--radius-sm)] px-2 py-1.5 text-sm",
        fresh ? "text-accent-text" : "text-ink2",
        index === marked && "bg-accent-soft",
      )}
      title={label}
    >
      {label}
    </li>
  );

  return (
    <Popover
      align="left"
      escapeClipping
      ariaLabel="Pick a folder"
      open={open}
      onOpenChange={change}
      trigger={({ open: isOpen, toggle }) => (
        <Button
          size={p.size ?? "sm"}
          disabled={p.disabled}
          aria-expanded={isOpen}
          aria-label={p.ariaLabel}
          onClick={toggle}
          className="max-w-full truncate"
        >
          {p.label}
        </Button>
      )}
    >
      <div className="flex w-64 flex-col gap-1 p-1">
        <Input
          autoFocus
          role="combobox"
          aria-label="Find or name a folder"
          aria-expanded={count > 0}
          aria-controls={listId}
          aria-activedescendant={count > 0 ? `${listId}-${marked}` : undefined}
          placeholder="Find or name a folder"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setAt(0);
            setError(null);
          }}
          onKeyDown={onKeyDown}
        />
        <ul id={listId} role="listbox" aria-label="Folders" className="m-0 list-none p-0">
          {hits.map((f, i) => option(i, f.name))}
          {isNew && option(hits.length, making ? `Making ${name}…` : `New folder ${name}`, true)}
        </ul>
        {count === 0 && (
          <p className="px-2 py-1.5 text-xs text-ink3">No folders yet. Type a name to make one.</p>
        )}
        {error !== null && (
          <p role="alert" className="px-2 py-1.5 text-xs text-ink2">
            {error}
          </p>
        )}
      </div>
    </Popover>
  );
}
