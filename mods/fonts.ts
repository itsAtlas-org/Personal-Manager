// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The faces PM's looks are set in, carried inside each mod. A sealed frame can't read PM's own font
// files, and it can't load a font file of its own either: a font fetched by URL needs a CORS answer,
// which an opaque origin never gets from PM. So the files are built into the script as text and handed
// to the engine as bytes (`new FontFace(name, bytes)`), which asks the network for nothing. The Latin
// subsets only, and two weights or so of each: other scripts fall back to the computer's own face.
//
// All are OFL-1.1 packages from @fontsource, so the build's NOTICE.txt names each with its licence.

import familjen600 from "@fontsource/familjen-grotesk/files/familjen-grotesk-latin-600-normal.woff2?inline";
import familjen700 from "@fontsource/familjen-grotesk/files/familjen-grotesk-latin-700-normal.woff2?inline";
import figtree400 from "@fontsource/figtree/files/figtree-latin-400-normal.woff2?inline";
import figtree600 from "@fontsource/figtree/files/figtree-latin-600-normal.woff2?inline";
import newsreader400 from "@fontsource/newsreader/files/newsreader-latin-400-normal.woff2?inline";
import newsreader500 from "@fontsource/newsreader/files/newsreader-latin-500-normal.woff2?inline";
import newsreader400i from "@fontsource/newsreader/files/newsreader-latin-400-italic.woff2?inline";
import libre400 from "@fontsource/libre-franklin/files/libre-franklin-latin-400-normal.woff2?inline";
import libre600 from "@fontsource/libre-franklin/files/libre-franklin-latin-600-normal.woff2?inline";
import plexSans400 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-400-normal.woff2?inline";
import plexSans600 from "@fontsource/ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-600-normal.woff2?inline";
import plexMono400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?inline";
import hanken400 from "@fontsource/hanken-grotesk/files/hanken-grotesk-latin-400-normal.woff2?inline";
import hanken700 from "@fontsource/hanken-grotesk/files/hanken-grotesk-latin-700-normal.woff2?inline";
import instrument400 from "@fontsource/instrument-sans/files/instrument-sans-latin-400-normal.woff2?inline";
import instrument600 from "@fontsource/instrument-sans/files/instrument-sans-latin-600-normal.woff2?inline";
import archivo400 from "@fontsource/archivo/files/archivo-latin-400-normal.woff2?inline";
import archivo700 from "@fontsource/archivo/files/archivo-latin-700-normal.woff2?inline";
import kalam400 from "@fontsource/kalam/files/kalam-latin-400-normal.woff2?inline";
import kalam700 from "@fontsource/kalam/files/kalam-latin-700-normal.woff2?inline";
import atkinson400 from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2?inline";
import atkinson700 from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2?inline";
import jetbrains400 from "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?inline";

export interface Face {
  family: string;
  weight: string;
  style: "normal" | "italic";
  /** The woff2 file as a `data:` URL, as the build inlines it. */
  data: string;
}

const face = (
  family: string,
  weight: number,
  data: string,
  style: Face["style"] = "normal",
): Face => ({ family, weight: String(weight), style, data });

/** The family names are the ones src/kit/design/profiles.ts puts in `--head`, `--ui` and the rest. */
export const FACES: readonly Face[] = [
  face("Familjen Grotesk", 600, familjen600),
  face("Familjen Grotesk", 700, familjen700),
  face("Figtree", 400, figtree400),
  face("Figtree", 600, figtree600),
  face("Newsreader", 400, newsreader400),
  face("Newsreader", 500, newsreader500),
  face("Newsreader", 400, newsreader400i, "italic"),
  face("Libre Franklin", 400, libre400),
  face("Libre Franklin", 600, libre600),
  face("IBM Plex Sans Condensed", 400, plexSans400),
  face("IBM Plex Sans Condensed", 600, plexSans600),
  face("IBM Plex Mono", 400, plexMono400),
  face("Hanken Grotesk", 400, hanken400),
  face("Hanken Grotesk", 700, hanken700),
  face("Instrument Sans", 400, instrument400),
  face("Instrument Sans", 600, instrument600),
  face("Archivo", 400, archivo400),
  face("Archivo", 700, archivo700),
  face("Kalam", 400, kalam400),
  face("Kalam", 700, kalam700),
  face("Atkinson Hyperlegible", 400, atkinson400),
  face("Atkinson Hyperlegible", 700, atkinson700),
  face("JetBrains Mono", 400, jetbrains400),
];
