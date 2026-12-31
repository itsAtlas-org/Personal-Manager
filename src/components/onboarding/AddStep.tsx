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
import { useId, type ReactNode } from "react";
import type { ICloudDrive, IcsFeedInfo, LocalFolder } from "../../lib/types";
import { Button, SectionInfo } from "../ui";
import { SetupIcon, SetupTile, type SetupIconName } from "./setupIcons";
import {
  GROUPS,
  SERVICES,
  WHOLES,
  canLinkWhole,
  stepsLeft,
  type Provider,
  type Service,
} from "./signInSteps";
import type { SignIns } from "./useSignIns";
import { say, sayCommas } from "../../kit/lib/words";

const PICTURE: Record<string, SetupIconName> = {
  Calendar: "calendar",
  Contacts: "people",
  Mail: "mail",
  Files: "folder",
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
  children,
}: {
  icon: SetupIconName;
  name: string;
  line: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="setup-has">
      <SetupIcon name={icon} className="h-5 w-5 shrink-0 text-ink2" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{name}</span>
        <span className="block break-words text-xs text-ink3">{line}</span>
      </span>
      {children}
    </li>
  );
}

const Done = ({ children = "✓ Linked" }: { children?: ReactNode }) => (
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
  onAddLink: () => void;
  /** Add a folder now (`again`). */
  onAddFolder: (path: string) => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const { state, loaded, busy, fresh } = signIns;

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
        >
          {signedOut ? (
            <Done>{say("Sign in again in Settings → Connectors")}</Done>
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

  const wholes = WHOLES.filter((w) => canLinkWhole(w, state));
  const drive = icloud?.path ?? null;
  const driveChosen = folders.some((f) => f.icloud) || (drive !== null && pending.includes(drive));
  const noFolder = pending.length + folders.length === 0;
  const extra: Record<string, ReactNode> = {
    Calendar: (
      <>
        {feeds.map((f) => (
          <Has key={f.id} icon="link" name={f.label} line={say("Calendar link")}>
            <Done>{say("✓ Added")}</Done>
          </Has>
        ))}
        <Choice
          icon="link"
          name={say("A calendar link")}
          line={say("Easiest. Any calendar, no sign-in")}
          label={say("Add a calendar link")}
          onClick={onAddLink}
        />
      </>
    ),
    Files: (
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
        <Choice
          icon="folder"
          name={noFolder ? say("A folder") : say("Another folder")}
          line={say("Easiest. Files stay where they are")}
          label={noFolder ? say("Choose a folder") : say("Choose another folder")}
          onClick={() => void choose(() => open({ directory: true }))}
        />
        {drive !== null && !driveChosen && (
          <Choice
            icon="cloud"
            name={say("iCloud Drive")}
            line={say("No sign-in. PM reads its folder on this computer")}
            label={say("Add iCloud Drive")}
            onClick={() => void choose(() => Promise.resolve(drive))}
          />
        )}
      </>
    ),
  };
  const missing: Record<string, string | null> = {
    Contacts: say("A contacts file can be imported in People."),
    Files: icloud && drive === null ? WITHOUT_ICLOUD_DRIVE[icloud.system] : null,
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-ink3">
        {again
          ? say("Link as many as you like, or none. What is linked already stays as it is.")
          : say("Link as many as you like, or none. You can add more later in Settings.")}
      </p>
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
        {GROUPS.map(({ title, services }) => (
          <section key={title} className="setup-panel">
            <div className="flex items-center gap-3">
              <SetupTile name={PICTURE[title]} />
              <h2 className="pm-h2">{title}</h2>
            </div>
            <ul className="flex flex-col gap-1.5">
              {/* A folder and a link need no sign-in, so they come first. */}
              {owner && extra[title]}
              {services.filter((s) => owner || state.linked[s].length > 0).map(service)}
            </ul>
            {owner && missing[title] && (
              <p className="mt-auto pt-1 text-xs text-ink3">{missing[title]}</p>
            )}
          </section>
        ))}
      </div>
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
                "It keeps a searchable pointer and a short summary of each file. The file itself stays where it is and is read when it is needed. PM then keeps up with changes.",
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
