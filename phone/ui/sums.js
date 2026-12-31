// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the phone wrote down (TrialLog.kt), as the few numbers that decide something.

export const middle = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

export function read(lines) {
  return lines
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

/** What the battery lost with the screen off and no cable, while the connection was open or wasn't. */
function resting(log, open) {
  let hours = 0;
  let level = 0;
  let charge = 0;
  const live = new Set(["listening", "alive", "mail", "lost"]);
  for (let i = 1; i < log.length; i++) {
    const [a, b] = [log[i - 1], log[i]];
    const kinds = open
      ? live.has(a.kind) && live.has(b.kind)
      : a.kind === "battery" && b.kind === "battery";
    const apart = (b.t - a.t) / 3_600_000;
    // More than an hour between two lines means the phone was off, or PM wasn't running.
    if (!kinds || a.plugged || b.plugged || a.screen || b.screen || apart > 1) continue;
    hours += apart;
    level += a.level - b.level;
    charge += a.charge - b.charge;
  }
  // The counter is in millionths of an ampere hour. Some phones don't have one and say the least number.
  const counted = Math.abs(charge) < 1e9;
  return {
    hours,
    perHour: hours ? level / hours : null,
    milliamps: hours && counted ? charge / 1000 / hours : null,
  };
}

export function sums(log) {
  const mails = log.filter((l) => l.kind === "mail" && l.delay !== undefined);
  const delays = (some) => {
    const d = some.map((l) => Math.max(0, l.delay));
    return { count: d.length, middle: middle(d), longest: d.length ? Math.max(...d) : null };
  };
  let connected = 0;
  let away = 0;
  for (let i = 1; i < log.length; i++) {
    const apart = log[i].t - log[i - 1].t;
    if (["listening", "alive", "mail"].includes(log[i - 1].kind)) connected += apart;
    else if (log[i - 1].kind === "lost") away += apart;
  }
  return {
    mails: delays(mails),
    asleep: delays(mails.filter((l) => !l.screen)),
    connected: connected / 3_600_000,
    away: away / 3_600_000,
    lost: log.filter((l) => l.kind === "lost").length,
    open: resting(log, true),
    plain: resting(log, false),
  };
}
