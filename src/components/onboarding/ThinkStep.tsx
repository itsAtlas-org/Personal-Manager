// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "Where should PM's AI run?": in the cloud, on this computer, both, or nowhere yet. Under a
// ticked card stands what it needs: the keys, or the way to a model here. On a first run a tick is the
// choice (and "On this computer" switches Local AI on, since everything its guide does is refused while it
// is off). Run again over a vault in use, a tick only opens the card: who answers stays as it is until the
// button that says so is pressed.

import type { LocalAiSwitch } from "../../lib/types";
import type { UseDirectProviders } from "../../lib/useDirectProviders";
import { OnboardingDirectKey } from "../settings/OnboardingDirectKey";
import { Button, Explain, Input, useFieldA11y } from "../ui";
import { LocalGuide } from "./LocalGuide";
import { SetupIcon, type SetupIconName } from "./setupIcons";
import { say } from "../../kit/lib/words";

/** What is ticked. Nothing yet is none of them; `later` excludes the other two. */
export interface Places {
  cloud: boolean;
  local: boolean;
  later: boolean;
}
export const NOWHERE: Places = { cloud: false, local: false, later: false };
export const LATER: Places = { cloud: false, local: false, later: true };

/** `p` after a press on `card`. */
export function ticked(p: Places, card: keyof Places): Places {
  if (card === "later") return p.later ? NOWHERE : LATER;
  return { ...p, later: false, [card]: !p[card] };
}

const CARDS: { id: keyof Places; icon: SetupIconName; name: string; line: string }[] = [
  {
    id: "cloud",
    icon: "cloud",
    name: say("In the cloud"),
    line: say("The strongest models, paid by use. Your question is sent, with the text it needs."),
  },
  {
    id: "local",
    icon: "computer",
    name: say("On this computer"),
    line: say("Free and private: nothing leaves it. PM helps you set it up."),
  },
  {
    id: "later",
    icon: "later",
    name: say("Pick later"),
    line: say("PM works without any AI. Add it in Settings when you like."),
  },
];

const link = "text-accent-text underline hover:brightness-110";

