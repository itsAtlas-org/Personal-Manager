// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  clearWebSearchKey,
  saveWebSearchKey,
  setWebSearchAuto,
  setWebSearchEnabled,
  webSearchState,
} from "../../lib/ipc";
import type { WebSearchState } from "../../lib/types";
import { announceWebSearchChanged } from "../../lib/webSearch";
import {
  Button,
  Callout,
  Explain,
  Field,
  Input,
  SectionInfo,
  SectionLabel,
  SettingRow,
  Toggle,
} from "../ui";
import { say } from "../../kit/lib/words";

/** Settings > Search > Web search: the Brave key, whether the composer offers its Web button, and
 *  whether PM may decide by itself when to search. Switching it on for a message is the composer's
 *  alone, so there is no copy of that here.
 *
 *  What goes to Brave stands in the open, not in the fold: it is the one thing to know before saving a
 *  key. What Brave keeps is from its Search API privacy notice, "Updated 3 November 2026", read
 *  26-12-2026: a record of the queries for at most 90 days, for billing and troubleshooting, "subject
 *  to Brave's legal obligations". Read it again before changing the sentence. */
export function WebSearchSettings() {
  const [state, setState] = useState<WebSearchState | null>(useLastRead("web-search", null));
  useKeepRead("web-search", state);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setState(await webSearchState());
    } catch (e) {
      setError(String(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  /** Run one change, then read back what is really there and tell the composer. */
  async function change(act: () => Promise<void>, done: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    setSaid("");
    try {
      await act();
      setSaid(done);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      await load();
      announceWebSearchChanged();
      setBusy(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const key = typed.trim();
    if (!key) return;
    // A refused key stays in the field, to be put right.
    if (await change(() => saveWebSearchKey(key), say("✓ Saved to your keychain"))) setTyped("");
  }

  async function remove() {
    // The button goes with the key, so focus moves on first.
    inputRef.current?.focus();
    await change(clearWebSearchKey, say("Key removed"));
  }

  const hasKey = state?.key === "present";
  return (
    <div
      id="sec-search-web"
      data-settings-section
      className="mt-7 border-t border-rule pt-5"
      data-help="settings-web-search"
    >
      <SectionLabel
        explain={
          <Explain title={say("What is web search?")}>
            <p>
              {say(
                "With a Brave Search key, PM can search the web for a message in chat. You switch it on for each message, with Web beside the message box, or you let PM decide when to.",
              )}
            </p>
          </Explain>
        }
      >
        {say("Web search")}
      </SectionLabel>
      {/* The live state in words, so nobody has to read it off the switches and the field. */}
      {state && state.key !== "unreadable" && (
        <p className="mt-1 text-sm text-ink2">
          <span aria-hidden="true" className="mr-1.5">
            {hasKey && state.enabled ? "✓" : "○"}
          </span>
          {!hasKey
            ? say("No key yet, so PM can't search the web.")
            : state.enabled
              ? say("Key saved. Web is beside the message box.")
              : say("Key saved. Web is switched off.")}
        </p>
      )}
      {/* What leaves this computer stands in the open: it is the thing to know before saving a key. */}
      <div className="mt-2 space-y-1 text-xs text-ink3">
        <p>
          {say(
            "For a message you switch it on for, what you type in that message then goes to Brave with your key, and nothing else does.",
          )}
        </p>
        <p>
          {say(
            "If you let PM decide, search words taken from the last few messages you typed in a chat can go instead. With the assistant on, a line in the Focus box that is about the world goes too, without asking.",
          )}
        </p>
        <p>
          {say("Either way they go there even when your chat runs on a model on this computer.")}
        </p>
      </div>

      {state?.key === "unreadable" && (
        <Callout tone="warning" body="ink" live={false} className="mt-3">
          {say("PM can't read your saved Brave key right now.")}
        </Callout>
      )}

      <form onSubmit={(e) => void save(e)} className="mt-3" noValidate>
        <Field
          label={say("Brave Search API key")}
          description={say("Brave charges per search. PM doesn't count these in its spending.")}
          error={error}
        >
          {(cp) => (
            <Input
              {...cp}
              ref={inputRef}
              type="password"
              autoComplete="off"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setError(null);
                setSaid("");
              }}
              placeholder={
                hasKey ? say("•••••••• (saved, type to replace)") : say("Paste your key")
              }
            />
          )}
        </Field>
        <a
          href="https://brave.com/search/api/"
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-block text-xs text-ink3 underline hover:text-ink2"
        >
          {say("Get a key at brave.com/search/api →")}
        </a>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button type="submit" variant="secondary" aria-disabled={busy ? true : undefined}>
            {say("Save key")}
          </Button>
          {(hasKey || state?.key === "unreadable") && (
            <Button
              type="button"
              variant="tertiary"
              aria-label={say("Remove Brave Search key")}
              aria-disabled={busy ? true : undefined}
              onClick={() => void remove()}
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

      {hasKey && (
        <SettingRow label={say("Offer Web beside the message box")} emphasis="strong">
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={state.enabled}
              busy={busy}
              onChange={(on) => void change(() => setWebSearchEnabled(on), "")}
            />
          )}
        </SettingRow>
      )}

      {hasKey && state.enabled && (
        <SettingRow
          label={say("Let PM decide when to search")}
          description={say(
            "Your chat model decides when the web would help. What you typed in the chat can then go to Brave without you pressing Web.",
          )}
          helpId="settings-web-search-auto"
        >
          {(a11y) => (
            <Toggle
              {...a11y}
              checked={state.auto === true}
              busy={busy}
              onChange={(on) => void change(() => setWebSearchAuto(on), "")}
            />
          )}
        </SettingRow>
      )}

      <SectionInfo title={say("About web search")}>
        <p>
          {say(
            "PM gets up to six results back, each with a short excerpt, and gives them to the model along with what it found in your files. It doesn't open the pages. The ones the answer used are listed under it with the files, as links.",
          )}
        </p>
        <p>
          {say(
            "The links stay under the answer until PM closes or locks, because Brave doesn't allow keeping them longer.",
          )}
        </p>
        <p>
          {say(
            "Unless you let PM decide, it doesn't notice by itself when a question needs the web, so switch Web on when you ask about something recent. It turns off again after each message.",
          )}
        </p>
        <p>
          {say(
            "If you do, your chat model is asked one small extra question about every message, which costs a little, and on a model on this computer takes a moment. It is shown only what you typed: the message and up to three before it. Never your files, the answers or your profile. When PM searches, a line under the answer says what for. It doesn't search by itself when the words hold the name of somebody in your contacts. Press Web for that.",
          )}
        </p>
        <p>
          {say(
            "The Focus box can search as well, when the assistant is on. A chat that sees nothing in PM does it, after you press Search the web. If the search needs something PM knows, you always see the exact words first.",
          )}
        </p>
        <p>
          {say(
            "PM doesn't tell Brave which language you write in or where you are. Brave then gives results for English, so a question in another language can find less.",
          )}
        </p>
        <p>
          {say(
            "If a reply fails and you send the message again within five minutes, PM uses what the first search found, so you don't pay for it twice.",
          )}
        </p>
        <p>
          {say(
            "Brave says it keeps a record of searches for at most 90 days, for billing and troubleshooting, unless the law asks for something else.",
          )}
        </p>
        <p>
          {say(
            "PM doesn't try a key when you save it, because that would be a search you pay for. If Brave doesn't accept it, the first answer you ask for with Web on says so.",
          )}
        </p>
      </SectionInfo>
    </div>
  );
}
