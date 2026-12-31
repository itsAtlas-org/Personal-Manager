// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The files that came with a mail. PM knows their names; a file itself is fetched from the mailbox when the
// person saves it, to where they say. PM never opens one: it is a stranger's.

import { useState } from "react";
import { formatBytes } from "../../lib/format";
import { saveMailFile } from "../../lib/ipc";
import type { MailFile } from "../../lib/types";
import { Button, Callout } from "../ui";
import { say } from "../../kit/lib/words";

export function MailFiles({ mail, files }: { mail: number; files: readonly MailFile[] }) {
  const [saving, setSaving] = useState<number | null>(null);
  const [saved, setSaved] = useState<Record<number, string>>({});
  const [problem, setProblem] = useState<string | null>(null);

  async function save(at: number) {
    setSaving(at);
    setProblem(null);
    try {
      const name = await saveMailFile(mail, at);
      if (name !== null) setSaved((s) => ({ ...s, [at]: name }));
    } catch (e) {
      setProblem(String(e));
    } finally {
      setSaving(null);
    }
  }

  return (
    <section
      aria-label={say("Attached files")}
      className="flex flex-col items-start gap-1.5"
      data-help="mail-files"
    >
      <h3 className="text-xs font-semibold text-ink3">{say("Attached files")}</h3>
      {problem !== null && <Callout as="p">{problem}</Callout>}
      <ul className="m-0 flex max-w-full list-none flex-col gap-1 p-0 text-sm text-ink2">
        {files.map((f, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all">
              {f.name} <span className="text-xs text-ink3">{formatBytes(f.size)}</span>
            </span>
            <Button
              size="xs"
              aria-label={say("Save {name}", { name: f.name })}
              disabled={saving !== null}
              onClick={() => void save(i)}
            >
              {saving === i ? say("Saving…") : say("Save")}
            </Button>
            <span aria-live="polite" className="break-all text-xs text-ink3">
              {saved[i] !== undefined
                ? saved[i] === f.name
                  ? say("Saved")
                  : say("Saved as {i}", { i: saved[i] })
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
