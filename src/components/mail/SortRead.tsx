// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The end of a pass through the inbox: everything that was read and has a folder PM expects, by folder.
// One press moves what is ticked. Nothing moves before it.

import { useMemo, useState } from "react";
import { filingFolders, guessWords, partyName, subjectWords } from "../../lib/mail";
import type { MailAccount, MailReady, MailToFile } from "../../lib/types";
import { Button } from "../ui";
import { FolderName } from "./FolderName";
import { FolderPick, type PickedFolder } from "./FolderPick";
import { AccountDot } from "./MailBoxes";
import { RunHint } from "../mods/TickRow";
import { useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";

interface Props {
  mails: readonly MailReady[];
  accounts: readonly MailAccount[];
  colors: ReadonlyMap<string, string>;
  onMove: (mails: MailToFile[], folder: string | null) => void;
  onMake: (sourceId: string, name: string) => Promise<number>;
  onClose: () => void;
}

interface Group extends PickedFolder {
  account: MailAccount;
  mails: MailReady[];
}

export function SortRead({ mails, accounts, colors, onMove, onMake, onClose }: Props) {
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const [to, setTo] = useState<Record<number, PickedFolder>>({});

  const groups = useMemo(() => {
    const out = new Map<number, Group>();
    for (const m of mails) {
      const account = accounts.find((a) => a.source_id === m.source_id);
      const folder = to[m.id] ?? account?.folders.find((f) => f.id === m.guess.folder);
      if (!account || !folder) continue;
      const group = out.get(folder.id);
      if (group) group.mails.push(m);
      else out.set(folder.id, { id: folder.id, name: folder.name, account, mails: [m] });
    }
    return [...out.values()].sort(
      (a, b) => b.mails.length - a.mails.length || a.name.localeCompare(b.name),
    );
  }, [mails, accounts, to]);

  const tick = (ids: readonly number[], on: boolean) =>
    setOff((was) => {
      const next = new Set(was);
      for (const id of ids)
        if (on) next.delete(id);
        else next.add(id);
      return next;
    });

  const run = useTickRun(
    groups.flatMap((g) => g.mails.map((m) => m.id)),
    tick,
  );

  const ticked = groups.flatMap((g) =>
    g.mails.filter((m) => !off.has(m.id)).map((m) => ({ id: m.id, folder: g.id })),
  );
  const into = new Set(ticked.map((t) => t.folder));
  const onlyFolder = into.size === 1 ? groups.find((g) => into.has(g.id))!.name : null;

  return (
    <div className="flex flex-col gap-4 p-6" data-help="mail-sort">
      <div>
        <h2 className="pm-person-name font-head text-xl font-semibold text-ink">
          {say("Sort what you’ve read")}
        </h2>
        <p className="mt-1 text-sm text-ink3">
          {groups.length > 0
            ? say("The folders PM expects, from where mail like it went before.")
            : say("Nothing left to sort.")}
        </p>
      </div>
      <div className="flex gap-2">
        {groups.length > 0 && (
          <Button
            variant="primary"
            disabled={ticked.length === 0}
            onClick={() => onMove(ticked, onlyFolder)}
          >
            {say("Move {n}", { n: ticked.length })}
          </Button>
        )}
        <Button variant="tertiary" onClick={onClose}>
          {groups.length > 0 ? say("Not now") : say("Close")}
        </Button>
      </div>
      <RunHint of={groups.reduce((n, g) => n + g.mails.length, 0)} />
      {groups.map((g) => {
        const ids = g.mails.map((m) => m.id);
        const on = ids.filter((id) => !off.has(id)).length;
        return (
          <section key={g.id} aria-label={g.name} className="flex flex-col">
            <label className="flex items-center gap-3 border-b border-border pb-2">
              <input
                type="checkbox"
                className="pm-check h-4 w-4 shrink-0"
                aria-label={say("Move all to {name}", { name: g.name })}
                checked={on > 0}
                ref={(box) => {
                  if (box) box.indeterminate = on > 0 && on < ids.length;
                }}
                onChange={() => tick(ids, on === 0)}
              />
              <span className="min-w-0 text-sm font-semibold text-ink">
                <FolderName name={g.name} />
              </span>
              <span className="text-xs text-ink3">{ids.length}</span>
              {accounts.length > 1 && (
                <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-ink3">
                  <AccountDot color={colors.get(g.account.source_id) ?? "currentColor"} />
                  <span className="truncate">{g.account.address}</span>
                </span>
              )}
            </label>
            <ul className="m-0 flex list-none flex-col p-0">
              {g.mails.map((m) => (
                <li key={m.id} className="flex items-center gap-3 border-b border-border py-2">
                  <input
                    type="checkbox"
                    aria-label={say("Move {subject}", { subject: subjectWords(m.subject) })}
                    className="pm-check h-4 w-4 shrink-0"
                    checked={!off.has(m.id)}
                    onChange={(e) => run.tick(e, m.id, e.target.checked)}
                  />
                  <span className="min-w-0 flex-1" title={guessWords(m.guess)}>
                    <span className="block truncate text-sm text-ink">{partyName(m.from)}</span>
                    <span className="block truncate text-xs text-ink3">
                      {subjectWords(m.subject)}
                    </span>
                  </span>
                  <FolderPick
                    size="xs"
                    label={say("Change")}
                    ariaLabel={say("Change the folder of {subject}", {
                      subject: subjectWords(m.subject),
                    })}
                    folders={filingFolders(g.account)}
                    onPick={(folder) => setTo((was) => ({ ...was, [m.id]: folder }))}
                    onMake={(name) => onMake(m.source_id, name)}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