export function ThinkStep({
  again,
  places,
  onTick,
  apiKey,
  setApiKey,
  keySaved,
  models,
  localAi,
  localReady,
  onLocalReady,
  dp,
  hasKey,
  cloudReady,
  onError,
  onSaveKey,
  onUse,
  onTurnOnLocal,
  busy,
  used,
}: {
  again: boolean;
  places: Places;
  onTick: (card: keyof Places) => void;
  apiKey: string;
  setApiKey: (next: string) => void;
  /** An OpenRouter key is already kept. */
  keySaved: boolean;
  /** The model each job would use on OpenRouter. */
  models: { chat?: string; background?: string };
  localAi: LocalAiSwitch | null;
  localReady: boolean;
  onLocalReady: (ready: boolean) => void;
  dp: UseDirectProviders;
  /** A key is kept or typed. */
  hasKey: boolean;
  cloudReady: boolean;
  onError: (message: string | null) => void;
  onSaveKey: () => void;
  /** Run again: who answers becomes what is ticked. */
  onUse: () => void;
  onTurnOnLocal: () => void;
  busy: boolean;
  /** `onUse` has just been done. */
  used: boolean;
}) {
  const field = useFieldA11y();
  const { cloud, local, later } = places;

  return (
    <div>
      <div
        role="group"
        aria-label={say("Where PM's AI runs")}
        className="grid gap-4 sm:grid-cols-3"
      >
        {CARDS.map((c) => {
          const on = places[c.id];
          return (
            <button
              key={c.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-label={c.name}
              aria-describedby={`setup-place-${c.id}`}
              onClick={() => onTick(c.id)}
              className="setup-choice setup-thinker"
            >
              <span className="flex w-full items-start justify-between">
                <SetupIcon name={c.icon} className="setup-thinker-icon" />
                <span aria-hidden className="setup-tick">
                  {on && "✓"}
                </span>
              </span>
              <span className="mt-auto font-head text-xl font-semibold">{c.name}</span>
              <span id={`setup-place-${c.id}`} className="setup-thinker-line text-sm">
                {again && c.id === "later" ? say("Leaves your models as they are.") : c.line}
              </span>
            </button>
          );
        })}
      </div>

      {cloud && (
        <section aria-labelledby="setup-keys" className="setup-panel mt-4">
          <div>
            <h2 id="setup-keys" className="font-head text-lg font-semibold text-ink">
              {say("Your keys")}
            </h2>
            <p className="text-sm text-ink2">
              {say("One is enough. A key is like a password that lets PM use your account there.")}
            </p>
          </div>
          <div>
            <div className="border-t border-rule py-3">
              <div className="flex items-center gap-1">
                <label {...field.labelProps} className="text-sm font-medium text-ink">
                  {say("OpenRouter")}
                </label>
                <Explain title={say("What is OpenRouter?")}>
                  <p>
                    {say(
                      "One account that reaches models from OpenAI, Anthropic, Google and others, some of them free. It is free to start.",
                    )}
                  </p>
                  <p>{say("PM asks for zero data retention on every request.")}</p>
                  <p>
                    <a
                      href="https://openrouter.ai"
                      target="_blank"
                      rel="noreferrer"
                      className={link}
                    >
                      {say("openrouter.ai")}
                    </a>
                  </p>
                </Explain>
              </div>
              <p className="text-xs text-ink3">
                {say("One key for models of every company. Easiest to start.")}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                <Input
                  {...field.controlProps}
                  type="password"
                  autoComplete="off"
                  data-help="settings-api-key"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    keySaved ? say("•••••••• (saved, type to replace)") : say("Paste the key")
                  }
                  className="min-w-0 flex-1 basis-64"
                />
                {again && (
                  <Button onClick={onSaveKey} disabled={busy || !apiKey.trim()}>
                    {say("Save this key")}
                  </Button>
                )}
                <a
                  href="https://openrouter.ai/keys"
                  target="_blank"
                  rel="noreferrer"
                  className={`text-sm ${link}`}
                >
                  {say("Get a key")}
                </a>
              </div>
            </div>
            <OnboardingDirectKey
              dp={dp}
              hasOpenRouterKey={hasKey}
              openRouterModels={models}
              onError={onError}
              keepRoutes={again}
            />
          </div>
        </section>
      )}

      {local && (
        <div className="mt-4">
          {localAi?.on ? (
            <LocalGuide again={again} onReady={onLocalReady} />
          ) : again ? (
            <Button onClick={onTurnOnLocal} disabled={busy}>
              {say("Turn on Local AI")}
            </Button>
          ) : (
            // Mounted only once Local AI is on, so its first act (finding a running server) isn't
            // refused. A switch that failed says so below, and this line stays.
            <p className="text-sm text-ink3">{say("Turning on Local AI…")}</p>
          )}
        </div>
      )}

      {again && (cloud || local) && (
        <div className="setup-panel mt-4">
          <p className="text-sm text-ink2" role="status">
            {used
              ? say("✓ Chat and background work now use this.")
              : say("Chat and background work stay as they are until you press this.")}
          </p>
          <div>
            <Button
              onClick={onUse}
              disabled={busy || (cloud && !cloudReady) || (local && !(localAi?.on && localReady))}
            >
              {cloud && local
                ? say("Use both")
                : cloud
                  ? say("Use the cloud only")
                  : say("Use this computer only")}
            </Button>
          </div>
        </div>
      )}

      {later && !again && (
        <section aria-labelledby="setup-later" className="setup-panel mt-4">
          <h2 id="setup-later" className="font-head text-lg font-semibold text-ink">
            {say("PM without any AI")}
          </h2>
          <p className="text-sm text-ink2">
            {say(
              "Tasks, calendar, mail, documents and search all work. Chat, the assistant and summaries stay off until you add a model.",
            )}
          </p>
        </section>
      )}
    </div>
  );
}
