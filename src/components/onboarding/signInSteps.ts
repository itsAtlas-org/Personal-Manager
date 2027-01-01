// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What setup can link, and which steps each still needs. Every step is asked for only when it is left to
// do: Google's own project is made once and every Google service uses it, Microsoft's app the same, and
// one Apple password opens calendars, contacts and mail. So linking Google Calendar first leaves Google
// Contacts with two steps, not five.
//
// How long Google's part is depends on how many Google accounts there will be, so that is asked first. A
// project of Google's Personal kind takes one step, but only the account that made it can ever sign in
// through it, and it can't be changed later. Several accounts need an ordinary project, published.

import { ACCOUNT_SERVICES } from "../../lib/everything";
import type { AccountService } from "../../lib/types";
import { say, sayCount } from "../../kit/lib/words";

export type Provider = "google" | "microsoft" | "apple";
/** All that one sign-in can open, with the right to change things there. Each thing it links is one of the
 *  services below afterwards. Apple needs none: its one password opens everything already. */
export type Whole = "google-everything" | "microsoft-everything";
export type Service =
  | Whole
  | "google-calendar"
  | "outlook-calendar"
  | "apple-calendar"
  | "google-contacts"
  | "outlook-contacts"
  | "apple-contacts"
  | "google-mail"
  | "outlook-mail"
  | "apple-mail"
  | "google-drive"
  | "onedrive";

export const WHOLES: Whole[] = ["google-everything", "microsoft-everything"];
export const isWhole = (s: Service): s is Whole => (WHOLES as Service[]).includes(s);

export interface ServiceInfo {
  provider: Provider;
  name: string;
  /** What PM does with it, in one sentence. */
  brings: string;
}

export const SERVICES: Record<Service, ServiceInfo> = {
  "google-everything": {
    provider: "google",
    name: say("Everything from Google"),
    brings: say(
      "Calendar, contacts, files and mail in one sign-in, with nothing to turn on later.",
    ),
  },
  "microsoft-everything": {
    provider: "microsoft",
    name: say("Everything from Microsoft"),
    brings: say(
      "Calendar, contacts, files and mail in one sign-in, with nothing to turn on later.",
    ),
  },
  "google-calendar": {
    provider: "google",
    name: "Google Calendar",
    brings: say("PM shows your events and only reads them."),
  },
  "outlook-calendar": {
    provider: "microsoft",
    name: say("Outlook Calendar"),
    brings: say("PM shows your events and only reads them."),
  },
  "apple-calendar": {
    provider: "apple",
    name: say("iCloud Calendar"),
    brings: say("PM shows your events and only reads them."),
  },
  "google-contacts": {
    provider: "google",
    name: "Google Contacts",
    brings: say("PM copies your contacts into People. It changes nothing in Google."),
  },
  "outlook-contacts": {
    provider: "microsoft",
    name: say("Outlook Contacts"),
    brings: say("PM copies your contacts into People. It changes nothing in Outlook."),
  },
  "apple-contacts": {
    provider: "apple",
    name: say("iCloud Contacts"),
    brings: say("PM copies your contacts into People. It changes nothing in iCloud."),
  },
  "google-mail": {
    provider: "google",
    name: "Gmail",
    brings: say(
      "PM shows your mail in its Mail tab and only reads it, unless you turn on filing there.",
    ),
  },
  "outlook-mail": {
    provider: "microsoft",
    name: say("Outlook Mail"),
    brings: say(
      "PM shows your mail in its Mail tab and only reads it, unless you turn on filing there.",
    ),
  },
  "apple-mail": {
    provider: "apple",
    name: say("iCloud Mail"),
    brings: say("PM shows your mail in its Mail tab, and moves one only when you press a folder."),
  },
  "google-drive": {
    provider: "google",
    name: "Google Drive",
    brings: say("PM makes your files searchable and only reads them. They stay in Drive."),
  },
  onedrive: {
    provider: "microsoft",
    name: "OneDrive",
    brings: say("PM makes your files searchable and only reads them. They stay in OneDrive."),
  },
};

export const COMPANY: Record<Provider, string> = {
  google: "Google",
  microsoft: "Microsoft",
  apple: "Apple",
};

export type Kind = "calendar" | "contacts" | "mail" | "files";

/** The page's groups, by kind of thing. The title is in the person's language, so nothing is looked up by it. */
export const GROUPS: { kind: Kind; title: string; services: Service[] }[] = [
  {
    kind: "calendar",
    title: say("Calendar"),
    services: ["google-calendar", "apple-calendar", "outlook-calendar"],
  },
  {
    kind: "contacts",
    title: say("Contacts"),
    services: ["google-contacts", "apple-contacts", "outlook-contacts"],
  },
  { kind: "mail", title: say("Mail"), services: ["google-mail", "apple-mail", "outlook-mail"] },
  { kind: "files", title: say("Files"), services: ["google-drive", "onedrive"] },
];

/** What each thing of an account is called here. */
export const PART_OF: Record<Whole, Record<AccountService, Service>> = {
  "google-everything": {
    calendar: "google-calendar",
    contacts: "google-contacts",
    files: "google-drive",
    mail: "google-mail",
  },
  "microsoft-everything": {
    calendar: "outlook-calendar",
    contacts: "outlook-contacts",
    files: "onedrive",
    mail: "outlook-mail",
  },
};

