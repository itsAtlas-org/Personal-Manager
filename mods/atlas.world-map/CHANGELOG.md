# Changelog

World Map's own history. Its version is the one in `manifest.json`, separate from PM's.

## 1.11.0

- A place you saved in Google Maps can go on your own list in PM: press Tell PM it's yours on its card, or Tell PM which
  are yours under Find one. PM shows them, and keeps the ones you tick.

## 1.10.0

- Your places puts your home, where you work and the other places you told PM about on the map. You add them in the
  Teach tab. It is off until you turn it on, and while it is on, PM streams the map no closer than a town.

## 1.9.1

- Some words come from PM's own translations now. Nothing looks different.

## 1.9.0

- From close by, every airport where a plane route ends has its name. Before, one beside a town that was named already
  never had one.

## 1.8.0

- The map starts as the street map. PM's colours is the plainer choice beside it, and World Map remembers which
  one you press. If you had PM's colours, press it once more: older versions didn't note whether you had chosen
  it.
- People who can't be placed yet are one group with one button, not one for each country: PM downloads the
  postcodes of the whole world at once now.

## 1.7.0

- The places you saved in Google Maps, on the map: the starred ones and your lists. Google gives them out only
  as a file, so you bring in an export from takeout.google.com. The new button Saved places says how.
- One list of them or all, a search that goes to a place, and a card for each.
- A full dot is exactly there, and a ring is about there, as Google's lists say only roughly where a place is.
- A new export takes the place of the lists that are in it.

## 1.6.0

- Plane routes: a line for every way you have flown, thicker the more often. They are the flights in the
  Travel mod.
- Hotspots: where you've been, warmer the more often, and a dot for each spot when you go closer. They are the
  places in Travel, with what you brought in there from Google Photos and Timeline.
- One year of them, or all.
- While either is on, PM streams the map no closer than a town, as it does for people: hotspots can show where
  you live.
- It needs a PM that passes them on (mod API 1.12).

## 1.5.2

- In German, Hindi and Simplified Chinese too, in the language PM is set to (Settings, General). An older PM shows
  it in English, as before.

## 1.5.1

- PM's colours and Street map are two buttons on the map now. They were one small list that only showed the
  one in use, so the street map was easy to miss.

## 1.5.0

- A fuller street map, if you like: choose Street map beside Map data. Woods, parks, schools, hospitals and
  shopping streets have colours of their own, roads are coloured by their kind and numbered, and shops,
  stations, sights, parks and mountain tops have their names. PM's colours stays as it was, and is what you
  start with.
- Both are drawn from the same map data: changing between them downloads nothing, and your downloaded areas
  work in both.

## 1.4.0

- In Skylight, the cards and the list are clear glass, as in PM.
- PM's high contrast setting draws the edges here too.
- A soft light follows the pointer and a click leaves a mark, when Motion is Full.

## 1.3.0

- World Map wears PM's seven looks, light and dark: its buttons, cards, list and the colours of the
  map itself follow the look, with the look's own faces.
- Names, borders and pins now stay readable against land and water in every look and colour scheme.
- What a postcode list is, and whether streaming and downloading can be used together, are folded
  under a question each.

## 1.2.1

- The help for Download this area says what it is for: it keeps a part of the map on your computer, nothing
  is downloaded until you press Download, and the download goes on when you close the window.
- When PM's Map data window doesn't open, the line under the map says what to do, and no longer that the
  window was closed too recently.

## 1.2.0

- Show on map: a button beside an address on somebody's record in PM's People tab, and beside where they are
  now, opens this map on that pin with its card. It turns people on, and shows that kind of place if you had
  turned it off. An address PM can't place yet opens the list of people on it, with Get the list beside it.
  The button needs a PM that can say which address to show (mod API 1.4); without that the rest works as
  before.
- Choose a map says that you can stream and download together, and has a button for both: Do both opens
  PM's window to turn streaming on, and then says how to get an area.
- A group and the list say how many people there are: "5 people here", or "3 people, 5 addresses" where
  somebody has more than one.
- Beside Get the list it says what a postcode list is: a small list and not the map, downloaded once, which
  pins need also while the map is streamed.

## 1.1.0

- People on the map, once you turn on Show people: a pin at every address in PM's People tab, a flag where
  somebody is now, and a ring with a number where several are close together.
- Press a pin for a card with the name, the address and how exact the pin is. Open in People leads to that
  person.
- A list beside the map has the same people, for the keyboard and for screen readers too. Home, Work, Other
  and Now choose what is shown.
- Addresses PM couldn't place stand at the end of the list, by country, with a button for the postcode list
  that would help.
- While people are shown PM doesn't stream single streets, so the map service can't tell whose street you
  are looking at, unless you told PM that it may. An area you have downloaded shows its streets all the same,
  and Download this area takes in the whole town while streets are held back.
- Turn people off, and PM streams streets again. If the map was at one that was held back, it goes back to
  the town first.
- The credit names the lists that people are placed by, while they are on the map.
- Nothing about anyone is stored. Once people were shown, World Map remembers which town the map was at and no
  closer, until you open the tab again.
- It needs a PM that can say where people are (mod API 1.3).

## 1.0.0

- The first version: a map of the world in its own tab, in PM's colours, light or dark. It starts as an
  outline of the world's land and fetches nothing until you choose to stream the map or to download an
  area.
- With map data it shows towns, roads, water, borders and street names, down to single streets.
- With streaming off it still draws your areas and what PM kept of the places you looked at. Where a part
  isn't on your computer the map stays as detailed as it can, and one line says so.
- Download this area opens PM's Map data window on what you are looking at, whether you stream or not. An
  area is drawn while it still comes in. The edges of your areas are drawn on the map, and you can turn
  them off.
- It needs a PM that can show map data (mod API 1.2).
- The map opens where you left it, and works with the keyboard alone.
