// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's hold on every account it can link: what is linked now, what has been typed or ticked on the way,
// and the sign-ins themselves. It lives in SetupFlow, not in the page that shows it, so a sign-in waiting in
// the browser, a pasted ID or a ticked step is still there after going on to another page and back.
//
// Nothing here runs without a press, and a service is only ever offered while no account of it is linked:
// connecting an account again asks for reading only, which would turn off editing or sending it had.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addIcloudContacts,
  calendarOverview,
  connectDrive,
  connectGoogleCalendarAccount,
  connectOneDrive,
  connectOutlookCalendar,
  driveStatus,
  icloudAccountsStatus,
  linkGoogleContacts,
  linkGoogleEverything,
  linkGoogleMail,
  linkMicrosoftEverything,
  linkOutlookContacts,
  linkIcloudAccount,
  linkOutlookMail,
  mailOverview,
  oneDriveStatus,
  onMailChanged,
  setGoogleClient,
  setMicrosoftClient,
  syncCalendar,
  turnOnIcloudCalendar,
  turnOnIcloudMail,
} from "../../lib/ipc";
import { isIcloudAddress } from "../../lib/contactsWords";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type {
  AccountService,
  AppleAccount,
  CalendarOverview,
  ContactsMode,
  DriveStatus,
  LinkedEverything,
  MailAccount,
  OneDriveStatus,
} from "../../lib/types";
import { useContactsState } from "../people/useContactsState";
import {
  PART_OF,
  heldFor,
  isWhole,
  type LinkedAccount,
  type Service,
  type SignInState,
  type Whole,
} from "./signInSteps";
import { say } from "../../kit/lib/words";

export interface Typed {
  googleId: string;
  googleSecret: string;
  microsoftId: string;
  appleId: string;
  appleSecret: string;
  /** The iCloud Mail address, where the Apple Account's own isn't one. */
  mailAddress: string;
}
const NOTHING_TYPED: Typed = {
  googleId: "",
  googleSecret: "",
  microsoftId: "",
  appleId: "",
  appleSecret: "",
  mailAddress: "",
};

/** What is running: a one-time part being saved, or a service being linked. */
export type Busy = "google-client" | "microsoft-client" | Service;

