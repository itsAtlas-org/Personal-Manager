// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Apple (iCloud): one block per Apple ID, whose Contacts part is the same
// account block Google's contacts use (Copy once or Keep in sync, Sync now, the account menu), and
// "Link an Apple account" with the app-specific password step. PM only reads iCloud, so there is no
// sending switch here.
//
// The password is typed into an uncontrolled-feeling field that is cleared the moment it is sent, and
// nothing here keeps it: the backend saves it in the keychain and never gives it back.

import { useEffect, useRef, useState } from "react";
import {
  chooseContactsLists,
  forgetIcloudContactsLinks,
  icloudAccountsStatus,
  linkIcloudAccount,
  pauseContactsSyncing,
  relinkIcloudAccount,
  stopIcloudContacts,
  switchIcloudContactsToCopyOnce,
  syncIcloudContactsNow,
  unlinkIcloudAccount,
} from "../lib/ipc";
import {
  APPLE_CONTACTS_BLURB,
  APPLE_PASSWORD_DELETED,
  APPLE_UNLINK_CONFIRM,
  applePasswordDeletedFor,
  modeWords,
} from "../lib/contactsWords";
import type { AppleAccount, ContactsAccount, ContactsListsMode, ContactsMode } from "../lib/types";
import { useBusyRun } from "../lib/useBusyRun";
import { AccountBlock } from "./ContactsConnection";
import { ContactsRemoveDialog } from "./ContactsRemoveDialog";
import { statusOf, useContactsState } from "./people/useContactsState";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { Button, Callout, ConfirmDialog, Input, RadioChoice, SectionInfo, Skeleton } from "./ui";

/** Where an Apple ID's app-specific passwords are made. */
const APPLE_ACCOUNT_URL = "https://account.apple.com";

/** Which password step is open. `new` asks for everything; the others are for an Apple ID PM knows:
 *  `reconnect` keeps the account's mode, `link` sets one (Copy again, Keep in sync, Link again). */
type Step =
  | { kind: "new" }
  | { kind: "reconnect"; appleId: string }
  | { kind: "link"; appleId: string; mode: ContactsMode };

/** A step's identity. The mode is part of it: Copy again and then Keep in sync is a new step, not the
 *  old one with its first choice kept. */
const stepKey = (s: Step) =>
  s.kind === "new"
    ? "new"
    : s.kind === "link"
      ? `link:${s.appleId}:${s.mode}`
      : `reconnect:${s.appleId}`;

