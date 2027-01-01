// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Devices: PM on the person's phone, linked with this one. A code to scan, the same six digits on
// both, and then how the two are doing. All of it is as Rust says it is (`linked/run.rs`), which says each time
// something changed; nothing connects to anything before a code is asked for here.

import { useCallback, useEffect, useState } from "react";

import { say } from "../../kit/lib/words";
import {
  linkedAgree,
  linkedCancel,
  linkedDevices,
  linkedDifferences,
  linkedEndedRead,
  linkedInvite,
  linkedRemove,
  linkedSettings,
  onLinkedChanged,
} from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { LinkDifference, LinkedDevice, LinkedDevices } from "../../lib/types";
import { formatWhen } from "../../lib/format";
import {
  Button,
  Callout,
  ConfirmDialog,
  Explain,
  Input,
  SectionLabel,
  SettingRow,
  Toggle,
} from "../ui";
import { differenceName, differencePart, isDown, isWaiting, linkText } from "./devicesWords";

export function DevicesSettings() {
  const [all, setAll] = useState<LinkedDevices | null>(null);
  const [both, setBoth] = useState<LinkDifference[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState<LinkedDevice | null>(null);

  const read = useCallback(async () => {
    try {
      setAll(await linkedDevices());
      setBoth(await linkedDifferences());
    } catch (e) {
      setError(String(e));
    }
  }, []);
  useEffect(() => {
    void read();
    return subscribeUntilCleanup(() => onLinkedChanged(() => void read()));
  }, [read]);
  // A code that nobody looks at any more is no longer good.
  useEffect(() => () => void linkedCancel().catch(() => {}), []);

  async function run(step: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await step();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      await read();
    }
  }

  const code = all?.links.find((l) => isWaiting(l));
  const devices = all?.links.filter((l) => !isWaiting(l)) ?? [];
  return (
    <div data-help="settings-devices">
      {error && <Callout className="mt-2">{error}</Callout>}
      {all?.ended != null && (
        <Callout tone="info" body="ink" className="mt-2">
          <div className="flex items-center justify-between gap-4">
            <span>
              {all.ended
                ? say("{device} ended the link. What it had sent is still here.", {
                    device: all.ended,
                  })
                : say("The other device ended the link. What it had sent is still here.")}
            </span>
            <Button size="sm" onClick={() => void run(linkedEndedRead)}>
              {say("OK")}
            </Button>
          </div>
        </Callout>
      )}

      {all?.joined.map(({ name, with: other }) => (
        <Callout key={`${name} ${other}`} tone="info" body="ink" className="mt-2">
          <div className="flex items-center justify-between gap-4">
            <span>
              {say(
                "A new device, {name}, was linked with {device}. If that wasn’t you, remove it there.",
                { name, device: other },
              )}
            </span>
            <Button size="sm" onClick={() => void run(linkedEndedRead)}>
              {say("OK")}
            </Button>
          </div>
        </Callout>
      ))}

      <div id="sec-devices-linked" data-settings-section className="pm-set-section">
        <SectionLabel
          explain={
            <Explain title={say("What does a link do?")}>
              <p>
                {say(
                  "Tasks, projects and the Pinboard are the same on both, and your phone’s health data comes to this computer. Mail and calendars are not sent: each device reads them from your accounts itself. Passwords and sign-ins are never sent.",
                )}
              </p>
              <p>
                {say(
                  "What you change while the two can’t reach each other is told when they next meet. If both changed the same thing, the later change stays.",
                )}
              </p>
              <p>
                {say(
                  "All of it is encrypted from one device to the other, and only the two of them can read it.",
                )}
              </p>
            </Explain>
          }
        >
          {say("Your devices")}
        </SectionLabel>
        <p className="mt-2 text-sm text-ink3">
          {say("PM for Android is still being tested and can’t be downloaded yet.")}
        </p>
        <div className="mt-4 flex flex-col gap-3">
          {devices.map((d) => (
            <Device
              key={d.link}
              device={d}
              busy={busy}
              onAgree={() => void run(() => linkedAgree(d.link))}
              onRemove={() => setLeaving(d)}
            />
          ))}
          {code ? (
            <Code code={code} onCancel={() => void run(linkedCancel)} />
          ) : (
            <div>
              <Button
                variant={devices.length ? "secondary" : "primary"}
                disabled={busy || !all}
                onClick={() => void run(linkedInvite)}
              >
                {busy ? say("One moment…") : say("Link a phone")}
              </Button>
            </div>
          )}
        </div>
      </div>

      <div id="sec-devices-how" data-settings-section className="pm-set-section">
        <SectionLabel>{say("How they connect")}</SectionLabel>
        <div className="pm-set-rows mt-4">
          <SettingRow
            label={say("This computer’s name")}
            description={say("What your phone calls it.")}
          >
            {(a11y) => (
              <Name
                key={all?.name}
                a11y={a11y}
                name={all?.name ?? ""}
                onSave={(name) => void run(() => linkedSettings({ name }))}
              />
            )}
          </SettingRow>
          <SettingRow
            label={say("Allow the long way")}
            explain={
              <Explain title={say("What is the long way?")}>
                <p>
                  {say(
                    "The two look for a direct way to each other, at home and over the internet. A public relay helps them find each other, and sees that the two are online and from which address.",
                  )}
                </p>
                <p>
                  {say(
                    "Some networks let no direct way through. Off, PM then sends nothing and keeps trying. On, what you changed goes through that relay, still encrypted so that the relay can’t read it. It counts only if it is on for both devices.",
                  )}
                </p>
              </Explain>
            }
          >
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={!!all?.relay}
                disabled={!all}
                onChange={(relay) => void run(() => linkedSettings({ relay }))}
              />
            )}
          </SettingRow>
          <SettingRow label={say("Take my phone’s health data")}>
            {(a11y) => (
              <Toggle
                {...a11y}
                checked={!!all?.takes_health}
                disabled={!all}
                onChange={(takesHealth) => void run(() => linkedSettings({ takesHealth }))}
              />
            )}
          </SettingRow>
        </div>
      </div>

      <div id="sec-devices-both" data-settings-section className="pm-set-section">
        <SectionLabel>{say("Changed on both")}</SectionLabel>
        {both.length === 0 ? (
          <p className="mt-3 text-sm text-ink3">
            {say(
              "Nothing was changed on two devices at once. If it happens, both versions are kept here for 90 days.",
            )}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-3">
            {both.map((d) => (
              <li key={d.id} className="text-sm">
                <p className="font-medium text-ink">
                  {differenceName(d)} · {differencePart(d)}
                </p>
                <p className="text-ink2">
                  {say("Stayed: {text}", { text: d.kept || say("empty") })}
                </p>
                <p className="text-ink3">
                  {say("Replaced: {text}", { text: d.lost || say("empty") })} (
                  {d.lost_by ? `${d.lost_by}, ${formatWhen(d.at)}` : formatWhen(d.at)})
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={leaving != null}
        title={
          leaving?.name
            ? say("Remove {device}?", { device: leaving.name })
            : say("Remove this device?")
        }
        confirmLabel={say("Remove")}
        danger
        busy={busy}
        onClose={() => setLeaving(null)}
        onConfirm={() =>
          void run(async () => {
            if (leaving) await linkedRemove(leaving.link);
            setLeaving(null);
          })
        }
      >
        <p>
          {say(
            "The link ends at once, and what came from the phone stays here. The phone deletes what it has from this computer, now or when it is next online. To link the two again, scan a new code.",
          )}
        </p>
      </ConfirmDialog>
    </div>
  );
}

function Device({
  device,
  busy,
  onAgree,
  onRemove,
}: {
  device: LinkedDevice;
  busy: boolean;
  onAgree: () => void;
  onRemove: () => void;
}) {
  const name = device.name || say("Your phone");
  if (device.stage === "check") {
    return (
      <div
        className="rounded-[var(--radius-sm)] border border-border p-4"
        role="group"
        aria-label={say("Compare the digits")}
      >
        <p className="text-sm text-ink2">{say("Does your phone show the same six digits?")}</p>
        <p className="my-3 font-mono text-3xl tracking-widest text-ink">{device.check_number}</p>
        <div className="flex gap-2">
          <Button variant="primary" disabled={busy} onClick={onAgree}>
            {say("They are the same")}
          </Button>
          <Button disabled={busy} onClick={onRemove}>
            {say("They are different")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-[var(--radius-sm)] border border-border flex items-start justify-between gap-4 p-4">
      <div className="min-w-0">
        <p className="font-medium text-ink">{name}</p>
        <p
          className={isDown(device) ? "text-sm font-medium text-ink" : "text-sm text-ink2"}
          aria-live="polite"
        >
          {linkText(device, name)}
        </p>
        {device.phase !== "open" && device.met_at && (
          <p className="text-sm text-ink3">
            {say("Last met {when}.", { when: formatWhen(device.met_at) })}
          </p>
        )}
      </div>
      <Button size="sm" variant="tertiary" disabled={busy} onClick={onRemove}>
        {say("Remove")}
      </Button>
    </div>
  );
}

/** The code, drawn on white whatever the look: a camera reads dark on light. */
function Code({ code, onCancel }: { code: LinkedDevice; onCancel: () => void }) {
  const [copied, setCopied] = useState(false);
  const over = code.phase === "stopped";
  const size = code.picture.length;
  const text = code.code ?? "";
  return (
    <div className="rounded-[var(--radius-sm)] border border-border flex flex-wrap items-center gap-5 p-4">
      {size > 0 && !over && (
        <svg
          viewBox={`-4 -4 ${size + 8} ${size + 8}`}
          role="img"
          aria-label={say("The code for your phone’s camera")}
          className="h-64 w-64 rounded-lg bg-white"
          shapeRendering="crispEdges"
        >
          <path
            fill="#000"
            d={code.picture
              .flatMap((row, y) => [...row].map((c, x) => (c === "1" ? `M${x} ${y}h1v1h-1z` : "")))
              .join("")}
          />
        </svg>
      )}
      <div className="min-w-0 flex-1 text-sm">
        {over ? (
          <p className="text-ink2">{say("This code no longer works. Make a new one.")}</p>
        ) : (
          <ol className="list-decimal space-y-1 pl-5 text-ink2">
            <li>{say("Open PM on your phone, and its menu.")}</li>
            <li>{say("Tap Link with your computer, and hold the camera on this code.")}</li>
            <li>{say("Both then show six digits. If they are the same, say so on both.")}</li>
          </ol>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {!over && (
            <Button
              size="sm"
              onClick={() =>
                void navigator.clipboard?.writeText(text).then(
                  () => setCopied(true),
                  () => {},
                )
              }
            >
              {copied ? say("Copied") : say("Copy it as text")}
            </Button>
          )}
          <Button size="sm" variant="tertiary" onClick={onCancel}>
            {over ? say("Close") : say("Cancel")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Name({
  a11y,
  name,
  onSave,
}: {
  a11y: object;
  name: string;
  onSave: (name: string) => void;
}) {
  const [text, setText] = useState(name);
  const save = () => text.trim() !== name && onSave(text.trim());
  return (
    <Input
      {...a11y}
      className="w-56"
      maxLength={60}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}