/** The services that can be linked one at a time. */
export const SINGLES = (Object.keys(SERVICES) as Service[]).filter((s) => !isWhole(s));

/** What a service is of an account; every one for all of it, none for Apple's. */
export const partsOf = (service: Service): AccountService[] =>
  isWhole(service)
    ? [...ACCOUNT_SERVICES]
    : ACCOUNT_SERVICES.filter((s) => WHOLES.some((w) => PART_OF[w][s] === service));

/** What is linked, as a name: a company for all of it, else the service. */
export const linkedName = (s: Service): string =>
  isWhole(s) ? COMPANY[SERVICES[s].provider] : SERVICES[s].name;

/** Whether all of a company can still be linked in one go: none of it is yet. Asking an account that is
 *  linked for the rest of it is Settings' to do, where its choices are. */
export const canLinkWhole = (whole: Whole, state: SignInState): boolean =>
  Object.values(PART_OF[whole]).every((s) => state.linked[s].length === 0);

/** The accounts linked since `had` were: those a guide for another one has added. */
export const addedSince = (had: string[], accounts: LinkedAccount[]): LinkedAccount[] =>
  accounts.filter((a) => !had.includes(a.name));

/** Whether an account more can be linked from here. A Google project made for one account, on this run, lets
 *  no other one sign in. */
export const takesAnother = (service: Service, state: SignInState): boolean =>
  SERVICES[service].provider !== "google" || state.googleAccounts !== "one";

/** One account a service is linked to. `ok` is false when it has to be signed in to again. */
export interface LinkedAccount {
  name: string;
  ok: boolean;
}

/** What PM holds already, as far as the guides care. */
export interface SignInState {
  googleReady: boolean;
  microsoftReady: boolean;
  /** How many Google accounts the person said they will link, on this run of setup. */
  googleAccounts: "one" | "several" | null;
  linked: Record<Service, LinkedAccount[]>;
  /** The Apple ID whose password PM holds and can use, by the service it is NOT used for yet. */
  appleHeld: { calendar: string | null; contacts: string | null; mail: string | null };
}

export type StepId =
  | "accounts"
  | "personal"
  | "project"
  | "api"
  | "audience"
  | "client"
  | "register"
  | "client-id"
  | "password"
  | "sign-in";

/** The steps this service still needs, in order. `askApple`: Apple refused the password PM holds. */
export function guideSteps(service: Service, state: SignInState, askApple = false): StepId[] {
  switch (SERVICES[service].provider) {
    case "google":
      if (state.googleReady) return ["api", "sign-in"];
      return state.googleAccounts === "one"
        ? ["accounts", "personal", "api", "sign-in"]
        : ["accounts", "project", "api", "audience", "client", "sign-in"];
    case "microsoft":
      return state.microsoftReady ? ["sign-in"] : ["register", "client-id", "sign-in"];
    case "apple":
      return heldFor(service, state) !== null && !askApple ? ["sign-in"] : ["password", "sign-in"];
  }
}

/** The Apple ID this service can be turned on for with no password typed, if there is one. */
export const heldFor = (service: Service, state: SignInState): string | null =>
  service === "apple-calendar"
    ? state.appleHeld.calendar
    : service === "apple-contacts"
      ? state.appleHeld.contacts
      : service === "apple-mail"
        ? state.appleHeld.mail
        : null;

/** Whether the provider's one-time part is behind the person, so the guide is the short one. */
export const isShort = (service: Service, state: SignInState): boolean =>
  SERVICES[service].provider === "google"
    ? state.googleReady
    : SERVICES[service].provider === "microsoft"
      ? state.microsoftReady
      : heldFor(service, state) !== null;

/** How many steps linking a service takes from here, for its row on the list. */
export function stepsLeft(service: Service, state: SignInState): string {
  const n = guideSteps(service, state).length;
  // The answer to the first question makes it shorter, or not.
  if (SERVICES[service].provider === "google" && !state.googleReady && !state.googleAccounts)
    return say("{n} to {n2} steps", {
      n: guideSteps(service, { ...state, googleAccounts: "one" }).length,
      n2: n,
    });
  return sayCount(n, "{n} step", "{n} steps");
}

/** The same, with what the steps are. */
export function effortLine(service: Service, state: SignInState): string {
  const steps = stepsLeft(service, state);
  switch (SERVICES[service].provider) {
    case "google":
      return state.googleReady
        ? say("{steps}. Google sign-in is already set up.", { steps })
        : say("{steps} the first time. You make a free Google project of your own.", { steps });
    case "microsoft":
      return state.microsoftReady
        ? say("{steps}. Microsoft sign-in is already set up.", { steps })
        : say("{steps} the first time. You register an app of your own with Microsoft.", { steps });
    case "apple":
      return heldFor(service, state) !== null
        ? say("{steps}. PM already has a password for {service}.", {
            steps,
            service: heldFor(service, state),
          })
        : say("{steps}, with a password Apple makes for PM.", { steps });
  }
}

/** The provider's other services that aren't linked yet: what is quick to add next. */
export const siblings = (service: Service, state: SignInState): Service[] =>
  SINGLES.filter(
    (s) =>
      s !== service &&
      SERVICES[s].provider === SERVICES[service].provider &&
      state.linked[s].length === 0,
  );
