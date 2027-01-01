// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  useConnectorGrouping,
  writeConnectorGrouping,
  type ConnectorGrouping,
} from "../lib/connectorGrouping";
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
import { GoogleLiveSearch } from "./GoogleLiveSearch";
import { GoogleHealthConnection } from "./GoogleHealthConnection";
import { HealthFiles } from "./HealthFiles";
import { GoogleMailConnection } from "./GoogleMailConnection";
import { NotionConnection } from "./NotionConnection";
import { MicrosoftCredentialBlock } from "./MicrosoftCredentialBlock";
import { ICloudDriveConnection } from "./ICloudDriveConnection";
import { OutlookContactsConnection } from "./OutlookContactsConnection";
import { OutlookMailConnection } from "./OutlookMailConnection";
import { ServerMailConnection } from "./ServerMailConnection";
import { IcsFeedSubscription } from "./IcsFeedSubscription";
import { ConnectorRow } from "./ConnectorRow";
import { AccountBoard, type BoardService } from "./connectors/AccountBoard";
import { EverythingHere } from "./connectors/Everything";
import { KindBoard } from "./connectors/KindBoard";
import { SignInContext } from "./connectors/ServiceParts";
import { SyncAllButton, SyncProgressLine } from "./connectors/SyncAll";
import {
  CalendarGlyph,
  CloudGlyph,
  FilesGlyph,
  FolderGlyph,
  HealthGlyph,
  LinkGlyph,
  PageGlyph,
  MailGlyph,
  PeopleGlyph,
  KeyGlyph,
  PersonGlyph,
} from "./connectors/serviceIcons";
import {
  ConnectorSummaryContext,
  rowState,
  type ConnectorSummary,
  type RowState,
} from "./connectorSummary";
import { say, sayWith } from "../kit/lib/words";

/**
 * The **Connectors** hub (Stage 3, §8.1) — where external accounts are connected so the Archivist
 * can index them, and where the read-only calendar lives.
 *
 * One short list, a row each for Google, Microsoft, Apple, folders on this computer and calendar
 * links, or, at the switch over it, for calendars, contacts, files and email; a row opens in place to its
 * details, and connected rows come first. The button beside the switch syncs everything. A provider's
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
  const by = useConnectorGrouping();
  // What the blocks say of themselves. Sorted another way they are other blocks, and speak again.
  const [said, setSaid] = useState<{ by: ConnectorGrouping; parts: Said }>({ by, parts: {} });
  const report = useCallback(
    (key: string, summary: ConnectorSummary) => {
      setSaid((was) => ({ by, parts: { ...(was.by === by ? was.parts : {}), [key]: summary } }));
    },
    [by],
  );
  const parts = said.by === by ? said.parts : {};

  return (
    <div data-help="settings-connectors">
      {/* The page's heading is Settings' own. */}
      <div className="conn-top">
        <div className="flex items-center gap-1">
          <p className="text-sm text-ink3">{say("What PM can find and use.")}</p>
          <Explain title={say("What are connectors?")}>
            <p>
              {say(
                "Connect your accounts and folders so PM can find and use what’s in them. You set up a provider’s sign-in once and all its services share it.",
              )}
            </p>
            <p>
              {say(
                "Each connection is made and removed on its own. A calendar account starts with all its calendars ticked; untick any you don’t want.",
              )}
            </p>
            <p>
              {say(
                "PM keeps everything up to date by itself. Sync everything does it now: calendars, contacts, email and files at the same time, and one account after another in each.",
              )}
            </p>
            <p>{say("Passwords and sign-in tokens are kept only in your keychain.")}</p>
          </Explain>
        </div>
        <div className="conn-top-actions">
          <SegmentedControl
            ariaLabel={say("Sort connectors")}
            value={by}
            onChange={writeConnectorGrouping}
            options={[
              { value: "company", label: say("By company") },
              { value: "kind", label: say("By kind") },
            ]}
          />
          <SyncAllButton items={Object.values(parts).flatMap((p) => p.syncs ?? [])} />
        </div>
      </div>
      <SyncProgressLine />

      <JoinedVaultBanner />

      <ConnectorSummaryContext value={report}>
        {by === "company" ? <ByCompany said={parts} /> : <ByKind said={parts} />}
      </ConnectorSummaryContext>

      <IndexingSpeedControl value={indexingSpeed} onChange={onChangeIndexingSpeed} />
    </div>
  );
}

