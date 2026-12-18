# OpenBastion as a holding

Design notes for OpenBastion (`/srv/games/openbastion`, openfantasymap/openbastion) as the first
real holding engine, `openbastion/1`, and the first Tabula client. **Built** (December 2026), on a
Lilienstern server as the sequencer: OpenBastion's `js/tabula.js`, with this repository's
reference library vendored; see "As built" at the end for what it does and where it differs from
the notes below.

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

## As built

OpenBastion joins a table from Menu › Party › Connect to a Tabula table (a Lilienstern server,
SPEC §9.1; OIDC sign-in, or a pasted token until OpenBastion has a client id at the provider):

* **Attach.** The master brings a **new** bastion to the table: `holding.attach` with
  `init: {seed, params: {id, preset, toggles, params, turnDays, characters, location, site,
  style, rules}, stores}`, where `characters` are the table's seats (`id` the seat's character id,
  `name`, `player` the user) and `rules` the rules record (its hash: a player whose rules differ
  is told). A bastion that already has a history is not attached (its history names characters
  the table does not have); the master starts a fresh one with the same preset and switches.
* **Replay.** Every OpenBastion at the table builds the bastion from the attach and folds the log:
  committed or accepted `holding.order`s are commands (a player's `by` is their seat's
  character, whatever the order says); `time.advance` runs `{op: 'advance', days}` for the days
  that passed (the model's calendar: a week is seven); a `resource.transfer` out of the bastion is
  `take` for items (`srd:<id>` is OpenBastion's `srd.<id>`) or an `adjust` of Coin for gp, into
  it a `deposit`. Orders that fail are skipped by everyone alike.
* **The master's OpenBastion** sends its own commands as orders (after a trial on a copy), the
  time buttons as the table's `time.advance`, "Take…" as a transfer to a chosen character, and
  "Pay gold" as a transfer in. After each advance it reports (`through` the advance, `tick` the
  bastion's day, OpenBastion's 16-digit fingerprint, the stores, their change, the turns' lines).
  It adds new seats' characters (a `character` order), accepts players' orders after a trial
  (unless the bastion's `approve` switch is on: then the master decides in the Party tab), and
  accepts the `character.patch` proposals that follow its own transfers (switchable).
* **A player's OpenBastion** proposes orders for its character's facilities; time and goods are
  the master's (a player's "Take…" asks the master instead). If it holds the character's sheet
  (loaded when taking the seat, or later: the seat's format is updated), it lowers each transfer
  to its character into a `character.patch` (`causes` the transfer) and proposes it, so the goods
  reach the sheet; the projection is shown in the Party tab.
* **Handouts**: the master can seal a note for one seat; each device has its own keys (published
  on joining) and shows the notes it can open.

**Shared with other readers** (December 2026): the fold is OpenBastion's `js/replay.js`
(`BastionReplay`), with no table client in it. TabulaBastion folds with it, and so does any app
that only shows the bastion. Tabula for Foundry VTT 0.2 vendors it with the engine and rules,
replays every `openbastion/1` holding of the party, and checks each report's fingerprint
([foundry.md](foundry.md), "Bastions"). The one-building plans of the printed sheet come from a
standalone `js/storeyplan.js`, which the same reader vendors. `?party=<id>` (with
`?tabula=<server>`) opens a table in OpenBastion.

**A crew's lair at a Forged in the Dark table.** With the Crew and Lair rules (`rules/forged`),
a bastion is a crew's lair.

* **Where.** It sits at a table of the `blades` model, attached with `type: "lair"`.
* **Orders.** The master's scores are `score` orders.
* **Time.** A `time.advance` of `downtime` phases runs one lair turn per phase, to the end of the
  turn it is in. OpenBastion's "End downtime" sends exactly that.
* **Reports.** After each advance the master reports (`tick`: the turn). It also sends the
  `event.raise` of the table tracks that moved (heat, wanted, rep, tier, hold; `target:
  {party: true}`), caused by the advance.
* **Players.** A player's OpenBastion takes the rules the attach names.

Its tests run a whole downtime (the master's week, a player's brew order, the bastion's potions
and report, a potion to the player's sheet projection, a sealed note) over this repository's
mocks and against a real lilienstern-server. Not built yet: the bridge to OpenBastion's own
realtime room (step 1 under "Live play": the table's room carries the log instead), holding
tokens for a headless OpenBastion, group packages at the table, and `answer` and event orders
from the Party tab (they go through as orders like any command).

