// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { alphaNote, setAlphaReleases, useAlphaReleases } from "../../lib/alphaReleases";
import { useAppVersion } from "../../lib/releaseStage";
import { SettingRow, Toggle } from "../ui";
import { say } from "../../kit/lib/words";

/** Settings › General › Updates: whether PM offers alpha releases too. The update check hears of a change
 *  by itself and looks again at once (`lib/useUpdater.ts`). */
export function UpdateSettings() {
  const on = useAlphaReleases();
  const version = useAppVersion() ?? "";
  const note = alphaNote(version, on);

  return (
    <div id="sec-general-updates" data-settings-section className="pm-set-section">
      <SettingRow
        label={say("Tell me about alpha releases")}
        description={say(
          "They come out more often than betas, and have been tried out less. Everybody gets the betas.",
        )}
        emphasis="strong"
        spacing="none"
        helpId="settings-alpha-releases"
      >
        {(a11y) => <Toggle {...a11y} checked={on} onChange={setAlphaReleases} />}
      </SettingRow>
      {note && (
        <p className="mt-2 text-xs text-ink3">
          {note === "everybody"
            ? say(
                "Until version 4.0.0 everybody is offered every release, so this changes nothing yet.",
              )
            : say(
                "You have an alpha, {version}. You keep it until a newer beta is out: PM never goes back to an older version.",
                { version },
              )}
        </p>
      )}
    </div>
  );
}