type Said = Record<string, ConnectorSummary>;

interface Row {
  key: string;
  /** The blocks it waits to hear from before the list is put in order. */
  parts: readonly string[];
  draw: (state: RowState) => ReactNode;
}

function ByCompany({ said }: { said: Said }) {
  return (
    <ConnectorList
      said={said}
      rows={[
        {
          key: "google",
          parts: [
            "google-calendar",
            "google-contacts",
            "google-drive",
            "google-mail",
            "google-health",
          ],
          draw: (state) => <GoogleProvider state={state} />,
        },
        {
          key: "microsoft",
          parts: ["microsoft-drive", "microsoft-calendar", "microsoft-contacts", "microsoft-mail"],
          draw: (state) => <MicrosoftProvider state={state} />,
        },
        {
          key: "apple",
          parts: ["apple-accounts", "apple-links", "apple-drive"],
          draw: (state) => <AppleProvider state={state} />,
        },
        { key: "mail", parts: ["server-mail"], draw: (state) => <OtherEmail state={state} /> },
        {
          key: "health-files",
          parts: ["health-files"],
          draw: (state) => <FromHealthFiles state={state} />,
        },
        { key: "notion", parts: ["notion"], draw: (state) => <FromNotion state={state} /> },
        { key: "device", parts: ["folders"], draw: (state) => <ThisDevice state={state} /> },
        {
          key: "links",
          parts: ["links"],
          draw: (state) => <CalendarSubscriptions state={state} />,
        },
      ]}
    />
  );
}

/** The same blocks sorted by what they bring. The two sign-ins that need setting up serve several kinds,
 *  so they have a row of their own, and stand in for "Connect" wherever one is still missing. */
