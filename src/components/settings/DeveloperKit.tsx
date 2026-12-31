// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Developer kit's readouts in Settings → Developer (Mods spec §1.15): the API version with its
// deprecation window and the experimental methods, the endpoints, the limits, and what is running
// now. Every figure and every row is PM's own answer (`devKitInfo`, from the dispatch table and the
// build-time limits in Rust), so this page keeps no copy of any of it that could drift; the only words
// of its own are the labels. (Test keys are their own section, TestKeys.)
//
// Each is a section of the tab's rail (registry.ts). While developer mode is off the kit can't be
// read (the backend refuses), so each section says that instead of showing nothing, and the rail's
// links still land somewhere.

import type { ReactNode } from "react";
import { useDevKit } from "../../lib/useDevKit";
import type { DevKitInfo, KitEndpoint } from "../../lib/modsTypes";
import { modText } from "../mods/modText";
import { Button, Callout, Collapsible, HScroll, SectionInfo, SectionLabel } from "../ui";
import { CLASSIC_SCRIPT_NOTE, LIMIT_KEYS, LIMIT_ROWS, OFF_HINT } from "./kitWords";
import { say, sayCommas, sayWith } from "../../kit/lib/words";

/** One section of the Developer tab: the rail's anchor, the help id and a heading. */
export function DevSection({
  id,
  helpId,
  title,
  action,
  off = false,
  children,
}: {
  id: string;
  helpId: string;
  title: string;
  action?: ReactNode;
  /** Developer mode is off, so there is only the hint to show: it goes on the heading's own line, or
   *  the page is six tall blocks that each say the same thing. */
  off?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      data-settings-section
      data-help={helpId}
      className={
        off
          ? "mt-3 flex max-w-2xl flex-wrap items-baseline justify-between gap-x-4 border-t border-border pt-3"
          : "mt-6 max-w-2xl border-t border-border pt-4"
      }
    >
      <SectionLabel action={action}>{title}</SectionLabel>
      <div className={off ? "min-w-0" : "mt-2 space-y-3"}>{children}</div>
    </div>
  );
}

function sinceWords(e: KitEndpoint): string {
  const parts = [say("since {date}", { date: e.added })];
  if (e.deprecated) parts.push(say("deprecated in {deprecated}", { deprecated: e.deprecated }));
  if (e.removed) parts.push(say("removed in {removed}", { removed: e.removed }));
  if (e.experimental) parts.push(say("experimental"));
  return sayCommas(parts);
}

