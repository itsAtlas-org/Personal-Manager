// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What to say when PM refused a call because the person hasn't allowed it. PM's own sentence ("That
// permission is off for this mod.") doesn't say which one, or where it is turned on, so for these News
// says it itself. The person can turn one off at any time, and a mod loaded as a test starts without
// them.

import { CODE, PmError } from "./pm";
import { say } from "../../../../src/kit/lib/words";

/** What PM's Mods tab calls each permission News can be refused (permissions.test.ts compares them). */
export const PERMISSION = {
  internet: say("Send and fetch things from sites on the internet"),
  links: say("Open web links in your browser"),
  ai: say("Ask an AI model to do things for it, which can cost money"),
} as const;

/** PM refused because of a permission: it is off, or PM asked and the person hasn't said yes. */
export const isNotAllowed = (error: unknown): boolean =>
  error instanceof PmError && (error.code === CODE.notGranted || error.code === CODE.needsPrompt);

// "Under", because What it can do starts open, and pressing it would fold the list away.
const WHERE = say("In PM's Mods tab, open the details of News and, under What it can do,");

export const INTERNET_OFF = say(
  "News can't reach the internet, so it can't read your sources. {where} allow “{internet}”. News reads them when you come back.",
  { where: WHERE, internet: PERMISSION.internet },
);

export const LINKS_OFF = say(
  "News isn't allowed to open links. {where} allow “{links}”. Then try the link again.",
  { where: WHERE, links: PERMISSION.links },
);

/** True of both reasons, since MOD-2002 can be either: it isn't allowed, or the model is a paid one and
 *  has no limit yet (PM asks for one, and "Not now" is the same refusal). A released News has the
 *  permission from the start, so there the limit is the usual reason, or PM's question about the
 *  person's own provider key, which it asks again only once News is opened anew. */
export const AI_OFF = say(
  "News can't use your AI model yet. {where} check that “{ai}” is allowed. A paid model also needs a monthly AI limit, just below that. Then write the briefing again. If your model is on your own OpenAI, Google Gemini or Anthropic key, leave News and open it again first, so PM can ask you.",
  { where: WHERE, ai: PERMISSION.ai },
);
