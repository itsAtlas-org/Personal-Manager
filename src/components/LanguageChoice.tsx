// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The languages PM can be in, each by its own name, for setup and for Settings: General and Developer. Shown
// only while they are being tested (`lib/moreLanguages.ts`).

import { useState } from "react";

import { APP_LANGUAGES, appLanguage, LANGUAGE_NAMES, say } from "../kit/lib/words";
import { changeLanguage, type LanguagePlace } from "../lib/changeLanguage";
import { Callout, SegmentedControl } from "./ui";

const OPTIONS = APP_LANGUAGES.map((language) => ({
  value: language,
  label: <span lang={language}>{LANGUAGE_NAMES[language]}</span>,
}));

export function LanguageChoice({ from }: { from: LanguagePlace }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="min-w-0">
      <SegmentedControl
        ariaLabel={say("PM's language")}
        value={appLanguage()}
        onChange={(language) => {
          setError(null);
          if (language !== appLanguage()) changeLanguage(language, from, setError);
        }}
        options={OPTIONS}
      />
      {error && <Callout className="mt-2">{error}</Callout>}
    </div>
  );
}
