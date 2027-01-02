# Changelog

Travel's own history. Its version is the one in `manifest.json`, separate from PM's.

## 1.17.0

- Tell PM your places, under the numbers beside the map, offers PM your homes, where you probably work, and where else you
  spent many nights or days. PM shows the list and keeps the ones you tick, in the Teach tab. Travel isn't told which.

## 1.16.0

- Health can show your trips beside your steps, sleep and heart rate, once you turn that on in Health. Travel leaves it
  the name, the days and the towns of your trips, never an exact place, and gets nothing back.

## 1.15.1

- Some words come from PM's own translations now. Nothing looks different.

## 1.15.0

- Bring in a list of your own: notes, a table or a Notion export. A model makes trips of it. You see each trip with the
  lines it came from, what isn't in those lines, and every line that no trip was made from.
- Ask for ideas: a model suggests names for trips without one, and where one trip may be two or two may be one. You tick
  what is right.
- Both ask only a model on this computer, unless you let an online one read it.

## 1.14.0

- Flights end at their airports on the maps again. From afar the town's dot is large enough to cover them, and closer by
  each airport has its own dot and its name.
- If you like the lines on the towns' dots better, choose it under Where the lines of flights end, beside the map. World
  Map follows that too.

## 1.13.0

- Trips are found by where you spent your nights. Travel asks first where you lived, and you can have several homes,
  each with its days. Visits to one of them are no trips.
- A night away counts in a town close by too. A day out without a night still isn't a trip.
- Trips that came out as one can be split and joined, and Travel says where one may be two. The same works for a trip
  you have, on its own page.
- A place goes by the main town, not by a small neighbour or the airport's town.
- Long journeys by train, coach, car and ferry from Timeline are offered too, not only flights.
- The lines on the maps end on the dots of the places, not at an airport beside them. All of a trip is drawn: flights,
  trains, coaches, ferries and drives, and dotted where nobody wrote down how you got from one place to the next.

## 1.12.0

- Bring in trips reads Snapchat's export too: the places in your location history and in your memories. Nothing
  else in it is opened, so no chat, friend or picture.

## 1.11.0

- Travel uses the whole window now and has four parts: Trips, Map, Passport and Costs.
- Trips are cards with a small map, or a picture of yours, and how long it is until then or ago. Past trips are by
  year and can be searched.
- A trip has a page of its own: day by day with a diary, a checklist for before you go, a budget and what is left
  of it, its documents, and a map.
- The map can be moved and zoomed. Press a country or a town to see your trips there. Flight paths, hotspots, towns
  and wishes can each be shown or hidden.
- The passport has a stamp for each country, challenges that count by themselves, the regions of 18 countries such as
  the states of the US, and a wish list that ticks itself.
- Costs adds up all trips year by year, trip by trip and by what it was for.
- The file with all trips has the budget, the diary and the checklist too. An older Travel leaves trips from this
  version as they are and can't open them.

## 1.10.0

- A trip can hold more: what kind it was, such as a cruise or a conference, how many went, details by your own
  names, such as the ship or the kilometres skied, and a note of up to 10,000 characters.
- Add a cost: one line for each thing you paid for, in its own currency. Travel adds them up for each trip and
  each year, each currency by itself, or in one if you give the rates.
- A trip from long ago needs no days: a month, a year or nothing at all is enough.
- Save all trips to a file, and bring such a file in again. TRIPS-FILE.md says how to write one yourself. Travel
  shows what is in it first, skips the trips that are there, and says what it couldn't read.
- Add a trip and Add a flight or journey are one form now. So are Bring in past trips and Bring in tickets, and
  PM can look in your mail each time without being asked.
- Needs mod API 1.17.

## 1.9.0

- Bring in tickets no longer offers what is in Travel already. PM's list keeps those at its end, folded. Needs
  mod API 1.16.
- In a long list, tick one, hold Shift and click another: everything between them is ticked too.
- A country's name is no airport's any more. A flight to China was put at China Bay in Sri Lanka. Now Travel asks
  where in China it goes, and shows that country's airports.
- Bring in past trips says that Google Takeout on the web has no Timeline data, only your phone does, and says so
  again when a zip file has an empty Timeline in it.

## 1.8.1

- The part that reads .zip and CSV files is shared with the World Map now. Nothing looks or works differently.

## 1.8.0

- Where you've been says how much of the world you have seen, out of 195 countries, and lists your countries by
  continent.
- Make a picture draws your year, or all of them, as one picture with the map, the numbers and the countries. You
  say where it is saved, and whether your flights are on it.

## 1.7.0

- Bring in past trips, which was called Bring in from Google, also reads the flights in a file from OpenFlights
  or myFlightradar24, and puts them together as trips. You untick what isn't right.
- Travel knows airports that closed or got other letters, such as Berlin Tegel (TXL), when a flight names one.

## 1.6.0

- Where you've been shows how long you were in the air, as an estimate from the distance, and the airports and
  airlines you flew with most. The airline comes from the flight number.

## 1.5.0

- Add a document to a trip: a ticket, a boarding pass or an insurance that PM has, also from Google Drive. PM lists
  your documents with the likely ones first, you tick, and a press opens one in PM's reader. Travel gets only
  their titles.

## 1.4.0

- Bring in tickets, which was called Bring in from your calendar, also brings in the bookings that PM finds in
  your mail, with the flight number and the booking reference. PM looks there only when you ask it to in its
  list, and Travel gets only what you tick.

## 1.3.0

- Bring in from your calendar: PM lists the flights, trains and stays it finds in your calendars, you tick
  the ones for Travel, and Travel puts each in the trip it belongs to. You see how it understood them first.
- It needs a PM that has that list (mod API 1.13).

## 1.2.0

- World Map can show your flights as lines and the places you've been as hotspots. Turn on Plane routes or
  Hotspots there. If you kept only towns, it shows only towns.
- It needs a PM that passes them on (mod API 1.12).

## 1.1.1

- In German, Hindi and Simplified Chinese too, in the language PM is set to (Settings, General). An older PM shows
  it in English, as before.

## 1.1.0

- Bring in from Google: Travel reads a Google Photos export or your phone's Timeline file, on this computer,
  and finds the trips and flights in it. You tick the ones to keep.
- You choose whether it remembers only the town of each day, or the exact spot as well. Both can be deleted
  again.
- Where you've been counts those days too.

## 1.0.0

- The first version. Your trips in a tab of their own, each with its flights and other journeys, the places
  you stay in, and booking references. The dates are on PM's Calendar.
- Where you've been, for each year or all of them: countries, towns, nights away, flights and how far you
  flew, with a small map of the world.
- Airports and countries come with the mod, so nothing is looked up on the internet.
