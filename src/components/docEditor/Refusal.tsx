// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { apiOff } from "../../lib/docEditor/apiOff";
import { say } from "../../kit/lib/words";

/** Why a document couldn't be opened or saved, with the way to Google's page where that is what helps. */
export function Refusal({ text }: { text: string }) {
  const off = apiOff(text);
  if (!off) return text;
  return (
    <>
      {off.words}{" "}
      <a
        href={off.url}
        target="_blank"
        rel="noreferrer"
        className="text-accent-text underline hover:brightness-110"
      >
        {say("Open Google’s page")}
      </a>
    </>
  );
}
