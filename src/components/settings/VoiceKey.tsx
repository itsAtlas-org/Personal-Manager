// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import { clearVoiceKey, saveVoiceKey, voiceKey } from "../../lib/ipc";
import type { VoiceKeyState, VoiceStatus } from "../../lib/types";
import { Button, Callout, Field, Input } from "../ui";
import { DailyLimitControl } from "./DailyLimitControl";
import { say } from "../../kit/lib/words";

/** What Rust says of the key, and a way to ask again. Null until it has answered. */
export function useVoiceKey(): [VoiceKeyState | null, () => Promise<void>] {
  const [state, setState] = useState<VoiceKeyState | null>(useLastRead("voice.key", null));
  useKeepRead("voice.key", state);
  const load = useCallback(
    () =>
      voiceKey()
        .then(setState)
        .catch(() => undefined),
    [],
  );
  useEffect(() => void load(), [load]);
  return [state, load];
}

/** ElevenLabs' key and its daily limit (#1268). It is for speech and answers no chat, so it isn't
 *  under AI & Models with the others. */
export function VoiceKey({
  state,
  wanted,
  onChanged,
  onSaved,
  onRemoved,
}: {
  state: VoiceKeyState | null;
  /** The user has just chosen ElevenLabs and there is no key: the field is what they need next. */
  wanted: boolean;
  onChanged: () => Promise<void>;
  onSaved: () => void;
  onRemoved: (status: VoiceStatus) => void;
}) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (wanted) input.current?.focus();
  }, [wanted]);

  async function change(act: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSaid("");
    try {
      await act();
    } catch (e) {
      setError(String(e));
    } finally {
      await onChanged();
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const key = typed.trim();
    if (!key) return;
    // A refused key stays in the field, to be put right.
    void change(async () => {
      await saveVoiceKey(key);
      setTyped("");
      setSaid(say("✓ Saved to your keychain"));
      onSaved();
    });
  }

  function remove() {
    // The button goes with the key, so the focus moves on first.
    input.current?.focus();
    void change(async () => {
      onRemoved(await clearVoiceKey());
      setSaid(say("Key removed"));
    });
  }

  const has = state?.key === "present";
  return (
    <div className="mt-3" data-help="settings-voice-key">
      {state?.key === "unreadable" && (
        <Callout tone="warning" body="ink" live={false} className="mb-3">
          {say("PM can't read your saved ElevenLabs key right now.")}
        </Callout>
      )}
      <form onSubmit={save} noValidate>
        <Field
          label={say("ElevenLabs API key")}
          description={say(
            "Make one at elevenlabs.io that may use Speech to Text, and Text to Speech and Voices for reading aloud. PM asks ElevenLabs whether it works, which costs nothing.",
          )}
          error={error}
        >
          {(cp) => (
            <Input
              {...cp}
              ref={input}
              type="password"
              autoComplete="off"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setError(null);
                setSaid("");
              }}
              placeholder={has ? say("•••••••• (saved, type to replace)") : say("Paste your key")}
            />
          )}
        </Field>
        <a
          href="https://elevenlabs.io/app/settings/api-keys"
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-block text-xs text-ink3 underline hover:text-ink2"
        >
          {say("Get a key at elevenlabs.io →")}
        </a>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button type="submit" variant="secondary" aria-disabled={busy ? true : undefined}>
            {busy && typed ? say("Checking…") : say("Save key")}
          </Button>
          {(has || state?.key === "unreadable") && (
            <Button
              type="button"
              variant="tertiary"
              aria-label={say("Remove ElevenLabs key")}
              aria-disabled={busy ? true : undefined}
              onClick={remove}
            >
              {say("Remove key")}
            </Button>
          )}
          {/* Here from the start and empty, so what is put in it is read out. */}
          <span role="status" className="text-xs font-medium text-st-track">
            {said}
          </span>
        </div>
      </form>
      {has && (
        <DailyLimitControl
          provider="elevenlabs"
          name="ElevenLabs"
          limit={state.limit}
          onChanged={onChanged}
          onError={setError}
        />
      )}
    </div>
  );
}
