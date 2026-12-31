// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Sources: each one's switch, when it was last read, what went wrong if something did, and the terms
// its text is shown under. The briefings' switches are at the end.

import { useId, type ReactNode } from "react";
import { Callout } from "../../../../src/kit";
import { sourcesOf, TOPICS } from "../news/sources";
import type { NewsState, NewsStore } from "../news/types";
import { checkedText } from "../news/when";
import { OutLink, QUIET_LINK } from "./OutLink";
import { SwitchRow } from "./SwitchRow";
import { ABOUT_BRIEFINGS, SETTINGS_LOCKED } from "./words";
import { say } from "../../../../src/kit/lib/words";

export function SourcesView({
  store,
  state,
  now,
}: {
  store: NewsStore;
  state: NewsState;
  now: number;
}) {
  const { settings, sources, locked, internetOff } = state;
  return (
    <div className="space-y-8">
      {locked.settings && (
        <Callout tone="warning" size="md">
          {SETTINGS_LOCKED}
        </Callout>
      )}
      <div data-help="news-sources" className="space-y-8">
        {TOPICS.map((topic) => (
          <Group key={topic.id} title={topic.label}>
            {sourcesOf(topic.id).map((source) => {
              const on = settings.sources.includes(source.id);
              const { loading, checkedAt, error } = sources[source.id];
              const standing = !on
                ? say("Off")
                : loading
                  ? say("Checking…")
                  : checkedAt === null && (internetOff || error !== null)
                    ? say("Couldn't check")
                    : checkedText(checkedAt, now);
              return (
                <SwitchRow
                  key={source.id}
                  label={source.name}
                  about={source.about}
                  checked={on}
                  disabled={locked.settings}
                  onChange={(next) => store.setSource(source.id, next)}
                >
                  <p className="text-xs">{standing}</p>
                  {on && error !== null && (
                    <Callout as="p" tone="warning" className="break-words">
                      {error}
                    </Callout>
                  )}
                  <p className="break-words text-xs">
                    {source.credit}{" "}
                    <OutLink href={source.terms.url} className={QUIET_LINK}>
                      {source.terms.label}
                    </OutLink>
                  </p>
                </SwitchRow>
              );
            })}
          </Group>
        ))}
      </div>
      <div data-help="news-briefing">
        <Group title={say("AI briefings")}>
          <SwitchRow
            label={say("Show briefings in Today and This week")}
            about={ABOUT_BRIEFINGS}
            checked={settings.briefings}
            disabled={locked.settings}
            onChange={(on) => store.setBriefings(on)}
          />
          {settings.briefings && (
            <SwitchRow
              label={say("Write them by themselves when I open News")}
              about={say(
                "News tries at most once a day for today's and once in 7 days for the week's. If your model is a paid one, each try can cost a little, even when no briefing comes of it.",
              )}
              checked={settings.autoBriefings}
              disabled={locked.settings}
              onChange={(on) => store.setAutoBriefings(on)}
            />
          )}
        </Group>
      </div>
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2
        id={id}
        className="pm-h2 pm-news-heading border-b border-rule pb-2 font-head text-xl font-semibold text-ink"
      >
        <span>{title}</span>
      </h2>
      <div className="divide-y divide-rule">{children}</div>
    </section>
  );
}
