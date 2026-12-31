// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mods disclaimer (spec §1.13): mods are made by people, what PM checks, and what it can't. One
// text, drawn by PM, for the Mods tab's first open, for a running mod's own tab on a computer that
// hasn't accepted it yet (both through ModsDisclaimerGate) and for an auto-installed mod's first-open
// screen (D17), so they can't say different things. It is static: nothing a mod supplies goes in it.

import { say, sayWith } from "../../kit/lib/words";

export function ModsDisclaimer() {
  return (
    <div className="space-y-2 text-sm leading-relaxed text-ink2">
      <p>
        {say(
          "Mods are small add-ons made by people, not by PM. Some are made by the Atlas team, some by people the Atlas team has looked over, and some by anyone.",
        )}
      </p>
      <p>
        {sayWith(
          "<span>What PM checks.</span> A mod from the catalogue is signed by the Atlas team, and PM checks the signature before the mod runs. PM keeps a safety list of known problems and can pause or remove a mod that is on it. Each mod runs in a sealed box and can only do what you allow.",
          { span: (c) => <span className="font-medium text-ink">{c}</span> },
        )}
      </p>
      <p>
        {sayWith(
          "<span>What PM can't check.</span> Whether a mod is any good, or what it does with something you let it read. A mod you allow to read your documents can read them. A mod from a file that nobody has signed has not been checked by anyone.",
          { span: (c) => <span className="font-medium text-ink">{c}</span> },
        )}
      </p>
      <p>{say("You can turn any mod off, or remove it, from the Mods tab.")}</p>
    </div>
  );
}
