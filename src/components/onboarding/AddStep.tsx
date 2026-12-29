// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "what should PM look after?", by kind of thing: calendar, contacts, files. Under each is what PM
// can read today, from which company, and what linking it takes from here; each opens its own walkthrough.
//
// On a first run a chosen folder is only noted here, and added when setup finishes: how files are searched
// and whether they are encrypted are asked after this, and both can only be chosen for nothing while PM holds
// no files. An account or a calendar link holds none either (Drive and OneDrive aren't read until PM opens),
// so those are linked at once. Run again, a folder is added when it is chosen.

import { open } from "@tauri-apps/plugin-dialog";
import type { ReactNode } from "react";
import type { IcsFeedInfo, LocalFolder } from "../../lib/types";
import { Button, SectionInfo } from "../ui";
import { GROUPS, SERVICES, effortLine, type Service } from "./signInSteps";
import type { SignIns } from "./useSignIns";

/** One thing that can be linked: its name, a line about it, and what to press or what it is already. */
function Row({ name, line, children }: { name: string; line: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
      <span className="min-w-0 flex-1 basis-60">
        <span className="block text-sm text-ink">{name}</span>
        <span className="block break-words text-sm text-ink3">{line}</span>
      </span>
      {children}
    </li>
  );
}

const Done = ({ children = "✓ Linked" }: { children?: ReactNode }) => (
  <span className="shrink-0 text-sm text-ink2">{children}</span>
);

export function AddStep({
  again,
  pending,
  setPending,
  folders,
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

  async function choose() {
    onError(null);
    try {
      const picked = await open({ directory: true });
      if (typeof picked !== "string") return;
      if (again) await onAddFolder(picked);
      else if (!pending.includes(picked)) setPending([...pending, picked]);
    } catch (e) {
      onError(String(e));
    }
  }

  function service(id: Service) {
    const { name } = SERVICES[id];
    const accounts = state.linked[id];
    if (accounts.length > 0) {
      const signedOut = accounts.some((a) => !a.ok);
      return (
        <Row key={id} name={name} line={accounts.map((a) => a.name).join(", ")}>
          {signedOut ? (
            <Done>Sign in again in Settings → Connectors</Done>
          ) : (
            <span className="flex items-center gap-2">
              {fresh[id] !== undefined && (
                <Button
                  variant="tertiary"
                  size="sm"
                  aria-label={`Open ${name}`}
                  onClick={() => onOpen(id)}
                >
                  Open
                </Button>
              )}
              <Done />
            </span>
          )}
        </Row>
      );
    }
    return (
      <Row key={id} name={name} line={loaded ? effortLine(id, state) : "Checking…"}>
        <Button size="sm" aria-label={`Link ${name}`} disabled={!loaded} onClick={() => onOpen(id)}>
          {busy === id ? "Waiting…" : "Link"}
        </Button>
      </Row>
    );
  }

  const extra: Record<string, ReactNode> = {
    Calendar: (
      <>
        {feeds.map((f) => (
          <Row key={f.id} name={f.label} line="Calendar link">
            <Done>✓ Added</Done>
          </Row>
        ))}
        <Row
          name="A private calendar link"
          line="The easy way: no sign-in, from Google, Outlook, iCloud or any other calendar."
        >
          <Button size="sm" aria-label="Add a calendar link" onClick={onAddLink}>
            Add
          </Button>
        </Row>
      </>
    ),
    Files: (
      <>
        {folders.map((f) => (
          <Row
            key={f.key}
            name={f.label}
            line={<span className="font-mono text-xs">{f.path}</span>}
          >
            <Done>✓ Folder added</Done>
          </Row>
        ))}
        {pending.map((path) => (
          <Row
            key={path}
            name="Folder"
            line={
              <span className="font-mono text-xs" title={path}>
                {path}
              </span>
            }
          >
            <Button
              variant="tertiary"
              size="sm"
              aria-label={`Don't add ${path}`}
              onClick={() => setPending(pending.filter((p) => p !== path))}
            >
              Don&apos;t add
            </Button>
          </Row>
        ))}
        <Row
          name={
            pending.length + folders.length === 0
              ? "A folder on this computer"
              : "Another folder on this computer"
          }
          line={
            pending.length > 0
              ? "PM adds your folders when you finish setup."
              : "Your files stay where they are. PM makes them searchable."
          }
        >
          <Button size="sm" onClick={() => void choose()}>
            {pending.length + folders.length === 0 ? "Choose a folder" : "Choose another folder"}
          </Button>
        </Row>
      </>
    ),
  };
  const missing: Record<string, string> = {
    Contacts: "PM can't read Outlook contacts yet. A contacts file can be imported in People.",
    Files: "PM can't read iCloud Drive yet.",
  };

  return (
    <div className="space-y-6">
      <p className="text-sm text-ink3">
        {again
          ? "Link as many as you like, or none. What is linked already stays as it is."
          : "Link as many as you like, or none. Everything here is also in Settings → Connectors."}
      </p>
      {!owner && (
        <p className="text-sm text-ink2">
          On a shared vault, its owner links accounts and folders. You see everything they bring in.
        </p>
      )}
      {GROUPS.map(({ title, services }) => (
        <section key={title}>
          <h2 className="pm-h2">{title}</h2>
          <ul className="mt-1 divide-y divide-rule border-y border-rule">
            {/* A folder and a link need no sign-in, so they come first. */}
            {owner && extra[title]}
            {services.filter((s) => owner || state.linked[s].length > 0).map(service)}
          </ul>
          {owner && missing[title] && <p className="mt-2 text-sm text-ink3">{missing[title]}</p>}
          {title === "Files" && owner && (
            <SectionInfo title="What does PM do with my files?">
              <p>
                It keeps a searchable pointer and a short summary of each file. The file itself
                stays where it is and is read when it is needed. PM then keeps up with changes.
              </p>
              <p>
                If you use a cloud model, the passages it needs from your files are sent to it. With
                a model on this computer, or none, they are not.
              </p>
            </SectionInfo>
          )}
        </section>
      ))}
    </div>
  );
}
