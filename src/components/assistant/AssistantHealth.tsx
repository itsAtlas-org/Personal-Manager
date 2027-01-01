// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether the assistant may see the person's health figures, and whose models may (INVARIANTS.md I-51): off until
// it is switched on, then with models the person runs themselves, and each company in the assistant's list only on a
// switch with its own name. `assistant/health_yes.rs` keeps the answers and holds to them; this only shows them.

import { useEffect, useState } from "react";
import {
  assistantHealth,
  setAssistantHealth,
  setAssistantHealthCompany,
  setAssistantMoods,
} from "../../lib/ipc";
import { providerName } from "../../lib/directProviders";
import { inOllamaCloud, OLLAMA_CLOUD, useServedList } from "../../lib/ollamaCloud";
import { useRoutes } from "../../lib/useRoutes";
import type { HealthCompany, HealthYes, RouteRow } from "../../lib/types";
import { say } from "../../kit/lib/words";
import { Callout, Explain, SettingRow, Toggle } from "../ui";

/** Whose a row of the list is; null for a model of the person's own. */
function companyOf(row: RouteRow): HealthCompany | null {
  if (row.kind === "cloud") return row.provider === "local" ? null : row.provider;
  return inOllamaCloud(row.model) ? "ollama" : null;
}

const nameOf = (company: HealthCompany) =>
  company === "ollama" ? OLLAMA_CLOUD : providerName(company);

export function AssistantHealth({ on }: { /** The assistant is on. */ on: boolean }) {
  const [yes, setYes] = useState<HealthYes | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { assistant } = useRoutes();
  // A model in Ollama's cloud can be known by the server's list alone.
  useServedList();

  useEffect(() => {
    let here = true;
    assistantHealth()
      .then((now) => here && setYes(now))
      .catch((e) => here && setError(String(e)));
    return () => {
      here = false;
    };
  }, []);

  async function change(write: Promise<HealthYes>) {
    setBusy(true);
    setError(null);
    try {
      setYes(await write);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const rows = assistant?.entries ?? [];
  const companies = [...new Set(rows.map(companyOf).filter((c) => c !== null))];
  const sees = on && (yes?.on ?? false);
  const nobody =
    sees &&
    assistant !== null &&
    rows.every((row) => {
      const company = companyOf(row);
      return company !== null && !yes?.companies.includes(company);
    });

  return (
    <div className="mt-5 grid gap-5">
      <SettingRow
        label={say("Let the assistant see your health")}
        helpId="assistant-health"
        spacing="none"
        emphasis="strong"
        description={
          <span className="text-sm text-ink2">
            {say(
              "For a question about it in Focus, such as “how did I sleep this week?”. Only an AI model you run yourself gets your figures, until you allow a company below.",
            )}
          </span>
        }
        explain={
          <Explain title={say("What does it see, and when?")}>
            <p>
              {say(
                "Your steps, sleep, workouts and body figures of the days you ask about, and of as many days before them. It isn't told them for the plan of your day, for a web search or for any other question.",
              )}
            </p>
            <p>
              {say(
                "If you name a trip or a town, such as “how did I sleep in Lisbon?”, PM finds the trip in the Travel mod, and it is told the name of the trip, its days and your figures of them. It can be several trips, the newest first.",
              )}
            </p>
            <p>
              {say(
                "Chats, mods and connected apps get nothing from this. It tells you what the figures say, and gives no medical advice.",
              )}
            </p>
          </Explain>
        }
      >
        {(a11y) => (
          <Toggle
            {...a11y}
            checked={sees}
            disabled={busy || yes === null || !on}
            onChange={(next) => void change(setAssistantHealth(next))}
          />
        )}
      </SettingRow>
      {sees && (
        <SettingRow
          label={say("Let it see your moods too")}
          spacing="none"
          description={
            <span className="text-sm text-ink2">
              {say(
                "The moods and activities you logged in PM or brought in from Daylio, for a question such as “how was my mood in May?”. Never your notes. Whoever may have your health figures gets them too.",
              )}
            </span>
          }
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={yes?.moods ?? false}
              disabled={busy}
              onChange={(next) => void change(setAssistantMoods(next))}
            />
          )}
        </SettingRow>
      )}
      {sees &&
        companies.map((company) => {
          const name = nameOf(company);
          return (
            <SettingRow
              key={company}
              label={say("Also send your health figures to {name}", { name })}
              spacing="none"
              description={
                <span className="text-sm text-ink2">
                  {say(
                    "When you ask about your health, {name} gets the figures that fit your question.",
                    { name },
                  )}
                </span>
              }
            >
              {(a11y) => (
                <Toggle
                  {...a11y}
                  checked={yes?.companies.includes(company) ?? false}
                  disabled={busy}
                  onChange={(next) => void change(setAssistantHealthCompany(company, next))}
                />
              )}
            </SettingRow>
          );
        })}
      {nobody && (
        <Callout size="md">
          {say(
            "Nobody can answer about your health yet: the assistant's list has no model you run yourself. Add one in AI & Models, or allow a company above.",
          )}
        </Callout>
      )}
      {error && <Callout size="md">{error}</Callout>}
    </div>
  );
}
