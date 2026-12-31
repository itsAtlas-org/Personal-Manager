// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a window says while it waits for a browser sign-in it started itself. The strip with the link
// (`SignInStrip`) is under that window's scrim, so the link and the way out are here too.

import { useState } from "react";

import { openUrl } from "../lib/ipc";
import { dismissLinkFailure } from "../lib/linkFailure";
import { useSignInPages } from "../lib/signInPages";
import { Button, cn, CopyLinkButton } from "./ui";
import { say } from "../kit/lib/words";

export function SignInWait({
  label,
  provider,
  onCancel,
  className,
}: {
  /** The sign-in's own name (`SignInPage.label`). */
  label: string;
  provider: string;
  onCancel: () => void;
  className?: string;
}) {
  const page = useSignInPages().find((p) => p.label === label);
  // How "Open again" went, said on the line below and not in the app-wide notice, as SignInStrip does.
  const [again, setAgain] = useState<"opened" | "failed" | null>(null);
  const opened = again ? again === "opened" : (page?.opened ?? true);
  const openAgain = (url: string) => {
    dismissLinkFailure();
    void openUrl(url).then(
      () => setAgain("opened"),
      () => setAgain("failed"),
    );
  };
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-3", className)}>
      <p role="status" className="min-w-0 flex-1 basis-64 text-sm text-ink2">
        {page && !opened
          ? say(
              "PM couldn't open your browser. Copy the link and open it there to let {provider} ask you.",
              { provider },
            )
          : say("Waiting for {provider}. Its page has opened in your browser.", { provider })}
      </p>
      <div className="ml-auto flex flex-wrap justify-end gap-2">
        {page && <CopyLinkButton url={page.url} to={say("the {label} sign-in", { label })} />}
        {page && (
          <Button variant="tertiary" size="sm" onClick={() => openAgain(page.url)}>
            {say("Open again")}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {say("Cancel")}
        </Button>
      </div>
    </div>
  );
}
