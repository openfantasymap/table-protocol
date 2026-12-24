# Adventure graphs: citing an adventure's nodes, and the play state they give

**Status:** specified in SPEC §21 (Tabula 0.2) and built in the reference library
(`reference/adventure.js`); conformance with adventure-graph checked by `test/adventure.test.mjs`.
Not yet accepted by a Lilienstern sequencer (§7).

[adventure-graph](https://github.com/openfantasymap/adventure-graph) (Apache-2.0, public) keeps a
published adventure as a graph: scenes, acts, NPCs, places, clues, secrets, handouts, checks, and
their links, in the `ofm-adventure/1` format on a Relate store. Its node ids are stable. The graph
is the **preparation**, which any group may reuse; what happened at **this** table is the party's
Tabula log. The two meet in one place: entries cite nodes, and a fold of the log over those
citations gives the play state. adventure-graph proposed this in its `docs/TABULA.md`; SPEC §21 is
that proposal, adopted.

## 1. What an entry says about the adventure

| At the table | Entry | Refs | Folds to |
|---|---|---|---|
| The party starts the adventure | `adventure.attach` {adventure {id, version, format, uri}} to `table` | — | the adventure the refs are read against |
| A scene begins | `adventure.mark` {refs: [scene, act], state: seen, current: true} to `table` | body | seen, current |
| The master introduces an NPC, says where they are | `chat.message` with `refs` | envelope | seen |
| A public handout | `handout.send` {public} with `refs` | envelope | revealed |
| A clue for one seat | `handout.send` sealed to `master`, `seat:<id>`, with `content.refs` | inside the seal | revealed, for that seat |
| The master notes what only they know ("they are close to the secret") | `adventure.mark` to `master` | body | the GM's part |
| A player says they found something | `adventure.mark` {seats: [own]} proposed to `master`, `seat:<own>`; the master accepts | body | for that seat, at the accept |
| A scene ends | `adventure.mark` {state: resolved, current: false} to `table` | body | resolved, closed |

The refs are `adv:<adventure>/<node>` (or `adv:<adventure>@<version>/<node>`). A client sending a
handout from a node puts the node's ref in `refs`, or in the sealed content when the handout is
sealed: never both, never on a sealed envelope (SPEC §10.1).

**Checks are GM-only.** In The Crooked Milestone, as in most graphs, check nodes
(`check-odu-insight`...) have `visibility: gm`: the DC and the skill are the master's. A
`roll.request` to the table therefore MUST NOT cite the check node (SPEC §21.3). The master's
client cites it in a master-only mark ("asked for it") and sends the request without refs, or the
graph makes that check players-visible.

## 2. The tavern, unchanged

An OpenIzakaya module turned into a graph keeps the module's ids: a clue's node id is the note id
the tavern's notebook already sends (`k_lease`, `o_ninth_pier`). The tavern's sealed notes
(integrations/openizakaya.md §2.4) are therefore already citations. No change to OpenIzakaya, the
tavern's entries or `reference/tavern.js`:

* the fold finds the tavern by its `holding.attach` (engine `openizakaya/1`), whose
  `init.params.module` is the adventure id;
* each sealed note it can open is read as that seat's notebook: every `tavern.you.notes[].id` is
  **revealed** for the seat `tavern.pc`, at the note's `seq` (states only go up, so a note kept
  across evenings keeps the evening it was first heard).

The master's device opens every note. A player's device opens only its own, and does not see the
attach (it goes to the master only): it passes the module id as `taverns: {holding: module}` when
it knows it. Today it does not learn it from the log; see §8.

## 3. Folding

```js
import { foldAdventure, knownTo, refLeaks } from 'tabula-table-protocol/reference/adventure.js';

const opened = { e7: noteContent, e8: otherNote };     // entry id -> content, as this device opened them
const f = foldAdventure(entries, { opened });           // { format: 'ofm-adventure-fold/1', table, seats, gm, current, foreign, through }
knownTo(f, 's1');                                       // { 'k_lease': 'revealed', 'oduya-1': 'resolved', ... }
refLeaks(entries, adventure.nodes, { opened });         // [] : no GM-only ref where a player reads it
```