function ByKind({ said }: { said: Said }) {
  const google = useGoogleClient();
  const microsoft = useMicrosoftClient();
  const grants = { grantOutcome: google.grantOutcome, onGrantOutcome: google.setGrantOutcome };
  const signIns = [google.configured && "Google", microsoft.configured && "Microsoft"].filter(
    (n): n is string => n !== false,
  );

  return (
    <SignInContext
      value={{
        Google: <GoogleCredentialBlock configured={false} onChange={google.onClientChange} />,
        Microsoft: (
          <MicrosoftCredentialBlock configured={false} onChange={microsoft.onClientChange} />
        ),
      }}
    >
      <ConnectorList
        said={said}
        rows={[
          {
            key: "calendars",
            parts: ["google-calendar", "microsoft-calendar", "apple-calendar", "links"],
            draw: (state) => (
              <ConnectorRow
                title={say("Calendar")}
                foldName={say("Kind: calendar")}
                id={CONNECTOR_ANCHORS.calendars}
                brings={say("Google, Outlook, iCloud and calendar links")}
                icon={<CalendarGlyph />}
                state={state}
              >
                <KindBoard
                  service="calendar"
                  icon={<CalendarGlyph />}
                  sources={[
                    {
                      company: "Google",
                      name: "Google Calendar",
                      helpId: "settings-calendar-google",
                      block: (
                        <CalendarConnection
                          provider="google"
                          refreshSignal={google.signal}
                          {...grants}
                        />
                      ),
                    },
                    {
                      company: "Microsoft",
                      name: say("Outlook Calendar"),
                      helpId: "settings-calendar-microsoft",
                      block: (
                        <CalendarConnection provider="microsoft" refreshSignal={microsoft.signal} />
                      ),
                    },
                    {
                      company: "Apple",
                      name: say("iCloud Calendar"),
                      helpId: "settings-apple-calendar",
                      block: <AppleAccountConnection only="calendar" />,
                    },
                  ]}
                />
                <Divider />
                <div id={CONNECTOR_ANCHORS.links}>
                  <IcsFeedSubscription every />
                </div>
              </ConnectorRow>
            ),
          },
          {
            key: "people",
            parts: ["google-contacts", "microsoft-contacts", "apple-contacts"],
            draw: (state) => (
              <ConnectorRow
                title={say("Contacts")}
                foldName={say("Kind: contacts")}
                id={CONNECTOR_ANCHORS.people}
                brings={say("Google, Outlook and iCloud")}
                icon={<PeopleGlyph />}
                state={state}
              >
                <KindBoard
                  service="contacts"
                  icon={<PeopleGlyph />}
                  sources={[
                    {
                      company: "Google",
                      name: "Google Contacts",
                      helpId: "settings-contacts",
                      anchor: CONNECTOR_ANCHORS.googleContacts,
                      block: (
                        <ContactsConnection
                          configured={google.configured}
                          refreshSignal={google.signal}
                          {...grants}
                        />
                      ),
                    },
                    {
                      company: "Microsoft",
                      name: say("Outlook Contacts"),
                      helpId: "settings-outlook-contacts",
                      anchor: CONNECTOR_ANCHORS.outlookContacts,
                      block: (
                        <OutlookContactsConnection
                          configured={microsoft.configured}
                          refreshSignal={microsoft.signal}
                        />
                      ),
                    },
                    {
                      company: "Apple",
                      name: say("iCloud Contacts"),
                      helpId: "settings-apple-contacts",
                      anchor: CONNECTOR_ANCHORS.appleContacts,
                      block: <AppleAccountConnection only="contacts" />,
                    },
                  ]}
                />
              </ConnectorRow>
            ),
          },
          {
            key: "files",
            // iCloud Drive is one of the folders.
            parts: ["google-drive", "microsoft-drive", "folders", "notion"],
            draw: (state) => (
              <ConnectorRow
                title={say("Files and cloud storage")}
                foldName={say("Kind: files")}
                id={CONNECTOR_ANCHORS.files}
                brings={say("Drive, OneDrive, iCloud Drive, Notion and folders")}
                icon={<FilesGlyph />}
                state={state}
              >
                <KindBoard
                  service="drive"
                  icon={<FilesGlyph />}
                  sources={[
                    {
                      company: "Google",
                      name: "Google Drive",
                      helpId: "settings-drive",
                      block: (
                        <CloudDriveConnection
                          provider="google"
                          refreshSignal={google.signal}
                          {...grants}
                        />
                      ),
                    },
                    {
                      company: "Microsoft",
                      name: "OneDrive",
                      helpId: "settings-onedrive",
                      block: (
                        <CloudDriveConnection
                          provider="microsoft"
                          refreshSignal={microsoft.signal}
                        />
                      ),
                    },
                  ]}
                />
                <Divider />
                <div id={CONNECTOR_ANCHORS.device}>
                  <LocalFolderConnection />
                </div>
                <Divider />
                <ICloudDriveConnection listedAbove />
                <Divider />
                <div id={CONNECTOR_ANCHORS.notion}>
                  <NotionConnection />
                </div>
              </ConnectorRow>
            ),
          },
          {
            key: "mail",
            parts: ["google-mail", "microsoft-mail", "apple-mail", "server-mail"],
            draw: (state) => (
              <ConnectorRow
                title={say("Email")}
                foldName={say("Kind: email")}
                id={CONNECTOR_ANCHORS.mail}
                brings={say("Gmail, Outlook, iCloud Mail and others")}
                icon={<MailGlyph />}
                state={state}
              >
                <KindBoard
                  service="mail"
                  icon={<MailGlyph />}
                  sources={[
                    {
                      company: "Google",
                      name: "Gmail",
                      helpId: "settings-gmail",
                      anchor: CONNECTOR_ANCHORS.googleMail,
                      block: (
                        <GoogleMailConnection
                          configured={google.configured}
                          refreshSignal={google.signal}
                          {...grants}
                        />
                      ),
                    },
                    {
                      company: "Microsoft",
                      name: say("Outlook Mail"),
                      helpId: "settings-outlook-mail",
                      anchor: CONNECTOR_ANCHORS.microsoftMail,
                      block: (
                        <OutlookMailConnection
                          configured={microsoft.configured}
                          refreshSignal={microsoft.signal}
                        />
                      ),
                    },
                    {
                      company: "Apple",
                      name: say("iCloud Mail"),
                      helpId: "settings-apple-mail",
                      anchor: CONNECTOR_ANCHORS.appleMail,
                      block: <AppleAccountConnection only="mail" />,
                    },
                    {
                      company: say("Other"),
                      name: say("Another provider"),
                      helpId: "settings-server-mail",
                      anchor: CONNECTOR_ANCHORS.otherMail,
                      block: <ServerMailConnection />,
                    },
                  ]}
                />
              </ConnectorRow>
            ),
          },
          {
            key: "health",
            parts: ["google-health", "health-files"],
            draw: (state) => (
              <ConnectorRow
                title={say("Health")}
                foldName={say("Kind: health")}
                id={CONNECTOR_ANCHORS.health}
                brings={say("Google Health, Fitbit, Strava and Whoop")}
                icon={<HealthGlyph />}
                state={state}
              >
                <KindBoard
                  service="health"
                  icon={<HealthGlyph />}
                  sources={[
                    {
                      company: "Google",
                      name: "Google Health",
                      helpId: "settings-google-health",
                      anchor: CONNECTOR_ANCHORS.googleHealth,
                      block: (
                        <GoogleHealthConnection
                          configured={google.configured}
                          refreshSignal={google.signal}
                          {...grants}
                        />
                      ),
                    },
                    {
                      company: say("Files"),
                      name: say("Strava, Whoop or Fitbit file"),
                      helpId: "settings-health-files",
                      anchor: CONNECTOR_ANCHORS.healthFiles,
                      block: <HealthFiles />,
                    },
                  ]}
                />
              </ConnectorRow>
            ),
          },
          {
            key: "signIns",
            parts: [],
            draw: () => (
              <ConnectorRow
                title={say("Google and Microsoft sign-in")}
                foldName="Kind: sign-ins"
                id={CONNECTOR_ANCHORS.signIns}
                brings={say("Set up once, and link everything at once")}
                icon={<KeyGlyph />}
                state={{ names: signIns, attention: "", syncing: false, syncs: [], lastSync: null }}
              >
                <div id={CONNECTOR_ANCHORS.google}>
                  <GoogleCredentialBlock
                    configured={google.configured}
                    onChange={google.onClientChange}
                  />
                  {google.configured && (
                    <>
                      <EverythingHere
                        company="Google"
                        signal={google.signal}
                        onLinked={google.onClientChange}
                      />
                      <GoogleMultiAccountHelp />
                    </>
                  )}
                </div>
                <Divider />
                <div id={CONNECTOR_ANCHORS.microsoft}>
                  <MicrosoftCredentialBlock
                    configured={microsoft.configured}
                    onChange={microsoft.onClientChange}
                  />
                  {microsoft.configured && (
                    <EverythingHere
                      company="Microsoft"
                      signal={microsoft.signal}
                      onLinked={microsoft.onClientChange}
                    />
                  )}
                </div>
                <Divider />
                <p id={CONNECTOR_ANCHORS.apple} className="text-xs text-ink3">
                  {say(
                    "Apple needs nothing set up here: each account signs in with a password you make for PM, when you add its calendar, contacts or mail above.",
                  )}
                </p>
              </ConnectorRow>
            ),
          },
        ]}
      />
    </SignInContext>
  );
}

