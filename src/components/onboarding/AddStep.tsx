// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "what should PM look after?", by kind of thing: calendar, contacts, mail, files, a panel each. In a panel
// is what PM can read today, from which company, and how many steps linking it takes from here; a press
// opens its own walkthrough.
//
// On a first run a chosen folder is only noted here, and added when setup finishes: how files are searched
// and whether they are encrypted are asked after this, and both can only be chosen for nothing while PM holds
// no files. An account or a calendar link holds none either (Drive and OneDrive aren't read until PM opens),
// so those are linked at once. Run again, a folder is added when it is chosen.

import { open } from "@tauri-apps/plugin-dialog";
import { useId, useState, type ReactNode } from "react";
import { listLabels } from "../../lib/ipc";
import type { ICloudDrive, IcsFeedInfo, LocalFolder, PersonLabel } from "../../lib/types";
import { IndexingSpeedControl } from "../ConnectorsSettings";
import { ImportVcardDialog } from "../people/ImportVcardDialog";
import { useIndexingSpeed } from "../settings/useIndexingSpeed";
import { Button, SectionInfo } from "../ui";
import { SetupIcon, SetupTile, type SetupIconName } from "./setupIcons";
import {
  GROUPS,
  PART_OF,
  SERVICES,
  WHOLES,
  canLinkWhole,
  stepsLeft,
  takesAnother,
  type Kind,
  type Provider,
  type Service,
} from "./signInSteps";
import type { SignIns } from "./useSignIns";
import { say, sayCommas } from "../../kit/lib/words";

const PICTURE: Record<Kind, SetupIconName> = {
  calendar: "calendar",
  contacts: "people",
  mail: "mail",
  files: "folder",
};

const MARK: Record<Provider, SetupIconName> = {
  google: "google",
  microsoft: "microsoft",
  apple: "cloud",
};

const WITHOUT_ICLOUD_DRIVE: Record<ICloudDrive["system"], string> = {
  macos: say("To add iCloud Drive, turn it on in System Settings first."),
  windows: say("To add iCloud Drive, install iCloud for Windows first."),
  linux: say("iCloud Drive can’t be read on Linux: Apple makes none for it."),
};

