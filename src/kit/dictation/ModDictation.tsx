// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The microphone on the text boxes of a mod's page. Mounted once, inside the page's providers: every box the
// cursor goes to has it from then on, while the Voice mod runs. A box that nobody should speak into says
// `data-dictation="off"`.

import { useEffect, useState } from "react";

import type { ModHost } from "../host";
import { Dictation } from "./controller";
import { DictationHost } from "./DictationHost";
import { followVoice, modVoice } from "./modVoice";

export function ModDictation({ host }: { host: ModHost }) {
  const [dictation] = useState(() => new Dictation(modVoice(host)));
  const [on, setOn] = useState(false);
  useEffect(() => followVoice(host, setOn), [host]);
  return on ? <DictationHost dictation={dictation} /> : null;
}
