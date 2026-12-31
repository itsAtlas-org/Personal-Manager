// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useState } from "react";

import { voiceTidiedBy } from "../../lib/ipc";
import type { VoiceTidiedBy } from "../../lib/types";
import { SectionInfo, SectionLabel, SettingRow, Toggle } from "../ui";
import { say } from "../../kit/lib/words";

/** Who does it and who reads the words for that. `null` is no model, `undefined` not known yet. */
function by(model: VoiceTidiedBy | null | undefined): string {
  if (model === undefined) return say("Your Background model does it once you stop speaking.");
  if (model === null) return say("Needs a Background model, in Settings under AI & Models.");
  if (model.model === null) return say("Your Background model can’t be asked right now.");
  return model.sentTo
    ? say("{model} does it once you stop speaking. Your words go to {sentTo} for that.", {
        model: model.model,
        sentTo: model.sentTo,
      })
    : say("{model} does it on this computer once you stop speaking.", { model: model.model });
}

/** Whether PM's Background model makes a clean text of what was said into a text box. */
export function VoiceTidy({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [model, setModel] = useState<VoiceTidiedBy | null>();
  useEffect(() => {
    let left = false;
    voiceTidiedBy()
      .then((m) => !left && setModel(m))
      .catch(() => {});
    return () => {
      left = true;
    };
  }, []);

  return (
    <div
      id="sec-voice-tidy"
      data-settings-section
      className="pm-set-section pm-set-rows"
      data-help="settings-voice-tidy"
    >
      <SectionLabel>{say("Tidy up what you said")}</SectionLabel>
      <SettingRow label={say("Take out “um”s and mend sentences")} description={by(model)}>
        {(a11y) => (
          <Toggle {...a11y} checked={on} disabled={!on && model === null} onChange={onChange} />
        )}
      </SettingRow>
      <SectionInfo title={say("What does it change?")} helpId="settings-voice-tidy">
        <p>
          {say(
            "It takes out filler words, repeated words and false starts, and mends punctuation and broken sentences. The meaning, your own words and the language are meant to stay. A model can still get it wrong, so “Back to what I said” beside the box undoes it.",
          )}
        </p>
        <p>
          {say(
            "Your words are in the box first, as you said them, and the tidy text takes their place when it is ready. Type on in the meantime and they stay as they are. Meetings aren’t tidied up.",
          )}
        </p>
        <p>
          {say(
            "The speech model only turns sound into words, so this is a second step by the first model of your Background list that can answer. If that one is in the cloud, your words go there even when your voice stays on this computer, and what it charges is in Usage.",
          )}
        </p>
      </SectionInfo>
    </div>
  );
}
