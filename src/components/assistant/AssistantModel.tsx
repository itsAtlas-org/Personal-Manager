// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which models the assistant uses and where what it reads goes. It is only said here: the list itself is
// changed in Settings, AI & Models, beside Chat's and Background's.

import { assistantDataLine, rowName } from "../../lib/roleRoute";
import { useRoutes } from "../../lib/useRoutes";
import { say, sayWith } from "../../kit/lib/words";

export function AssistantModel({ onOpenModels }: { onOpenModels?: () => void }) {
  const { assistant, assistantOwn } = useRoutes();
  const first = assistant?.entries[0];
  if (!assistant || !first) return null;
  return (
    <div className="mt-6 border-t border-rule pt-4 text-sm text-ink2">
      <h3 className="font-semibold text-ink">{say("The model it uses")}</h3>
      <p className="mt-1 break-words">
        {assistant.entries.length > 1
          ? !assistantOwn
            ? say("{first}, then {x} more, the same as Background", {
                first: rowName(first),
                x: assistant.entries.length - 1,
              })
            : say("{first}, then {x} more", {
                first: rowName(first),
                x: assistant.entries.length - 1,
              })
          : !assistantOwn
            ? say("{first}, the same as Background", { first: rowName(first) })
            : rowName(first)}
      </p>
      <p className="mt-1">{assistantDataLine(assistant)}</p>
      {onOpenModels && (
        <button
          type="button"
          onClick={onOpenModels}
          className="mt-1 text-accent-text hover:brightness-110"
        >
          {sayWith("Change it in AI & Models <span>→</span>", {
            span: (c) => <span aria-hidden="true">{c}</span>,
          })}
        </button>
      )}
    </div>
  );
}