It is `adventure_graph.tabula.fold`, line for line: the same log gives the same fold in Python
(adventure-graph, gm-central) and in JavaScript (AOTM, Foundry, the players' pages). The vector
`vectors/adventure/crooked-milestone-evening.json` holds adventure-graph's example evening as real
entries, sealed and chained, with adventure-graph's `examples/fold.json` as the expected fold;
`test/adventure.test.mjs` checks the reference fold against it, against an adventure-graph checkout
when `ADVENTURE_GRAPH` names one, and against the Python fold itself when Python is there. A change
to either fold MUST come with the other and a new vector.

## 4. Who sees what

* **The master's panel** (AOTM, the Foundry GM's client) folds the whole log and shows the graph
  with the fold over it: what each seat knows, which secrets have no clue left to give (the
  three-clue rule, live), which scene is current, the GM's own marks.
* **A player's screen** shows the players' view of their seat: the players-visible part of the
  graph (MODEL.md §2 of adventure-graph: `visibility: players`, and `pcs` for their character),
  with `knownTo(fold, seat)` over it. Nodes with `disclosure: open` show from the start; the others
  once the fold says they reached the seat. Nothing GM-only is ever sent to a player's page: the
  view is computed from the players-visible part only (adventure-graph's `players_view`, or
  gm-central's player endpoints, over the seat's own fold).
* **The log** carries GM-only node ids only in entries to the master alone (SPEC §21.3). The
  master's client SHOULD run `refLeaks` before sending; the test suite runs it over the vector.

## 5. Commercial adventures

A graph derived from a purchased product is never public (adventure-graph's access tiers: `private`
or `entitled`). At the table:

* `adventure.attach` names each product by its **productId** only (`sources: [{id, productId}]`),
  with `uri` the service that serves the graph to callers whose purchase it verified (gm-central).
  No title, no text: the schema allows no other field.
* Refs are ids, not text. A seat whose player does not hold the product gets the fold's states and
  nothing to show them on; a player who does is served the players-visible part by gm-central.
* Handouts with passages of the book are the master's to send, as at any table; they are sealed
  when they go to seats.

## 6. Foundry and other renderers

adventure-graph renders a graph for Foundry, Obsidian and PDF. Foundry journal pages carry
`flags["adventure-graph"].ref`, so Tabula for Foundry VTT (integrations/foundry.md) can send:

* `adventure.mark` {state: revealed} to the seats a page is shown to, when the GM shares it (to
  `table` when shared with everyone);
* the page's handout as a `handout.send` with the ref (sealed with `content.refs` for some seats).

Not built yet.

## 7. Sequencers

The reference sequencer (the AOTM mock) takes the 0.2 entries: they validate against the 0.2
schemas, and `reference/authority.js` has the two new rows of SPEC §7.1 and the `seats` rule.

**Lilienstern** (`lilienstern-server` as deployed, 84c5fc1) refuses them today, with 422
`schema`: it validates against its own copy of the 0.1 schemas (`crates/lilienstern-tabula/schemas/`,
`/type must be one of the listed values`, `/refs is not allowed here`, `/v must be "tabula/0.1"`),
and its authority has no player rule for `adventure.mark`. Every 0.1 entry is unaffected. To take
them it needs, in `lilienstern-tabula`:

1. the schema copies refreshed from this repository (`common`, `envelope`, and the two new
   `bodies/adventure.*`; the crate's `schema_copies_are_current` conformance test asks for that
   when run with `TABULA_DIR`), and the two body files added to `schema.rs`'s `FILES`;
2. in `core.rs`'s player rules, `adventure.mark` → `propose` when `body.seats` is non-empty and
   names only the caller's seats; and, for every sender, the refusal of a mark whose `seats` are
   not among its readers (SPEC §21.2);
3. its copies of `vectors/` refreshed, so its conformance tests cover the new envelopes.

Its validator already handles every keyword the new schemas use. It folds unknown types as no-ops
already. Until it is updated, a table on Lilienstern plays without refs; the master's client keeps
its marks locally.

## 8. Open

* **A player's tavern notebook.** The fold needs the tavern's module id, which is in the attach,
  which goes to the master only. Choices: the credits handout carries the module id (an
  OpenIzakaya change), or a player's fold takes the attached adventure as the module of any tavern
  note whose holding it cannot see (a change to both folds and a new vector).
* **`current` is not scoped** by audience: a master-only mark with `current: true` puts the node in
  the master's `current`. Players' folds never see such a mark, so nothing leaks, but the master's
  list mixes the table's current scene with the GM's own.
* **`handout.reveal`** of a sealed handout with `content.refs` does not reveal those nodes to the
  table in the fold; the master sends a mark to `table` (or cites them on the reveal's envelope,
  which makes them seen).
* **adventure-graph's `docs/TABULA.md`** still calls this a proposal; it can now point at SPEC §21,
  with `adventure.attach`'s `sources` (productIds) added to its table.
