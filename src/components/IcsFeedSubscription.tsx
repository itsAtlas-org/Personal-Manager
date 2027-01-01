// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../lib/kept";
import {
  addIcsFeed,
  calendarOverview,
  listDuplicateFeeds,
  listIcsFeeds,
  onCalendarSynced,
  removeIcsFeed,
  setCalendarKind,
} from "../lib/ipc";
import type { CalendarOverview, EventKind, FeedDuplicate, IcsFeedInfo } from "../lib/types";
import { formatWhen } from "../lib/format";
import { subscribeUntilCleanup } from "../lib/subscribe";
import { syncItem, useSyncEnd, useSyncFailure } from "../lib/syncQueue";
import { useBusyRun } from "../lib/useBusyRun";
import { SyncButton } from "./connectors/SyncButton";
import { PartBar } from "./connectors/ServiceParts";
import { PageLink, SetupStep, SetupSteps } from "./connectors/SignInSetup";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  Input,
  SectionInfo,
  Select,
  tintedBadge,
} from "./ui";
import { newest, useConnectorSummary } from "./connectorSummary";
import { say, sayWith } from "../kit/lib/words";

/**
 * The **zero-auth calendar subscription**: paste a calendar's private "secret address in iCal format".
 * No sign-in, no Cloud project — works even on accounts under Advanced Protection.
 *
 * **Provider-parameterised.** With `provider` set (the Apple group) it manages just that provider's
 * subscriptions and tags new ones accordingly; with no `provider` (the general "Calendar
 * subscriptions" section) it manages every feed NOT owned by a dedicated provider group (i.e. not
 * Apple) and tags new ones `other`. The feed URLs are secret bearer links and never leave Rust (the
 * keychain holds them); only `{id,label,provider}` reach the UI.
 */
