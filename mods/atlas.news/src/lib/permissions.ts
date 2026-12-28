// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What to say when PM refused a call because the person hasn't allowed it. PM's own sentence ("That
// permission is off for this mod.") doesn't say which one, or where it is turned on, so for these News
// says it itself. The person can turn one off at any time, and a mod loaded as a test starts without
// them.

import { CODE, PmError } from "./pm";

/** What PM's Mods tab calls each permission News can be refused (permissions.test.ts compares them). */
export const PERMISSION = {
  internet: "Send and fetch things from sites on the internet",
  links: "Open web links in your browser",
  ai: "Ask an AI model to do things for it, which can cost money",
} as const;

/** PM refused because of a permission: it is off, or PM asked and the person hasn't said yes. */
export const isNotAllowed = (error: unknown): boolean =>
  error instanceof PmError && (error.code === CODE.notGranted || error.code === CODE.needsPrompt);

// "Under", because What it can do starts open, and pressing it would fold the list away.
const WHERE = "In PM's Mods tab, open the details of News and, under What it can do,";

export const INTERNET_OFF = `News can't reach the internet, so it can't read your sources. ${WHERE} allow “${PERMISSION.internet}”. News reads them when you come back.`;

export const LINKS_OFF = `News isn't allowed to open links. ${WHERE} allow “${PERMISSION.links}”. Then try the link again.`;

/** True of both reasons, since MOD-2002 can be either: it isn't allowed, or the model is a paid one and
 *  has no limit yet (PM asks for one, and "Not now" is the same refusal). A released News has the
 *  permission from the start, so there the limit is the usual reason, or PM's question about the
 *  person's own provider key, which it asks again only once News is opened anew. */
export const AI_OFF = `News can't use your AI model yet. ${WHERE} check that “${PERMISSION.ai}” is allowed. A paid model also needs a monthly AI limit, just below that. Then write the briefing again. If your model is on your own OpenAI, Google Gemini or Anthropic key, leave News and open it again first, so PM can ask you.`;
