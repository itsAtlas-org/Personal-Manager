// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { ConfirmDialog } from "../ui";
import type { ModelPull } from "./usePull";
import { say } from "../../kit/lib/words";

/** The licence ask for a restricted model, answered before its download starts. */
export function TermsDialog({ pull }: { pull: ModelPull }) {
  return (
    <ConfirmDialog
      open={pull.termsFor !== null}
      title={
        pull.termsFor
          ? say("{displayName} is under the {name}", {
              displayName: pull.termsFor.rec.display_name,
              name: pull.termsFor.rec.licence.name,
            })
          : ""
      }
      confirmLabel={say("Accept and download")}
      onConfirm={() => void pull.acceptTermsAndPull()}
      onClose={pull.closeTerms}
    >
      {pull.termsFor && (
        <>
          <p>{pull.termsFor.rec.licence.summary}</p>
          <p className="mt-2">
            <a
              href={pull.termsFor.rec.licence.url}
              target="_blank"
              rel="noreferrer noopener"
              className="underline decoration-dotted underline-offset-2"
            >
              {say("Read the full terms")}
            </a>
            .
          </p>
          <p className="mt-2 text-ink4">
            {say(
              "PM doesn't download the weights — your own Ollama fetches them from the publisher, and PM can't enforce these terms either way. Accepting here records that you've read them. PM won't ask again for another model under the same licence.",
            )}
          </p>
        </>
      )}
    </ConfirmDialog>
  );
}
