// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Turning on sending for a mailbox on a server the person named: another server takes mail for sending, and
// it gets the mailbox's password. So PM looks for it, shows its name, and asks it only once the person
// pressed on that. No mail goes out.

import { useEffect, useRef, useState } from "react";
import { findSendingServer, letServerSend } from "../../lib/ipc";
import type { MailAccount } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button, Callout, Input } from "../ui";
import { say } from "../../kit/lib/words";

export function SendingServer({ account }: { account: MailAccount }) {
  const { busy, error, run } = useBusyRun();
  // Null until PM has looked. Then what is in the field, and whether PM found it.
  const [server, setServer] = useState<string | null>(null);
  const [found, setFound] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const open = server !== null;
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);

  if (server === null)
    return (
      <div className="flex flex-col gap-2" data-help="mail-send-on">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            size="sm"
            variant="primary"
            disabled={busy !== null}
            onClick={() =>
              void run("find", async () => {
                const at = await findSendingServer(account.source_id);
                setFound(at !== null);
                setServer(at ?? "");
              })
            }
          >
            {busy ? say("Looking for its server…") : say("Turn on sending")}
          </Button>
          <span className="min-w-0 text-xs text-ink3">
            {say("For {address}. {how} Each mail still asks before it goes.", {
              address: account.address,
              how: say("PM uses the password it has."),
            })}
          </span>
        </div>
        {error !== null && <Callout as="p">{error}</Callout>}
      </div>
    );

  const typed = server.trim();
  return (
    <form
      className="flex min-w-0 max-w-lg flex-col gap-2"
      aria-label={say("Turn on sending")}
      data-help="mail-send-on"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy === null && typed !== "")
          void run("sending", () => letServerSend(account.source_id, typed));
      }}
    >
      <label className="flex flex-col gap-1 text-xs text-ink3">
        {say("Server for sending (SMTP)")}
        <Input
          ref={field}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={say("smtp.example.org")}
          value={server}
          onChange={(e) => setServer(e.target.value)}
        />
      </label>
      {error !== null && <Callout as="p">{error}</Callout>}
      <p className="text-xs text-ink3">
        {found
          ? say(
              "Mail from {address} goes out by this server. PM signs in there with the mailbox’s password, over an encrypted connection.",
              { address: account.address },
            )
          : say(
              "PM found no server for sending. Its name is in your provider’s help, under SMTP. It often begins with smtp. PM signs in there with the mailbox’s password, over an encrypted connection.",
            )}
      </p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy !== null || typed === ""}>
          {busy ? say("Asking the server…") : say("Turn on sending")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="tertiary"
          disabled={busy !== null}
          onClick={() => setServer(null)}
        >
          {say("Cancel")}
        </Button>
      </div>
    </form>
  );
}
