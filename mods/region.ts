// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's "Region format" in a first-party mod: PM sends it among the theme's variables (`modTheme.ts`), and the
// kit's `format.ts` writes with it from then on. Apart from look.ts, which the Map bundles too: the Map writes
// nothing that differs, and has no React.

import { knownLocale, setRegionLocale } from "../src/kit/lib/region";

/** Write times, numbers and money the way PM does. A PM too old to say leaves it to the web engine, as it was. */
export function wearRegion(vars: Readonly<Record<string, string>>): void {
  setRegionLocale(knownLocale(vars["--pm-region"]));
}
