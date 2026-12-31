// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { directInfo, directNames, orList } from "../../lib/directProviders";
import type { UseDirectProviders } from "../../lib/useDirectProviders";
import { Callout, SectionLabel } from "../ui";
import { DirectProviderCard } from "./DirectProviderCard";
import { say } from "../../kit/lib/words";

/**
 * "Your own keys" on the AI & Models tab: one card per provider PM can reach with the person's own
 * key. Off by default, and said so in the first sentence, because a request to your own key is not
 * zero data retention the way OpenRouter's is. Renders nothing until the backend has answered, so a
 * failed read leaves the tab as it was before this section existed.
 */
export function DirectProviders({
  dp,
  orKey,
  onError,
}: {
  dp: UseDirectProviders;
  orKey: { chat: boolean; background: boolean };
  onError?: (message: string | null) => void;
}) {
  if (!dp.state && !dp.error) return null;
  return (
    <div
      id="sec-ai-direct"
      data-settings-section
      data-help="settings-direct-keys"
      className="mt-5 border-t border-border pt-4"
    >
      <SectionLabel>{say("Your own keys")}</SectionLabel>
      <p className="mt-1 text-xs text-ink3">
        {say(
          "Use your own key from {orList} instead of OpenRouter. It's off until you turn it on. Requests to your own key are not zero data retention, and a free Google key lets Google train on what you send.",
          { orList: orList(directNames()) },
        )}
      </p>
      {dp.error && !dp.state && (
        <Callout className="mt-3" live={false}>
          {say("PM couldn't read your own-key settings. {error}", { error: dp.error })}
        </Callout>
      )}
      <div className="mt-3 border-b border-rule">
        {dp.state?.providers.map((view) => {
          const info = directInfo(view.provider);
          return info ? (
            <DirectProviderCard
              key={view.provider}
              info={info}
              view={view}
              reload={dp.reload}
              orKey={orKey}
              onError={onError}
            />
          ) : null;
        })}
      </div>
    </div>
  );
}
