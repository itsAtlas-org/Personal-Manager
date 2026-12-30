// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { driveStatus, oneDriveStatus } from "../lib/ipc";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { Button, Card, Explain, SectionInfo, SegmentedControl, SettingRow } from "./ui";
import { clearJustJoinedVault, justJoinedVault } from "../lib/joinedVault";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { AppleAccountConnection } from "./AppleAccountConnection";
import { CalendarConnection } from "./CalendarConnection";
import { CloudDriveConnection } from "./CloudDriveConnection";
import { ContactsConnection } from "./ContactsConnection";
import { LocalFolderConnection } from "./LocalFolderConnection";
import { GoogleCredentialBlock } from "./GoogleCredentialBlock";
import { GoogleMailConnection } from "./GoogleMailConnection";
import { MicrosoftCredentialBlock } from "./MicrosoftCredentialBlock";
import { OutlookContactsConnection } from "./OutlookContactsConnection";
import { OutlookMailConnection } from "./OutlookMailConnection";
import { IcsFeedSubscription } from "./IcsFeedSubscription";
import { ConnectorRow } from "./ConnectorRow";
import {
  ConnectorSummaryContext,
  rowState,
  type ConnectorSummary,
  type RowState,
} from "./connectorSummary";

/**
 * The **Connectors** hub (Stage 3, §8.1) — where external accounts are connected so the Archivist
 * can index them, and where the read-only calendar lives.
 *
 * One short list, a row each for Google, Microsoft, Apple, folders on this computer and calendar
 * links; a row opens in place to its details, and connected rows come first. A provider's
 * BYO-OAuth client is provider-level (one client powers all of that provider's services), so it is
 * set up once at the top of that provider's row, with the multi-account guidance beside it. Every
 * connection is **made and removed on its own** — nothing cascades.
 */
export function ConnectorsSettings({
  indexingSpeed,
  onChangeIndexingSpeed,
}: {
  indexingSpeed: "fast" | "gentle";
  onChangeIndexingSpeed: (speed: "fast" | "gentle") => void;
}) {
  return (
    <div data-help="settings-connectors">
      {/* The page's heading is Settings' own. */}
      <div className="flex items-center gap-1">
        <p className="text-sm text-ink3">What PM can find and use.</p>
        <Explain title="What are connectors?">
          <p>
            Connect your accounts and folders so PM can find and use what’s in them. You set up a
            provider’s sign-in once and all its services share it.
          </p>
          <p>
            Each connection is made and removed on its own. A calendar account starts with all its
            calendars ticked; untick any you don’t want.
          </p>
          <p>Passwords and sign-in tokens are kept only in your keychain.</p>
        </Explain>
      </div>

      <JoinedVaultBanner />

      <ConnectorList />

      <IndexingSpeedControl value={indexingSpeed} onChange={onChangeIndexingSpeed} />
    </div>
  );
}

/** The blocks each row waits to hear from before the list is put in order. */
const PARTS = {
  google: ["google-calendar", "google-contacts", "google-drive", "google-mail"],
  microsoft: ["microsoft-drive", "microsoft-calendar", "microsoft-contacts", "microsoft-mail"],
  apple: ["apple-accounts", "apple-links"],
  device: ["folders"],
  links: ["links"],
} as const;

type RowKey = keyof typeof PARTS;
const ROWS = Object.keys(PARTS) as RowKey[];

function ConnectorList() {
  const [said, setSaid] = useState<Record<string, ConnectorSummary>>({});
  const report = useCallback((key: string, summary: ConnectorSummary) => {
    setSaid((all) => ({ ...all, [key]: summary }));
  }, []);

  const state = (row: RowKey): RowState => rowState(PARTS[row].map((k) => said[k]));
  // Connected rows go first, once, when everything has been read: a row that jumps while someone is
  // using it (they have just connected it) would take the keyboard with it.
  const [order, setOrder] = useState<RowKey[]>(ROWS);
  const [sorted, setSorted] = useState(false);
  const allRead = ROWS.every((r) => PARTS[r].every((k) => k in said));
  if (allRead && !sorted) {
    setSorted(true);
    setOrder(
      [...ROWS].sort(
        (a, b) =>
          Number((state(b)?.names.length ?? 0) > 0) - Number((state(a)?.names.length ?? 0) > 0),
      ),
    );
  }

  // Putting the rows in order can move what a deep link has just scrolled to.
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (sorted) list.current?.querySelector(".pm-locate")?.scrollIntoView?.({ block: "start" });
  }, [sorted]);

  const rows: Record<RowKey, ReactNode> = {
    google: <GoogleProvider state={state("google")} />,
    microsoft: <MicrosoftProvider state={state("microsoft")} />,
    apple: <AppleProvider state={state("apple")} />,
    device: <ThisDevice state={state("device")} />,
    links: <CalendarSubscriptions state={state("links")} />,
  };

  return (
    <ConnectorSummaryContext value={report}>
      <div ref={list}>
        <Card className="pm-set-rowlist mt-4 divide-y divide-rule px-4">
          {order.map((row) => (
            <div key={row}>{rows[row]}</div>
          ))}
        </Card>
      </div>
    </ConnectorSummaryContext>
  );
}

