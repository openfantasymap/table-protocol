# OpenFantasyMap's VTT and vtt-rust

Design notes for OpenFantasyMap's virtual tabletop side. `vtt-rust`
(openfantasymap/vtt-rust, read through the GitHub API) is the **tile-data** half of the `vtt`
service: Mapbox vector tiles (`/{world}/{layer}/{z}/{x}/{y}.mvt`), layer GeoJSON
(`/{world}/{layer}.geojson`), each world's style (`/{world}/map.json`) and the world catalog
(`/timelines.json`), with temporal filtering by `?atDate=<year>`. The Python `vtt` service keeps
search, tracks, events, MCP and the Foundry scene generator (`/vectors/{world}`); the map front ends
(`front/ofm-map-2` and its variants) draw it all.

So the tile server does not need to know about parties. What Tabula gives the VTT is the context: where the
party is, when it is, and what it owns.

## Where: worlds, places, holdings

* `context.location.world` is an OpenFantasyMap **world slug** as `/timelines.json` lists it (the
  `{world}` of every vtt-rust path). `place` is a place's name or key; `layer` and `feature` MAY
  point at a feature (a city, a district) in one of the world's layers, so the map can fly to it.
  `lon`/`lat` are the fallback.
* Each holding MAY have its own `location` (a bastion's keep, a ship's berth, a lair's district).
* `hidden: true` keeps a location from players (only the master's map shows it).

The map front end reads the context (with the player's or the master's AOTM session, or an
observer token for a stream) and draws, client-side, a small GeoJSON of the party and its holdings
over the world's tiles. vtt-rust and the Python service need no change for this.

## When: the calendar and temporal layers

Worlds with timed layers (`map.json` `metadata.ofm.timed[]`, `from`/`to` fields) are filtered by
`?atDate=<year>`. A game's calendar is counters (days, scores, missions), not years, so the
mapping is the group's: `location.atDate` carries the year the group says the campaign is in (set
by the master with the party's location), and the map front end passes it as `atDate` to every
tile and GeoJSON request. A world whose own calendar the group enters (named months, a setting's
dating) can label `calendar.now` with it; the protocol never needs to understand it.

## Live play

During a session the VTT joins the table's Lilienstern realtime room (`session.room`), like any
other client: it listens for `tabula` events to refresh the context (a holding report, a token
moving to a new place as a `location` change), and MAY use the room's state channel (with its
interest management by x/y) for token positions, which Tabula does not log.

## Changes, in order

1. **Front end** (`front/ofm-map-2`): a "table" mode that loads a party's context, centres the map
   on `location`, shows holdings and the party, applies `atDate`, and follows the room.
2. **Master tools**: setting the party's location (a click on the map) and a holding's location;
   both end up in the log (`holding.attach.location`, and `event.raise` with a `location`, which
   moves the party or, with a holding target, a holding).
3. **vtt (Python)**: optionally, `/vectors/{world}` (the Foundry scene generator) MAY accept a place
   from the context to build a scene around where the party is.
4. **vtt-rust**: nothing required. If a world wants it, a `local`-mode layer of a party's holdings
   could be exported by AOTM as a static GeoJSON next to `timeline.json`, but holdings are private
   by default, so this is opt-in per party.
