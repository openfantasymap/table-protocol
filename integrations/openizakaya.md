# Tavern evenings: OpenIzakaya's GM runner as a holding

Design notes and conventions for running an **OpenIzakaya** tavern evening at a Tabula table, so
that the master's app, the players' sheets and an AI narrator share one evening. OpenIzakaya
(`github.com/sirmmo/openizakaya`, its `docs/GM.md`) has a **GM runner** (`hosts/gm/runner.js`).
The runner plays a module such as **The Crooked Milestone** at a tabletop. In it:

* each player character is a listener, with a seat, an attention and a notebook of their own;
* the regulars have arcs, and their talk can be overheard;
* rumours carry hooks for the campaign;
* every result keeps the **table's** words, **each player's** own and the **GM's** apart.

The engine id is **`openizakaya/1`**. Its reference helper is `reference/tavern.js`. The tests
(`test/tavern.test.mjs`) play an evening over the mocks and against a real `lilienstern-server`.
The vectors are in `vectors/tavern/`.

**Built (December 2026):**

* this protocol's helper;
* AOTM's master panel and player notebook (integrations/aotm.md);
* OpenIzakaya's MCP host flag;
* the venue as a Foundry scene (§7.1).

**No message type or schema is new**, and a Lilienstern server takes these entries as it is.
**Designed, not built:** the tavern in Tabula for Foundry VTT (§7.2).

## 1. Why a holding

The runner already works the way Tabula wants a holding to work (SPEC §14):

| The GM runner | Tabula |
|---|---|
| a tavern is `{seed, party, lang, system, commands}`; the same log gives the same evening, byte for byte (`replayTavern`) | a holding's state is the replay of its orders by a pure, seeded engine |
| commands are plain JSON (`{c: 'seat', pc, area}`) | `holding.order {holding, order: {op, …}}` |
| the GM decides; the players say what their characters do | the master commits; players propose, the master accepts |
| results split `table` / `private[pc]` / `gm` | `to: table`, sealed `to: seat:<id>`, nothing (§3) |

A tavern is a holding of the generic type **`tavern`**. It is the party's (`owners: ["party"]`),
and any system model takes it. No model lists it, and none needs to: the holding type is about
the room, not the rules. Optional rules hints (SRD 5.2.1) are the runner's, and they are GM-only
(§3.3).

## 2. The entries

### 2.1 Attach (the master only)

```json
{ "type": "holding.attach", "to": ["master"], "body": { "holding": {
  "id": "tavern-wendle1-x3k9q2", "type": "tavern", "name": "The Crooked Milestone", "engine": "openizakaya/1",
  "package": { "id": "openizakaya-crooked-milestone", "version": "1.0.0" }, "owners": ["party"],
  "init": { "seed": "wendle-1", "params": { "module": "crooked-milestone", "version": "1",
    "party": [{ "id": "s1", "name": "Isra Kell" }, { "id": "s2", "name": "Pell Orrin" }], "lang": "en", "system": "srd-5.2.1" } } } } }
```

* **Party.** `party` is the listeners: one per seat, `id` the **seat id**, `name` the character's
  name. The runner's `pc` is the seat. A seat taken after the attach is not in this tavern; a
  new tavern holding is attached for a new party.
* **Seed.** The attach goes **to the master only**. From the seed and the public module anyone
  could compute who comes tonight and which talk may be overheard, and that is GM-only (§3.3).
  Players get the attach as a stub.
* **Credits.** The master then sends a **public handout** (`to: table`, `causes: [attach id]`)
  with the module's name and credits (the module's CC BY 4.0 attribution, and the SRD's when its
  hints are on). By that handout's `causes`, players' apps learn the attach id that marks
  every output of this tavern (§2.4).
* **`package.version`** is the module's version as semver (`"1"` → `1.0.0`). `params.version`
  keeps it as the module writes it.

### 2.2 Orders

Every runner command is a `holding.order` with `order: {op: <c>, …args}`. Only the runner's own
arguments are kept (`orderOf`):

| op | args | who |
|---|---|---|
| `open` | `evening` | master |
| `seat` | `pc`, `seat` or `area` | master; a player for their own character |
| `move`, `leave` | `who`, `seat` / `area` | master |
| `advance` | `to` (`next`, `end`) or `minutes` | master |
| `listen` | `pc`, `conv` | master; a player |
| `join` | `pc`, `join` | master; a player |
| `tell` | `pc`, `to`, `note` | master; a player (to another seat) |
| `ask` | `pc`, `join` | master; a player |
| `story` | `story`, `with` | master |
| `choose` | `option` | master |
| `serve` | `pc`, `item`, `option`, `to`, `free` | master; a player: `item`, `option` only |
| `settle` | `pc` | master; a player |
| `decide` | `hook`, `choice` | master |
| `close` | — | master |