/** A dismissible one-time note after joining a shared vault (issue #337): the connectors
 *  listed were connected by the vault's owner, so they show "unreachable" on this account
 *  until reconnected with this account's own sign-ins (tokens are per-Windows-user by
 *  design). Keyed on the per-user `pm:justJoinedVault` flag the join flow sets, so it can
 *  never appear on the owner's side; Dismiss clears the flag for good. */
function JoinedVaultBanner() {
  const [visible, setVisible] = useState(justJoinedVault);
  if (!visible) return null;
  return (
    <div
      className="mt-3 flex items-start justify-between gap-3 rounded-[var(--radius)] px-3 py-2"
      style={{ background: "color-mix(in oklab, var(--st-look) 12%, transparent)" }}
    >
      <p className="text-xs text-ink3">
        <span className="font-medium text-ink2">Joined a shared vault?</span> The vault’s owner
        connected these accounts, so they show as unreachable for you. Press Connect with the same
        account to use them as yourself. What’s already indexed stays findable, and folders on the
        owner’s account stay theirs.
      </p>
      <Button
        variant="tertiary"
        className="shrink-0"
        onClick={() => {
          clearJustJoinedVault();
          setVisible(false);
        }}
      >
        Dismiss
      </Button>
    </div>
  );
}

/** Folders on this computer — no provider and no sign-in. */
function ThisDevice({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title="Folders on this computer"
      id={CONNECTOR_ANCHORS.device}
      namesAreEnough
      foldName="This device"
      brings="Files in the folders you choose"
      icon={<FolderGlyph />}
      state={state}
    >
      <LocalFolderConnection />
    </ConnectorRow>
  );
}

/**
 * The **Google** row: the one BYO Google client (shared by Calendar, Contacts, Drive and Gmail)
 * set up once at the top, the "more than one account?" guidance beside it, then each Google service.
 *
 * The shared client is **provider-level** (`google::has_client()` — a single global flag), so this
 * row owns the `configured` flag (read from `drive_status`, which carries that flag) and renders
 * {@link GoogleCredentialBlock} once. Saving/clearing it bumps `signal`, which the child services
 * watch (via their `refreshSignal` prop) to refetch — so their connect buttons / account lists track
 * the new client state without each embedding its own copy of the setup block.
 */
function GoogleProvider({ state }: { state: RowState }) {
  const [configured, setConfigured] = useState(false);
  const [signal, setSignal] = useState(0);
  // The last Google disconnect's "PM kept its access because…" note. Held here, not in either section,
  // because the services share one grant: an action in any must replace the other's note.
  const [grantOutcome, setGrantOutcome] = useState<GoogleGrantOutcome | null>(null);

  const refreshConfigured = useCallback(async () => {
    try {
      // drive_status carries the provider-level `google::has_client()` flag; reading it here avoids a
      // dedicated command while keeping the shared sign-in block's source of truth in one place.
      const s = await driveStatus();
      setConfigured(s.oauth_client_configured);
    } catch {
      // The child connectors surface their own errors; a failed flag read just leaves setup showing.
    }
  }, []);

  useEffect(() => {
    void refreshConfigured();
  }, [refreshConfigured]);

  const onClientChange = useCallback(async () => {
    await refreshConfigured();
    setSignal((n) => n + 1);
  }, [refreshConfigured]);

  return (
    <ConnectorRow
      title="Google"
      id={CONNECTOR_ANCHORS.google}
      brings="Calendar, Contacts, Drive and Gmail"
      icon={<CalendarGlyph />}
      state={state}
    >
      <GoogleCredentialBlock configured={configured} onChange={onClientChange} />
      {configured && <GoogleMultiAccountHelp />}
      <Divider />
      <CalendarConnection
        provider="google"
        refreshSignal={signal}
        grantOutcome={grantOutcome}
        onGrantOutcome={setGrantOutcome}
      />
      <Divider />
      <ContactsConnection
        configured={configured}
        refreshSignal={signal}
        grantOutcome={grantOutcome}
        onGrantOutcome={setGrantOutcome}
      />
      <Divider />
      <CloudDriveConnection
        provider="google"
        refreshSignal={signal}
        grantOutcome={grantOutcome}
        onGrantOutcome={setGrantOutcome}
      />
      <Divider />
      <GoogleMailConnection
        configured={configured}
        refreshSignal={signal}
        grantOutcome={grantOutcome}
        onGrantOutcome={setGrantOutcome}
      />
    </ConnectorRow>
  );
}

