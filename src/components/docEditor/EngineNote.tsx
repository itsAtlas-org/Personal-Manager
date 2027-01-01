// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Said in the editor and in its Save form when the document engine isn't there, since without it
// nothing can be saved: what is missing, and the way to put it right without leaving the text (#1135).
// Why a set-up failed is the Documents tab's own guide to say, opened from here.

import { useEffect, useRef, useState } from "react";

import type { DocumentSession } from "../../lib/docEditor/session";
import { sidecarStatus } from "../../lib/ipc";
import type { SidecarStatus } from "../../lib/types";
import { DocumentEngineGuide } from "../DocumentEngineGuide";
import { Button, Callout } from "../ui";
import { IntoView } from "./IntoView";
import { say } from "../../kit/lib/words";

export function EngineNote({
  session,
  className,
}: {
  session: DocumentSession;
  className?: string;
}) {
  const [guide, setGuide] = useState<{ status: SidecarStatus | null } | null>(null);
  const setUp = useRef<HTMLButtonElement>(null);
  const retried = useRef(false);
  const { engine } = session;
  // Troubleshoot, which the guide would give focus back to, goes as the set-up starts again.
  useEffect(() => {
    if (guide || !retried.current) return;
    retried.current = false;
    setUp.current?.focus();
  }, [guide]);
  if (engine.state === "ready") return null;
  const working = engine.state === "working";
  const failed = !working && engine.failed != null;
  return (
    <IntoView when={engine}>
      <Callout
        tone={working ? "warning" : "danger"}
        body="ink"
        live={false}
        role="status"
        className={className}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 basis-64">
            {working
              ? say(
                  "Setting up the document engine. It can take a few minutes the first time. You can go on writing, and save once it’s ready.",
                )
              : failed
                ? say(
                    "PM couldn’t set up its document engine, and nothing can be saved without it. Your text is still here.",
                  )
                : say(
                    "PM’s document engine isn’t set up, and nothing can be saved without it. It’s a one-time download.",
                  )}
          </span>
          <div className="flex items-center gap-2">
            {failed && (
              <Button
                variant="tertiary"
                size="xs"
                onClick={() =>
                  void sidecarStatus()
                    .catch(() => null)
                    .then((status) => setGuide({ status }))
                }
              >
                {say("Troubleshoot")}
              </Button>
            )}
            {/* Only `aria-disabled` while it works, so the press keeps its focus. */}
            <Button
              ref={setUp}
              variant="secondary"
              size="xs"
              aria-disabled={working || undefined}
              onClick={() => void session.setUpEngine()}
            >
              {working ? say("Setting up…") : failed ? say("Try again") : say("Set it up now")}
            </Button>
          </div>
        </div>
      </Callout>
      {guide && (
        <DocumentEngineGuide
          open
          onClose={() => setGuide(null)}
          status={guide.status}
          busy={working}
          onRetry={() => {
            retried.current = true;
            setGuide(null);
            void session.setUpEngine();
          }}
        />
      )}
    </IntoView>
  );
}