* **The master's orders** are commits addressed **to the master** (`to: ["master"]`). Players get
  them as stubs. A `decide`'s `note` is GM text, so it stays on the master's device: the order
  carries `hook` and `choice` only.
* **A player's order is a proposal** (`mode: propose`, `to: ["master", "seat:<own>"]`). It is
  always for the proposer's own character: `pc` is the proposer's seat, whatever the order
  says, and a player's `serve` has no `to` or `free`. This is `commandOf(order, from)`.
* **Proposals take effect at the accept**, as every proposal does (SPEC §6). The master's app
  first tries the order on a copy (`trial`). An order the runner would refuse (that talk has
  ended, the person is not near) is **rejected** with the runner's reason code in `why`
  (`nothingToHear`, `outOfEarshot`, `notNear`, `noAttention`…), and never accepted.
* The master's accept and reject go to the master and the proposer's seat.

### 2.3 Reports, sessions

* **After `close`** the master appends a **`holding.report`** (`to: table`):
  * `through` the close (the order, or the accept it took effect at);
  * `tick` the number of evenings closed;
  * `fingerprint` the tavern's (§4);
  * `stores` each seat's open bill in the module's money unit (`"tab.s1": 12`);
  * `notes` the closing table lines.

  The master MAY report at any other time too.
* **Sessions.** At `open`, if no session is live, the master's app sends `session.start`
  (`causes: [attach id]`). After the close it sends `session.end` (with the closing table lines
  as its `summary`), if the live session is the one the tavern started. A session the table
  started itself (with the scribe, say) is left to the table.

### 2.4 Outputs: what the runner says, as entries

For each order that took effect and that the runner did (`ok`), the master's app sends:

| The runner's | Entry | To | `causes` |
|---|---|---|---|
| `table` lines | `chat.message {text}`: the lines, one per line, at most 2,000 characters a message (several if longer) | `table` | `[attach, at]` |
| `private[pc]` lines, and `pc`'s notebook when it changed | `handout.send`, **sealed** (SPEC §10), titled with the holding's name | `master`, `seat:<pc>` | `[attach, at]` |
| `gm` lines, the GM view, the next beat, the data | nothing | — | — |

`at` is the entry the order took effect at: the order itself, or the accept of a player's
proposal. The first cause is always the attach. That is how any reader tells a tavern output
from other entries (`isTavernOutput`); a player learns the attach id from the credits handout.

**The sealed content** is

```json
{ "text": "the lines, one per line",
  "tavern": { "v": 1, "holding": "tavern-…", "cause": "<at>", "pc": "s1", "lines": ["…"],
    "you": { "pc": "s1", "name": "Isra Kell", "evening": 1, "seat": 3, "area": "hearth", "attention": 2,
      "notes": [{ "id", "subject", "text" }], "canJoin": [{ "join", "kind", "text", "notes" }], "joined": [{ "join", "text", "done" }],
      "overhear": [{ "conv", "between", "teaser", "heard", "until" }], "asks": [{ "join", "who", "text" }],
      "bill": { "lines": [{ "item", "name", "option", "coins", "price" }], "total": 12, "coins": "1 sp 2 cp" } },
    "board": { "title", "lang", "menu": [{ "id", "name", "sub", "price", "coins", "alcohol", "options": [{ "id", "name" }] }], "areas": [{ "id", "name", "about", "seats", "outside" }], "party": [{ "id", "name" }] } } }
```

* `you` is **that character's own view**, from the runner's player-safe queries: `notebook`,
  `overhear`, `bill`, `room`'s own seat, and `asks` (the questions the character can ask now:
  a join made, the person seated here).
* `board` is the house as every player may see it (`board()`: the menu with prices and options,
  the areas, the party). It goes in a seat's **first** note only.
* A note is sent when the character has lines, or when their `you` changed since the last one
  (a new conversation in earshot, attention spent, a note told to them). The `you` has no
  clock, so time passing alone sends nothing.
* `text` is the lines, for a reader that only shows a handout's text (Foundry, the log viewer).
  A note without lines has a one-line summary instead.

A player's app needs **no engine and no module**: the notebook is the latest `you` of their
notes, and what they heard is every `lines` in order (`notebookFrom`). Its actions are proposals
built from it (`proposalBody`):