/**
 * The **Microsoft** row — mirrors {@link GoogleProvider}. The shared Microsoft client is a public
 * client (just a client ID, no secret); reads the provider-level `configured` flag from
 * `onedrive_status` and lifts {@link MicrosoftCredentialBlock} above its services.
 */
function MicrosoftProvider({ state }: { state: RowState }) {
  const [configured, setConfigured] = useState(false);
  const [signal, setSignal] = useState(0);

  const refreshConfigured = useCallback(async () => {
    try {
      const s = await oneDriveStatus();
      setConfigured(s.oauth_client_configured);
    } catch {
      // OneDrive surfaces its own errors; a failed flag read just leaves setup showing.
    }
  }, []);

  useEffect(() => {
    void refreshConfigured();
  }, [refreshConfigured]);

  const onClientChange = useCallback(async () => {
    await refreshConfigured();
    setSignal((n) => n + 1);
  }, [refreshConfigured]);

  return (
    <ConnectorRow
      title="Microsoft"
      id={CONNECTOR_ANCHORS.microsoft}
      brings="OneDrive, Outlook Calendar, Contacts and Mail"
      icon={<CloudGlyph />}
      state={state}
    >
      <MicrosoftCredentialBlock configured={configured} onChange={onClientChange} />
      <Divider />
      <CloudDriveConnection provider="microsoft" refreshSignal={signal} />
      <Divider />
      <CalendarConnection provider="microsoft" refreshSignal={signal} />
      <Divider />
      <OutlookContactsConnection configured={configured} refreshSignal={signal} />
      <Divider />
      <OutlookMailConnection configured={configured} refreshSignal={signal} />
    </ConnectorRow>
  );
}

/** The **Apple (iCloud)** row: the Apple accounts linked with an app-specific password (calendars
 *  and contacts), and below them the public-link calendar, the option that needs no password. The
 *  fold is stored under "Apple", its name before iCloud joined it. */
function AppleProvider({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title="Apple (iCloud)"
      foldName="Apple"
      id={CONNECTOR_ANCHORS.apple}
      brings="Calendar, Contacts and Mail"
      icon={<PersonGlyph />}
      state={state}
    >
      <AppleAccountConnection />
      <Divider />
      <IcsFeedSubscription provider="apple" />
      <Divider />
      <ComingSoonRow name="iCloud Drive" />
    </ConnectorRow>
  );
}

/** Provider-agnostic calendar links (iCal) — no sign-in, no provider account, works even under
 *  Advanced Protection. */
function CalendarSubscriptions({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title="Calendar subscriptions"
      id={CONNECTOR_ANCHORS.links}
      namesAreEnough
      brings="Any calendar by its private link"
      icon={<LinkGlyph />}
      state={state}
    >
      <IcsFeedSubscription />
    </ConnectorRow>
  );
}

/**
 * The provider-level "more than one Google account?" guidance. It sits in the Google row (not buried
 * inside Drive), so a user looking to connect a second account finds it whatever they came for. Reuses
 * the same facts as the setup guide: reuse the one project, add each account as a Test user, then the
 * account chooser does the rest (PM forces it — see `google::build_auth_url`).
 */