function ConnectorList({ rows, said }: { rows: Row[]; said: Said }) {
  const state = (row: Row): RowState => rowState(row.parts.map((k) => said[k]));
  // Connected rows go first, once, when everything has been read: a row that jumps while someone is
  // using it (they have just connected it) would take the keyboard with it.
  const [order, setOrder] = useState<string[] | null>(null);
  if (order === null && rows.every((r) => r.parts.every((k) => k in said))) {
    const connected = (r: Row) => Number((state(r)?.names.length ?? 0) > 0);
    // One that waits for no block isn't a connection: it keeps its place at the end.
    const sorted = rows
      .filter((r) => r.parts.length > 0)
      .sort((a, b) => connected(b) - connected(a));
    setOrder([...sorted, ...rows.filter((r) => r.parts.length === 0)].map((r) => r.key));
  }
  const inOrder = order
    ? [...rows].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
    : rows;

  // Putting the rows in order can move what a deep link has just scrolled to.
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (order) list.current?.querySelector(".pm-locate")?.scrollIntoView?.({ block: "start" });
  }, [order]);

  return (
    <div ref={list}>
      <Card className="pm-set-rowlist mt-4 divide-y divide-rule px-4">
        {inOrder.map((row) => (
          <div key={row.key}>{row.draw(state(row))}</div>
        ))}
      </Card>
    </div>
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
        {sayWith(
          "<span>Joined a shared vault?</span> The vault’s owner connected these accounts, so they show as unreachable for you. Press Connect with the same account to use them as yourself. What’s already indexed stays findable, and folders on the owner’s account stay theirs.",
          { span: (c) => <span className="font-medium text-ink2">{c}</span> },
        )}
      </p>
      <Button
        variant="tertiary"
        className="shrink-0"
        onClick={() => {
          clearJustJoinedVault();
          setVisible(false);
        }}
      >
        {say("Dismiss")}
      </Button>
    </div>
  );
}