* listen to a conversation in `overhear`;
* `ask` one of `asks`;
* `join` one of `canJoin`;
* `tell` a note to another seat;
* `serve` an item of `board.menu`;
* `settle` the bill;
* `seat` themselves in an area.

## 3. Privacy

### 3.1 Private: only that player

Each character's overheard lines, notes, joins and questions reach **only that seat** (and the
master): sealed handouts, wrapped for every device the seat's player and the master published
(SPEC §10.1). The relay and the sequencer carry ciphertext. Other players get stubs. The
sealed note's title is the holding's name, and nothing else (SPEC §19: titles are not sealed).

**A new device of a player's** (another browser, cleared site data) has a new key, and cannot
open the notes sealed before it existed: the notebook there stays empty until the next note,
which carries the whole `you` again (but not the lines heard before). The master's app could send
such a seat a fresh "you" on request; not built yet.

A seat whose player has published no device key yet cannot be sealed for. The master's app
keeps that seat's notes waiting and sends them, in order and with the same `causes`, once the
key is in the log. After a reload it finds the notes the log should have and does not, by
replay (`findMissing`).

### 3.2 Table

`table` lines are public entries: a `chat.message` to the table. They are what the runner calls
TABLE: arrivals as people look to strangers, who sits where, a story's lines when the whole
party hears them, orders and bills.

### 3.3 GM-only: never in the log

The GM layer (`data/gm.json`) and everything the runner calls GM ONLY **never enter the log**,
not even sealed to the master. That covers:

* what is true behind each rumour;
* who is expected tonight;
* the talk planned for tonight, and who can hear it;
* secrets, hooks, levers and the next beat;
* the optional rules hints (SRD 5.2.1: `Optional check: DC 12 Wisdom (Insight) — …`).

The master's app gets all of it again by replaying the orders through the runner with the
module's GM layer, which it loads itself (a public, CC BY module; it is the player's app that
never loads it). The log holds only:

* the attach (to the master: the seed);
* the orders (to the master, or proposals to master and seat: ids, not words);
* the outputs above.

The tests check every GM-only string of The Crooked Milestone's GM layer against the raw log,
as the master reads it, and against every player's view (`leaks`).

## 4. Determinism and replay

* **Order of effect.** The tavern is the runner made from the attach (`createTavern(content, gm,
  {seed, party, lang, system})`), with every order applied in the order the log gives them effect:
  * a committed order where it stands;
  * a proposal at its accept (a reject drops it);
  * a player's order with `pc` set to the proposer's seat (`effectsOf`).

  An order the runner refuses is still applied (it changes nothing), so every replay agrees.
* **Fingerprint.** The first 16 hex digits of SHA-256 of the canonical JSON of the runner's state:
  `{game, tabs, hooks, evenings, open}`. Here `game` is the story layer's game, and `open` is the
  evening open (`n, t, pcs, guests, met, moments, scene`), or null.
* **Outputs are part of the replay.** The same effects give the same outputs, word for word:
  * the notes;
  * when a `you` changed;
  * which seat's first note carries the board.

  `checkOutputs` compares the log's outputs with the replay's, opening sealed notes with the
  master's keys.
* **Reports.** A reader that runs the engine (the master's app, an AI host with the module) MUST
  compare a report's fingerprint with its replay (`replayTavern` lists a mismatch in `errors`). A
  reader without the engine takes the report as stated (SPEC §11).
* **Versioning.** The engine is `openizakaya/1`. A change to the runner that alters replays
  MUST change the major number (SPEC §18), and so must a change to the module's data
  (`package.version`): a tavern is replayed with the module version it was attached with.

## 5. Two masters' devices: AOTM and an AI narrator over MCP

OpenIzakaya's MCP server (`hosts/gm/mcp/server.mjs`) lets an AI narrate an evening for a human
GM. With **`--tabula`** (OpenIzakaya branch `tabula`), the server joins the party's Tabula
table and writes to the same log as AOTM:

```sh
OPENIZAKAYA_TABULA_URL=https://lilienstern.fantasymaps.org \
OPENIZAKAYA_TABULA_PARTY=<party id> OPENIZAKAYA_TABULA_TOKEN=<the master's bearer token> \
node hosts/gm/mcp/server.mjs --tabula
```

* **It is a device of the master's.** It signs in as the master (the token is the master's own
  OIDC token, as Tabula for Foundry VTT and OpenBastion use it) and publishes its own device key,
  so that it can seal the players' notes. It is not an app token: an app token writes only
  transcripts (SPEC §7.1), and holding orders and sealed notes are the master's.
