// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which models the assistant uses and where what it reads goes. It is only said here: the list itself is
// changed in Settings, AI & Models, beside Chat's and Background's.

import { assistantDataLine, rowName } from "../../lib/roleRoute";
import { useRoutes } from "../../lib/useRoutes";

export function AssistantModel({ onOpenModels }: { onOpenModels?: () => void }) {
  const { assistant, assistantOwn } = useRoutes();
  const first = assistant?.entries[0];
  if (!assistant || !first) return null;
  return (
    <section aria-labelledby="assistant-model" className="text-sm text-ink2">
      <h2 id="assistant-model" className="pm-h2">
        The model it uses
      </h2>
      <p className="mt-2 break-words">
        {rowName(first)}
        {assistant.entries.length > 1 && `, then ${assistant.entries.length - 1} more`}
        {!assistantOwn && ", the same as Background"}
      </p>
      <p className="mt-1">{assistantDataLine(assistant)}</p>
      {onOpenModels && (
        <button
          type="button"
          onClick={onOpenModels}
          className="mt-1 text-accent-text hover:brightness-110"
        >
          Change it in AI &amp; Models <span aria-hidden="true">→</span>
        </button>
      )}
    </section>
  );
}