function GoogleMultiAccountHelp() {
  const link = "text-accent-text underline hover:brightness-110";
  const audience = "https://console.cloud.google.com/auth/audience";
  return (
    <SectionInfo
      title="Using more than one Google account?"
      helpId="connectors-google-multiaccount"
    >
      <p>You don’t need a new project or new credentials: every account uses the ones you saved.</p>
      <p>
        The exception is a project you made as <span className="text-ink2">Personal</span>, which
        only lets in the account that made it. Give the other account a project of its own, with{" "}
        <span className="text-ink2">“Advanced Protection account? Use its own project”</span> under
        Drive, Calendar or Gmail.
      </p>
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>
          Allow the account in Google Cloud. If your app is still in{" "}
          <span className="text-ink2">Testing</span> mode, add the account’s email under{" "}
          <a href={audience} target="_blank" rel="noreferrer" className={link}>
            Audience → Test users
          </a>{" "}
          (<span className="text-ink2">+ Add users</span>).
        </li>
        <li>
          Add it in PM with <span className="text-ink2">Add another account</span> under Calendar or
          Drive, or <span className="text-ink2">Link another</span> under Gmail. Google shows its
          account chooser, so pick the <em>different</em> account. Each account is independent.
        </li>
      </ol>
      <p>
        Testing mode signs accounts out after <span className="text-ink2">7 days</span>. For a
        connection that lasts, use <span className="text-ink2">Publish app</span> on the same{" "}
        <a href={audience} target="_blank" rel="noreferrer" className={link}>
          Audience
        </a>{" "}
        page instead: there is no test-user list to keep and no 7-day expiry. The “unverified app”
        screen is expected with your own app; continue past it.
      </p>
      <p>
        If you’d rather keep accounts fully apart, you can make a second Google Cloud project with
        its own credentials. For most people one project is simpler.
      </p>
    </SectionInfo>
  );
}

/**
 * The **Indexing speed** control: how hard PM works the machine while indexing Drive files and
 * imports. The setting is re-read mid-run, so a switch applies to the very next file.
 */
function IndexingSpeedControl({
  value,
  onChange,
}: {
  value: "fast" | "gentle";
  onChange: (speed: "fast" | "gentle") => void;
}) {
  return (
    <Card
      id={CONNECTOR_ANCHORS.speed}
      data-settings-section
      className="mt-4 px-4 py-3"
      data-help="settings-indexing-speed"
    >
      <SettingRow
        label="Indexing speed"
        emphasis="strong"
        spacing="none"
        explain={
          <Explain title="What do Fast and Gentle do?">
            <p>
              This sets how hard PM works your computer while it indexes Drive files and imports.
              Calendars are tiny and always sync at full speed.
            </p>
            <p>
              <span className="font-medium text-ink">Fast</span> uses as much processor and memory
              as it needs. Best on a capable computer, or when you just want it done.
            </p>
            <p>
              <span className="font-medium text-ink">Gentle</span> pauses briefly between files and
              works in smaller batches, so your computer stays responsive. Best for slower or
              low-memory computers. Indexing takes longer.
            </p>
            <p>A change applies straight away, even partway through a sync.</p>
          </Explain>
        }
      >
        {(a11y) => (
          <SegmentedControl
            {...a11y}
            className="shrink-0"
            value={value}
            onChange={(v) => onChange(v as "fast" | "gentle")}
            options={[
              { value: "fast", label: "Fast" },
              { value: "gentle", label: "Gentle" },
            ]}
          />
        )}
      </SettingRow>
    </Card>
  );
}

function Divider() {
  return <div className="my-4 border-t border-rule" />;
}

/** A visible-but-disabled placeholder for a not-yet-built connection. */
function ComingSoonRow({ name }: { name: string }) {
  return (
    <div className="flex items-center justify-between gap-2 py-1" aria-disabled="true">
      <span className="text-sm text-ink3">{name}</span>
      <span className="shrink-0 text-xs text-ink3">Coming later</span>
    </div>
  );
}

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}
const CalendarGlyph = () => (
  <Glyph>
    <path d="M4 6h16v15H4zM4 11h16M8 3v4M16 3v4" />
  </Glyph>
);
const CloudGlyph = () => (
  <Glyph>
    <path d="M7 19a5 5 0 0 1-.5-10A6 6 0 0 1 18 10.5 4.3 4.3 0 0 1 17.5 19z" />
  </Glyph>
);
const PersonGlyph = () => (
  <Glyph>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21c1-4 4-6 8-6s7 2 8 6" />
  </Glyph>
);
const FolderGlyph = () => (
  <Glyph>
    <path d="M3 6h6l2 3h10v10H3z" />
  </Glyph>
);
const LinkGlyph = () => (
  <Glyph>
    <path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1" />
  </Glyph>
);
