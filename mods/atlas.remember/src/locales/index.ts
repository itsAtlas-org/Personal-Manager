// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// This mod's words in PM's languages, with the kit's: `main.tsx` imports this before anything of its own.
// `just words` holds them to the code.

import kitDe from "../../../../src/kit/locales/de.json";
import kitHi from "../../../../src/kit/locales/hi.json";
import kitZh from "../../../../src/kit/locales/zh-Hans.json";
import { speakPmsLanguage } from "../../../words";
import de from "./de.json";
import hi from "./hi.json";
import zh from "./zh-Hans.json";

speakPmsLanguage({
  de: { ...kitDe, ...de },
  hi: { ...kitHi, ...hi },
  "zh-Hans": { ...kitZh, ...zh },
});