/** Folders on this computer — no provider and no sign-in. */
function ThisDevice({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title={say("Folders on this computer")}
      id={CONNECTOR_ANCHORS.device}
      namesAreEnough
      foldName={say("This device")}
      brings={say("Files in the folders you choose")}
      icon={<FolderGlyph />}
      state={state}
    >
      <LocalFolderConnection />
    </ConnectorRow>
  );
}

const GOOGLE_SERVICES: BoardService[] = [
  {
    key: "calendar",
    name: say("Calendar"),
    icon: <CalendarGlyph />,
    helpId: "settings-calendar-google",
  },
  {
    key: "contacts",
    name: say("Contacts"),
    icon: <PeopleGlyph />,
    helpId: "settings-contacts",
    anchor: CONNECTOR_ANCHORS.googleContacts,
  },
  { key: "drive", name: say("Drive"), icon: <FilesGlyph />, helpId: "settings-drive" },
  {
    key: "mail",
    name: "Gmail",
    icon: <MailGlyph />,
    helpId: "settings-gmail",
    anchor: CONNECTOR_ANCHORS.googleMail,
  },
  {
    key: "health",
    name: say("Health"),
    icon: <HealthGlyph />,
    helpId: "settings-google-health",
    anchor: CONNECTOR_ANCHORS.googleHealth,
  },
];

const MICROSOFT_SERVICES: BoardService[] = [
  {
    key: "calendar",
    name: say("Calendar"),
    icon: <CalendarGlyph />,
    helpId: "settings-calendar-microsoft",
  },
  {
    key: "contacts",
    name: say("Contacts"),
    icon: <PeopleGlyph />,
    helpId: "settings-outlook-contacts",
    anchor: CONNECTOR_ANCHORS.outlookContacts,
  },
  { key: "drive", name: "OneDrive", icon: <FilesGlyph />, helpId: "settings-onedrive" },
  {
    key: "mail",
    name: say("Mail"),
    icon: <MailGlyph />,
    helpId: "settings-outlook-mail",
    anchor: CONNECTOR_ANCHORS.microsoftMail,
  },
];

/** The one Google sign-in every Google service shares: whether it is set up, and what its services have to
 *  be told (`signal` goes up when it is saved or cleared). */
function useGoogleClient() {
  const [configured, setConfigured] = useState(useLastRead("sign-in.google", false));
  useKeepRead("sign-in.google", configured);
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

  return { configured, signal, onClientChange, grantOutcome, setGrantOutcome };
}

