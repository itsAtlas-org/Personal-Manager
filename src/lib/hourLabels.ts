// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hours down the side of Day and Week, in the clock the reader's locale uses, as the events beside
// them are (`formatClock`) and as Google Calendar writes them: "13:00" on a 24-hour clock, "1 PM" on a
// 12-hour one. Pure but for the locale, which a test passes.

/** Whether `locale` (the reader's own when left out) counts its hours to twelve. */
export function twelveHourClock(locale?: string): boolean {
  return new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12 === true;
}

/** The hour lines' labels: the instants `at`, read in `zone` (this computer's when left out). A zone
 *  half an hour off keeps its minutes ("1:30 PM"). */
export function hourLabels(at: readonly Date[], zone?: string, locale?: string): string[] {
  const options = { timeZone: zone };
  if (!twelveHourClock(locale)) {
    const full = new Intl.DateTimeFormat("en-GB", {
      ...options,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    return at.map((d) => full.format(d));
  }
  const minutes = new Intl.DateTimeFormat("en-GB", { ...options, minute: "numeric" });
  const hour = new Intl.DateTimeFormat(locale, { ...options, hour: "numeric" });
  const both = new Intl.DateTimeFormat(locale, { ...options, hour: "numeric", minute: "2-digit" });
  return at.map((d) => (Number(minutes.format(d)) === 0 ? hour : both).format(d));
}
