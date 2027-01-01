// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mods disclaimer, before any mod can be used on this computer (Mods spec §1.13). "I understand"
// is `accept_mods_disclaimer`, and the backend remembers it per device AND per vault, so a new machine
// (a backup restored there included) or a vault the person joins asks again. What it says is
// `ModsDisclaimer`, the one text the first-open screen of an auto-installed mod shows too (D17: that
// screen's "Turn on" also counts as accepting, so the next read here finds it accepted without a press).
//
// It stands in three places, the one notice in all: in front of the Mods tab's sections, and in front
// of a running mod's frame in that mod's own tab (ModTab, #1213) and in its panel on Focus (FocusModPanel). A mod's consent travels with the
// vault, so a mod that came with a restored or shared vault is on; on a computer that hasn't accepted
// the notice, its tab shows the notice instead of the mod, and accepting it there opens the mod. Every
// way to a mod's page (the sidebar, Ctrl K, the Calendar's Pinboard dots, the pop-out's links) ends in
// that tab, and the one other place its frame is mounted, a panel on Focus that opens it in place (FocusModPanel), has
// this gate too, so no mod's code runs here before the answer.
//
// The gate answers only what the backend says: while it hasn't answered, or can't, nothing behind it
// is shown, because "nobody has told me" is not "they accepted". It reads again on every
// `mods://changed` (a "Turn on" elsewhere writes the same record) and after its own button. While the
// first answer is on its way the Mods tab says "Loading…"; a mod's tab draws nothing (`reading`), so on
// a computer that has accepted the mod simply appears, with no line flashing in front of it first.

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { acceptModsDisclaimer, modsDisclaimerState, onModsChanged } from "../../lib/ipc";
import { runModAction, clearModError, useModActions } from "../../lib/modActions";
import { failureText, type ModsDisclaimerState } from "../../lib/modsTypes";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import { useDisclaimerShowing } from "../../lib/useDisclaimerShowing";
import { Button, Callout, Card } from "../ui";
import { ModsDisclaimer } from "./ModsDisclaimer";
import { say } from "../../kit/lib/words";

const KEY = "disclaimer";

const LOADING = <p className="text-sm text-ink3">{say("Loading…")}</p>;
const AS_IS = (screen: ReactNode) => screen;

export function ModsDisclaimerGate({
  children,
  reading = LOADING,
  shell = AS_IS,
}: {
  children: ReactNode;
  /** What shows while the first answer is on its way: the Mods tab's "Loading…" line by default. */
  reading?: ReactNode;
  /** What the gate's own screens (the notice, a read that failed) are drawn in; never `children`.
   *  The Mods tab draws them as they are; a mod's tab puts them in its panel, under the mod's name. */
  shell?: (screen: ReactNode) => ReactNode;
}) {
  const [state, setState] = useState<ModsDisclaimerState | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const asked = useRef(0);
  const alive = useRef(true);
  const { busy, errors } = useModActions();
  // Its own id: a mod's tab that is retiring (hidden, see ModTabHost) can briefly sit beside another
  // screen that holds this notice, and a heading's id must name one element.
  const titleId = useId();

  const read = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const next = await modsDisclaimerState();
      if (alive.current && mine === asked.current) {
        // An answer that carries a `problem` is the backend saying it couldn't tell (this device's
        // record couldn't be read just then), not that the person withdrew: it never replaces an
        // acceptance already held, so a mod's running frame isn't taken down by it.
        setState((prev) => (prev?.accepted && next.problem ? prev : next));
        setReadError(null);
      }
    } catch (e) {
      if (alive.current && mine === asked.current) {
        setReadError(failureText(e, say("PM couldn't check whether you've read this.")));
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void read();
    const stop = subscribeUntilCleanup(() => onModsChanged(() => void read()));
    return () => {
      alive.current = false;
      stop();
    };
  }, [read]);

  // The full text is on screen from the moment the backend says it isn't accepted yet, until it is.
  // Each such stretch is one showing for the count behind a mod's "Don't show this again" (that box
  // is never offered here: this screen is always in full).
  useDisclaimerShowing(state !== null && !state.accepted, false);

  // Once a read has said "accepted", a later read that fails (throws) or answers with a `problem` keeps
  // the acceptance: nothing changed. Only an answer of "not accepted" with no problem takes it away.
  if (state?.accepted) return <>{children}</>;

  if (state === null) {
    if (!readError) return reading;
    return shell(
      <div className="space-y-3">
        <Callout size="md">{readError}</Callout>
        <Button variant="secondary" onClick={() => void read()}>
          {say("Try again")}
        </Button>
      </div>,
    );
  }

  const working = busy.has(KEY);
  const error = errors.get(KEY) ?? null;
  return shell(
    <section aria-labelledby={titleId} data-help="mods-disclaimer">
      <Card className="space-y-4 p-5">
        <h2 id={titleId} className="pm-h2 font-head text-base font-semibold text-ink">
          {say("Before you use mods")}
        </h2>
        {state.problem && (
          <Callout tone="warning" size="md" live={false}>
            {say(
              "PM couldn't tell whether you've already read this, so it is asking again: {problem}",
              { problem: state.problem },
            )}
          </Callout>
        )}
        <ModsDisclaimer />
        {error && <Callout size="md">{error}</Callout>}
        <Button
          variant="primary"
          disabled={working}
          onClick={() => {
            clearModError(KEY);
            void runModAction(
              KEY,
              say("Saving"),
              say("PM couldn't save that."),
              acceptModsDisclaimer,
            ).then(() => read());
          }}
        >
          {working ? say("Saving…") : say("I understand")}
        </Button>
      </Card>
    </section>,
  );
}
