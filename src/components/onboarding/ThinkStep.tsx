// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "who should do the thinking?": a cloud model, this computer, or nobody yet. On a first run a
// press on a card is the choice (and "This computer" switches Local AI on, since everything the local
// pane does is refused while it is off). Run again over a vault in use, a press only opens the card:
// nothing changes until a button that says what it does is pressed.

import type { AiProviderStatus, LocalAiSwitch } from "../../lib/types";
import type { UseDirectProviders } from "../../lib/useDirectProviders";
import { radioKeys } from "../look/radioKeys";
import { OnboardingModels } from "../settings/OnboardingModels";
import { Button, Explain, Input, useFieldA11y } from "../ui";
import { OnboardingLocalConnect } from "./OnboardingLocalConnect";
import { SetupIcon, type SetupIconName } from "./setupIcons";
import { say, sayList } from "../../kit/lib/words";

export type Thinker = "cloud" | "local" | "none";

const CHOICES: { id: Thinker; icon: SetupIconName; name: string; line: string }[] = [
  {
    id: "cloud",
    icon: "cloud",
    name: say("A cloud model"),
    line: say("Your question is sent, with the text it needs from your files."),
  },
  {
    id: "local",
    icon: "computer",
    name: say("This computer"),
    line: say("Questions and files stay here. Needs a model server."),
  },
  {
    id: "none",
    icon: "later",
    name: say("Nobody yet"),
    line: say("Projects, calendar and search all work without one."),
  },
];

const link = "text-accent-text underline hover:brightness-110";

export function ThinkStep({
  again,
  choice,
  onChoose,
  apiKey,
  setApiKey,
  keySaved,
  status,
  localAi,
  localReady,
  onLocalReady,
  dp,
  hasKey,
  onError,
  onSaveKey,
  onUseCloud,
  onTurnOnLocal,
  busy,
}: {
  again: boolean;
  choice: Thinker;
  onChoose: (next: Thinker) => void;
  apiKey: string;
  setApiKey: (next: string) => void;
  /** An OpenRouter key is already kept. */
  keySaved: boolean;
  /** What answers today (`again`), or null while unknown. */
  status: AiProviderStatus | null;
  localAi: LocalAiSwitch | null;
  localReady: boolean;
  onLocalReady: (ready: boolean) => void;
  dp: UseDirectProviders;
  /** A key is kept or typed. */
  hasKey: boolean;
  onError: (message: string | null) => void;
  onSaveKey: () => void;
  onUseCloud: () => void;
  onTurnOnLocal: () => void;
  busy: boolean;
}) {
  const field = useFieldA11y();
  const ids = CHOICES.map((c) => c.id);
  // Run again, "Nobody yet" writes nothing: a model already set up goes on answering.
  const answering =
    !!status &&
    (status.has_cloud_key ||
      status.background_has_cloud_key ||
      status.local_configured ||
      status.background_local_configured);

  return (
    <div>
      {again && status && (
        <p className="mb-3 text-sm text-ink2">
          {say("Set up now: {x}. Nothing here changes until you press a button that says so.", {
            x:
              sayList(
                [
                  // `has_cloud_key` is the chat model's provider, which need not be OpenRouter.
                  keySaved
                    ? say("an OpenRouter key")
                    : status.has_cloud_key && say("a cloud model"),
                  status.local_configured && say("a model on this computer"),
                ].filter((s) => typeof s === "string"),
              ) || say("no cloud model and no model on this computer"),
          })}
        </p>
      )}

      <div
        role="radiogroup"
        aria-label={say("Who does the thinking")}
        onKeyDown={radioKeys(ids, choice, onChoose)}
        className="grid gap-4 sm:grid-cols-3"
      >
        {CHOICES.map((c) => {
          const on = c.id === choice;
          return (
            <button
              key={c.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={c.name}
              aria-describedby={`setup-thinker-${c.id}`}
              tabIndex={on ? 0 : -1}
              onClick={() => onChoose(c.id)}
              className="setup-choice setup-thinker"
            >
              <span className="flex w-full items-start justify-between">
                <SetupIcon name={c.icon} className="setup-thinker-icon" />
                <span aria-hidden className={on ? "text-lg font-semibold" : "invisible"}>
                  ✓
                </span>
              </span>
              <span className="mt-auto font-head text-xl font-semibold">{c.name}</span>
              <span id={`setup-thinker-${c.id}`} className="setup-thinker-line text-sm">
                {again && c.id === "none" ? say("Leaves your models as they are.") : c.line}
              </span>
            </button>
          );
        })}
      </div>

      {choice === "cloud" && (
        <div className="setup-panel mt-4">
          <div className="flex items-center gap-2">
            <SetupIcon name="key" className="h-5 w-5 text-ink2" />
            <label {...field.labelProps} className="text-sm font-medium text-ink">
              {say("OpenRouter API key")}
            </label>
            <Explain title={say("What is OpenRouter?")}>
              <p>
                {say(
                  "One account that reaches models from OpenAI, Anthropic, Google and others, some of them free. It is free to start.",
                )}
              </p>
              <p>
                <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className={link}>
                  {say("openrouter.ai")}
                </a>
              </p>
            </Explain>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Input
              {...field.controlProps}
              type="password"
              autoComplete="off"
              data-help="settings-api-key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={keySaved ? say("•••••••• (saved, type to replace)") : say("sk-or-...")}
              className="min-w-0 flex-1 basis-64"
            />
            <a
              href="https://openrouter.ai/keys"
              target="_blank"
              rel="noreferrer"
              className={`text-sm ${link}`}
            >
              {say("Get a key at openrouter.ai/keys")}
            </a>
          </div>
          <p className="-mt-1 text-xs text-ink3">
            {say("PM asks for zero data retention on every request.")}
          </p>
          {again && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={onSaveKey} disabled={busy || !apiKey.trim()}>
                {say("Save this key")}
              </Button>
              {status?.local_configured && (
                <Button onClick={onUseCloud} disabled={busy || !hasKey}>
                  {say("Use the cloud for chat and background work")}
                </Button>
              )}
            </div>
          )}
          <OnboardingModels dp={dp} openRouterKey={hasKey} onError={onError} keepRoutes={again} />
        </div>
      )}

      {choice === "local" &&
        (localAi?.on ? (
          <div className="setup-panel mt-4">
            {again && (
              <p className="text-sm text-ink3">
                {say(
                  "Picking a model here moves chat and background work to this computer. Connect saves the server’s address.",
                )}
              </p>
            )}
            {localReady && (
              <p role="status" className="text-sm text-ink2">
                {say("✓ A model on this computer is set up.")}
              </p>
            )}
            <OnboardingLocalConnect onConfigured={onLocalReady} askFirst={again} />
          </div>
        ) : again ? (
          <div className="mt-4">
            <Button onClick={onTurnOnLocal} disabled={busy}>
              {say("Turn on Local AI")}
            </Button>
          </div>
        ) : (
          // Mounted only once Local AI is on, so its first act (finding a running server) isn't
          // refused. A switch that failed says so below, and this line stays.
          <p className="mt-4 text-sm text-ink3">{say("Turning on Local AI…")}</p>
        ))}

      {choice === "none" && (
        <p className="mt-4 text-sm text-ink2">
          {!again
            ? say(
                "Chat and PM’s own sorting and summaries stay off until you add a model, in Settings → AI & Models.",
              )
            : answering
              ? say(
                  "Nothing changes: what is set up keeps working. To change or remove a model, go to Settings → AI & Models.",
                )
              : say("Nothing changes. You can add or change a model in Settings → AI & Models.")}
        </p>
      )}
    </div>
  );
}