/** The same for Microsoft, whose client is public: an ID, no secret. */
function useMicrosoftClient() {
  const [configured, setConfigured] = useState(useLastRead("sign-in.microsoft", false));
  useKeepRead("sign-in.microsoft", configured);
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

  return { configured, signal, onClientChange };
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
  const { configured, signal, onClientChange, grantOutcome, setGrantOutcome } = useGoogleClient();

  return (
    <ConnectorRow
      title="Google"
      id={CONNECTOR_ANCHORS.google}
      brings={say("Calendar, Contacts, Drive, Gmail and Health")}
      icon={<CalendarGlyph />}
      state={state}
    >
      {!configured && <GoogleCredentialBlock configured={false} onChange={onClientChange} />}
      <AccountBoard
        company="Google"
        services={GOOGLE_SERVICES}
        configured={configured}
        onLinked={onClientChange}
      >
        <CalendarConnection
          provider="google"
          refreshSignal={signal}
          grantOutcome={grantOutcome}
          onGrantOutcome={setGrantOutcome}
        />
        <ContactsConnection
          configured={configured}
          refreshSignal={signal}
          grantOutcome={grantOutcome}
          onGrantOutcome={setGrantOutcome}
        />
        <CloudDriveConnection
          provider="google"
          refreshSignal={signal}
          grantOutcome={grantOutcome}
          onGrantOutcome={setGrantOutcome}
        />
        <GoogleMailConnection
          configured={configured}
          refreshSignal={signal}
          grantOutcome={grantOutcome}
          onGrantOutcome={setGrantOutcome}
        />
        <GoogleHealthConnection
          configured={configured}
          refreshSignal={signal}
          grantOutcome={grantOutcome}
          onGrantOutcome={setGrantOutcome}
        />
      </AccountBoard>
      {configured && (
        <div className="conn-below">
          <GoogleMultiAccountHelp />
          <GoogleCredentialBlock configured onChange={onClientChange} />
        </div>
      )}
      <div className="conn-below">
        <GoogleLiveSearch grantOutcome={grantOutcome} onGrantOutcome={setGrantOutcome} />
      </div>
    </ConnectorRow>
  );
}

/**
 * The **Microsoft** row — mirrors {@link GoogleProvider}. The shared Microsoft client is a public
 * client (just a client ID, no secret); reads the provider-level `configured` flag from
 * `onedrive_status` and lifts {@link MicrosoftCredentialBlock} above its services.
 */
function MicrosoftProvider({ state }: { state: RowState }) {
  const { configured, signal, onClientChange } = useMicrosoftClient();

  return (
    <ConnectorRow
      title="Microsoft"
      id={CONNECTOR_ANCHORS.microsoft}
      brings={say("Calendar, Contacts, OneDrive and Mail")}
      icon={<CloudGlyph />}
      state={state}
    >
      {!configured && <MicrosoftCredentialBlock configured={false} onChange={onClientChange} />}
      <AccountBoard
        company="Microsoft"
        services={MICROSOFT_SERVICES}
        configured={configured}
        onLinked={onClientChange}
      >
        <CalendarConnection provider="microsoft" refreshSignal={signal} />
        <OutlookContactsConnection configured={configured} refreshSignal={signal} />
        <CloudDriveConnection provider="microsoft" refreshSignal={signal} />
        <OutlookMailConnection configured={configured} refreshSignal={signal} />
      </AccountBoard>
      {configured && (
        <div className="conn-below">
          <MicrosoftCredentialBlock configured onChange={onClientChange} />
        </div>
      )}
    </ConnectorRow>
  );
}

/** The **Apple (iCloud)** row: the Apple accounts linked with an app-specific password (calendars
 *  and contacts), and below them the public-link calendar and iCloud Drive, which need no password. The
 *  fold is stored under "Apple", its name before iCloud joined it. */
function AppleProvider({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title="Apple (iCloud)"
      foldName="Apple"
      id={CONNECTOR_ANCHORS.apple}
      brings={say("Calendar, Contacts, Mail and iCloud Drive")}
      icon={<PersonGlyph />}
      state={state}
    >
      <AppleAccountConnection />
      <Divider />
      <IcsFeedSubscription provider="apple" />
      <Divider />
      <ICloudDriveConnection />
    </ConnectorRow>
  );
}

/** Mail at any other provider, by its server and a password. */
function OtherEmail({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title={say("Other email")}
      id={CONNECTOR_ANCHORS.otherMail}
      namesAreEnough
      brings={say("Yahoo, Fastmail, work, school or your own domain")}
      icon={<MailGlyph />}
      state={state}
    >
      <ServerMailConnection />
    </ConnectorRow>
  );
}

/** The exports of services that let no app keep what it reads: a file, and no sign-in. */
function FromHealthFiles({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title={say("Health files")}
      id={CONNECTOR_ANCHORS.healthFiles}
      namesAreEnough
      brings={say("From Strava, Whoop, Fitbit and Google Fit")}
      icon={<HealthGlyph />}
      state={state}
    >
      <HealthFiles />
    </ConnectorRow>
  );
}

