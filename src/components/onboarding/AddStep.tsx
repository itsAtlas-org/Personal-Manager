// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "what should PM look after?". On a first run a chosen folder is only noted here, and added
// when setup finishes: how files are searched and whether they are encrypted are asked after this, and
// both can only be chosen for nothing while PM holds no files. A calendar link holds no files, so it is
// added at once by the same form Settings uses, which says at once if the link is wrong.

import { open } from "@tauri-apps/plugin-dialog";
import type { IcsFeedInfo, LocalFolder } from "../../lib/types";
import { IcsFeedSubscription } from "../IcsFeedSubscription";
import { Button, Collapsible, SectionInfo } from "../ui";

export function AddStep({
  again,
  pending,
  setPending,
  folders,
  feeds,
  onError,
}: {
  again: boolean;
  /** Folders chosen on this run, not yet added. */
  pending: string[];
  setPending: (next: string[]) => void;
  /** What PM already watches. */
  folders: LocalFolder[];
  feeds: IcsFeedInfo[];
  onError: (message: string | null) => void;
}) {
  async function choose() {
    onError(null);
    try {
      const picked = await open({ directory: true });
      if (typeof picked === "string" && !pending.includes(picked)) setPending([...pending, picked]);
    } catch (e) {
      onError(String(e));
    }
  }

  const connected = (
    <ul className="divide-y divide-rule border-y border-rule">
      {folders.map((f) => (
        <li key={f.key} className="flex items-baseline justify-between gap-3 py-2 text-sm">
          <span className="min-w-0">
            <span className="block text-ink">{f.label}</span>
            <span className="block truncate font-mono text-xs text-ink3">{f.path}</span>
          </span>
          <span className="shrink-0 text-ink3">✓ Folder added</span>
        </li>
      ))}
      {feeds.map((f) => (
        <li key={f.id} className="flex items-baseline justify-between gap-3 py-2 text-sm">
          <span className="min-w-0 truncate text-ink">{f.label}</span>
          <span className="shrink-0 text-ink3">✓ Calendar link added</span>
        </li>
      ))}
    </ul>
  );
  const anyConnected = folders.length + feeds.length > 0;

  if (again) {
    return (
      <div className="space-y-4">
        {anyConnected ? (
          connected
        ) : (
          <p className="text-sm text-ink2">No folders or calendar links are added yet.</p>
        )}
        <p className="text-sm text-ink3">
          Add or remove folders, calendars and sign-ins in Settings → Connectors.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {anyConnected && connected}

      <section className="rounded-[var(--radius)] border border-dashed border-ink4 p-5">
        <h2 className="pm-h2">A folder on this computer</h2>
        <p className="mt-1 text-sm text-ink3">
          Your files stay where they are. PM makes them searchable.
        </p>
        {pending.length > 0 && (
          <ul className="mt-3 divide-y divide-rule border-y border-rule">
            {pending.map((path) => (
              <li key={path} className="flex items-center justify-between gap-3 py-1.5">
                <span className="min-w-0 truncate font-mono text-xs text-ink2" title={path}>
                  {path}
                </span>
                <Button
                  variant="tertiary"
                  size="sm"
                  aria-label={`Don't add ${path}`}
                  onClick={() => setPending(pending.filter((p) => p !== path))}
                >
                  Don&apos;t add
                </Button>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <p className="mt-2 text-sm text-ink3">PM adds these when you finish setup.</p>
        )}
        <Button className="mt-3" onClick={() => void choose()}>
          {pending.length === 0 ? "Choose a folder" : "Choose another folder"}
        </Button>
        <SectionInfo title="What does PM do with a folder?">
          <p>
            It keeps a searchable pointer and a short summary of each file. The file itself stays on
            disk and is read when it is needed. PM then watches the folder and keeps up with
            changes.
          </p>
          <p>
            If you use a cloud model, the passages it needs from your files are sent to it. With a
            model on this computer, or none, they are not.
          </p>
        </SectionInfo>
      </section>

      <section>
        <h2 className="pm-h2">A calendar</h2>
        <p className="mt-1 text-sm text-ink3">
          A private calendar link is the easy way: no sign-in. Signing in to Google or Microsoft
          needs a developer project of your own, set up first.
        </p>
        <Collapsible
          className="mt-3"
          defaultOpen={false}
          title="Add a calendar with a private link"
        >
          <div className="pt-3">
            <IcsFeedSubscription />
          </div>
        </Collapsible>
        <p className="mt-3 text-sm text-ink3">
          Sign-ins, Google Drive, OneDrive and iCloud are in Settings → Connectors, whenever you
          want them.
        </p>
      </section>
    </div>
  );
}
