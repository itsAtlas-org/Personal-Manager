// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { acceptCloudModel } from "../../lib/ollamaCloud";
import type { ListRole } from "../../lib/types";
import { ConfirmDialog } from "../ui";
import { say } from "../../kit/lib/words";

/** A choice that waits for a yes: a Local only job would use a model in Ollama's cloud. */
export interface CloudAsk {
  model: string;
  /** The jobs that are, or are about to be, Local only with this model. */
  roles: ListRole[];
  /** Asked while removing the job's last cloud row, which is what makes it Local only. */
  removingRow?: boolean;
  /** Make the choice. */
  go: () => void;
}

/** The one question PM asks, once for each model on this computer, before a Local only job uses a
 *  model in Ollama's cloud. A yes is remembered and then the choice is made; Cancel does nothing. */
export function CloudModelDialog({ ask, onClose }: { ask: CloudAsk | null; onClose: () => void }) {
  const chatOnly = ask?.roles.length === 1 && ask.roles[0] === "chat";
  const assistantOnly = ask?.roles.length === 1 && ask.roles[0] === "assistant";
  const reads =
    ask?.roles.length === 2
      ? say("chat and background work read")
      : chatOnly
        ? say("chat reads")
        : assistantOnly
          ? say("the assistant reads")
          : say("background work reads");
  return (
    <ConfirmDialog
      open={ask !== null}
      title={say("Use a model in Ollama's cloud?")}
      confirmLabel={ask?.removingRow ? say("Remove the row") : say("Use this model")}
      initialFocus="cancel"
      onClose={onClose}
      onConfirm={() => {
        if (!ask) return;
        acceptCloudModel(ask.model);
        onClose();
        ask.go();
      }}
    >
      <p className="break-words">
        {ask?.removingRow
          ? chatOnly
            ? say(
                "Without this row, Chat is Local only. {model} runs in Ollama's cloud, not on this computer, so what {reads} is still sent there.",
                { model: ask.model, reads },
              )
            : assistantOnly
              ? say(
                  "Without this row, The assistant is Local only. {model} runs in Ollama's cloud, not on this computer, so what {reads} is still sent there.",
                  { model: ask.model, reads },
                )
              : say(
                  "Without this row, Background work is Local only. {model} runs in Ollama's cloud, not on this computer, so what {reads} is still sent there.",
                  { model: ask.model, reads },
                )
          : say(
              "{model} runs in Ollama's cloud, not on this computer. Even on Local only, what {reads} is sent there.",
              { model: ask?.model, reads },
            )}
      </p>
      <p className="mt-2">{say("PM asks this once for each model on this computer.")}</p>
    </ConfirmDialog>
  );
}
