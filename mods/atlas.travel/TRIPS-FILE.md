# The file with your trips

"Save all trips to a file" in Travel writes a file, and "Bring in trips" reads it. You can also write one yourself, or
have a program do it, to bring in an old list. This is the whole format. Pictures you put on your trips aren't in it.

It is a JSON file (`.json`, in UTF-8):

```json
{
  "format": "pm-travel-trips",
  "version": 1,
  "trips": [
    {
      "name": "Fjords with the choir",
      "kind": "cruise",
      "people": 4,
      "from": "2019-05-03",
      "to": "2019-05-10",
      "note": "Rain on the first two days.\nThe cabin was on deck 5.",
      "details": [{ "name": "Ship", "value": "Example Star" }],
      "places": [
        { "town": "Bergen", "country": "Norway", "from": "2019-05-03", "to": "2019-05-05", "hotel": "Example Inn" }
      ],
      "journeys": [
        { "by": "flight", "day": "2019-05-03", "time": "09:40", "from": "LHR", "to": "BGO", "number": "XY 12" },
        {
          "by": "train",
          "day": "2019-05-05",
          "from": { "town": "Bergen", "country": "NO" },
          "to": { "town": "Oslo", "country": "NO" }
        }
      ],
      "costs": [
        { "category": "accommodation", "amount": 240.5, "currency": "EUR", "what": "Two nights, both rooms" },
        { "category": "food", "amount": 900, "currency": "NOK" }
      ],
      "budget": { "amount": 2500, "currency": "EUR" },
      "diary": [{ "day": "2019-05-04", "text": "Up the hill behind the harbour.\nRain again." }],
      "checklist": [{ "text": "Binoculars", "done": true }, { "text": "Book the cabin" }]
    },
    { "name": "Skiing", "kind": "ski", "from": "2004-02", "places": [{ "town": "Example Peak", "country": "AT" }] },
    { "name": "Camping by a lake", "from": "1998" },
    { "name": "With the school, no idea when" }
  ]
}
```

Everything in a trip can be left out, and so can every field below that doesn't say it is needed. Leave a field out when
you don't know it: don't write "unknown".

## A trip

| Field | What |
|---|---|
| `name` | At most 80 characters. Without one, Travel calls the trip after its places. |
| `kind` | One of `city`, `beach`, `nature`, `hiking`, `road`, `cruise`, `ski`, `festival`, `family`, `work`, `conference`, or a word of your own of at most 40 characters. |
| `people` | How many went, as a whole number from 1. |
| `from`, `to` | See below. |
| `note` | At most 10,000 characters. `\n` begins a new line. |
| `details` | At most 50, each with a `name` (60 characters) and a `value` (300 characters): a ship, a resort, the kilometres skied. |
| `places` | Where you stayed, at most 100. |
| `journeys` | How you travelled, at most 100. |
| `costs` | What you paid for, at most 500. |
| `budget` | What the trip may cost: an `amount` and a `currency`, as in a cost. |
| `diary` | What you wrote about its days: a `day` (`"2019-05-04"`), each once, and a `text` of at most 5,000 characters, and 100,000 in a trip. `\n` begins a new line. |
| `checklist` | What to do or to pack, at most 200: a `text` of at most 200 characters, and `"done": true` once it is ticked. |
| `id`, `documents` | Only Travel writes these. `id` is how it knows the trip again, and `documents` are the ones you added from PM. Leave them out of a file of your own. |

## When it was

`from` and `to` are the first and the last day, always written year first:

- `"2019-05-03"` is a day, `"2019-05"` only a month, and `"2019"` only a year.
- Without `to`, it is the same as `from`: one day, one month or one year.
- Without either, Travel keeps the trip without a date. You find it at the end of Past trips.
- If one is less exact than the other, Travel keeps only what both say: from `"2019-05-03"` to `"2019-06"` is May to June
  2019.

## Places

| Field | What |
|---|---|
| `town` | Needed. Any name, at most 80 characters. |
| `country` | Needed. Its two letters (`NO`) or its name in English or in the language PM is in (`Norway`). |
| `from`, `to` | Whole days only (`"2019-05-03"`). Without them it is the days of the trip. |
| `hotel` | Its name or its address, at most 80 characters. |
| `reference` | The booking reference, at most 40 characters. |

## Journeys

| Field | What |
|---|---|
| `by` | Needed: `flight`, `train`, `coach`, `ferry` or `car`. |
| `from`, `to` | Needed: an airport's three letters (`"LHR"`), or a place: `{ "town": "Oslo", "country": "NO" }`, with its `"airport"` if you like. |
| `day` | A whole day. Needed when the trip has whole days. |
| `time` | When it leaves, as `"09:40"`. |
| `number` | The flight or train number, at most 20 characters. |
| `reference` | The booking reference, at most 40 characters. |

Each journey between two places that Travel knows is a line on the map. Only a flight between two airports that it knows
counts in the distance flown.

## Costs

| Field | What |
|---|---|
| `amount` | Needed: a number in the currency you paid in, such as `129.5`, without quotes or a currency sign. |
| `currency` | Needed: its three letters, such as `EUR`, `USD` or `JPY`. |
| `category` | `accommodation`, `transport`, `fees`, `food` or `other`. Without it, it is `other`. |
| `what` | What it was, at most 200 characters. |

Travel converts nothing when it reads the file. Write each amount as it was paid.

## What happens when you bring it in

- Travel shows every trip first, and keeps only the ones you leave ticked.
- **A trip that is there already is skipped.** It is the same trip if it has the same `id`, or the same days and either
  the same name or the same places. Where you know only the month, the year or nothing, the name and the places both have
  to be the same. So you can add to your file and bring it in again. A trip you changed in the file isn't updated: delete
  it in Travel first.
- **A trip with something Travel can't read is left out**, and it says which one and why, such as
  `"costs 2, currency" is missing.` A field it doesn't know counts too, so a spelling mistake is never lost in silence.
  The other trips come in.
- Travel keeps 1,000 trips at most. A file can be as large as you like, and more than one can be brought in at once.
