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

**Built (December 2026):** this protocol's helper, AOTM's master panel and player notebook
(integrations/aotm.md), and OpenIzakaya's MCP host flag. **No message type or schema is new**,
and a Lilienstern server takes these entries as it is.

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

## 6. Licensing

* OpenIzakaya's engine and runner are GPL-3.0-or-later, like this reference library.
* The Crooked Milestone (module.json and data/) is CC BY 4.0, by Marco Montanari
  (github.com/sirmmo/openizakaya). An app that ships it shows its credits: AOTM's panel does, and
  so does the public credits handout.
* Its optional rules hints use SRD 5.2.1 material (CC BY 4.0, Wizards of the Coast LLC). The
  SRD's attribution goes with the module, word for word, wherever the hints are on.
* The hints are GM-only. A table plays the module without any rules at all.
