// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Apple (iCloud): one block per Apple ID, with its Calendar part
// (AppleCalendarPart: the calendars, ticked, quiet and kind, and their editing switch), its Mail part (AppleMailPart:
// on or off; the mail itself is in the Mail tab) and its Contacts part (the
// same account block Google's contacts use, its sending switch included), and "Link an Apple account"
// with the app-specific password step.
//
// The password is typed into an uncontrolled-feeling field that is cleared the moment it is sent, and
// nothing here keeps it: the backend saves it in the keychain and never gives it back.

import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  addIcloudContacts,
  calendarOverview,
  forgetIcloudContactsLinks,
  icloudAccountsStatus,
  linkIcloudAccount,
  mailOverview,
  onCalendarSynced,
  onMailChanged,
  relinkIcloudAccount,
  removeIcloudCalendars,
  removeIcloudMail,
  setIcloudCalendarEditing,
  stopIcloudContacts,
  switchIcloudContactsToCopyOnce,
  turnOnIcloudCalendar,
  turnOnIcloudMail,
  unlinkIcloudAccount,
} from "../lib/ipc";
import {
  APPLE_BLURB,
  APPLE_PASSWORD_DELETED,
  applePartsWords,
  appleRemoveCalendarsWords,
  appleRemoveMailWords,
  appleUnlinkConfirm,
  applePasswordDeletedFor,
  contactsWaiting,
  isIcloudAddress,
  needsReconnect,
} from "../lib/contactsWords";
import { APPLE_ACCOUNT_URL } from "../lib/providerPages";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type {
  AppleAccount,
  Calendar,
  CalendarAccount,
  CalendarOverview,
  ContactsAccount,
  ContactsMode,
  MailAccount,
} from "../lib/types";
import { syncItem, useSyncEnd, useSyncFailure } from "../lib/syncQueue";
import { useBusyRun } from "../lib/useBusyRun";
import { AppleCalendarPart } from "./AppleCalendarPart";
import { AppleMailPart } from "./AppleMailPart";
import { calendarsOf, shownWords, useCalendarPicks } from "./CalendarPicks";
import { AccountBlock, ContactsModeChoice } from "./ContactsConnection";
import { ContactsRemoveDialog } from "./ContactsRemoveDialog";
import { statusOf, useContactsState } from "./people/useContactsState";
import { useContactsAsks } from "./useContactsAsks";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { Button, Callout, ConfirmDialog, Explain, Input, Skeleton } from "./ui";
import { AccountCard, type ServiceTile } from "./connectors/AccountCard";
import { CalendarGlyph, MailGlyph, PeopleGlyph } from "./connectors/serviceIcons";
import { PartBar, ServiceParts, type AccountPart } from "./connectors/ServiceParts";
import { contactsSync, contactsTile, mailSync, mailTile } from "./connectors/tiles";
import { PageLink, SetupStep, SetupSteps } from "./connectors/SignInSetup";
import { ConnectorSummaryContext, newest, useConnectorSummary } from "./connectorSummary";
import { say, sayCommas, sayCount } from "../kit/lib/words";

/** Which step is open. `new` asks for everything; the others are for an Apple ID PM knows:
 *  `reconnect` keeps the account's mode, `link` sets one (Copy again, Keep in sync, Link again),
 *  `contacts` adds Contacts to an account that has none, `calendar` adds Calendar to one whose
 *  password PM can't use, and `mail` Mail (which may only need its address: `ask` is set once a
 *  password is needed too). `link` and `contacts` ask for no password while the calendars or the mail
 *  keep one PM can use, unless `ask` says Apple wouldn't take it: then `mode` is the choice already made. */
type Step =
  | { kind: "new" }
  | { kind: "reconnect"; appleId: string }
  | { kind: "calendar"; appleId: string }
  | { kind: "mail"; appleId: string; address?: string; ask?: boolean }
  | { kind: "contacts"; appleId: string; mode?: ContactsMode; ask?: boolean }
  | { kind: "link"; appleId: string; mode: ContactsMode; ask?: boolean };

/** Which of an account's parts focus goes back to. */
type Part = "menu" | "calendar" | "mail";

/** The tiles of an account's card. */
type AppleTile = "calendar" | "mail" | "contacts";

/** The "Sync now" of an Apple account's calendars, once they are read. */
const calendarSync = (source: CalendarAccount | undefined) =>
  source &&
  syncItem(
    "calendar",
    source.id,
    say("iCloud Calendar ({n})", { n: source.id.slice("icloudcal:".length) }),
  );

/** How each part of an Apple account stands, in the few words a tile has room for. */
function appleTiles({
  read,
  apple,
  source,
  calendars,
  syncing,
  mailbox,
  contacts,
}: {
  /** The Apple rows were read: without them nothing says that a part is off. */
  read: boolean;
  apple: AppleAccount | undefined;
  source: CalendarAccount | undefined;
  calendars: Calendar[];
  syncing: boolean;
  mailbox: MailAccount | undefined;
  /** Null when the account has no contacts in PM. */
  contacts: Pick<ServiceTile, "status" | "tone" | "sync"> | null;
}): ServiceTile[] {
  const off = read
    ? ({ status: say("Add"), tone: "none" } as const)
    : ({ status: "…", tone: "quiet" } as const);
  const signedOut = { status: say("Signed out"), tone: "attention" } as const;
  const noPassword = apple !== undefined && (!apple.has_password || apple.needs_reconnect);
  const calendar = !apple?.calendar
    ? off
    : noPassword || source?.state === "unreachable"
      ? signedOut
      : source?.state === "error"
        ? ({ status: say("Sync didn’t finish"), tone: "attention" } as const)
        : syncing
          ? ({ status: say("Syncing…"), tone: "busy" } as const)
          : source
            ? ({ status: shownWords(calendars), tone: "ok" } as const)
            : ({ status: "…", tone: "quiet" } as const);
  const mail = !apple?.mail
    ? off
    : noPassword
      ? signedOut
      : mailbox
        ? mailTile(mailbox)
        : ({ status: "…", tone: "quiet" } as const);
  return [
    {
      key: "calendar",
      name: say("Calendar"),
      icon: <CalendarGlyph />,
      helpId: "settings-apple-calendar",
      sync: !apple?.calendar || calendar === signedOut ? undefined : calendarSync(source),
      ...calendar,
    },
    {
      key: "mail",
      name: say("Mail"),
      icon: <MailGlyph />,
      helpId: "settings-apple-mail",
      sync: apple?.mail && !noPassword && mailbox ? mailSync(mailbox) : undefined,
      ...mail,
    },
    {
      key: "contacts",
      name: say("Contacts"),
      icon: <PeopleGlyph />,
      helpId: "settings-apple-contacts",
      ...(contacts ?? off),
    },
  ];
}