export function AppleAccountConnection() {
  const contacts = useContactsState();
  const { busy, error, setError, run: runBusy } = useBusyRun();
  // The Apple accounts' rows, with the contacts read they were asked after: `null` until the first
  // answer, so nothing is drawn from a list that was never read.
  const [read, setRead] = useState<{ list: AppleAccount[]; of: unknown } | null>(null);
  // Why the last such read failed, apart from an action's error: the next read that works clears it.
  const [readError, setReadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // The Apple ID whose Unlink is being asked about, and the account whose Remove… is.
  const [unlinking, setUnlinking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ContactsAccount | null>(null);
  // Where focus goes when the password step closes or an account's controls unmount: the control
  // that opened the step if it is still on the page, else the "…" button of the account the step was
  // about, else the link button.
  const opener = useRef<HTMLElement | null>(null);
  const openedFor = useRef<string | null>(null);
  const refocus = useRef(false);
  const linkButton = useRef<HTMLButtonElement>(null);
  const menuButtons = useRef(new Map<string, HTMLButtonElement | null>());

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

  useEffect(() => {
    // Not while an action runs: its controls are disabled, and a disabled one can't take focus.
    if (step !== null || busy !== null || !refocus.current) return;
    const menu = openedFor.current === null ? null : menuButtons.current.get(openedFor.current);
    const back = opener.current?.isConnected ? opener.current : (menu ?? linkButton.current);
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

  const after = () => {
    contacts.reloadSettling();
  };

  const submit = (appleId: string, secret: string, mode: ContactsMode) =>
    run(`link:${appleId}`, async () => {
      const current = step;
      const out =
        current?.kind === "reconnect"
          ? await relinkIcloudAccount(appleId, secret)
          : await linkIcloudAccount(appleId, secret, mode);
      // What opened the step (Reconnect, Link again) goes at the next read, and focus with it.
      opener.current = null;
      closeStep();
      setNote(`Linked ${out.apple.apple_id}. PM is reading its contacts now.`);
      after();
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
        `PM forgot ${n} ${n === 1 ? "link" : "links"} to iCloud contacts for ${appleId}. Nobody was deleted.${
          out.release.password_deleted ? ` ${APPLE_PASSWORD_DELETED}` : ""
        }`,
      );
      after();
    });

  const unlink = (appleId: string) =>
    run(`unlink:${appleId}`, async () => {
      const out = await unlinkIcloudAccount(appleId);
      if (out.password_deleted) setNote(applePasswordDeletedFor(appleId));
      // Its block (and the button that asked) is gone: focus the link button rather than the page.
      opener.current = null;
      openedFor.current = null;
      refocus.current = true;
      after();
    });

  const switchMode = (a: ContactsAccount, mode: ContactsMode) => {
    if (mode === "live") {
      openStep({ kind: "link", appleId: a.email, mode: "live" });
      return;
    }
    void run(`mode:${a.email}`, async () => {
      const out = await switchIcloudContactsToCopyOnce(a.email);
      if (out.password_deleted) setNote(applePasswordDeletedFor(a.email));
      contacts.reload();
    });
  };

  const syncNow = (appleId: string) =>
    run(`sync:${appleId}`, async () => {
      await syncIcloudContactsNow(appleId);
      after();
    });

  // PM sends nothing to iCloud, so Sync back on has nothing to ask about.
  const pause = (appleId: string, paused: boolean) =>
    run(`pause:${appleId}`, async () => {
      await pauseContactsSyncing("icloud", appleId, paused);
      after();
    });

  const chooseLists = (appleId: string, mode: ContactsListsMode) =>
    run(`lists:${appleId}`, async () => {
      await chooseContactsLists("icloud", appleId, mode);
      after();
    });

  function openStep(next: Step) {
    setNote(null);
    setError(null);
    // Kept so focus can go back to it; the step itself takes focus as it opens. (WebKit doesn't focus
    // a clicked button, so the page itself is no opener.)
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    openedFor.current = next.kind === "new" ? null : next.appleId;
    setStep(next);
  }

  function closeStep() {
    refocus.current = true;
    setStep(null);
  }

  return (
    <div
      id={CONNECTOR_ANCHORS.appleContacts}
      data-settings-section
      data-help="settings-apple-contacts"
    >
      <span className="text-sm font-medium text-ink">Contacts</span>
      <SectionInfo title="What does Contacts do?">
        <p>{APPLE_CONTACTS_BLURB}</p>
      </SectionInfo>

      {/* Nothing is drawn from half a read: a Copy once account would say its password is gone, or an
          account its people aren't linked, before PM knows. */}
      {!loaded && (
        <div className="mt-3 flex flex-col gap-1.5">
          <Skeleton className="h-7 w-full" />
        </div>
      )}

      {loaded && ids.length > 0 && (
        <ul className="mt-3 divide-y divide-rule rounded-[var(--radius)] border border-border">
          {ids.map((id) => {
            const apple = apples.find((a) => a.apple_id === id);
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
            return (
              <li key={id} className="px-3 py-2">
                <AccountBlock
                  account={a}
                  status={status}
                  busy={busy}
                  configured
                  switchingToLive={false}
                  newMode="once"
                  onSwitchMode={(mode) => switchMode(a, mode)}
                  onLink={(mode) =>
                    openStep(
                      a.mode !== null && (a.needs_reconnect || status?.signed_out)
                        ? { kind: "reconnect", appleId: id }
                        : { kind: "link", appleId: id, mode },
                    )
                  }
                  onSendOn={() => {}}
                  onAskAgain={() => {}}
                  onSendOff={() => {}}
                  onSync={() => syncNow(id)}
                  onPause={(paused) => void pause(id, paused)}
                  onLists={(mode) => void chooseLists(id, mode)}
                  onRemove={() => setRemoving(a)}
                  menuRef={(button) => {
                    menuButtons.current.set(id, button);
                  }}
                />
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
                    Unlink this Apple account
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {step ? (
        <PasswordStep
          key={stepKey(step)}
          step={step}
          busy={anyBusy}
          asking={busy?.startsWith("link:") === true}
          onSubmit={submit}
          onCancel={closeStep}
        />
      ) : (
        loaded && (
          <div className="mt-3" data-help="settings-apple-link">
            <Button
              ref={linkButton}
              variant={ids.length === 0 ? "primary" : "secondary"}
              disabled={anyBusy}
              onClick={() => openStep({ kind: "new" })}
            >
              {ids.length === 0 ? "Link an Apple account" : "Link another Apple account"}
            </Button>
          </div>
        )
      )}

      {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
      {readError && (
        <Callout as="p" className="mt-2">
          PM couldn&rsquo;t check your Apple accounts: {readError}
        </Callout>
      )}
      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}

      {removing && (
        <ContactsRemoveDialog
          account={removing}
          helpId="settings-apple-contacts"
          onRemove={(forgetLinks) => {
            const { email } = removing;
            setRemoving(null);
            void (forgetLinks ? forget(email) : stop(email));
          }}
          onClose={() => setRemoving(null)}
        />
      )}
      <ConfirmDialog
        open={unlinking !== null}
        title="Unlink this Apple account?"
        confirmLabel="Unlink"
        initialFocus="cancel"
        helpId="settings-apple-contacts"
        onConfirm={() => {
          const appleId = unlinking;
          setUnlinking(null);
          if (appleId) void unlink(appleId);
        }}
        onClose={() => setUnlinking(null)}
      >
        {APPLE_UNLINK_CONFIRM}
      </ConfirmDialog>
    </div>
  );
}

/** The app-specific password step (spec 7.9). Contacts only: Calendar joins with its own tick. */
function PasswordStep({
  step,
  busy,
  asking,
  onSubmit,
  onCancel,
}: {
  step: Step;
  /** Something on the page is running: nothing here can be sent. */
  busy: boolean;
  /** This step's own request is with Apple. */
  asking: boolean;
  onSubmit: (appleId: string, secret: string, mode: ContactsMode) => void;
  onCancel: () => void;
}) {
  const fixed = step.kind === "new" ? null : step.appleId;
  const [appleId, setAppleId] = useState(fixed ?? "");
  const [secret, setSecret] = useState("");
  const [mode, setMode] = useState<ContactsMode>(step.kind === "link" ? step.mode : "once");
  const words = modeWords("icloud");
  const ready = appleId.trim() !== "" && secret.trim() !== "" && !busy;
  const link = "text-accent-text underline hover:brightness-110";
  const idField = useRef<HTMLInputElement>(null);
  const secretField = useRef<HTMLInputElement>(null);
  // The step opens below every account, maybe off screen, and the control that opened it may be gone:
  // focus (which scrolls it into view) goes to the first field to fill.
  useEffect(() => {
    (fixed === null ? idField : secretField).current?.focus();
  }, [fixed]);
  const title =
    step.kind === "new"
      ? "Link an Apple account"
      : step.kind === "reconnect"
        ? "Reconnect your Apple account"
        : `Link ${step.appleId} again`;

  return (
    <form
      className="mt-3 flex flex-col gap-2 rounded-[var(--radius)] border border-border p-3"
      data-help="settings-apple-link"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        const typed = secret;
        // Cleared as it goes: the page never keeps it.
        setSecret("");
        onSubmit(appleId.trim(), typed, mode);
      }}
    >
      <span className="text-sm font-medium text-ink">{title}</span>
      <p className="text-xs text-ink3">
        Apple doesn&rsquo;t let other apps sign in the usual way, so PM uses an app-specific
        password: a separate password Apple makes for one app, which you can delete at any time.
      </p>
      <ol className="list-decimal pl-5 text-xs text-ink3">
        <li>
          Make one at account.apple.com → Sign-In and Security → App-Specific Passwords, and call it
          &ldquo;PM&rdquo;.{" "}
          <a href={APPLE_ACCOUNT_URL} target="_blank" rel="noreferrer" className={link}>
            Open Apple&rsquo;s page
          </a>
        </li>
        <li>Type your Apple Account email and paste the password.</li>
      </ol>
      <label className="text-xs text-ink3">
        Apple Account email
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
      <label className="text-xs text-ink3">
        App-specific password
        <Input
          ref={secretField}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </label>
      {step.kind !== "reconnect" && (
        <fieldset className="flex flex-col gap-1">
          <legend className="px-2 text-xs text-ink4">How should PM use your contacts?</legend>
          {(["once", "live"] as const).map((m) => (
            <RadioChoice
              key={m}
              name="apple-new-mode"
              value={m}
              current={mode}
              onSelect={setMode}
              label={words[m].label}
              detail={words[m].detail}
              disabled={busy}
            />
          ))}
        </fieldset>
      )}
      <p className="text-xs text-ink4">
        PM keeps the password in this computer&rsquo;s keychain and sends it only to Apple&rsquo;s
        iCloud servers. Apple&rsquo;s passwords can&rsquo;t be limited, so it could read and change
        your iCloud mail, calendars and contacts. PM only reads your contacts. To cut PM off, delete
        the password on the same page at account.apple.com.
      </p>
      <div className="flex gap-2">
        <Button type="submit" disabled={!ready}>
          {asking ? "Asking Apple…" : step.kind === "reconnect" ? "Reconnect" : "Link"}
        </Button>
        <Button type="button" variant="tertiary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