* **One log, two drivers.** Both the AOTM master panel and the MCP host use `TavernDriver`
  (`reference/tavern.js`). Each folds every order in the log, its own and the other's, so they
  show the same tavern. Each sends the outputs of the orders it sent. The MCP host catches up
  before every tool call. An AOTM panel open at the same time follows the AI's evening live, and
  the GM can take over from it at any moment.
* **Attaching.** `open_tavern` with `--tabula` takes the party's tavern if one is attached (same
  module: its seed, party and language win over the tool's arguments). Otherwise it attaches a new
  one for the party's seats.
* **What stays local.** The MCP host's GM-only text goes to the AI over MCP, as before (the AI is
  the GM's narrator), and never to the log.
* **Proposals.** The MCP tools `tabula_proposals` and `tabula_decide` let the narrator see the
  players' proposals and accept or refuse them, after asking the human GM.

**Not built (a later choice):** an app token scoped to one holding, for an AI that runs without
the master's sign-in. That would mean a new scope at the sequencer (`holding:write` for one
holding id: orders, reports, and table chat caused by its attach), and device keys for the app,
so that it could seal. Today a token for an app writes only transcripts.

## 6. As built in AOTM

AOTM's live table (charsheet, branch `tavern`) has both sides:

* **The master's Tavern panel** (party master view, live-table parties only).
  * It loads the runner and the module lazily: a JS chunk, and fetches of the module's files
    under `/assets/openizakaya/`. A player's page never loads them.
  * It runs a `TavernDriver` over the live table.
  * It shows the GM-only parts stamped "GM only".
  * It takes the players' requests out of the generic request list.
* **The player's "notebook at the tavern"** (the live strip of the sheet). It opens the seat's
  sealed notes, reads them with `notebookFrom`, and sends its buttons as proposals.
* **Kept apart.** The tavern's own entries are left out of the master's timeline, the players'
  cards and their receipts. The credits handout is shown, like any public handout.

## 7. Foundry VTT: the room as a scene, the evening in Tabula for Foundry

### 7.1 The scene (built)

The tavern room becomes a Foundry scene by the path every OFM game uses: an `ofm-scene/1`
description (ofm-map-canvas's `docs/ofm-scene.md`), imported by **ofm-map-canvas** (Create Scene →
From a game) and drawn by the scene generator.

* **The plan.** An OpenIzakaya module MAY carry its venue seen from above, `data/scene.json`
  (module.json `files.scene`). It holds, in grid units (one grid space is five feet):
  * the rooms;
  * the walls, doors and windows;
  * the props (hearth, tables, counter, casks, stairs, the milestone);
  * the lights (fire, lanterns, candles);
  * a place for **every seat**.

  The Crooked Milestone has one, in stand-in geometry: an 18 × 12 room with the gallery as a
  balcony over the long table and the yard outside the Snug's door.