/** What had focus, to give it back. (WebKit doesn't focus a clicked button, so the page itself is no
 *  opener.) */
const focused = () => {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
};

/** What a step asks for: the Contacts mode (null leaves Contacts out), whether Calendar, and Mail
 *  (null leaves it out) with its address when the Apple ID isn't one. */
interface Wanted {
  mode: ContactsMode | null;
  calendar: boolean;
  mail: { address: string | null } | null;
}

/** The parts of an account, for a sentence about them. */
interface Parts {
  contacts: boolean;
  calendar: boolean;
  mail: boolean;
}

/** The Apple ID a step is about, if it has one yet. */
const stepAccount = (s: Step) => (s.kind === "new" ? null : s.appleId);

/** A step's identity. The mode is part of it: Copy again and then Keep in sync is a new step, not the
 *  old one with its first choice kept. */
const stepKey = (s: Step) =>
  s.kind === "new"
    ? "new"
    : s.kind === "link"
      ? `link:${s.appleId}:${s.mode}:${s.ask === true}`
      : s.kind === "contacts"
        ? `contacts:${s.appleId}:${s.ask === true}`
        : s.kind === "mail"
          ? `mail:${s.appleId}:${s.ask === true}`
          : `${s.kind}:${s.appleId}`;

/** What PM will do with them: mail it moves only on a press; calendars and contacts it changes only once
 *  their switch is on. */
const usesWords = (parts: Parts) => {
  const does = [
    parts.calendar && say("changes your calendars only after you turn on editing"),
    parts.mail && say("moves mail only when you file it"),
    parts.contacts && say("changes your contacts only after you turn on sending"),
  ].filter(Boolean);
  const last = does.pop();
  return does.length
    ? say("PM {join}, and {last}.", { join: sayCommas(does), last })
    : say("PM {last}.", { last });
};

/** Told to the other blocks here about the same accounts: where the page is sorted by kind, each kind has
 *  one of its own. */
const CHANGED_EVENT = "pm:apple-accounts-changed";

const KIND_TITLES: Record<AppleTile, string> = {
  calendar: "iCloud Calendar",
  mail: "iCloud Mail",
  contacts: "iCloud Contacts",
};