/** One thing to link. The whole row is the button. `line` is short: what it takes, or what it brings. */
function Choice({
  icon,
  name,
  line,
  label,
  disabled,
  onClick,
}: {
  icon: SetupIconName;
  name: string;
  line: string;
  /** Its spoken name, where the one shown doesn't say what the press does. */
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const lineId = useId();
  return (
    <li>
      <button
        type="button"
        aria-label={label}
        aria-describedby={lineId}
        disabled={disabled}
        onClick={onClick}
        className="setup-link"
      >
        <SetupIcon name={icon} className="h-5 w-5 shrink-0 text-ink2" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-ink">{name}</span>
          <span id={lineId} className="block text-xs text-ink3">
            {line}
          </span>
        </span>
        <span aria-hidden className="setup-link-go text-ink3">
          +
        </span>
      </button>
    </li>
  );
}

/** One thing PM has, or will have: ticked, with whatever can still be done about it. */
function Has({
  icon,
  name,
  line,
  below,
  children,
}: {
  icon: SetupIconName;
  name: string;
  line: ReactNode;
  /** Under the line: what more can be had of it. */
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="setup-has">
      <SetupIcon name={icon} className="h-5 w-5 shrink-0 text-ink2" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{name}</span>
        <span className="block break-words text-xs text-ink3">{line}</span>
        {below}
      </span>
      {children}
    </li>
  );
}

const Done = ({ children = say("✓ Linked") }: { children?: ReactNode }) => (
  <span className="shrink-0 text-xs text-ink2">{children}</span>
);

export function AddStep({
  again,
  pending,
  setPending,
  folders,
  icloud,
  feeds,
  signIns,
  owner,
  onOpen,
  onAddAnother,
  onAddLink,
  onAddFolder,
  onError,
}: {
  again: boolean;
  /** Folders chosen on this run, not yet added. */
  pending: string[];
  setPending: (next: string[]) => void;
  /** What PM already watches. */
  folders: LocalFolder[];
  /** iCloud Drive's folder here. Null until PM has looked. */
  icloud: ICloudDrive | null;
  feeds: IcsFeedInfo[];
  signIns: SignIns;
  /** False on a shared vault that someone else on this computer owns: only they link accounts. */
  owner: boolean;
  onOpen: (service: Service) => void;
  /** Link one account more of a service that is linked. */
  onAddAnother: (service: Service) => void;
  onAddLink: () => void;
  /** Add a folder now (`again`). */
  onAddFolder: (path: string) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const { state, loaded, busy, fresh, known } = signIns;
  const indexing = useIndexingSpeed(onError);
  // The contacts file's own dialog is open, with the labels it can give.
  const [importing, setImporting] = useState<PersonLabel[] | null>(null);
  const importFile = async () => {
    onError(null);
    try {
      setImporting(await listLabels());
    } catch (e) {
      onError(String(e));
    }
  };

  async function choose(find: () => Promise<string | null>) {
    onError(null);
    try {
      const picked = await find();
      if (typeof picked !== "string") return;
      if (again) await onAddFolder(picked);
      else if (!pending.includes(picked)) setPending([...pending, picked]);
    } catch (e) {
      onError(String(e));
    }
  }

  function service(id: Service) {
    const { name, provider } = SERVICES[id];
    const accounts = state.linked[id];
    if (accounts.length > 0) {
      const signedOut = accounts.some((a) => !a.ok);
      return (
        <Has
          key={id}
          icon={MARK[provider]}
          name={name}
          line={sayCommas(accounts.map((a) => a.name))}
          below={
            owner &&
            known(id) &&
            takesAnother(id, state) && (
              <button
                type="button"
                aria-label={say("Link another account's {name}", { name })}
                onClick={() => onAddAnother(id)}
                className="mt-1 block text-left text-xs text-accent-text hover:brightness-110"
              >
                <span aria-hidden>+ </span>
                {busy === id ? say("Waiting…") : say("Add another account")}
              </button>
            )
          }
        >
          {signedOut ? (
            <span className="max-w-32 shrink-0 text-right text-xs text-ink2">
              {say("Sign in again in Settings → Connectors")}
            </span>
          ) : (
            <span className="flex items-center gap-2">
              {fresh[id] !== undefined && (
                <Button
                  variant="tertiary"
                  size="sm"
                  aria-label={say("Open {name}", { name })}
                  onClick={() => onOpen(id)}
                >
                  {say("Open")}
                </Button>
              )}
              <Done />
            </span>
          )}
        </Has>
      );
    }
    return (
      <Choice
        key={id}
        icon={MARK[provider]}
        name={name}
        line={busy === id ? say("Waiting…") : loaded ? stepsLeft(id, state) : say("Checking…")}
        label={say("Link {replace}", { replace: name.replace(/^Everything/, "everything") })}
        disabled={!loaded}
        onClick={() => onOpen(id)}
      />
    );
  }

  /** Services PM couldn't read: said, and not offered as if nothing of them were linked. */
  const unsure = (kind: Kind, services: Service[]) => (
    <Has
      key="unsure"
      icon={services.length === 1 ? MARK[SERVICES[services[0]].provider] : PICTURE[kind]}
      name={sayCommas(services.map((s) => SERVICES[s].name))}
      line={say("PM couldn’t check what is linked.")}
    >
      <Button
        variant="secondary"
        size="sm"
        disabled={signIns.checking}
        aria-label={say("Check {names} again", {
          names: sayCommas(services.map((s) => SERVICES[s].name)),
        })}
        onClick={() => void signIns.checkAgain()}
      >
        {signIns.checking ? say("Checking…") : say("Try again")}
      </Button>
    </Has>
  );

  const wholes = WHOLES.filter(
    (w) => canLinkWhole(w, state) && (!loaded || Object.values(PART_OF[w]).every(known)),
  );
  const drive = icloud?.path ?? null;
  const driveChosen = folders.some((f) => f.icloud) || (drive !== null && pending.includes(drive));
  const noFolder = pending.length + folders.length === 0;
  // What PM has of a kind beside accounts, and what can be added with no sign-in.
  const added: Partial<Record<Kind, ReactNode>> = {
    calendar: feeds.map((f) => (
      <Has key={f.id} icon="link" name={f.label} line={say("Calendar link")}>
        <Done>{say("✓ Added")}</Done>
      </Has>
    )),
    files: (
      <>
        {folders.map((f) => (
          <Has
            key={f.key}
            icon="folder"
            name={f.label}
            line={<span className="font-mono">{f.path}</span>}
          >
            <Done>{say("✓ Added")}</Done>
          </Has>
        ))}
        {pending.map((path) => (
          <Has
            key={path}
            icon="folder"
            name={
              path === drive
                ? say("iCloud Drive, added when you finish")
                : say("Added when you finish")
            }
            line={
              <span className="font-mono" title={path}>
                {path}
              </span>
            }
          >
            <Button
              variant="tertiary"
              size="sm"
              aria-label={say("Don't add {path}", { path })}
              onClick={() => setPending(pending.filter((p) => p !== path))}
            >
              {say("Don't add")}
            </Button>
          </Has>
        ))}
      </>
    ),
  };
  // iCloud Drive is Apple's, so it stands where Apple does; what needs no account comes last.
  const apple: Partial<Record<Kind, ReactNode>> = {
    files: drive !== null && !driveChosen && (
      <Choice
        icon="cloud"
        name={say("iCloud Drive")}
        line={say("No sign-in. PM reads its folder on this computer")}
        label={say("Add iCloud Drive")}
        onClick={() => void choose(() => Promise.resolve(drive))}
      />
    ),
  };
  const extra: Partial<Record<Kind, ReactNode>> = {
    calendar: (
      <Choice
        icon="link"
        name={say("A calendar link")}
        line={say("Any calendar, no sign-in")}
        label={say("Add a calendar link")}
        onClick={onAddLink}
      />
    ),
    contacts: (
      <Choice
        icon="file"
        name={say("A contacts file")}
        line={say("A .vcf file from any phone or address book, no sign-in")}
        label={say("Import a contacts file")}
        onClick={() => void importFile()}
      />
    ),
    files: (
      <Choice
        icon="folder"
        name={noFolder ? say("A folder") : say("Another folder")}
        line={say("Files stay where they are, no sign-in")}
        label={noFolder ? say("Choose a folder") : say("Choose another folder")}
        onClick={() => void choose(() => open({ directory: true }))}
      />
    ),
  };
  const missing: Partial<Record<Kind, string | null>> = {
    files: icloud && drive === null ? WITHOUT_ICLOUD_DRIVE[icloud.system] : null,
  };

  return (
    <div className="space-y-5">
      {!owner && (
        <p className="text-sm text-ink2">
          {say(
            "On a shared vault, its owner links accounts and folders. You see everything they bring in.",
          )}
        </p>
      )}
      {owner && wholes.length > 0 && (
        <section className="setup-panel" data-help="connectors-everything">
          <div>
            <h2 className="pm-h2">{say("Everything at once")}</h2>
            <p className="mt-1 text-xs text-ink3">
              {say(
                "Calendar, contacts, files and mail in one sign-in, and PM may change them too.",
              )}
            </p>
          </div>
          <ul className="grid gap-1.5 min-[44rem]:grid-cols-2">{wholes.map(service)}</ul>
        </section>
      )}
      <div className="grid items-stretch gap-4 min-[44rem]:grid-cols-2">
        {GROUPS.map(({ kind, title, services }) => {
          const linked = services.filter((s) => state.linked[s].length > 0);
          const rest = owner ? services.filter((s) => !linked.includes(s)) : [];
          const unread = loaded ? rest.filter((s) => !known(s)) : [];
          const toLink = rest.filter((s) => !unread.includes(s));
          return (
            <section key={title} className="setup-panel">
              <div className="flex items-center gap-3">
                <SetupTile name={PICTURE[kind]} />
                <h2 className="pm-h2">{title}</h2>
              </div>
              <ul className="flex flex-col gap-1.5">
                {/* What PM has, then what it can have: Google, Apple, Microsoft, and what needs no account. */}
                {linked.map(service)}
                {owner && added[kind]}
                {unread.length > 0 && unsure(kind, unread)}
                {toLink.filter((s) => SERVICES[s].provider === "google").map(service)}
                {owner && apple[kind]}
                {toLink.filter((s) => SERVICES[s].provider !== "google").map(service)}
                {owner && extra[kind]}
              </ul>
              {owner && missing[kind] && (
                <p className="mt-auto pt-1 text-xs text-ink3">{missing[kind]}</p>
              )}
            </section>
          );
        })}
      </div>
      {owner && (
        <div>
          <p className="text-sm text-ink2">
            {say("PM reads in the background while you go on, and keeps at it afterwards.")}
          </p>
          <IndexingSpeedControl value={indexing.speed} onChange={(s) => void indexing.change(s)} />
        </div>
      )}
      {importing && <ImportVcardDialog labels={importing} onClose={() => setImporting(null)} />}
      {owner && (
        <div className="flex flex-wrap items-start gap-x-8">
          <SectionInfo title={say("What are the steps?")}>
            <p>
              {say(
                "Google asks each person to make a free project of their own, once. Microsoft asks you to register an app. Apple makes a password just for PM. PM walks you through it, and the next one from the same company is shorter.",
              )}
            </p>
          </SectionInfo>
          <SectionInfo title={say("What does PM do with my files?")}>
            <p>
              {say(
                "It keeps a searchable pointer and a short summary of each file, and its words, so it can find them. You can change that in Settings, under Search. The file itself stays where it is and is read when it is needed. PM then keeps up with changes.",
              )}
            </p>
            <p>
              {say(
                "If you use a cloud model, the passages it needs from your files are sent to it. With a model on this computer, or none, they are not.",
              )}
            </p>
          </SectionInfo>
        </div>
      )}
    </div>
  );
}