/** Pages and databases, brought over with a key that only reads. */
function FromNotion({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title="Notion"
      id={CONNECTOR_ANCHORS.notion}
      namesAreEnough
      brings={say("Your pages and databases, as documents")}
      icon={<PageGlyph />}
      state={state}
    >
      <NotionConnection />
    </ConnectorRow>
  );
}

/** Provider-agnostic calendar links (iCal) — no sign-in, no provider account, works even under
 *  Advanced Protection. */
function CalendarSubscriptions({ state }: { state: RowState }) {
  return (
    <ConnectorRow
      title={say("Calendar subscriptions")}
      id={CONNECTOR_ANCHORS.links}
      namesAreEnough
      brings={say("Any calendar by its private link")}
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
      title={say("Using more than one Google account?")}
      helpId="connectors-google-multiaccount"
    >
      <p>
        {say(
          "You don’t need a new project or new credentials: every account uses the ones you saved.",
        )}
      </p>
      <p>
        {sayWith(
          "The exception is a project you made as <span>Personal</span>, which only lets in the account that made it. Give the other account a project of its own, with <span2>“Advanced Protection account? Use its own project”</span2> under Drive, Calendar or Gmail.",
          {
            span: (c) => <span className="text-ink2">{c}</span>,
            span2: (c) => <span className="text-ink2">{c}</span>,
          },
        )}
      </p>
      <ol className="list-decimal space-y-1.5 pl-5">
        <li>
          {sayWith(
            "Allow the account in Google Cloud. If your app is still in <span>Testing</span> mode, add the account’s email under",
            { span: (c) => <span className="text-ink2">{c}</span> },
          )}{" "}
          <a href={audience} target="_blank" rel="noreferrer" className={link}>
            {say("Audience → Test users")}
          </a>{" "}
          (<span className="text-ink2">{say("+ Add users")}</span>).
        </li>
        <li>
          {sayWith(
            "Press <span>Add a Google account</span> above and pick what PM should get from it. Google shows its account chooser, so pick the <i>different</i> account. Each account is independent.",
            { span: (c) => <span className="text-ink2">{c}</span>, i: (c) => <em>{c}</em> },
          )}
        </li>
      </ol>
      <p>
        {sayWith(
          "Testing mode signs accounts out after <b>7 days</b>. For a connection that lasts, use <b>Publish app</b> on the same <page>Audience</page> page instead: there is no test-user list to keep and no 7-day expiry. The “unverified app” screen is expected with your own app; continue past it.",
          {
            b: (c) => <span className="text-ink2">{c}</span>,
            page: (c) => (
              <a href={audience} target="_blank" rel="noreferrer" className={link}>
                {c}
              </a>
            ),
          },
        )}
      </p>
      <p>
        {say(
          "If you’d rather keep accounts fully apart, you can make a second Google Cloud project with its own credentials. For most people one project is simpler.",
        )}
      </p>
    </SectionInfo>
  );
}

/**
 * The **Indexing speed** control: how hard PM works the machine while indexing Drive files and
 * imports. The setting is re-read mid-run, so a switch applies to the very next file.
 */
export function IndexingSpeedControl({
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
        label={say("Indexing speed")}
        emphasis="strong"
        spacing="none"
        explain={
          <Explain title={say("What do Fast and Gentle do?")}>
            <p>
              {say(
                "This sets how hard PM works your computer while it indexes Drive files and imports. Calendars and mail don’t wait for it: mail comes as fast as its provider allows.",
              )}
            </p>
            <p>
              {sayWith(
                "<span>Fast</span> uses as much processor and memory as it needs. Best on a capable computer, or when you just want it done.",
                { span: (c) => <span className="font-medium text-ink">{c}</span> },
              )}
            </p>
            <p>
              {sayWith(
                "<span>Gentle</span> pauses briefly between files and works in smaller batches, so your computer stays responsive. Best for slower or low-memory computers. Indexing takes longer.",
                { span: (c) => <span className="font-medium text-ink">{c}</span> },
              )}
            </p>
            <p>{say("A change applies straight away, even partway through a sync.")}</p>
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
              { value: "fast", label: say("Fast") },
              { value: "gentle", label: say("Gentle") },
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
