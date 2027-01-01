# Changelog

Finances's own history. Its version is the one in `manifest.json`, separate from PM's.

## 1.3.4

- Nothing you can see: how money is read and written is shared with the Travel mod now.

## 1.3.3

- In German, Hindi and Simplified Chinese too, in the language PM is set to (Settings, General). An older PM shows
  it in English, as before.

## 1.3.2

- Money, months and times follow PM's Region format (Settings, General): as this computer writes them, the
  British way or the American way. An older PM leaves it to the computer, as before.

## 1.3.1

- Add to Finances, on a repeating event in PM's Calendar, opens this tab with that event waiting for its
  amount, also when the tab wasn't open yet. Needs PM 3.337.0.

## 1.3.0

- Add bank statements as CSV files. You say once which column is what, and the next file from that bank is
  read the same way: one signed amount or money out and in apart, lines above the table, either date order,
  several currencies, and a fee.
- Files may overlap: no payment is counted twice.
- What went out and came in, month by month, with the payments behind it.
- Payments that look like a subscription are suggested. None is added without you.
- The file is read in the tab and not kept, and PM's assistant doesn't read the payments. Needs PM 3.312.0.

## 1.2.0

- PM can keep your subscriptions in your Google Calendar, once you turn that on: one repeating event each,
  in the calendar you pick, shown to you before anything is written. PM writes it, never Finances.
- The amounts can be left out there.
- What somebody changes in one of those events is offered here, and nothing is taken over without you.
- Needs PM 3.311.0 or later.

## 1.1.0

- Bring in subscriptions you already have in a calendar. PM shows its own list of the repeating events,
  yearly ones too, and Finances gets only the ones you tick. They wait until you have typed the amount.
- Needs a PM with mod API 1.6 (3.310.0) or later.

## 1.0.0

- The first version. Subscriptions you type in: a name, an amount in any currency, how often, the next
  charge and how many days ahead you have to cancel.
- What they come to in a month and in a year, one line for each currency.
- The coming charges and the last days to cancel are on PM's Calendar.