export function useSignIns() {
  const contacts = useContactsState();
  const [overview, setOverview] = useState<CalendarOverview | null>(null);
  const [apples, setApples] = useState<AppleAccount[]>([]);
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const [oneDrive, setOneDrive] = useState<OneDriveStatus | null>(null);
  const [mailboxes, setMailboxes] = useState<MailAccount[]>([]);
  const [googleAccounts, setGoogleAccounts] = useState<SignInState["googleAccounts"]>(null);
  const [read, setRead] = useState(false);
  const [typed, setTyped] = useState<Typed>(NOTHING_TYPED);
  // Steps done at the provider's own site, which PM can't see: ticked by the person, once per provider
  // (`google:project`) or per service (`google-contacts:api`).
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [mode, setMode] = useState<ContactsMode>("once");
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<{ from: Busy; message: string } | null>(null);
  // Which of an account's things "everything" links, and what the last one came to.
  const [without, setWithout] = useState<ReadonlySet<AccountService>>(new Set());
  const [came, setCame] = useState<Partial<Record<Whole, LinkedEverything>>>({});
  // Mail alone, with filing, sending and rules asked for on the same page.
  const [wholeMail, setWholeMail] = useState(false);
  // Apple refused the password PM holds, so its guide asks for a new one.
  const [askApple, setAskApple] = useState(false);

  // The account each service was just linked to, so the page says so before the next read has landed.
  const [fresh, setFresh] = useState<Partial<Record<Service, string>>>({});

  // Each read is a help on its own: one that fails leaves what was known, never the page empty.
  const reads = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++reads.current;
    const [o, a, d, od, m] = await Promise.allSettled([
      calendarOverview(),
      icloudAccountsStatus(),
      driveStatus(),
      oneDriveStatus(),
      mailOverview(),
    ]);
    if (n !== reads.current) return;
    if (o.status === "fulfilled" && o.value) setOverview(o.value);
    if (a.status === "fulfilled" && Array.isArray(a.value)) setApples(a.value);
    if (d.status === "fulfilled" && d.value) setDrive(d.value);
    if (od.status === "fulfilled" && od.value) setOneDrive(od.value);
    if (m.status === "fulfilled" && Array.isArray(m.value)) setMailboxes(m.value);
    setRead(true);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // The first read of a mailbox runs on after the sign-in, and tells here when Google's API is off.
  useEffect(
    () =>
      subscribeUntilCleanup(() =>
        onMailChanged(() => {
          mailOverview()
            .then((m) => Array.isArray(m) && setMailboxes(m))
            .catch(() => {});
        }),
      ),
    [],
  );

  const { accounts: people } = contacts;
  const state = useMemo<SignInState>(() => {
    // By the id's own prefix: a calendar link can carry a provider's name without being signed in to it.
    const calendars = (prefix: string): LinkedAccount[] =>
      (overview?.accounts ?? [])
        .filter((a) => a.id.startsWith(prefix))
        .map((a) => ({ name: a.email ?? a.label, ok: a.state !== "unreachable" }));
    // An account with no mode is only a set of links kept from before.
    const linkedPeople = (provider: string): LinkedAccount[] =>
      people
        .filter((a) => a.provider === provider && a.mode !== null)
        .map((a) => ({ name: a.email, ok: !a.needs_reconnect }));
    const files = (s: DriveStatus | OneDriveStatus | null): LinkedAccount[] =>
      (s?.accounts ?? []).map((a) => ({ name: a.email, ok: a.state !== "unreachable" }));
    const mail = (provider: MailAccount["provider"]): LinkedAccount[] =>
      mailboxes
        .filter((m) => m.provider === provider)
        .map((m) => ({ name: m.address, ok: !m.needs_reconnect }));
    const known = (service: Service, accounts: LinkedAccount[]): LinkedAccount[] => {
      const name = fresh[service];
      return accounts.length === 0 && name !== undefined ? [{ name, ok: true }] : accounts;
    };
    const usable = apples.filter((a) => a.has_password && !a.needs_reconnect);
    return {
      googleReady: !!(overview?.google_client_configured || drive?.oauth_client_configured),
      microsoftReady: !!(
        overview?.microsoft_client_configured || oneDrive?.oauth_client_configured
      ),
      googleAccounts,
      linked: {
        "google-everything": known("google-everything", []),
        "microsoft-everything": known("microsoft-everything", []),
        "google-calendar": known("google-calendar", calendars("gcal:")),
        "outlook-calendar": known("outlook-calendar", calendars("outlook:")),
        "apple-calendar": known("apple-calendar", calendars("icloudcal:")),
        "google-contacts": known("google-contacts", linkedPeople("google")),
        "outlook-contacts": known("outlook-contacts", linkedPeople("microsoft")),
        "apple-contacts": known("apple-contacts", linkedPeople("icloud")),
        "google-mail": known("google-mail", mail("gmail")),
        "outlook-mail": known("outlook-mail", mail("outlook")),
        "apple-mail": known("apple-mail", mail("icloud")),
        "google-drive": known("google-drive", files(drive)),
        onedrive: known("onedrive", files(oneDrive)),
      },
      appleHeld: {
        calendar: usable.find((a) => !a.calendar)?.apple_id ?? null,
        contacts: usable.find((a) => !a.contacts)?.apple_id ?? null,
        mail: usable.find((a) => !a.mail)?.apple_id ?? null,
      },
    };
  }, [overview, apples, drive, oneDrive, mailboxes, googleAccounts, people, fresh]);

  async function run(from: Busy, fn: () => Promise<void>) {
    setBusy(from);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError({ from, message: e instanceof Error ? e.message : String(e) });
    }
    // Either way: a sign-in can fail after the account was saved.
    await refresh();
    contacts.reloadSettling();
    setBusy(null);
  }

  const saveGoogle = () =>
    run("google-client", async () => {
      await setGoogleClient(typed.googleId.trim(), typed.googleSecret.trim());
      setTyped((t) => ({ ...t, googleId: "", googleSecret: "" }));
    });
  const saveMicrosoft = () =>
    run("microsoft-client", async () => {
      await setMicrosoftClient(typed.microsoftId.trim());
      setTyped((t) => ({ ...t, microsoftId: "" }));
    });

  const link = (service: Service) =>
    run(service, async () => {
      const linked = isWhole(service)
        ? await signInWhole(service)
        : { [service]: await signIn(service) };
      setFresh((f) => ({ ...f, ...linked }));
      // Linking lists the calendars; their events come with a sync, which nobody waits for here.
      if (Object.keys(linked).some((s) => s.endsWith("-calendar")))
        void syncCalendar().catch(() => {});
    });

  /** One sign-in for all that is ticked; answers with the account under each service it linked. */
  async function signInWhole(whole: Whole): Promise<Partial<Record<Service, string>>> {
    const parts = PART_OF[whole];
    const wanted = (Object.keys(parts) as AccountService[]).filter((s) => !without.has(s));
    const out =
      whole === "google-everything"
        ? await linkGoogleEverything(wanted)
        : await linkMicrosoftEverything(wanted);
    const linked = out.services.filter((s) => s.came !== "not");
    if (linked.length === 0) throw new Error(out.services[0]?.says ?? say("Nothing was linked."));
    setCame((c) => ({ ...c, [whole]: out }));
    return Object.fromEntries(
      [whole, ...linked.map((s) => parts[s.service])].map((s) => [s, out.email]),
    );
  }

  /** The sign-in itself; answers with the account it was for. */
  async function signIn(service: Exclude<Service, Whole>): Promise<string> {
    switch (service) {
      case "google-calendar": {
        const a = await connectGoogleCalendarAccount();
        return a.email ?? a.label;
      }
      case "outlook-calendar": {
        const a = await connectOutlookCalendar();
        return a.email ?? a.label;
      }
      case "google-contacts":
        return (await linkGoogleContacts(mode)).account.email;
      case "outlook-contacts":
        return (await linkOutlookContacts(mode)).email;
      case "google-mail":
        return linkGoogleMail(wholeMail ? { filing: true, sending: true, rules: true } : {});
      case "outlook-mail":
        return wholeMail ? linkOutlookMail(null, true, true) : linkOutlookMail(null);
      case "google-drive":
        return (await connectDrive()).email;
      case "onedrive":
        return (await connectOneDrive()).email;
      case "apple-calendar":
      case "apple-contacts":
      case "apple-mail":
        return linkApple(service);
    }
  }

  /** Apple shows a password once, so one that was sent is spent: the next time one is needed, the step
   *  that makes it is there to do again. */
  const forgetPasswordMade = () =>
    setTicked((t) => new Set([...t].filter((key) => key !== "apple:password")));

  async function linkApple(
    service: "apple-calendar" | "apple-contacts" | "apple-mail",
  ): Promise<string> {
    /** What Apple's servers call the mailbox, where the Apple Account's own address isn't it. */
    const mailbox = (appleId: string) =>
      isIcloudAddress(appleId) ? null : typed.mailAddress.trim();
    const held = askApple ? null : heldFor(service, state);
    if (held !== null) {
      const out =
        service === "apple-calendar"
          ? await turnOnIcloudCalendar(held)
          : service === "apple-mail"
            ? await turnOnIcloudMail(held, mailbox(held))
            : await addIcloudContacts(held, mode);
      if (out.outcome !== "needs_password") return held;
      setAskApple(true);
      forgetPasswordMade();
      setTyped((t) => ({ ...t, appleId: held }));
      throw new Error(
        out.refused
          ? say("Apple refused the password PM has. Make a new one and paste it here.")
          : say("PM can't use the password it had. Make a new one and paste it here."),
      );
    }
    const { appleId, appleSecret } = typed;
    // Cleared as it goes: the page never keeps it.
    setTyped((t) => ({ ...t, appleSecret: "" }));
    const out = await linkIcloudAccount(
      appleId.trim(),
      appleSecret,
      service === "apple-contacts" ? mode : null,
      service === "apple-calendar",
      service === "apple-mail" ? { address: mailbox(appleId.trim()) } : null,
    );
    setAskApple(false);
    forgetPasswordMade();
    return out.apple.apple_id;
  }

  return {
    /** Everything has been read once: until then a guide could be the wrong length. */
    loaded: read && contacts.loaded,
    state,
    /** Linked on this run of setup, by service. */
    fresh,
    contactStatuses: contacts.statuses,
    mailboxes,
    setGoogleAccounts,
    refresh,
    typed,
    type: (part: Partial<Typed>) => setTyped((t) => ({ ...t, ...part })),
    ticked,
    tick: (key: string) => setTicked((t) => new Set(t).add(key)),
    mode,
    setMode,
    without,
    setWithout,
    came,
    wholeMail,
    setWholeMail,
    busy,
    error,
    clearError: () => setError(null),
    askApple,
    saveGoogle,
    saveMicrosoft,
    link,
  };
}

export type SignIns = ReturnType<typeof useSignIns>;
