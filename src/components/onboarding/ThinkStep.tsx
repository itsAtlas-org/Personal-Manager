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

export type Thinker = "cloud" | "local" | "none";

const CHOICES: { id: Thinker; name: string; line: string }[] = [
  {
    id: "cloud",
    name: "A cloud model",
    line: "Your questions, and the text from your files they need, are sent to the model.",
  },
  {
    id: "local",
    name: "This computer",
    line: "Questions and files stay here, with a model server running on this computer.",
  },
  {
    id: "none",
    name: "Nobody yet",
    line: "Nothing is sent to a model. Projects, calendar and search work without one.",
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
          Set up now:{" "}
          {[
            // `has_cloud_key` is the chat model's provider, which need not be OpenRouter.
            keySaved ? "an OpenRouter key" : status.has_cloud_key && "a cloud model",
            status.local_configured && "a model on this computer",
          ]
            .filter(Boolean)
            .join(" and ") || "no cloud model and no model on this computer"}
          . Nothing here changes until you press a button that says so.
        </p>
      )}

      <div
        role="radiogroup"
        aria-label="Who does the thinking"
        onKeyDown={radioKeys(ids, choice, onChoose)}
        className="grid gap-3 sm:grid-cols-3"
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
              className="setup-choice flex flex-col items-start gap-1 p-4 text-left"
            >
              <span className="flex w-full items-center justify-between gap-2 font-head text-base font-semibold text-ink">
                {c.name}
                <span aria-hidden className={on ? "text-accent-text" : "invisible"}>
                  ✓
                </span>
              </span>
              <span id={`setup-thinker-${c.id}`} className="text-sm text-ink3">
                {again && c.id === "none" ? "Leaves your models as they are." : c.line}
              </span>
            </button>
          );
        })}
      </div>

      {choice === "cloud" && (
        <div className="mt-6">
          <div className="flex items-center gap-1">
            <label {...field.labelProps} className="text-sm font-medium text-ink">
              OpenRouter API key
            </label>
            <Explain title="What is OpenRouter?">
              <p>
                One account that reaches models from OpenAI, Anthropic, Google and others, some of
                them free. It is free to start.
              </p>
              <p>
                <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className={link}>
                  openrouter.ai
                </a>
              </p>
            </Explain>
          </div>
          <Input
            {...field.controlProps}
            type="password"
            autoComplete="off"
            data-help="settings-api-key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={keySaved ? "•••••••• (saved, type to replace)" : "sk-or-..."}
            className="mt-1"
          />
          <p className="mt-1 text-sm text-ink3">
            PM asks for zero data retention on every request.{" "}
            <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer" className={link}>
              Get a key at openrouter.ai/keys
            </a>
          </p>
          {again && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={onSaveKey} disabled={busy || !apiKey.trim()}>
                Save this key
              </Button>
              {status?.local_configured && (
                <Button onClick={onUseCloud} disabled={busy || !hasKey}>
                  Use the cloud for chat and background work
                </Button>
              )}
            </div>
          )}
          <OnboardingModels dp={dp} openRouterKey={hasKey} onError={onError} keepRoutes={again} />
        </div>
      )}

      {choice === "local" &&
        (localAi?.on ? (
          <div className="mt-6">
            {again && (
              <p className="text-sm text-ink3">
                Picking a model here moves chat and background work to this computer. Connect saves
                the server’s address.
              </p>
            )}
            {localReady && (
              <p role="status" className="text-sm text-ink2">
                ✓ A model on this computer is set up.
              </p>
            )}
            <OnboardingLocalConnect onConfigured={onLocalReady} askFirst={again} />
          </div>
        ) : again ? (
          <div className="mt-6">
            <Button onClick={onTurnOnLocal} disabled={busy}>
              Turn on Local AI
            </Button>
          </div>
        ) : (
          // Mounted only once Local AI is on, so its first act (finding a running server) isn't
          // refused. A switch that failed says so below, and this line stays.
          <p className="mt-6 text-sm text-ink3">Turning on Local AI…</p>
        ))}

      {choice === "none" && (
        <p className="mt-6 text-sm text-ink2">
          {!again
            ? "Chat and PM’s own sorting and summaries stay off until you add a model, in Settings → AI & Models."
            : answering
              ? "Nothing changes: what is set up keeps working. To change or remove a model, go to Settings → AI & Models."
              : "Nothing changes. You can add or change a model in Settings → AI & Models."}
        </p>
      )}
    </div>
  );
}
