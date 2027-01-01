// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the folder buttons stand once PM may move mail in a Gmail account: until then, the button that
// asks Google for it. Google's page opens in the browser, and nothing changes in the mailbox.

import { linkGoogleMail } from "../../lib/ipc";
import type { MailAccount } from "../../lib/types";
import { useBusyRun } from "../../lib/useBusyRun";
import { Button, Callout } from "../ui";
import { OrEverything } from "./WholeMail";
import { allowWholeMail } from "./allowMail";
import { say } from "../../kit/lib/words";

export function TurnOnFiling({ account }: { account: MailAccount }) {
  const { busy, error, run } = useBusyRun();
  return (
    <div className="flex flex-col gap-2" data-help="mail-file-gmail">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          size="sm"
          disabled={busy !== null}
          onClick={() =>
            void run("filing", async () => {
              await linkGoogleMail({ reconnect: account.owner, filing: true });
            })
          }
        >
          {busy ? say("Waiting for Google…") : say("Turn on filing")}
        </Button>
        <OrEverything
          account={account}
          disabled={busy !== null}
          onTurnOn={() =>
            void run("everything", async () => {
              await allowWholeMail(account);
            })
          }
        />
        <span className="min-w-0 text-xs text-ink3">
          {say(
            "PM learns which label your mail goes to and moves it there when you press. It can then delete mail too, into Gmail’s bin, and what you read here is read in Gmail. Google asks you to allow it once for {address}.",
            { address: account.address },
          )}
        </span>
      </div>
      {error !== null && <Callout as="p">{error}</Callout>}
    </div>
  );
}