* **The export.** OpenIzakaya's `hosts/gm/scene.js` (`venueScene`) and `tools/scene.mjs` write the
  description, or its share code:
  * `source: "openizakaya"`, `ref: "<module id>@<version>"`;
  * floors, walls (merged, as the games' shared `ofm-scene.js` does), props, lights;
  * `notes`: each area's name;
  * **`spots`**, one per seat (an additive key: older readers ignore it, SPEC §18):

    ```json
    { "id": "seat-3", "kind": "seat", "seat": 3, "area": "hearth", "name": "the hearth bench, 3", "x": 3.4, "y": 3.6, "r": 0.5 }
    ```

    `x`, `y` are the spot's centre and `r` its radius, in grid units.

  Only what every player may see goes in: the room, the areas' names, the seats. Nothing of the
  GM layer's earshot, regulars or rumours. There is no `3d` block: the module ships no openly
  licensed models.
* **The scene generator** takes `openizakaya` as a source (scenegen branch `openizakaya`; it
  deploys with the user's go). ofm-map-canvas imports the description as it imports OpenInn's.
* **Keeping the spots.** ofm-map-canvas SHOULD keep a description's `spots` in its scene
  record: `flags["ofm-map-canvas"].spots`, in grid units, with the record's offset (padding), so
  that other modules can find a seat on the scene. This is a small change (the record in
  `games.mjs`, the pass-through in `game-builder.mjs`), not made yet. Until then, Tabula for
  Foundry reads the spots from the same description file (§7.2, "Set up the room").

### 7.2 The evening in Tabula for Foundry (designed)

In Foundry the GM's client is the master's device (integrations/foundry.md), and the tavern runs
there as OpenBastion's bastions do:

* the runner, the engine files it needs and the modules are vendored in `vendor/openizakaya`,
  as AOTM's `scripts/vendor-openizakaya.sh` does;
* `reference/tavern.js` comes with the reference library already vendored;
* the GM's client runs a `TavernDriver` over its Tabula client, and folds every order in the
  log (AOTM's panel, an AI over MCP, its own).

Foundry players have no Tabula identity of their own: what they do goes to the GM's **Pending**
list, and the GM's client commits it as a master's order for that seat's character.

**A "Tavern" section in the Table tab** (the GM's):

* **Open the tavern** (module, language, rules hints, the seats: as AOTM's panel), **Open the
  next evening**, **Close the evening**.
* **Set up the room:** pick the scene made from the venue's description, and drop or paste that
  description (or nothing, once ofm-map-canvas keeps `spots`). The section stores, in the
  scene's flags `flags["tabula-foundry"].tavern`:
  * `{holding, spots}`, each spot in pixels: `(x + padding offset) × grid size`, the same
    transform ofm-map-canvas applies to walls and lights;
  * `r`, the radius in pixels.
* The **next beat** with its why and **Do it**, time, stories and choices, the bills, the truths,
  in a window like the Bastion window. They are on the GM's screen only: the window is never
  rendered for players.

**Tokens on spots.** On `updateToken` (the GM's client), when the token's actor is linked to a
seat of the tavern's party and the scene is the tavern's:

| The token ends | Moved by | Then |
|---|---|---|
| within `r` of a seat's spot | the GM | `holding.order {op: "seat", pc: <seat>, seat: <n>}` (trial first) |
| within `r` of a seat's spot | its player | a **Pending** request "<character> sits at <area, n>"; **Accept**: the same order |
| off every spot | either | `seat {pc, seat: null}` (stands), the same way |

* A move the runner refuses (the seat is taken, no evening open) puts the token back where it was,
  with a notice.
* A token that stands for a regular or a walk-in (flag `flags["tabula-foundry"].who`, the person's
  id, set by the GM) moved by the GM onto a spot is `move {who, seat}`.
* The token positions are never sent to the log: only the orders are.

**Where the runner's words go in Foundry** (the GM's client, for orders it ran or accepted):

| The runner's | In Foundry | In the log (as §2.4) |
|---|---|---|
| `table` lines | a chat message, speaker the holding's name | `chat.message` to the table |
| `private[pc]` lines | a **whisper** to the Foundry users who own that seat's actor (none if the seat's player is on AOTM) | sealed `handout.send` to `seat:<pc>` |
| the character's `you` | a journal page "Notebook at <tavern>" in the *Tabula* folder, owned by that seat's users, rewritten from the latest `you` | (inside the sealed note) |
| `gm` lines, the next beat, rules hints | a **journal entry "<tavern> — GM"** (ownership: the GM only; one page per evening, lines appended), never a chat message | nothing |

* A Foundry player and an AOTM player at the same table see the same lines: the first as
  whispers and a journal page, the second sealed on their sheet.
* AOTM players' requests (Tabula proposals) appear in the same Pending list as Foundry players'
  token moves.

**Orders, reports and replay** follow this holding design unchanged: §2.2's orders (the GM's
client is a master's device), the report after each close (with a chat notice, as for other
holdings), and the fingerprint checked by the world's replay.

**Tests** (when built): the fake Foundry of `test/fake-foundry.mjs`:

* spots to orders: GM moves, player moves held, standing, a refused move reverted;
* the words' routing: whispers to owners only, the GM journal never shown, no GM text in any
  chat message;
* the replay against `vectors/tavern/`.

It releases on a `v*` tag, like the rest of the module.

## 8. Licensing

* OpenIzakaya's engine and runner are GPL-3.0-or-later, like this reference library.
* The Crooked Milestone (module.json and data/) is CC BY 4.0, by Marco Montanari
  (github.com/sirmmo/openizakaya). An app that ships it shows its credits: AOTM's panel does, and
  so does the public credits handout.
* The venue plan (`data/scene.json`) is part of the module, CC BY 4.0, and so is a scene made
  from it.
* Its optional rules hints use SRD 5.2.1 material (CC BY 4.0, Wizards of the Coast LLC). The
  SRD's attribution goes with the module, word for word, wherever the hints are on.
* The hints are GM-only. A table plays the module without any rules at all.
