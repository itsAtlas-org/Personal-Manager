# Changelog

World Map's own history. Its version is the one in `manifest.json`, separate from PM's.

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