export function IcsFeedSubscription({
  provider,
  every = false,
}: {
  provider?: "apple";
  /** Every link, Apple's too: for a page that isn't sorted by company. */
  every?: boolean;
} = {}) {
  const scoped = provider != null;
  const [feeds, setFeeds] = useState<IcsFeedInfo[]>(useLastRead("feeds", []));
  useKeepRead("feeds", feeds);
  const [overview, setOverview] = useState<CalendarOverview | null>(useLastRead("calendars", null));
  useKeepRead("calendars", overview);
  const [feedLabel, setFeedLabel] = useState("");
  const [feedUrl, setFeedUrl] = useState("");
  const [showGuide, setShowGuide] = useState(false);
  const [adding, setAdding] = useState(false);
  const { busy, error: ownError, setError, run: runBusy } = useBusyRun();
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; label: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [f, o] = await Promise.all([listIcsFeeds(), calendarOverview()]);
      setFeeds(f);
      setOverview(o);
    } catch (e) {
      setError(String(e));
    }
    // setError is a stable useState setter (via useBusyRun) — listed to satisfy exhaustive-deps.
  }, [setError]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Which of these show what a linked iCloud calendar already shows. A hint: a failed read says
  // nothing. Read again as calendars sync, since turning iCloud on is done further up the page.
  const [duplicates, setDuplicates] = useState<FeedDuplicate[]>(
    useLastRead("feeds.duplicates", []),
  );
  useKeepRead("feeds.duplicates", duplicates);
  const findDuplicates = useCallback(() => {
    listDuplicateFeeds()
      .then((found) => setDuplicates(Array.isArray(found) ? found : []))
      .catch(() => {});
  }, []);
  useEffect(() => {
    findDuplicates();
    return subscribeUntilCleanup(() => onCalendarSynced(findDuplicates));
  }, [findDuplicates]);

  // Each action starts with a clean note line (the shared latch already clears the error).
  function run(label: string, fn: () => Promise<void>) {
    setNote(null);
    return runBusy(label, fn);
  }

  const addFeed = () =>
    run("add-feed", async () => {
      await addIcsFeed(feedLabel.trim(), feedUrl.trim(), provider ?? "other");
      setFeedLabel("");
      setFeedUrl("");
      setAdding(false);
      findDuplicates();
      await refresh();
      setNote(say("Calendar feed added and synced."));
    });

  const removeFeed = (id: string) =>
    run("remove-feed", async () => {
      await removeIcsFeed(id);
      findDuplicates();
      await refresh();
    });

  useSyncEnd("calendar", () => void refresh());

  // Type a subscribed calendar work/personal. A feed registers exactly ONE calendar whose id IS the
  // feed id (`calendar::register_feed_source`), so the feed row can carry the calendar's setting
  // directly — no separate calendar picker is needed for a subscription, and none would have
  // anything extra to show. Optimistic, like the OAuth list: the write is a local annotation, so
  // making the control wait on a round-trip would only make it feel broken.
  const setKind = (calendarId: string, kind: EventKind | null) =>
    run("kind", async () => {
      setOverview((o) =>
        o
          ? { ...o, calendars: o.calendars.map((c) => (c.id === calendarId ? { ...c, kind } : c)) }
          : o,
      );
      try {
        await setCalendarKind(calendarId, kind);
      } catch (e) {
        await refresh();
        throw e;
      }
    });

  // Scoped (Apple) shows just that provider's feeds; the general section shows everything NOT owned by
  // a dedicated provider group (Apple has its own), so each feed lives in exactly one place.
  const shown = scoped
    ? feeds.filter((f) => f.provider === provider)
    : feeds.filter((f) => every || f.provider !== "apple");
  const failure = useSyncFailure(
    "calendar",
    shown.map((f) => f.id),
  );
  const error = ownError ?? failure;

  const read = overview !== null;
  // On its own page the first link's form is open; under an account's cards it waits to be asked for.
  const showForm = adding || (!scoped && (read || error !== null) && shown.length === 0);
  // These feeds' own time: `overview.last_sync` can be another source's.
  const lastSync = newest(
    shown.map((f) => overview?.accounts.find((a) => a.id === f.id)?.last_synced_at),
  );
  useConnectorSummary(
    scoped ? "apple-links" : "links",
    !read && !error
      ? null
      : {
          names: shown.map((f) => f.label),
          attention:
            [
              shown.some((f) => overview?.accounts.some((a) => a.id === f.id && a.state !== "ok"))
                ? say("A calendar link didn’t sync")
                : null,
              error ? say("A calendar link has an error") : null,
            ]
              .filter(Boolean)
              .join(". ") || null,
          lastSync,
          syncs: shown.map((f) => syncItem("calendar", f.id, f.label)),
        },
  );

  return (
    <div data-help={scoped ? `connectors-ics-${provider}` : "connectors-ics"}>
      <div className="flex items-center gap-2">
        <h4 className="text-sm font-semibold text-ink">
          {scoped ? say("Apple calendar by link") : say("Calendar subscription (iCal)")}
        </h4>
        <Explain
          title={scoped ? say("What is an Apple calendar link?") : say("What is a calendar link?")}
        >
          {scoped ? (
            <p>
              {say(
                "Add an Apple calendar by its public link, with no password and no account. It is read-only.",
              )}
            </p>
          ) : (
            <p>
              {every
                ? say(
                    "Paste any calendar’s private iCal/ICS link, from Google, Outlook or anywhere else. There is no sign-in, and it works even with Advanced Protection. It is read-only. Google and Outlook can also sign in above.",
                  )
                : say(
                    "Paste any calendar’s private iCal/ICS link, from Google, Outlook or anywhere else. There is no sign-in, and it works even with Advanced Protection. It is read-only. Google and Outlook can also sign in above, and Apple has its own row.",
                  )}
            </p>
          )}
          <p>
            {say(
              "It feeds your agenda, schedule questions in chat, and “Due soon” when a one-off event is linked to a project or names it.",
            )}
          </p>
        </Explain>
        <span
          className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs"
          style={tintedBadge("--st-quick")}
        >
          {say("no sign-in")}
        </span>
      </div>
      {shown.length > 0 && (
        <ul className="conn-list">
          {shown.map((f) => {
            // The feed's calendar row, present once a sync has registered it. Until then there is
            // nothing to type, so the control is simply absent rather than disabled-and-mysterious.
            const cal = overview?.calendars.find((c) => c.id === f.id);
            // A feed's source row shares the feed's id. 'error' means the fetch succeeded but the
            // parse couldn't see the whole feed (a body cut mid-event, or one past the parser's
            // caps): the events already mirrored are kept and nothing is removed, so it must not
            // read as "unreachable" — and it must not stay silent either.
            const src = overview?.accounts.find((a) => a.id === f.id);
            const same = duplicates.find((d) => d.feed_id === f.id);
            return (
              <li key={f.id} className="conn-card">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="conn-card-name min-w-0 flex-1 basis-32">{f.label}</span>
                  {src && src.state !== "ok" && (
                    <span
                      className="shrink-0 text-xs text-st-due"
                      title={
                        src.state === "error"
                          ? say(
                              "The last sync didn’t reach the end of this feed. The events already mirrored are kept (nothing was removed) and the next sync picks up the rest.",
                            )
                          : say(
                              "PM couldn’t reach this feed on the last sync. Its events are kept until it syncs again.",
                            )
                      }
                    >
                      {src.state === "error" ? say("sync didn’t finish") : say("unreachable")}
                    </span>
                  )}
                  {cal && (
                    <Select
                      compact
                      value={cal.kind ?? ""}
                      disabled={busy != null}
                      aria-label={say("Is {label} a work or personal calendar?", {
                        label: f.label,
                      })}
                      title={say("Whether this calendar's events count as work or personal.")}
                      onChange={(e) => setKind(f.id, (e.target.value || null) as EventKind | null)}
                      className="shrink-0 text-xs"
                    >
                      <option value="">{say("Untyped")}</option>
                      <option value="work">{say("Work")}</option>
                      <option value="personal">{say("Personal")}</option>
                    </Select>
                  )}
                </div>
                <PartBar
                  status={
                    src?.last_synced_at
                      ? say("Last synced {lastSyncedAt}", {
                          lastSyncedAt: formatWhen(src.last_synced_at),
                        })
                      : say("Not synced yet")
                  }
                >
                  <SyncButton item={syncItem("calendar", f.id, f.label)} disabled={busy != null} />
                  <Button
                    variant="tertiary"
                    size="sm"
                    onClick={() => setConfirm({ id: f.id, label: f.label })}
                    disabled={busy != null}
                    className="shrink-0 hover:text-st-due"
                  >
                    {say("Remove")}
                  </Button>
                </PartBar>
                {same && (
                  <p className="mt-2 text-xs text-ink3">
                    {say(
                      "This shows the same events as “{calendarName}” in your iCloud account {appleId}, so you don’t need both. PM checks the iCloud one more often.",
                      { calendarName: same.calendar_name, appleId: same.apple_id },
                    )}{" "}
                    <Button
                      variant="tertiary"
                      size="xs"
                      onClick={() => setConfirm({ id: f.id, label: f.label })}
                      disabled={busy != null}
                    >
                      {say("Remove this subscription")}
                    </Button>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {(read || error) && !showForm && (
        <Button className="mt-2" onClick={() => setAdding(true)}>
          {shown.length > 0 ? say("Add another calendar link") : say("Add a calendar link")}
        </Button>
      )}
      {showForm && (
        <div className="conn-card mt-2">
          <p className="conn-card-name">{say("Add a calendar by its private link")}</p>
          <Button
            size="sm"
            className="mt-2"
            aria-expanded={showGuide}
            onClick={() => setShowGuide((s) => !s)}
          >
            {showGuide ? say("Hide the steps") : say("Where do I find this?")}
          </Button>
          {showGuide && <FeedGuide only={provider} />}
          <div className="conn-fields">
            <Input
              type="text"
              aria-label={say("Label")}
              value={feedLabel}
              onChange={(e) => setFeedLabel(e.target.value)}
              placeholder={say("Label (optional, e.g. Work)")}
            />
            <Input
              data-dictation="off"
              type="text"
              autoComplete="off"
              aria-label={say("The calendar’s link")}
              value={feedUrl}
              onChange={(e) => setFeedUrl(e.target.value)}
              placeholder={say("Paste the calendar’s iCal/ICS URL (https://…)")}
            />
            <span className="col-span-full flex gap-2">
              <Button
                variant="primary"
                onClick={addFeed}
                disabled={busy != null || !feedUrl.trim()}
              >
                {busy === "add-feed" ? say("Adding…") : say("Add feed")}
              </Button>
              {adding && (
                <Button variant="tertiary" onClick={() => setAdding(false)}>
                  {say("Cancel")}
                </Button>
              )}
            </span>
          </div>
        </div>
      )}

      {note && <p className="mt-2 text-xs text-st-quick">{note}</p>}
      {error && (
        <Callout as="p" className="mt-2">
          {error}
        </Callout>
      )}

      <ConfirmDialog
        open={confirm != null}
        title={say("Remove this calendar feed?")}
        danger
        confirmLabel={say("Remove")}
        onConfirm={() => {
          const c = confirm;
          setConfirm(null);
          if (c) void removeFeed(c.id);
        }}
        onClose={() => setConfirm(null)}
      >
        {say(
          "This removes “{label}” and its mirrored events. You can re-add the feed URL anytime.",
          { label: confirm?.label },
        )}
      </ConfirmDialog>
    </div>
  );
}

/** How to find a calendar's private iCal/ICS address. `only` narrows it to one provider (the Apple
 *  group shows just the iCloud steps); otherwise every common provider is listed. */
function FeedGuide({ only }: { only?: "apple" }) {
  const said = "text-ink2";
  const apple = (
    <SetupSteps>
      <SetupStep name={say("Open iCloud Calendar")}>
        {sayWith(
          "Go to <pagelink>iCloud Calendar</pagelink> on the web, or the Calendar app on a Mac.",
          { pagelink: (c) => <PageLink href="https://www.icloud.com/calendar/">{c}</PageLink> },
        )}
      </SetupStep>
      <SetupStep name={say("Share the calendar")}>
        {sayWith("Click the share icon next to it and turn on <span>Public Calendar</span>.", {
          span: (c) => <span className={said}>{c}</span>,
        })}
      </SetupStep>
      <SetupStep name={say("Copy the link")}>
        {sayWith(
          "<span>Copy Link</span>. If it starts with <span2>webcal://</span2>, change it to",
          {
            span: (c) => <span className={said}>{c}</span>,
            span2: (c) => <span className="font-mono text-[0.6875rem] text-ink2">{c}</span>,
          },
        )}{" "}
        <span className="font-mono text-[0.6875rem] text-ink2">{say("https://")}</span>.
      </SetupStep>
    </SetupSteps>
  );
  return (
    <div className="mt-2">
      <p className="text-xs text-ink3">
        {say("Keep the link private: anyone who has it can read that calendar.")}
      </p>
      {only ? (
        <div className="mt-3">{apple}</div>
      ) : (
        <>
          <SectionInfo title="Google Calendar">
            <SetupSteps>
              <SetupStep name={say("Open Google Calendar")}>
                {sayWith("Go to <pagelink>Google Calendar</pagelink> on the web.", {
                  pagelink: (c) => <PageLink href="https://calendar.google.com/">{c}</PageLink>,
                })}
              </SetupStep>
              <SetupStep name={say("Open the calendar’s settings")}>
                {sayWith("Hover it in the left list → ⋮ → <span>Settings and sharing</span>.", {
                  span: (c) => <span className={said}>{c}</span>,
                })}
              </SetupStep>
              <SetupStep name={say("Copy the link")}>
                {sayWith("Under <span>Integrate calendar</span>, copy the", {
                  span: (c) => <span className={said}>{c}</span>,
                })}{" "}
                <span className={said}>{say("Secret address in iCal format")}</span>.
              </SetupStep>
            </SetupSteps>
          </SectionInfo>
          <SectionInfo title={say("Outlook (outlook.com or Microsoft 365)")}>
            <SetupSteps>
              <SetupStep name={say("Open Outlook’s calendar settings")}>
                {say("Go to")}{" "}
                <PageLink href="https://outlook.office.com/calendar/">
                  {say("Outlook Calendar")}
                </PageLink>{" "}
                {sayWith("on the web → <span>Settings</span> (gear) →", {
                  span: (c) => <span className={said}>{c}</span>,
                })}{" "}
                <span className={said}>{say("Calendar → Shared calendars")}</span>.
              </SetupStep>
              <SetupStep name={say("Publish the calendar")}>
                {sayWith(
                  "Under <span>Publish a calendar</span>, pick it and <span2>Can view all details</span2>, then",
                  {
                    span: (c) => <span className={said}>{c}</span>,
                    span2: (c) => <span className={said}>{c}</span>,
                  },
                )}{" "}
                <span className={said}>{say("Publish")}</span>.
              </SetupStep>
              <SetupStep name={say("Copy the link")}>
                {sayWith(
                  "Copy the <span>ICS</span> link, not the HTML one. Or connect Outlook under Microsoft for an automatic sign-in instead.",
                  { span: (c) => <span className={said}>{c}</span> },
                )}
              </SetupStep>
            </SetupSteps>
          </SectionInfo>
          <SectionInfo title="Apple iCloud">{apple}</SectionInfo>
        </>
      )}
    </div>
  );
}
