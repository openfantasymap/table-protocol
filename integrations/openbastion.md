# OpenBastion as a holding

Design notes for OpenBastion (`/srv/games/openbastion`, openfantasymap/openbastion) as the first
real holding engine, `openbastion/1`. Nothing here changes OpenBastion yet; another piece of work
is adding a book-shaped bastion rules model and editor to it (`js/book.js`), and these notes are
meant to fit it.

## Why it fits

OpenBastion already works the way Tabula wants a holding to work:

| OpenBastion | Tabula |
|---|---|
| a bastion is its first state and its commands; `engine.js` is pure and seeded | a holding's state is the replay of its orders (SPEC §14) |
| `fingerprint(state)` after every command | `holding.report.fingerprint` |
| the DM is the authority over a realtime room; players `propose`, the DM `commit`s | players propose `holding.order`, the master accepts |
| `DM_ONLY` commands (`advance`, `settings`, `adjust`, `character`, `give`, `event`, `raid`, ...) | master-only orders |
| the `approve` switch holds players' orders for the DM | proposals and `accept` |
| packages remembered by id and hash; a group's own package "is that group's own business" | `holding.attach.package {id, version, hash, origin: "group"}`; bring your own book |
| `state.location {world, place, lon, lat}`, `World.*` ports | `context.location`, holding `location` |

## Mapping

**Attach.** `holding.attach` with `engine: "openbastion/1"`, `package` the rules set's record
(`rulesRecord(ctx)`: the set's hash, each package's id and version, and a group package's hash),
and `init`:

```json
{ "seed": "ashvale", "params": { "preset": "keep", "toggles": { "approve": true, "party": true }, "turnDays": 10, "name": "Ashvale Keep" } }
```

OpenBastion creates the bastion with `createBastion(ctx, {seed, name, preset, toggles, params,
turnDays, characters, location})`, where `characters` are the table's seats (`id` = the seat's
character id, `name` = its name, `player` = the user) and `location` the context's.

**Orders.** A `holding.order`'s `order` is an OpenBastion command, unchanged (`{op: "build", type,
at}`, `{op: "order", fid, order}`, `{op: "hire", fid, role}`, ...). `by` is the character id of the
sender's seat, or `dm` for the master. OpenBastion's `DM_ONLY` commands are master-only orders;
other commands from players are proposals the master accepts (OpenBastion's `approve` switch
becomes the master's choice to accept at once or later).

**Time.** OpenBastion's tick is a day. A `time.advance` of the D&D model (`day`, `week`) becomes
OpenBastion's `{op: "advance", days}` for the days that passed; OpenBastion runs its own turns
(`turn_days`) inside them. Tabula's calendar does not replace the bastion's season clock
(`start_season_day`); it only says how many days pass.

**Reports.** After an advance, the master's OpenBastion (the one with the DM's authority) appends a
`holding.report`: `through` the advance, `tick` the bastion's day, `fingerprint` OpenBastion's own,
`stores` the bastion's stores, `delta` the change over the advance, `notes` the turns' log lines in
plain words (an event, an attack's sum, a rumour). Players' OpenBastions replay the same orders and
compare the fingerprint, as they do today in a room.

**Questions and events.** A bastion's pending question (an event asking for a decision) is
answered with an `answer` command as a `holding.order` (the master's, or a player's proposal).
The DM's staged events and raids are master orders. A bastion event that should reach the whole
table (a raid repelled, a rumour) MAY also be raised as an `event.raise` with the report in
`causes`.

**Stores and characters.** OpenBastion's `take` (a character takes an item from the stocks at SRD
prices) and `deposit` (a character puts coin in) are exactly `resource.transfer`s between the
holding and a character. When attached to a table, OpenBastion SHOULD send them as transfers (plus
the `character.patch` the master's client lowers for the character's sheet), so the item really
reaches the Foundry or Roll20 sheet; the bastion's own command log keeps the `take`/`deposit`.

## The world ports

A bastion talks to the world through `World.*` maps (Danger, Demand, Population, Prosperity,
Renown, Season). With a table:

* `context.location.world` (an OpenFantasyMap world slug) and `place` become `state.location`
  (`world: "ofm:<slug>"`), so the bastion is drawn on the group's map (integrations/vtt.md);
* with no world host, the built-in surroundings fill the ports, as now;
* later, an OpenFantasyMap world host can provide `World.Danger` and `World.Population` from the
  world's layers around the bastion's place, and read `World.Renown` back; the bastion's renown can
  then appear as a holding track (`tracks["holding:<id>"].renown`) in its reports.

## Live play

OpenBastion's party play uses its own room events (`snap`, `hello`, `propose`, `commit`, `reject`,
`held`, `resync`, `offer`) on Lilienstern's realtime rooms. Two steps:

1. **Bridge** (first): OpenBastion keeps its room for the fast building loop; when opened from a
   table (`?table=<context URL with a token>`), the DM's OpenBastion reads the context (seats as
   characters, the calendar, the location), mirrors every commit to the party log as a
   `holding.order`, and reports after each advance. Players' OpenBastions catch up from snapshots
   as now; the log is the record.
2. **Native** (later): OpenBastion's `Party` class is replaced by Tabula's client: commits are
   `holding.order` entries in AOTM's log, proposals are Tabula proposals, the room carries `tabula`
   events, and a late joiner replays the log instead of asking for a snapshot.

## Licensing

OpenBastion's original rules (`rules/openbastion`, GPL-3.0-or-later) and `srd52-lite` (SRD 5.2.1,
CC-BY-4.0, with its attribution) can be named in a `holding.attach` as shipped packages. A group's
book-shaped package (the 2024 bastion rules, entered with the editor) is a group package: Tabula
references it by id and hash, AOTM may keep it as a `TablePackage` private to the party, and it is
never published.
