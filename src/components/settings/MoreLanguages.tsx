// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The switch for the languages that are being tested, on Settings › Developer. It needs no developer mode,
// which also lets unsigned mods in: whoever only reads PM in their language shouldn't have to.

import { useState } from "react";

import { say } from "../../kit/lib/words";
import { switchMoreLanguages } from "../../lib/changeLanguage";
import { useMoreLanguages } from "../../lib/moreLanguages";
import { LanguageChoice } from "../LanguageChoice";
import { Callout, SettingRow, Toggle } from "../ui";
import { DevSection } from "./DeveloperKit";

export function MoreLanguages() {
  const on = useMoreLanguages();
  const [error, setError] = useState<string | null>(null);
  return (
    <DevSection
      id="sec-dev-languages"
      helpId="settings-developer-languages"
      title={say("More languages")}
    >
      <SettingRow
        label={say("Test more languages")}
        description={say(
          "Shows PM in German, Hindi or Simplified Chinese. The translations are new, so some texts may read oddly.",
        )}
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={on}
            onChange={(next) => {
              setError(null);
              switchMoreLanguages(next, setError);
            }}
          />
        )}
      </SettingRow>
      {on && (
        <>
          <LanguageChoice from="developer" />
          <p className="text-xs text-ink3">
            {say(
              "PM loads its windows again. The choice is also under General and at the start of the setup. Turning the switch off puts PM back into English.",
            )}
          </p>
        </>
      )}
      {error && <Callout>{error}</Callout>}
    </DevSection>
  );
}
