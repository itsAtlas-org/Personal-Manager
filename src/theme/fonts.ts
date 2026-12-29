// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Self-hosted fonts — NO CDN (privacy, offline, CSP `default-src 'self'`). Fontsource ships the
// woff2 inside node_modules; Vite bundles + fingerprints them into dist/assets, so nothing is
// ever fetched from fonts.googleapis.com / fonts.gstatic.com at runtime. The family names are the
// ones FONTS (src/kit/design/profiles.ts) names. Each face is only read from disk when a look, or
// the font choice, puts it on screen, so the looks not in use cost nothing but their files, and one
// headline face each for their previews (components/look/previewFonts.ts).

// Newsreader — Front Page's headlines, and the Serif font choice.
import "@fontsource/newsreader/400.css";
import "@fontsource/newsreader/500.css";
import "@fontsource/newsreader/600.css";
import "@fontsource/newsreader/400-italic.css";
import "@fontsource/newsreader/600-italic.css";

// Hanken Grotesk — Skylight.
import "@fontsource/hanken-grotesk/400.css";
import "@fontsource/hanken-grotesk/500.css";
import "@fontsource/hanken-grotesk/600.css";
import "@fontsource/hanken-grotesk/700.css";

// Familjen Grotesk and Figtree — Daybook: headings, and everything else.
import "@fontsource/familjen-grotesk/500.css";
import "@fontsource/familjen-grotesk/600.css";
import "@fontsource/familjen-grotesk/700.css";
import "@fontsource/figtree/400.css";
import "@fontsource/figtree/500.css";
import "@fontsource/figtree/600.css";
import "@fontsource/figtree/700.css";

// Libre Franklin — Front Page's text.
import "@fontsource/libre-franklin/400.css";
import "@fontsource/libre-franklin/500.css";
import "@fontsource/libre-franklin/600.css";
import "@fontsource/libre-franklin/700.css";

// IBM Plex Sans Condensed and IBM Plex Mono — Strip Bay: words, and its times and counts.
import "@fontsource/ibm-plex-sans-condensed/400.css";
import "@fontsource/ibm-plex-sans-condensed/500.css";
import "@fontsource/ibm-plex-sans-condensed/600.css";
import "@fontsource/ibm-plex-sans-condensed/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";

// Instrument Sans — Plain.
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/500.css";
import "@fontsource/instrument-sans/600.css";

// Archivo — Poster.
import "@fontsource/archivo/400.css";
import "@fontsource/archivo/500.css";
import "@fontsource/archivo/600.css";
import "@fontsource/archivo/700.css";
import "@fontsource/archivo/800.css";

// Kalam — Margin's handwriting.
import "@fontsource/kalam/400.css";
import "@fontsource/kalam/700.css";

// JetBrains Mono — code, keys, paths and ids (--mono), and the Mono font choice.
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";

// Atkinson Hyperlegible — the legible font choice, in any look.
import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";