function EndpointTable({ rows, label }: { rows: readonly KitEndpoint[]; label: string }) {
  return (
    <HScroll label={say("{label}, scrollable", { label })}>
      <table aria-label={label} className="w-full text-left text-xs">
        <thead className="text-ink3">
          <tr className="border-b border-border">
            <th className="py-1 pr-3 font-medium">{say("Name")}</th>
            <th className="py-1 pr-3 font-medium">{say("Needs")}</th>
            <th className="py-1 pr-3 font-medium">{say("Kind")}</th>
            <th className="py-1 font-medium">{say("Version")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={`${e.kind}:${e.name}`} className="border-b border-border align-top">
              <td className="py-1 pr-3 font-mono text-ink2">{e.name}</td>
              <td className="py-1 pr-3 font-mono text-ink3">
                {e.permission ?? say("any session")}
              </td>
              <td className="py-1 pr-3 text-ink3">{e.class}</td>
              <td className="py-1 text-ink3">{sinceWords(e)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </HScroll>
  );
}

function Running({ kit }: { kit: DevKitInfo }) {
  const { engine, sessions } = kit;
  return (
    <>
      <p className="text-sm text-ink2">
        {engine.sealed
          ? say("The web engine is sealed: a mod's frame can't reach the network on its own.")
          : say(
              "The web engine is not sealed, so a mod nobody has checked can't be allowed to read your data.",
            )}
      </p>
      {!engine.sealed && engine.unsealedReasons.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-ink3">
          {engine.unsealedReasons.map((r) => (
            <li key={r} className="break-words">
              {r}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-ink3">
        {say("Network connections the engine refused since PM started:")}{" "}
        <span className="font-mono">{engine.sinkholeAttempts}</span>
      </p>
      {sessions.length === 0 ? (
        <p className="text-xs text-ink3">{say("No mod frames are open.")}</p>
      ) : (
        <ul aria-label={say("Open mod frames")} className="space-y-1 text-xs">
          {sessions.map((s, i) => (
            <li key={`${s.modId}:${i}`} className="flex flex-wrap gap-x-3 text-ink2">
              <span className="font-mono">{modText(s.modId)}</span>
              <span className="text-ink3">
                {say("events sent {sent}, acknowledged {acked}, dropped {dropped}", {
                  sent: s.sent,
                  acked: s.acked,
                  dropped: s.dropped,
                })}
              </span>
              {s.closed && <span className="text-ink4">{say("ended")}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function DeveloperKit({ on }: { on: boolean }) {
  const { kit, problem, refresh } = useDevKit(on);

  /** What a section holds: the hint while off, the reason a read failed, or the readout. */
  function body(show: (k: DevKitInfo) => ReactNode): ReactNode {
    if (!on) return <p className="text-sm text-ink3">{OFF_HINT}</p>;
    if (kit) return show(kit);
    if (problem) return <Callout size="md">{problem}</Callout>;
    return <p className="text-sm text-ink3">{say("Reading…")}</p>;
  }

  return (
    <>
      <DevSection id="sec-dev-api" helpId="settings-developer-api" title={say("API version")}>
        {body((k) => (
          <>
            <p className="text-sm text-ink2">
              {sayWith("Mod API <span>{version}</span>", {
                span: (c) => <span className="font-mono">{c}</span>,
                version: k.api.version,
              })}
            </p>
            <p className="text-xs text-ink3">{k.api.window}</p>
            <div className="text-xs text-ink3">
              <p>{say("Experimental, so they may change in any minor version:")}</p>
              {k.api.experimental.length === 0 ? (
                <p className="text-ink4">{say("None.")}</p>
              ) : (
                <ul className="mt-1 flex flex-wrap gap-1.5">
                  {k.api.experimental.map((name) => (
                    <li
                      key={name}
                      className="rounded-[var(--radius-sm)] bg-surface px-1.5 py-0.5 font-mono text-ink2"
                    >
                      {name}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ))}
        <SectionInfo title={say("Building a mod’s page")}>
          <p>{CLASSIC_SCRIPT_NOTE}</p>
        </SectionInfo>
      </DevSection>

      <DevSection
        id="sec-dev-endpoints"
        helpId="settings-developer-endpoints"
        title={say("Endpoints")}
        off={!on}
      >
        {body((k) => {
          const calls = k.endpoints.filter((e) => e.kind === "call");
          const events = k.endpoints.filter((e) => e.kind === "event");
          return (
            <>
              <p className="text-xs text-ink3">
                {say(
                  "Straight from PM's dispatch table: what a mod may ask for, what PM tells it, and the permission each needs.",
                )}
              </p>
              <Collapsible
                defaultOpen={false}
                title={say("Calls a mod makes ({n})", { n: calls.length })}
              >
                <div className="mt-2">
                  <EndpointTable rows={calls} label={say("Calls a mod makes")} />
                </div>
              </Collapsible>
              <Collapsible
                defaultOpen={false}
                title={say("Events PM sends ({n})", { n: events.length })}
              >
                <div className="mt-2">
                  <EndpointTable rows={events} label={say("Events PM sends")} />
                </div>
              </Collapsible>
            </>
          );
        })}
      </DevSection>

      <DevSection
        id="sec-dev-limits"
        helpId="settings-developer-limits"
        title={say("Limits")}
        off={!on}
      >
        {body((k) => (
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs">
            {LIMIT_KEYS.map((key) => (
              <div key={key} className="contents">
                <dt className="text-ink3">{LIMIT_ROWS[key].label}</dt>
                <dd className="text-right font-num text-ink">
                  {LIMIT_ROWS[key].say(k.limits[key])}
                </dd>
              </div>
            ))}
          </dl>
        ))}
      </DevSection>

      <DevSection
        id="sec-dev-running"
        helpId="settings-developer-running"
        title={say("Running now")}
        off={!on}
        action={
          on ? (
            <Button variant="tertiary" size="sm" onClick={() => void refresh()}>
              {say("Refresh")}
            </Button>
          ) : undefined
        }
      >
        {body((k) => (
          <Running kit={k} />
        ))}
        {on && kit && problem && <Callout size="md">{problem}</Callout>}
      </DevSection>
    </>
  );
}
