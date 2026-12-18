# Shared worlds: tables meeting in one OpenFantasyMap world

Several tables (several GMs' Foundry worlds, or any other client) play in the same
OpenFantasyMap world at once. Each table sees the others' tokens on its own scenes of the same
place, and changes to the world (a door opened, a wall blown up) reach every table. They play in
**real time** or in **turns**.

The Foundry side is `ofm-shared-world` 2.x (setting *Shared-world transport: Lilienstern rooms*;
MQTT/geomqtt stays as the other transport). The server side is Lilienstern's realtime rooms
(`docs/REALTIME.md`) with **world rooms** (`docs/TABULA.md`, "World rooms").

## Rooms

* `GET /tabula/worlds/{world}/room[?area=…]` with the GM's sign-in token (Zitadel, the one Tabula
  for Foundry keeps; an app token is refused) gives `{room, game: "ofm-world", world, area,
  ticket}`. Every table asking for the same world (and area) gets the same room; the server holds
  it (no host) and writes nothing in it.
* `{world}` is the catalogue's slug (`timelines.json`), the `world` of `location` (SPEC §4,
  `integrations/vtt.md`) and of Map Canvas's scene flags. `area` splits a large world; the Foundry
  module uses one room per world (interest circles do the rest), and MAY use the 2.0 tile key
  (`z/x/y` at the zoom where the scene spans one tile) when a world gets crowded (cap 64 peers).
* The page joins `/rt?ticket=<ticket>` (pages from any origin; the ticket opens that room only,
  for a day). The GM's client fetches the room and stores `{room, ticket}` in a world setting, so
  the players' clients of that Foundry world join it too (to see ghosts) without a sign-in. A
  ticket only lets one into that world's room, where tables show what they choose to show.
* Rooms live in memory: an empty room ends after 15 minutes, any room after a day; the next
  `GET` opens a new one (clients that are refused `no-room` ask again).

## Who is who

* A **table** is a Foundry world (`tb`: the world's id and a random suffix, made once by the GM;
  other clients choose their own). Every client of that world is a peer in the room.
* The table's **speaker** (the first active GM) publishes the table's state and sends its world
  changes; players' clients only listen.

## The state channel: tokens (real time)

The speaker publishes one state (≤ 512 bytes, about 5 a second when tokens move):

```json
{ "x": -656, "y": -569, "tb": "ofm-modules-test-k2Qx", "t": [["Y3Kp…", 12, -4, "Alda"], …], "more": true }
```

* `x`, `y`: the centre of the table's scene in **world metres** (equirectangular: `x = lng ×
  111320`, `y = lat × 110574`), so Lilienstern's interest management works in metres.
* `t`: tokens as `[id, dx, dy, name?]`, metres from (`x`, `y`), players' tokens first; `more`
  when some did not fit. Hidden tokens are never sent.
* Each client subscribes (`sub`) to a circle around its own scene (radius: the scene's diagonal,
  at least 200 m): tables elsewhere in the world cost nothing.
* Other tables' tokens show as ghosts (`<tb>:<token id>`), converted back to each scene's pixels.
  A table's ghosts go when its last peer leaves (the `leave` event, 30 s after a drop).

## Ordered events: world changes

```json
{ "type": "world", "data": { "tb": "…", "kind": "blast", "world": "rock_of_bral_upper", "polygon": [[lng, lat], …] } }
{ "type": "world", "data": { "tb": "…", "kind": "door",  "world": "…", "c": [lng1, lat1, lng2, lat2], "ds": 1 } }
```

* Geometry is in lon/lat: every table applies the change to its own scene of the same place.
  Scenes made by Map Canvas from the same world share the generator's walls, so a door is found by
  its ends (within half a metre) and a blast cuts the same walls (ofm-blastzone's
  `api.blastPolygon(scene, polygon, {remote: true})`).
* A table ignores its own events (`tb`) and applies others' only when its scene is of that world.
* Other modules MAY send `world` events with their own `kind` (`api.publish(kind, data)`):
  an item moved, a holding's flag raised. Unknown kinds are ignored.

## Turns

With *How tables share time: Turns*, tokens are not live: each table's moves and changes go with
its turn's submission and apply when the turn closes.

| event | data | sent by |
|---|---|---|
| `turn-open` | `{n, deadline, tb}` | the table that won the claim `turn:<n>` |
| `turn-submit` | `{n, tb, moves: [[id, x, y, name]…] (world metres), changes: [world change…]}` | each table; the last one counts |
| `turn-close` | `{n, tb}` | the table that won the claim `close:<n>` |

* **Opening:** any table may open turn `n = last + 1` once the previous one closed: it claims
  `turn:<n>` (first come wins; the others' claims fail) and sends `turn-open` with a deadline on
  the server's clock (`now + TURN_SECONDS`).
* **Closing:** when every table present (seen on the state channel, or by its submit) has
  submitted, or after the deadline, any table claims `close:<n>` and sends `turn-close`. Each
  table's client checks this after every event and at the deadline, so no table has to stay.
* **Resolving:** nobody referees. Every client folds the same ordered events
  (`ofm-shared-world/scripts/turns.js`): a `turn-open` counts only for `last + 1` with no turn
  open; submits count only for the open turn (the last per table); `turn-close` resolves it.
  Moves and changes apply in the order of the tables' last submits. Late submits are dropped
  (they do not roll into the next turn).
* **Timeouts and leavers:** a table that leaves mid-turn stops counting as present (its claim
  is released by the server); the deadline closes the turn anyway. A table that comes back gets
  the events it missed (`have`) and rebuilds the turn.
* Lilienstern's lockstep rooms (`/ws`) are the alternative for worlds that need one authoritative
  simulation (a rules engine stepping the world); shared Foundry tables do not: each GM rules
  their own table, the room only orders what they share.

## Tabula

Where a table is also a Tabula party (`tabula-foundry` linked):

* **Where and when:** the party's `location` gives the world (and `atDate` for timed worlds); a
  party's `location` change can move the table's interest circle, and the party can be shown to
  other tables as one ghost at `location.lon/lat` (opt-in per party; hidden locations never).
* **Logging:** world changes that matter to the party (a blast where the party is, a turn
  resolved) MAY be offered to the GM as `event.raise` proposals for the party's log, with a
  `note` and the `world`/`location`. The shared world never writes to a party's log by itself,
  and the party log is never sent to the shared world.
* Not built yet: today the module only reuses Tabula's sign-in token to open the world's room.

## Persistence

The room keeps the last 2,000 events (4 MB) for late joiners; nothing else is stored. Positions
are ephemeral (the state channel keeps only each table's last). A world's lasting changes live in
each table's own scenes (the walls a blast cut stay cut). A persistent world log (for example a
Tabula-like log per shared world, or geomqtt objects) is future work.

## Tests

`ofm-shared-world/test/shared.test.mjs` (projection, packing, the turn fold), Lilienstern's
`origin_tests.rs` (world rooms, tickets), and an end-to-end run: two Foundry tables (two GM
clients) and a scripted Node table against a local Lilienstern: live token moves, a blast
propagated, a full turn, a reconnect.