export function AppleAccountConnection({
  only,
}: {
  /** One kind of thing from every Apple account, drawn into the page's board like Google's and Outlook's.
   *  Left out, a card for each account with everything it has. */
  only?: AppleTile;
} = {}) {
  const contacts = useContactsState();
  const { busy, error, setError, run: runBusy } = useBusyRun();
  // The Apple accounts' rows, with the contacts read they were asked after: `null` until the first
  // answer, so nothing is drawn from a list that was never read.
  const [read, setRead] = useState<{ list: AppleAccount[]; of: unknown } | null>(
    useLastRead("apple", null),
  );
  useKeepRead("apple", read);
  // Why the last such read failed, apart from an action's error: the next read that works clears it.
  const [readError, setReadError] = useState<string | null>(null);
  // On Settings' page an account is a card whose tiles open one part at a time; anywhere else every part
  // shows. `opened` is what the person chose, `landed` that a link elsewhere in PM brought them here.
  const onPage = useContext(ConnectorSummaryContext) !== null;
  const [opened, setOpened] = useState<{ appleId: string; part: AppleTile | null } | null>(null);
  const [landed, setLanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new MutationObserver(() => {
      if (!el.classList.contains("pm-locate")) return;
      setOpened(null);
      setLanded(true);
    });
    seen.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => seen.disconnect();
  }, []);
  const [step, setStep] = useState<Step | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // The Apple ID whose Unlink is being asked about, and the account whose Remove… is.
  const [unlinking, setUnlinking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ContactsAccount | null>(null);
  // The Apple ID whose Remove calendars is being asked about.
  const [removingCalendars, setRemovingCalendars] = useState<string | null>(null);
  // The Apple ID whose Remove mail is.
  const [removingMail, setRemovingMail] = useState<string | null>(null);
  // The linked iCloud mailboxes; a read that failed keeps what was there.
  const [mailboxes, setMailboxes] = useState<MailAccount[]>(useLastRead("mail.icloud", []));
  useKeepRead("mail.icloud", mailboxes);
  // The calendar accounts and their calendars, and why the last read of them failed.
  const [overview, setOverview] = useState<CalendarOverview | null>(useLastRead("calendars", null));
  useKeepRead("calendars", overview);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  // Where focus goes when the password step closes or an account's controls unmount: the control
  // that opened the step if it is still on the page, else the part of the account the step was about
  // (its Calendar or Mail, or the Contacts "…" button), else the account itself, else the link button.
  const opener = useRef<HTMLElement | null>(null);
  const openedFor = useRef<{ appleId: string; part: Part } | null>(null);
  const refocus = useRef(false);
  const linkButton = useRef<HTMLButtonElement>(null);
  const menuButtons = useRef(new Map<string, HTMLButtonElement | null>());
  const calendarParts = useRef(new Map<string, HTMLDivElement | null>());
  const mailParts = useRef(new Map<string, HTMLDivElement | null>());
  const accountGroups = useRef(new Map<string, HTMLDivElement | null>());

  const accounts = contacts.accounts.filter((a) => a.provider === "icloud");
  // A pass that finishes a Copy once deletes the password and its row: read again when accounts move.
  const sent = useRef(0);
  const { accounts: allAccounts } = contacts;
  useEffect(() => {
    const n = ++sent.current;
    icloudAccountsStatus()
      .then((list) => {
        if (n !== sent.current || !Array.isArray(list)) return;
        setRead({ list, of: allAccounts });
        setReadError(null);
      })
      .catch((e) => {
        if (n === sent.current) setReadError(String(e));
      });
  }, [allAccounts]);

  // Numbers each read and each change shown ahead of the backend: an answer older than either is
  // dropped, so it can't put a tick back.
  const reads = useRef(0);
  const changeOverview = useCallback((change: SetStateAction<CalendarOverview | null>) => {
    reads.current++;
    setOverview(change);
  }, []);
  const refreshCalendars = useCallback(async () => {
    const n = ++reads.current;
    try {
      const fresh = await calendarOverview();
      if (n !== reads.current) return;
      setOverview(fresh);
      setOverviewError(null);
    } catch (e) {
      if (n === reads.current) setOverviewError(String(e));
    }
  }, []);
  // Read on opening, and again whenever a sync lands calendars (the app's own, or a background one).
  useEffect(() => {
    void refreshCalendars();
    return subscribeUntilCleanup(() => onCalendarSynced(() => void refreshCalendars()));
  }, [refreshCalendars]);

  const refreshMail = useCallback(async () => {
    try {
      const list = await mailOverview();
      if (Array.isArray(list)) setMailboxes(list.filter((m) => m.provider === "icloud"));
    } catch {
      // Its row says Mail is on either way; when it was last read is only said when it is known.
    }
  }, []);
  // Read on opening, and as a sync moves on: the rows tell when it needs a new password.
  useEffect(() => {
    void refreshMail();
    return subscribeUntilCleanup(() => onMailChanged(() => void refreshMail()));
  }, [refreshMail]);

  useEffect(() => {
    // Not while an action runs: its controls are disabled, and a disabled one can't take focus.
    if (step !== null || busy !== null || !refocus.current) return;
    const about = openedFor.current;
    const parts = { calendar: calendarParts, mail: mailParts, menu: menuButtons };
    const part = about && parts[about.part].current.get(about.appleId);
    const account = about && accountGroups.current.get(about.appleId);
    const back = opener.current?.isConnected
      ? opener.current
      : (part ?? account ?? linkButton.current);
    // The link button may be waiting on a read to come back: try again at the next render.
    if (!back) return;
    refocus.current = false;
    opener.current = null;
    openedFor.current = null;
    back.focus();
  });

  const apples = read?.list ?? [];
  // Both reads are in: the contacts (modes, links) and the Apple rows (passwords). Rows that couldn't
  // be read leave the accounts the contacts read knows, and linking, still there to use.
  const loaded = contacts.loaded && (read !== null || readError !== null);
  // The Apple rows were read after the contacts read now on screen, so a row's absence means
  // something (a finished copy's password is gone), not only that the read hasn't caught up.
  const fresh = read?.of === allAccounts;

  // Every Apple ID PM knows: with a row (and so a password or a reconnect), or only kept links.
  const ids = [
    ...new Set([...apples.map((a) => a.apple_id), ...accounts.map((a) => a.email)]),
  ].sort();
  const anyBusy = busy != null;

  function run(label: string, fn: () => Promise<void>) {
    setNote(null);
    return runBusy(label, fn);
  }

  const self = useId();
  const after = () => {
    contacts.reloadSettling();
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: self }));
  };
  const { reload: reloadContacts } = contacts;
  useEffect(() => {
    const read = (e: Event) => {
      if ((e as CustomEvent<string>).detail === self) return;
      reloadContacts();
      void refreshCalendars();
      void refreshMail();
    };
    window.addEventListener(CHANGED_EVENT, read);
    return () => window.removeEventListener(CHANGED_EVENT, read);
  }, [self, reloadContacts, refreshCalendars, refreshMail]);

  const picks = useCalendarPicks({
    setOverview: changeOverview,
    refresh: refreshCalendars,
    run,
    setError,
    setNote,
    // A sync in the background can end after something else has said what it did (the password to
    // delete at Apple, say): that stays.
    noteSynced: (synced) =>
      setNote((n) =>
        n === null || n.startsWith("Synced ") || n.startsWith("Linked ") ? synced : n,
      ),
  });

  /** What the action removed or replaced is off the page at the next read: focus goes to that part
   *  of the account, else (`null`: the account went) the link button. */
  const refocusFor = (appleId: string | null, part: Part = "menu") => {
    opener.current = null;
    openedFor.current = appleId === null ? null : { appleId, part };
    refocus.current = true;
  };

  /** Whether PM holds a password it can use for an account's calendars or mail: adding its contacts
   *  asks for none. */
  const holdsPassword = (appleId: string) => {
    const row = apples.find((a) => a.apple_id === appleId);
    return (
      row !== undefined && (row.calendar || row.mail) && row.has_password && !row.needs_reconnect
    );
  };

  const submit = (appleId: string, secret: string, wanted: Wanted) => {
    // Linking contacts again turns off sending them, so another account can't be one that has them.
    const known = apples.find((a) => a.apple_id.toLowerCase() === appleId.toLowerCase());
    if (step?.kind === "new" && wanted.mode !== null && known?.contacts) {
      setNote(null);
      setError(
        say("{account} is already linked, so nothing changed. Type another Apple account.", {
          account: known.apple_id,
        }),
      );
      return;
    }
    return run(`link:${appleId}`, async () => {
      const reconnecting = step?.kind === "reconnect";
      const out = reconnecting
        ? await relinkIcloudAccount(appleId, secret)
        : await linkIcloudAccount(appleId, secret, wanted.mode, wanted.calendar, wanted.mail);
      // What opened the step (Reconnect, Link again) goes at the next read, and focus with it.
      opener.current = null;
      closeStep();
      // A reconnect leaves paused contacts paused.
      const reading = applePartsWords(
        reconnecting
          ? { ...out.apple, contacts: out.apple.contacts && !out.contacts?.paused_since }
          : {
              contacts: wanted.mode !== null,
              calendar: wanted.calendar,
              mail: wanted.mail !== null,
            },
      );
      setNote(
        reading === ""
          ? say("Linked {appleId}. Sync is still paused for its contacts.", {
              appleId: out.apple.apple_id,
            })
          : say("Linked {appleId}. PM is reading its {reading} now.", {
              appleId: out.apple.apple_id,
              reading,
            }),
      );
      after();
      // The backend starts no calendar sync of its own: ask for one. The list of what Apple has is
      // there already.
      if (out.apple.calendar) {
        await refreshCalendars();
        void picks.syncInBackground();
      }
    });
  };

  /** The password PM holds won't do: open the step that asks for one. */
  const askPassword = (next: Step, refused: boolean, from: HTMLElement | null) => {
    // Already in this account's step: focus still goes back to what opened that one.
    if (step !== null && stepAccount(step) === stepAccount(next)) setStep(next);
    else openStep(next, "menu", from);
    if (refused) setError(say("Apple refused the password PM has."));
  };

  // With the password PM holds, no second one is asked.
  const turnOn = (appleId: string) => {
    const from = focused();
    return run(`calendar-on:${appleId}`, async () => {
      const out = await turnOnIcloudCalendar(appleId);
      if (out.outcome === "needs_password") {
        askPassword({ kind: "calendar", appleId }, out.refused, from);
        return;
      }
      // Only the step that asked for Calendar: one about the contacts isn't answered yet.
      setStep((s) => (s?.kind === "calendar" && s.appleId === appleId ? null : s));
      refocusFor(appleId, "calendar");
      after();
      await refreshCalendars();
      void picks.syncInBackground();
    });
  };

  /** Turn Mail on with the password PM holds. `address` is asked for first when the Apple ID isn't an
   *  iCloud Mail address. */
  const turnOnMail = (appleId: string, address: string | null) => {
    const from = focused();
    return run(`link:${appleId}`, async () => {
      const out = await turnOnIcloudMail(appleId, address);
      if (out.outcome === "needs_password") {
        askPassword(
          { kind: "mail", appleId, address: address ?? undefined, ask: true },
          out.refused,
          from,
        );
        return;
      }
      setStep((s) => (s?.kind === "mail" && s.appleId === appleId ? null : s));
      refocusFor(appleId, "mail");
      setNote(
        say("Mail is on for {appleId}. PM is copying it now, the newest first.", { appleId }),
      );
      after();
      await refreshMail();
    });
  };

  const removeMail = (appleId: string) =>
    run(`mail-off:${appleId}`, async () => {
      const row = apples.find((a) => a.apple_id === appleId);
      const others = applePartsWords({ contacts: row?.contacts, calendar: row?.calendar });
      const stays = others !== "" || accounts.some((a) => a.email === appleId);
      const out = await removeIcloudMail(appleId);
      setNote(
        out.password_deleted
          ? applePasswordDeletedFor(appleId)
          : say("Removed {appleId}’s mail from PM. PM keeps the password for your {others}.", {
              appleId,
              others,
            }),
      );
      refocusFor(stays ? appleId : null, "mail");
      after();
      await refreshMail();
    });

  // Contacts, with the password the calendars or the mail kept. `retry` is the step that asks for a new one.
  const addContacts = (appleId: string, mode: ContactsMode, retry: Step) => {
    const from = focused();
    return run(`link:${appleId}`, async () => {
      const out = await addIcloudContacts(appleId, mode);
      if (out.outcome === "needs_password") {
        askPassword(retry, out.refused, from);
        return;
      }
      // Another account's step, if one is open, stays.
      setStep((s) => (s && stepAccount(s) === appleId ? null : s));
      refocusFor(appleId);
      setNote(say("Linked {appleId}. PM is reading its contacts now.", { appleId }));
      after();
    });
  };

  /** Copy again, Keep in sync or Link again. A copied account whose calendars or mail keep the
   *  password needs no step at all. */
  const linkContacts = (a: ContactsAccount, mode: ContactsMode) => {
    const appleId = a.email;
    if (a.mode === "once" && holdsPassword(appleId))
      void addContacts(appleId, mode, { kind: "link", appleId, mode, ask: true });
    else openStep({ kind: "link", appleId, mode });
  };

  // "Sync now" goes through the queue. A refused password marks the account on the way out: read it
  // however the sync went.
  useSyncEnd("calendar", () => {
    void refreshCalendars();
    contacts.reload();
  });
  useSyncEnd("icloud-contacts", after);

  const removeCalendars = (appleId: string) =>
    run(`calendar-off:${appleId}`, async () => {
      // An account with calendars only goes altogether.
      const row = apples.find((a) => a.apple_id === appleId);
      const others = applePartsWords({ contacts: row?.contacts, mail: row?.mail });
      const stays = others !== "" || accounts.some((a) => a.email === appleId);
      const out = await removeIcloudCalendars(appleId);
      setNote(
        out.password_deleted
          ? applePasswordDeletedFor(appleId)
          : say("Removed {appleId}’s calendars from PM. PM keeps the password for your {others}.", {
              appleId,
              others,
            }),
      );
      refocusFor(stays ? appleId : null, "calendar");
      after();
      await refreshCalendars();
    });

  const setEditing = (appleId: string, on: boolean) =>
    run(`editing:${appleId}`, async () => {
      await setIcloudCalendarEditing(appleId, on);
      await refreshCalendars();
    });

  const stop = (appleId: string) =>
    run(`stop:${appleId}`, async () => {
      const out = await stopIcloudContacts(appleId);
      if (out.password_deleted) setNote(applePasswordDeletedFor(appleId));
      after();
    });

  const forget = (appleId: string) =>
    run(`forget:${appleId}`, async () => {
      const out = await forgetIcloudContactsLinks(appleId);
      const n = out.forgotten.people;
      setNote(
        sayCount(
          n,
          "PM forgot {n} link to iCloud contacts for {appleId}. Nobody was deleted.{x}",
          "PM forgot {n} links to iCloud contacts for {appleId}. Nobody was deleted.{x}",
          { appleId, x: out.release.password_deleted ? ` ${APPLE_PASSWORD_DELETED}` : "" },
        ),
      );
      after();
    });

  const unlink = (appleId: string) =>
    run(`unlink:${appleId}`, async () => {
      const out = await unlinkIcloudAccount(appleId);
      if (out.password_deleted) setNote(applePasswordDeletedFor(appleId));
      // Its block (and the button that asked) is gone: focus the link button rather than the page.
      refocusFor(null);
      after();
      await refreshCalendars();
    });

  const switchMode = (a: ContactsAccount, mode: ContactsMode) => {
    if (mode === "live") {
      linkContacts(a, "live");
      return;
    }
    void run(`mode:${a.email}`, async () => {
      const out = await switchIcloudContactsToCopyOnce(a.email);
      if (out.password_deleted) setNote(applePasswordDeletedFor(a.email));
      contacts.reload();
    });
  };

  const asks = useContactsAsks({
    provider: "icloud",
    run,
    setNote,
    setError,
    reload: contacts.reload,
    reloadSettling: after,
  });

  const signedOut = new Set(
    ids.filter((id) => {
      const c = accounts.find((x) => x.email === id);
      return (
        apples.some((x) => x.apple_id === id && x.needs_reconnect) ||
        (c !== undefined && needsReconnect(c, statusOf(contacts.statuses, c)))
      );
    }),
  );

  /** All of one account: how each part stands, the settings of each, and what goes under them. */
  const blockOf = (id: string) => {
    const apple = apples.find((a) => a.apple_id === id);
    // Contacts is there to show: its row, or links kept from before. A calendar-only account
    // has neither.
    const hasContacts = apple?.contacts === true || accounts.some((c) => c.email === id);
    // An account the contacts read hasn't caught up with yet is drawn from its row alone.
    const a: ContactsAccount = accounts.find((c) => c.email === id) ?? {
      provider: "icloud",
      email: id,
      mode: null,
      signed_in: apple?.has_password === true,
      needs_reconnect: apple?.needs_reconnect === true,
      sending: "off",
      links: 0,
      label_links: 0,
      paused_since: null,
      lists: { mode: "keep", copied: null },
    };
    const status = statusOf(contacts.statuses, a);
    const sourceId = `icloudcal:${id}`;
    const calendarSource = overview?.accounts?.find((s) => s.id === sourceId);
    // Rows that couldn't be read don't say Calendar is off.
    const parts = {
      calendar: read !== null && (
        <AppleCalendarPart
          untitled={only !== undefined}
          apple={apple}
          source={calendarSource}
          editing={overview?.editing[sourceId] ?? "off"}
          unread={overviewError !== null}
          calendars={calendarsOf(overview, sourceId)}
          busy={busy}
          syncing={picks.syncing}
          contactsOffersReconnect={hasContacts && needsReconnect(a, status)}
          partRef={(part) => {
            calendarParts.current.set(id, part);
          }}
          onTurnOn={() => {
            if (apple && !apple.needs_reconnect) void turnOn(id);
            else openStep({ kind: "calendar", appleId: id });
          }}
          onReconnect={() => openStep({ kind: "reconnect", appleId: id }, "calendar")}
          sync={calendarSync(calendarSource)}
          onRemove={() => setRemovingCalendars(id)}
          onEditing={(on) => void setEditing(id, on)}
          onToggle={picks.toggle}
          onToggleQuiet={picks.toggleQuiet}
          onSetKind={picks.setKind}
        />
      ),
      mail: read !== null && (
        <AppleMailPart
          untitled={only !== undefined}
          on={apple?.mail === true}
          signedOut={apple !== undefined && (!apple.has_password || apple.needs_reconnect)}
          mailbox={mailboxes.find((m) => m.owner === id)}
          busy={anyBusy}
          offersReconnect={!(hasContacts && needsReconnect(a, status)) && apple?.calendar !== true}
          partRef={(part) => {
            mailParts.current.set(id, part);
          }}
          onTurnOn={() => {
            const held = apple && apple.has_password && !apple.needs_reconnect;
            if (held && isIcloudAddress(id)) void turnOnMail(id, null);
            else openStep({ kind: "mail", appleId: id, ask: !held });
          }}
          onReconnect={() => openStep({ kind: "reconnect", appleId: id }, "mail")}
          onRemove={() => setRemovingMail(id)}
        />
      ),
      contacts: hasContacts ? (
        <AccountBlock
          account={a}
          title={only ? undefined : say("Contacts")}
          passwordHeld={holdsPassword(id)}
          status={status}
          busy={busy}
          configured
          switchingToLive={false}
          newMode="once"
          onSwitchMode={(mode) => switchMode(a, mode)}
          onLink={(mode) => {
            if (a.mode !== null && (a.needs_reconnect || status?.signed_out))
              openStep({ kind: "reconnect", appleId: id });
            else linkContacts(a, mode);
          }}
          onSendOn={() => asks.turnOn(a, a.sending === "paused")}
          onAskAgain={() => asks.turnOn(a, false)}
          onSendOff={() => asks.sendOff(a.email)}
          onPause={(paused) => asks.setPaused(a, paused)}
          onLists={(mode) => asks.listsChosen(a, mode)}
          onRemove={() => setRemoving(a)}
          menuRef={(button) => {
            menuButtons.current.set(id, button);
          }}
        />
      ) : (
        <>
          {!only && <h4 className="text-sm font-semibold text-ink">{say("Contacts")}</h4>}
          <PartBar status={say("PM can keep this account’s contacts with your people.")}>
            <Button
              size="sm"
              variant="secondary"
              disabled={anyBusy}
              onClick={() => openStep({ kind: "contacts", appleId: id })}
            >
              {say("Add contacts")}
            </Button>
          </PartBar>
        </>
      ),
    };
    const foot = (
      <>
        {/* A finished copy deleted PM's password; Apple has to be told by hand. Only once
                      the copy has a date and the rows were read after it, so a password PM still
                      holds is never said to be gone. (Not twice for the account the note is about.) */}
        {fresh &&
          a.mode === "once" &&
          !apple &&
          status?.last_synced_at &&
          note !== applePasswordDeletedFor(id) && (
            <p className="mt-1 text-xs text-ink4">{APPLE_PASSWORD_DELETED}</p>
          )}
        {apple && (
          <Button
            className="mt-1"
            variant="tertiary"
            size="xs"
            disabled={anyBusy}
            onClick={() => setUnlinking(id)}
          >
            {say("Unlink this Apple account")}
          </Button>
        )}
      </>
    );
    const cardRef = (card: HTMLDivElement | null) => {
      accountGroups.current.set(id, card);
    };
    const tiles = appleTiles({
      read: read !== null,
      apple,
      source: calendarSource,
      calendars: calendarsOf(overview, sourceId),
      syncing: picks.syncing,
      mailbox: mailboxes.find((m) => m.owner === id),
      contacts: hasContacts ? { ...contactsTile(a, status), sync: contactsSync(a, status) } : null,
    });
    return { id, tiles, parts, foot, cardRef };
  };
  const blocks = ids.map(blockOf);

  const appleSources = overview?.accounts?.filter((s) => s.id.startsWith("icloudcal:")) ?? [];
  const syncFailure = useSyncFailure(
    "calendar",
    only && only !== "calendar" ? [] : appleSources.map((s) => s.id),
  );
  const mine = blocks.flatMap((b) => b.tiles).filter((t) => !only || t.key === only);
  useConnectorSummary(
    only ? `apple-${only}` : "apple-accounts",
    !loaded
      ? null
      : only
        ? {
            names: blocks
              .filter((b) => b.tiles.some((t) => t.key === only && t.tone !== "none"))
              .map((b) => b.id),
            attention:
              [
                ...mine
                  .filter((t) => t.tone === "attention")
                  .map((t) => `${KIND_TITLES[only]}: ${t.status}`),
                error || readError ? say("Apple has an error") : null,
              ]
                .filter(Boolean)
                .join(". ") || null,
            lastSync: newest(
              only === "calendar"
                ? appleSources.map((s) => s.last_synced_at)
                : only === "mail"
                  ? mailboxes.map((m) => m.last_synced_at)
                  : accounts.map((a) => statusOf(contacts.statuses, a)?.last_synced_at),
            ),
            syncing: only === "calendar" && picks.syncing,
            syncs: mine.flatMap((t) => t.sync ?? []),
          }
        : {
            // An account kept only for its person links is not connected.
            names: ids.filter(
              (id) =>
                apples.some((a) => a.apple_id === id) ||
                accounts.some((a) => a.email === id && a.mode !== null),
            ),
            attention:
              [
                apples.some((a) => a.needs_reconnect) ||
                accounts.some((a) => needsReconnect(a, statusOf(contacts.statuses, a)))
                  ? say("Apple needs a new app-specific password")
                  : null,
                appleSources.some((s) => s.state !== "ok")
                  ? say("An iCloud calendar didn’t sync")
                  : null,
                mailboxes.some((m) => !m.needs_reconnect && m.live.error)
                  ? say("iCloud Mail didn’t sync")
                  : null,
                contacts.statuses.some((s) => s.provider === "icloud" && s.error)
                  ? say("Contacts has an error")
                  : null,
                ...contactsWaiting(
                  accounts.filter((a) => a.mode !== null),
                  contacts.statuses.filter((s) => s.provider === "icloud"),
                ),
                error || readError || overviewError ? say("Apple has an error") : null,
              ]
                .filter(Boolean)
                .join(". ") || null,
            lastSync: newest([
              ...appleSources.map((s) => s.last_synced_at),
              ...mailboxes.map((m) => m.last_synced_at),
              ...accounts.map((a) => statusOf(contacts.statuses, a)?.last_synced_at),
            ]),
            syncing: picks.syncing,
            syncs: mine.flatMap((t) => t.sync ?? []),
          },
  );

  function openStep(next: Step, part: Part = "menu", from: HTMLElement | null = focused()) {
    setNote(null);
    setError(null);
    // Kept so focus can go back to it; the step itself takes focus as it opens.
    opener.current = from;
    openedFor.current =
      next.kind === "new"
        ? null
        : {
            appleId: next.appleId,
            part: next.kind === "calendar" || next.kind === "mail" ? next.kind : part,
          };
    setStep(next);
  }

  function closeStep() {
    refocus.current = true;
    setStep(null);
  }

  const stepForm = step && (
    <PasswordStep
      key={stepKey(step)}
      step={step}
      first={only}
      apple={step.kind === "new" ? undefined : apples.find((a) => a.apple_id === step.appleId)}
      held={
        step.kind === "mail"
          ? !step.ask
          : (step.kind === "link" || step.kind === "contacts") &&
            !step.ask &&
            holdsPassword(step.appleId)
      }
      busy={anyBusy}
      asking={busy?.startsWith("link:") === true}
      onSubmit={submit}
      onAdd={(appleId, mode) => {
        const retry: Step =
          step.kind === "link"
            ? { kind: "link", appleId, mode, ask: true }
            : { kind: "contacts", appleId, mode, ask: true };
        void addContacts(appleId, mode, retry);
      }}
      onAddMail={(appleId, address) => void turnOnMail(appleId, address)}
      onCancel={() => {
        // A refusal belongs to the step that got it.
        setError(null);
        closeStep();
      }}
    />
  );
  const linkIn = loaded && !step && (
    <div className="mt-3" data-help="settings-apple-link">
      <Button
        ref={linkButton}
        variant={ids.length === 0 ? "primary" : "secondary"}
        disabled={anyBusy}
        onClick={() => openStep({ kind: "new" })}
      >
        {ids.length === 0 ? say("Link an Apple account") : say("Link another Apple account")}
      </Button>
    </div>
  );
  const says = (
    <>
      {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
      {readError && (
        <Callout as="p" className="mt-2">
          {say("PM couldn’t check your Apple accounts: {readError}", { readError })}
        </Callout>
      )}
      {overviewError && (
        <Callout as="p" className="mt-2">
          {say("PM couldn’t read your calendars: {overviewError}", { overviewError })}
        </Callout>
      )}
      {(error ?? syncFailure) && (
        <Callout as="p" className="mt-2">
          {error ?? syncFailure}
        </Callout>
      )}
    </>
  );
  const dialogs = (
    <>
      {removing && (
        <ContactsRemoveDialog
          account={removing}
          passwordKeptFor={applePartsWords({
            ...apples.find((a) => a.apple_id === removing.email),
            contacts: false,
          })}
          helpId="settings-apple-contacts"
          onRemove={(forgetLinks) => {
            const { email } = removing;
            setRemoving(null);
            void (forgetLinks ? forget(email) : stop(email));
          }}
          onClose={() => setRemoving(null)}
        />
      )}
      {asks.dialogs}
      <ConfirmDialog
        open={unlinking !== null}
        title={say("Unlink this Apple account?")}
        confirmLabel={say("Unlink")}
        initialFocus="cancel"
        helpId="settings-apple-contacts"
        onConfirm={() => {
          const appleId = unlinking;
          setUnlinking(null);
          if (appleId) void unlink(appleId);
        }}
        onClose={() => setUnlinking(null)}
      >
        {appleUnlinkConfirm(apples.find((a) => a.apple_id === unlinking))}
      </ConfirmDialog>
      <ConfirmDialog
        open={removingCalendars !== null}
        title={say("Remove these calendars from PM?")}
        confirmLabel={say("Remove")}
        initialFocus="cancel"
        helpId="settings-apple-calendar"
        onConfirm={() => {
          const appleId = removingCalendars;
          setRemovingCalendars(null);
          if (appleId) void removeCalendars(appleId);
        }}
        onClose={() => setRemovingCalendars(null)}
      >
        {appleRemoveCalendarsWords(
          removingCalendars ?? "",
          applePartsWords({
            ...apples.find((a) => a.apple_id === removingCalendars),
            calendar: false,
          }),
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={removingMail !== null}
        title={say("Remove this mail from PM?")}
        confirmLabel={say("Remove")}
        initialFocus="cancel"
        helpId="settings-apple-mail"
        onConfirm={() => {
          const appleId = removingMail;
          setRemovingMail(null);
          if (appleId) void removeMail(appleId);
        }}
        onClose={() => setRemovingMail(null)}
      >
        {appleRemoveMailWords(
          removingMail ?? "",
          applePartsWords({ ...apples.find((a) => a.apple_id === removingMail), mail: false }),
        )}
      </ConfirmDialog>
    </>
  );

  if (only) {
    const has = (b: (typeof blocks)[number]) =>
      b.tiles.some((t) => t.key === only && t.tone !== "none");
    const parts: AccountPart[] | null = !loaded
      ? null
      : blocks.filter(has).map((b) => {
          const { status, tone, sync } = b.tiles.find((t) => t.key === only)!;
          return {
            account: b.id,
            status,
            tone,
            sync,
            body: (
              <div ref={b.cardRef} role="group" aria-label={b.id} tabIndex={-1}>
                {b.parts[only]}
                {b.foot}
              </div>
            ),
          };
        });
    return (
      <div data-help={`settings-apple-${only}`}>
        <ServiceParts
          service={only}
          title={KIND_TITLES[only]}
          about={{
            title: say("What can PM do with an Apple account?"),
            body: <p>{APPLE_BLURB}</p>,
          }}
          parts={parts}
          add={() => (
            <>
              {/* An account PM has already may only need this switched on. */}
              {blocks
                .filter((b) => !has(b))
                .map((b) => (
                  <div key={b.id} ref={b.cardRef} role="group" aria-label={b.id} tabIndex={-1}>
                    <p className="conn-card-name mt-2">{b.id}</p>
                    {b.parts[only]}
                  </div>
                ))}
              {linkIn}
            </>
          )}
          notes={
            <>
              {stepForm}
              {says}
            </>
          }
        />
        {dialogs}
      </div>
    );
  }

  return (
    <div
      ref={root}
      id={CONNECTOR_ANCHORS.appleContacts}
      data-settings-section
      data-help="settings-apple-contacts"
    >
      <div className="flex items-center gap-1">
        <h4 className="text-sm font-semibold text-ink">{say("Apple accounts")}</h4>
        <Explain title={say("What can PM do with an Apple account?")}>
          <p>{APPLE_BLURB}</p>
        </Explain>
      </div>

      {/* Nothing is drawn from half a read: a Copy once account would say its password is gone, or an
          account its people aren't linked, before PM knows. */}
      {!loaded && (
        <div className="mt-3 flex flex-col gap-1.5">
          <Skeleton className="h-7 w-full" />
        </div>
      )}

      {loaded && ids.length > 0 && (
        <ul className={onPage ? "conn-cards mt-2" : "mt-2 divide-y divide-rule"}>
          {blocks.map(({ id, tiles, parts, foot, cardRef }) => {
            if (!onPage) {
              return (
                <li key={id} className="py-2">
                  {/* Named by the address, so two accounts' buttons are told apart. */}
                  <div ref={cardRef} role="group" aria-label={id} tabIndex={-1}>
                    <span className="block truncate text-sm font-medium text-ink">{id}</span>
                    {parts.calendar}
                    {parts.mail}
                    <div className="mt-3 border-t border-rule pt-2">{parts.contacts}</div>
                    {foot}
                  </div>
                </li>
              );
            }
            // A link to this block is about whatever needs something, or else the contacts.
            const landing =
              landed && id === (ids.find((i) => signedOut.has(i)) ?? ids[0])
                ? (tiles.find((t) => t.tone === "attention")?.key ?? "contacts")
                : null;
            const open = opened ? (opened.appleId === id ? opened.part : null) : landing;
            return (
              <li key={id}>
                <AccountCard
                  name={id}
                  cardRef={cardRef}
                  tiles={tiles}
                  open={open}
                  onOpen={(part) => {
                    setOpened({ appleId: id, part: part as AppleTile | null });
                  }}
                  foot={foot}
                >
                  {open !== null && parts[open as AppleTile]}
                </AccountCard>
              </li>
            );
          })}
        </ul>
      )}

      {stepForm}
      {linkIn}

      {says}

      {dialogs}
    </div>
  );
}

/** The app-specific password step (spec 7.9). One password opens both, so a new account ticks what
 *  to use it for, and adding contacts or mail beside another part asks for none. */
function PasswordStep({
  step,
  first,
  apple,
  held,
  busy,
  asking,
  onSubmit,
  onAdd,
  onAddMail,
  onCancel,
}: {
  step: Step;
  /** What a new account is ticked for: everything, unless the page is about one kind. */
  first?: AppleTile;
  /** The row of the account the step is about, if it has one. */
  apple: AppleAccount | undefined;
  /** PM holds the password already: only the contacts choice, or the mail address, is asked. */
  held: boolean;
  /** Something on the page is running: nothing here can be sent. */
  busy: boolean;
  /** This step's own request is with Apple. */
  asking: boolean;
  onSubmit: (appleId: string, secret: string, wanted: Wanted) => void;
  onAdd: (appleId: string, mode: ContactsMode) => void;
  onAddMail: (appleId: string, address: string | null) => void;
  onCancel: () => void;
}) {
  const fixed = step.kind === "new" ? null : step.appleId;
  const [appleId, setAppleId] = useState(fixed ?? "");
  const [secret, setSecret] = useState("");
  const [mode, setMode] = useState<ContactsMode>(
    (step.kind === "link" || step.kind === "contacts" ? step.mode : undefined) ?? "once",
  );
  const [useCalendar, setUseCalendar] = useState(!first || first === "calendar");
  const [useMail, setUseMail] = useState(!first || first === "mail");
  const [useContacts, setUseContacts] = useState(!first || first === "contacts");
  const [address, setAddress] = useState((step.kind === "mail" && step.address) || "");
  // An Apple ID can be any address: then its iCloud Mail address is asked for.
  const wantsMail = step.kind === "mail" || (step.kind === "new" && useMail);
  const asksAddress = wantsMail && appleId.includes("@") && !isIcloudAddress(appleId);
  const mail = wantsMail ? { address: asksAddress ? address.trim() : null } : null;
  const wanted: Wanted =
    step.kind === "new"
      ? { mode: useContacts ? mode : null, calendar: useCalendar, mail }
      : step.kind === "calendar" || step.kind === "mail"
        ? { mode: null, calendar: step.kind === "calendar", mail }
        : step.kind === "reconnect"
          ? { mode: apple?.contacts ? mode : null, calendar: apple?.calendar === true, mail: null }
          : { mode, calendar: false, mail: null };
  const asksMode = wanted.mode !== null && step.kind !== "reconnect";
  const ready =
    appleId.trim() !== "" &&
    (held || secret.trim() !== "") &&
    (step.kind !== "new" || useCalendar || useMail || useContacts) &&
    (!asksAddress || address.trim() !== "") &&
    !busy;
  const form = useRef<HTMLFormElement>(null);
  const idField = useRef<HTMLInputElement>(null);
  const secretField = useRef<HTMLInputElement>(null);
  const addressField = useRef<HTMLInputElement>(null);
  // The step opens below every account, maybe off screen, and the control that opened it may be gone:
  // focus (which scrolls it into view) goes to the first field to fill, or to the step where there is
  // none.
  useEffect(() => {
    const first = held ? addressField : fixed === null ? idField : secretField;
    (first.current ?? form.current)?.focus();
  }, [fixed, held]);
  // Everything the account is used for, not only what this step adds.
  const uses = usesWords({
    contacts: wanted.mode !== null || apple?.contacts === true,
    calendar: wanted.calendar || apple?.calendar === true,
    mail: wanted.mail !== null || apple?.mail === true,
  });
  const title =
    step.kind === "new"
      ? say("Link an Apple account")
      : step.kind === "reconnect"
        ? say("Reconnect your Apple account")
        : step.kind === "calendar"
          ? say("Turn on Calendar for {appleId}", { appleId: step.appleId })
          : step.kind === "mail"
            ? say("Turn on Mail for {appleId}", { appleId: step.appleId })
            : step.kind === "contacts"
              ? say("Add contacts for {appleId}", { appleId: step.appleId })
              : say("Link {appleId} again", { appleId: step.appleId });

  return (
    <form
      ref={form}
      tabIndex={-1}
      aria-label={title}
      className="mt-3 flex flex-col gap-2 rounded-[var(--radius)] border border-border p-3"
      data-help="settings-apple-link"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        if (held) {
          if (step.kind === "mail") onAddMail(appleId, wanted.mail?.address ?? null);
          else onAdd(appleId, mode);
          return;
        }
        const typed = secret;
        // Cleared as it goes: the page never keeps it.
        setSecret("");
        onSubmit(appleId.trim(), typed, wanted);
      }}
    >
      <span className="text-sm font-medium text-ink">{title}</span>
      {held ? (
        <p className="text-xs text-ink3">
          {asksAddress
            ? say(
                "PM uses the app-specific password it already holds for this account. Your Apple Account isn’t an iCloud Mail address, so type the one your mail comes to.",
              )
            : say(
                "PM uses the app-specific password it already holds for this account, so there is nothing to type.",
              )}
        </p>
      ) : (
        <>
          <p className="text-xs text-ink3">
            {say(
              "Apple doesn’t let other apps sign in the usual way, so PM uses an app-specific password: a separate password Apple makes for one app, which you can delete at any time.",
            )}
          </p>
          <SetupSteps>
            <SetupStep name={say("Make a password for PM")}>
              {say(
                "At account.apple.com → Sign-In and Security → App-Specific Passwords, and call it “PM”.",
              )}{" "}
              <PageLink href={APPLE_ACCOUNT_URL}>{say("Open Apple’s page")}</PageLink>
            </SetupStep>
            <SetupStep name={say("Fill it in here")}>
              {say("Type your Apple Account email and paste the password.")}
            </SetupStep>
          </SetupSteps>
          <label className="flex flex-col gap-1 text-xs text-ink3">
            {say("Apple Account email")}
            <Input
              ref={idField}
              type="email"
              autoComplete="off"
              spellCheck={false}
              value={appleId}
              readOnly={fixed !== null}
              onChange={(e) => setAppleId(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink3">
            {say("App-specific password")}
            <Input
              ref={secretField}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </label>
        </>
      )}
      {step.kind === "new" && (
        <fieldset className="flex flex-wrap items-center gap-3 text-xs text-ink2">
          <legend className="text-xs text-ink4">{say("Use it for")}</legend>
          {(
            [
              [say("Calendar"), useCalendar, setUseCalendar],
              [say("Mail"), useMail, setUseMail],
              [say("Contacts"), useContacts, setUseContacts],
            ] as const
          ).map(([label, on, set]) => (
            <label key={label} className="flex cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={on}
                disabled={busy}
                onChange={(e) => set(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              {label}
            </label>
          ))}
        </fieldset>
      )}
      {asksAddress && (
        <label className="flex flex-col gap-1 text-xs text-ink3">
          {step.kind === "new"
            ? say("Your iCloud Mail address (untick Mail if you have none)")
            : say("Your iCloud Mail address")}
          <Input
            ref={addressField}
            type="email"
            autoComplete="off"
            spellCheck={false}
            placeholder={say("name@icloud.com")}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
      )}
      {asksMode && (
        <ContactsModeChoice
          name="apple-new-mode"
          provider="icloud"
          legend={say("How should PM use your contacts?")}
          current={mode}
          onSelect={setMode}
          disabled={busy}
        />
      )}
      <p className="text-xs text-ink4">
        {held ? (
          uses
        ) : (
          <>
            {say(
              "PM keeps the password in this computer’s keychain and sends it only to Apple’s iCloud servers. Apple’s passwords can’t be limited, so it could read and change your iCloud mail, calendars and contacts. {uses} To cut PM off, delete the password on the same page at account.apple.com.",
              { uses },
            )}
          </>
        )}
      </p>
      <div className="flex gap-2">
        <Button type="submit" disabled={!ready}>
          {asking
            ? say("Asking Apple…")
            : step.kind === "reconnect"
              ? say("Reconnect")
              : step.kind === "mail"
                ? say("Turn on Mail")
                : held && step.kind === "contacts"
                  ? say("Add contacts")
                  : say("Link")}
        </Button>
        <Button type="button" variant="tertiary" disabled={busy} onClick={onCancel}>
          {say("Cancel")}
        </Button>
      </div>
    </form>
  );
}
