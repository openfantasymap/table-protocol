# Foundry VTT: Tabula for Foundry VTT

**Built** (December 2026): the Foundry module `tabula`
([openfantasymap/tabula-foundry](https://github.com/openfantasymap/tabula-foundry)). It makes a
Foundry world a client of a party whose log a Lilienstern server keeps (SPEC §9.1). Players in
Foundry and players on AOTM's phone sheets then sit at the same table and share the same log.
It runs on Foundry 13 and on Foundry 12. Version 0.2 adds the party's OpenBastion bastions
("Bastions" below), a party picker, and clearer sign-in.

This note describes the design as built and the choices behind it.

## One writer per world

A Foundry world is one table client, whoever is connected to it.

* **The writer.** Only one GM's browser talks to the Lilienstern server: it sends, receives and
  applies for the whole world.
* **The election.** Every client computes the writer from what it knows: the active GMs,
  preferring those who said (on the module's socket channel, `module.tabula`) that they hold
  a sign-in, then the lowest user id. Nobody has to ask. When the writer leaves, the next GM
  takes over.
* **Players' clients never call the server.** Their actions reach the writer through Foundry
  itself:
  * a roll is a chat message;
  * a change to their actor is a document update, whose hooks fire on the writer's client;
  * the module's socket carries only who among the GMs is signed in.
* **The view.** The writer publishes what every client's Table tab shows as a world setting
  (`tabula.view`). It holds the party, the seats, the calendar, table tracks and clocks,
  holdings with their last report, open roll requests, and the history of the entries
  addressed to `*` or `table`. Nothing sealed is in it. Players see a sealed handout only as a
  journal entry they are allowed to open (Foundry's server filters those).
* **No GM.** With no GM connected, players see "No GM connected". The rolls they make on a
  request card stay in the chat with their flags, and the writer sends them when it comes back.

## Signing in

The master signs in with their AOTM (Zitadel) account. Lilienstern already accepts AOTM's
client id, `336784454796257311`, as an audience. The token is kept in the GM's browser (a
client setting), never in the world, which players can read. The module uses the id token,
whose audience is the client id, as AOTM's charsheet does.

The module offers three ways to sign in:

1. **Device authorization (RFC 8628).** A short code and a link, approved on any device. It
   needs no redirect back into Foundry, so it works for Foundry servers at any address, which
   nobody can register in advance. Zitadel's discovery document lists the device endpoint, and
   the endpoint answers for AOTM's client id. But **the token endpoint refuses the grant**
   (`unauthorized_client: grant_type device_code not allowed`) until an administrator ticks
   *Device Code* for that application, or makes a native application for the module and adds
   its id to `LIL_TABULA_AUDIENCES`. The module explains this and points to the other ways.
2. **A sign-in window (PKCE).** It works where the application lists
   `<the Foundry server>/modules/tabula/oidc-callback.html` among its redirect URIs. Zitadel
   answers `invalid_request` for an unregistered one. So this suits a group with a fixed
   Foundry address that its administrator registers. It needs a secure page (https or
   localhost) for the PKCE hash.
3. **Pasting a token.** This always works. The dialog's help gives the steps: sign in to AOTM in
   the same browser, open its console, and run
   `copy(localStorage.getItem('zitadel:id_token').replaceAll('"', ''))`. AOTM's suggested "Copy
   my Tabula token" link (below) will replace the console.

Since 0.2:

* **A refusal is said at once.** Sign-in with a code polls the token endpoint once, right after
  the device authorization. If the provider refuses the grant for the application, the module
  shows no code. Instead it shows a dialog that says so, what an administrator turns on, and the
  other two ways. It treats `unauthorized_client`, or `invalid_client` about the grant, as
  refused.
* **The token is refreshed ahead.** With `offline_access` and a refresh token kept, the token is
  refreshed in the five minutes before it ends. Without one, the GM is warned fifteen minutes
  ahead, and the Table tab shows when the sign-in ends.

## Linking

* **The party.** The GM links the world to a Tabula party, by one of:
  * one of the user's parties, from Lilienstern's `GET /tabula/parties?mine=1`. The answer has
    the id, name, model, ruleset and the caller's role. Parties where the user plays are listed
    but cannot be picked: only the master links. An older server without the route gets the
    parties linked before from this browser;
  * its id (AOTM shows it, since AOTM makes the party for its master);
  * a new one (`POST /tabula/parties`, with the slot book's model).

  The link (`tabula.party`) is a world setting.
* **Actors.** The **Link actors** dialog maps each seat of the latest `party.sync` to a Foundry
  actor and a **holder**, and keeps them in the world setting `tabula.links`
  (`{actorId: {seat, character, holder}}`).
  * A newly linked actor gets a stamp at the log's current `rev`. It takes the table's changes
    from then on, not the whole history.
  * The dialog also makes **invitations**, for players to take their seat from AOTM.
* **Seats need users.** Every seat is held by a Tabula user, so a Foundry-only player still has
  an AOTM account (the master holds no seat, SPEC §3).

## Sheets: who holds them (SPEC §12.6)

Per linked character, the GM chooses the holder:

| Holder | The table's changes | Receipts | A Foundry player's change |
|---|---|---|---|
| **Foundry** (default) | applied to the actor | sent by the module, from the master, naming the character | sent to the table (the GM's client commits it) |
| **AOTM** | applied to the actor too, which mirrors the AOTM sheet | sent by the player's AOTM app | a value the player decides: sent; a value the GM decides: undone, and held in the GM's **Pending** list until Accept (then committed, and applied from the log) or Refuse |

How each part works:

* **Reading.** The raw sheet of a Foundry actor is its source data, `actor.toObject()`, which
  is what an export holds and what the slot tables' `foundry` paths name.
* **What a change is.** The module reads the slot values before and after a change, a moment
  after the last hook (an edit is often several updates). The difference becomes canonical
  effects:
  * an `adjust` by the difference;
  * a `set` for tracks that overflow (Blades' stress, so both sides show the same number)
    and for plain values;
  * `condition.add` / `condition.remove`;
  * `item.add` / `item.remove`, by name and quantity.

  When one linked character loses what another gains in the same moment (an item, an amount
  of money), the two become one `resource.transfer`.
* **Writing.** Effects are lowered on the source data by the vendored reference library
  (`lowerOnSheet`, the model or the slot table's writes, the model's bounds). The new source
  is compared with the old one, which gives:
  * `actor.update` with dotted source keys;
  * created, updated and deleted embedded items (new items get the deterministic 16-letter id
    the lowering makes from the causing entry);
  * status toggles.

  Foundry derives the totals. The module writes source fields only.
* **Conditions as status effects.** D&D 5e keeps conditions as status effects (`actor.statuses`,
  `toggleStatusEffect`), not at the slot table's path. A small per-system adapter says so. Blades
  keeps its trauma checkboxes at their paths, and its numbers as strings, as the model writes
  them.
* **Refusals.** A change the sheet cannot take (not enough coin, a slot the format cannot write)
  changes nothing.
  * Foundry holder: a `refused` receipt with the reason.
  * AOTM holder: a warning to the GM.

## Nothing twice, nothing echoed

* **Stamps.** Each actor carries `flags.tabula.stamp[<party>] = seq`, the last entry it
  reflects (SPEC §12.6's stamp, kept where a Foundry document keeps module data). Only entries
  after it are applied, so a reload, a second GM, or a writer that was away catches up exactly.
* **Changes made on a sheet in this world.** They are sent with ids
  `fvtt-<world>-s-<random>`. Applying the log skips them: Foundry already has them. Every
  other entry, including the module's own accepted requests (`fvtt-<world>-x-…`), is applied
  from the log like anyone else's.
* **Echoes.** While the module applies an entry, it ignores that actor's hooks and then reads
  its values again. So its own updates, including status effects (whose toggles take no
  options to mark them), never come back as changes.
* **Chat cards and journal entries** carry the entry id in their flags, and are made once. The
  world setting `tabula.processed` says how far the cards have reached.

## Messages

| Foundry | Entry |
|---|---|
| the GM's change to a linked actor | `event.raise` {event: `slot`, target, effects}, to the master and the seat |
| an item or money moved between linked actors | `resource.transfer` {from: character, to: character} |
| a roll on a linked actor | `roll.result`: the module's own Roll button carries the request, slot, DC and outcome in its message flags; a system's roll (D&D 5e's skill, save and ability flags; other systems by the rollable's label) answers the newest open request for that seat and slot, or is a free roll (`check.slot` `roll.free` when no slot fits) |
| **Ask a roll** (or `/tabula ask`) | `roll.request` to `table`, with `seats` unless everyone is asked |
| a journal entry shown to players (`Journal.show`), or **Send a handout** | `handout.send`: public to `table` only when the GM shows it to **All Players** (AOTM seats included, by that choice); shown to chosen users, it is sealed for exactly their seats (`to` = master and those seats), however many of the world's players they are; with neither, sealed for the seats of the players who can open it. A world's own handouts also become journal entries for their Foundry recipients (module 0.1.2) |
| **Advance time** | `time.advance` in the model's units and phases |
| **Give an order** to a bastion's facility (GM) | `holding.order` {holding, order: {op: `order`, fid, order, option?, by: `dm`}}, after a trial on the replayed bastion |
| a player's **Propose an order** for their character's facility | held in the GM's Pending list (world setting `tabula.orders`), then the GM's client commits `holding.order` with `order.by` = that character |
| **A score happened…** (a crew's lair) | `holding.order` {op: `score`, …}, and optionally `time.advance` of one `score` |
| the GM's chat (off by default) | `chat.message` to `table`, or to the seats of a whisper's players |

| Entry | Foundry |
|---|---|
| `event.raise`, `resource.transfer`, an `accept` of a player's `event.raise` | applied to linked actors |
| `roll.result` from elsewhere | a chat card, spoken by the seat's actor |
| `roll.request` | a chat card with each seat's answer and a **Roll** button, shown to the owners of the seats' actors; the module rolls the slot's dice (`pool:d6`, `1d20+`, `2d20<=`, `1d100<=`) with Foundry's dice and judges them with AOTM's `rollSlot` |
| a player's proposal | **Pending** in the GM's Table tab: Accept or Refuse |
| `handout.send` | a journal entry in a *Tabula* folder, visible to everyone or only to the users of the seats it is for (sealed ones opened with the GM's device keys), with a chat notice |
| `holding.report`, `time.advance` | the Table tab, and a short chat notice |
| `holding.attach` of engine `openbastion/1`, its orders, transfers and the time | the bastion, replayed with OpenBastion's engine (below) |
| `chat.message` | a chat card, whispered to the seats' users when not for the table |

**Receipts** are sent the way AOTM's sheet sends them, for actors Foundry holds:

* `applied`, with the sheet's stamp;
* `refused`, with the reason;
* `seen`, for roll requests, handouts, chat and decisions addressed to the seat.

They come from the master, because the GM's client holds the sheet, and name the character:
`receipt` {refs, state, character}, to `master` and the seat. SPEC §6 says how to read such a
receipt.

**Sealed handouts.** The GM's browser makes device keys and publishes them (`key.publish`) as
the master's.

* The module seals for the master's devices and for every published device of each recipient.
  A seat whose user never published keys (a Foundry-only player) is still listed in `to`: the
  log says who it was for, and Foundry shows it to that player. Lilienstern checks that every
  wrap is for a recipient in `to`.
* Sealing needs WebCrypto's `subtle`, so it needs a secure page. Over plain http the module
  offers public handouts only.
* Inside Foundry, a handout's secrecy is Foundry's own: the journal entry's permissions (only
  the addressed players observe it), as for any GM-secret journal entry. Foundry's server still
  sends world documents to every client, so a player with the browser's developer tools could
  read it. Sealing protects the handout on the table's server, in the log and on other apps'
  devices.

**The limit, for players who play only in Foundry.** Such a player has no device keys. The GM's
Foundry is their only device, and it holds the master's keys, not theirs.

* **What they get.** A handout for their seat is addressed to it (`to` names the seat) but
  wrapped for nobody of theirs. The GM's browser opens it with the master's keys, or with what
  it sent, and writes a journal entry only they may observe.
* **What that protects.** That permission stops the casual look, not a determined one: it is
  not encryption.
* **What the module does.** It neither re-encrypts the handout for a Foundry player nor invents
  keys for them: a key that the GM's browser made and held would protect nothing from that GM's
  world, which is where they read it.
* **What the GM is told.** The Send a handout dialog shows, per seat, how many devices it is
  sealed for, or "Foundry only". After sending, the GM is told which seats had no keys.

**AOTM players get proper sealed copies.** Every device they published a key from gets its own
wrap. A seat that plays in both AOTM and Foundry reads it on the phone, sealed, and in Foundry,
behind the permission. The module's tests open one handout with each of an AOTM player's two
devices and with the master's.

## Bastions (OpenBastion holdings)

Since 0.2, every OpenBastion holding of the party (engine `openbastion/1`,
[openbastion.md](openbastion.md)) is shown in Foundry: a **Bastions** section in the Table tab,
and a window for each.

* **The replay.** The writer replays each holding from the party log with OpenBastion's own fold
  (`js/replay.js`, `BastionReplay`), engine and rules packages. They are vendored with
  `tools/vendor.mjs` and keep their paths under `vendor/openbastion`. The fold is the one
  OpenBastion itself runs:
  * the attach;
  * committed or accepted orders, a player's by their seat's character;
  * time (a week is seven days; a crew's lair at a Forged in the Dark table runs one turn per
    `downtime` phase);
  * transfers in and out.

  So the bastion in Foundry is the master's. The fingerprint of each `holding.report` is compared
  with the replay's (SPEC §14), and the window says whether they agree.
* **The view.** What the window shows is plain data in the world's view (`tabula.view.bastions`),
  so players' clients show it too: holding entries are the table's.
  * The bastion: its name, rules and site (countryside, or one building).
  * Its facilities: state, order (and what is left of it), hirelings and owner.
  * Its stores, the day, turn and season.
  * The last report, with its lines.
  * A crew's lair: Tier, hold, rep, heat, wanted level, coin against the vault, crew xp, scores
    and phase.
  * One building: its blueprint. Every client draws each storey with OpenBastion's own storey
    renderer (`js/storeyplan.js`, the printed sheet's black-and-white plans), shown as an image.
* **The GM:**
  * gives an order to any facility (`holding.order`, committed after a trial on the replay);
  * advances time (`time.advance`: OpenBastion runs it);
  * enters a crew's score: **A score happened…**, a `score` order with OpenBastion's preview of
    rep, coin and heat, and optionally a `time.advance` of one `score`.
* **A player** proposes an order for a facility of their seat's character. Players' clients
  never call the server, so the proposal reaches the writer on the module's socket. It is
  checked: the facility must be their character's, and the order must pass a trial on the
  replay. Then it is held for the GM (world setting `tabula.orders`, in Pending). On Accept, the
  GM's client commits the `holding.order` with `order.by` set to that character. OpenBastion
  replays it as that character's, as it does a player's accepted proposal.
* **OpenBastion does the work.** The holding processes the orders and time. The master's
  OpenBastion device reports after each advance, and for a crew also raises the table tracks
  that moved. **Open in OpenBastion** links the party's table there:
  `<OpenBastion>?tabula=<server>&party=<id>`, which opens that table at once when signed in.
* **Not here.** Turning a bastion's floor plan into a Foundry scene belongs to ofm-map-canvas's
  scene sources, not to this module.

## Transport

* **The server.** The module uses the reference `LiliensternTable` (vendored) against the
  Lilienstern server: HTTP under `/tabula/`, and the party's realtime room for live entries.
* **Any origin.** Foundry servers live at addresses nobody can list, so Lilienstern's Tabula
  routes take pages from **any origin** that brings a token. The party's room takes them with a
  **ticket** that `GET .../room` gives a seated caller (`LIL_TABULA_ANY_ORIGIN=on`,
  lilienstern's docs/TABULA.md "Pages from anywhere"; SPEC §9.1).
* **Offline.** While the server cannot be reached, the tab says "Offline, retrying…" and the
  writer reconnects with back-off (2 s up to 30 s).
  * What the GM does meanwhile is kept as drafted entries, with their ids, in the GM's browser,
    and sent in order when the server is back. Being drafted with their ids, they are
    idempotent.
  * This is simpler than SPEC §9.4's signed provisional entries, and enough for a VTT that is
    online at the table: the master's entries are authoritative anyway. The module does not
    play offline with other devices.

## Hybrid tables

Foundry players and AOTM phone players share one party and one log:

* **AOTM-held seats.** An AOTM player's seat can also have a Foundry actor (holder AOTM): the
  GM sees and moves it on the map, it mirrors the phone sheet, and the GM's changes to it reach
  the phone as cards with receipts.
* **Foundry-held seats.** A Foundry player's seat is held by Foundry. The AOTM master app sees
  its changes, rolls and receipts in the log like any other seat's.

## Systems

Changes to characters follow AOTM's slot tables (charsheet `rules.json`, vendored with
`tools/vendor.mjs`), with the Tabula model where there is one:

| Foundry system | Ruleset | Model |
|---|---|---|
| `dnd5e` | `dnd5e` | `dnd-5.2` |
| `blades-in-the-dark` | `bitd` | `blades` |
| `sta` | `sta1e` | `sta` |
| `pf1` | `pf1e` | derived |
| `pf2e` | `pf2e` | derived |
| `CoC7` | `coc7` | derived |
| `scum-and-villainy` | `snv` | `scum-and-villainy` |
| `mosh` | `mothership1e` | `mothership` |

Tested end to end: Blades on Foundry 13 and D&D 5e 3.3 on Foundry 12; the others by unit tests
only. Any other system still gets rolls (free rolls), roll requests, chat, handouts, time and
the tab.

## OFM modules: how they fit

The OpenFantasyMap Foundry modules: `ofm-map-canvas`, `ofm-shared-world`, `ofm-items`,
`ofm-blastzone`.

**They coexist.**

* None of them adds a sidebar tab, uses `game.socket`, uses libWrapper, patches a core class
  or defines a global.
* None hooks the actor, item, chat or journal hooks that `tabula` uses.
* The test worlds ran all five modules together.
* Their release workflow is the one this module follows: a `v*` tag builds `module.zip` and a
  versioned `module.json`, and publishes on foundryvtt.com when a token is set.

**`ofm-map-canvas` builds scenes from FantasyMaps vectors**, from a world slug and a bounding box
(`Hooks.call('ofmSharedWorldUpdateScene', [sceneId, name, world, w, h, [w,s,e,n], zoom, …])`;
scene flags `flags.ofm = {world, bbox}`). The table's `location` (`world`, `place`, `layer`,
`feature`, `lon`/`lat`: SPEC §4, integrations/vtt.md) could drive it: when an `event.raise`
moves the party, the GM's world could offer "make a scene here" around the place.

**`ofm-shared-world` shares a world across tables and GMs** (2.x: over geomqtt, or over
Lilienstern's world rooms, in real time or in turns: `integrations/shared-world.md`). Over MQTT
it subscribes to the FantasyMaps MQTT broker (`geo/<world>/<z>/<x>/<y>`, `objects/<id>`) and
draws other tables' things as ghosts.
The two are complementary:

* **The party log is one table's history.** It records who, when and what changed, kept and
  sealed.
* **The shared world is everyone's present.** It holds where things are now, ephemeral.

They could cooperate at the edges:

* a party's `location` change could be published as the party's own ghost on the shared world;
* a holding's location could appear on the map as a ghost;
* shared-world events that touch the table (a ghost clicked, a blast, an affordance used) could
  become `event.raise` entries the GM accepts.

Neither should carry the other's data.

### Suggested changes to the OFM modules (later)

* **ofm-map-canvas:**
  * a scriptable API: `api.sceneAt({world, place | feature | lon, lat, zoom})` returning a
    scene, without the dialog's DOM;
  * v13 scene controls (tools as an object, `onChange`);
  * a hook when a scene is made (`ofmMapCanvasSceneReady`), so tabula can tie it to the
    party's location.
* **ofm-shared-world:**
  * a documented `api.publish(topic, payload)`, for a party's position and holdings as ghosts
    (opt-in per party; holdings are private by default);
  * let the world come from the party's `location.world` when tabula is linked;
  * keep the licence and broker settings in world settings (they are), and never put tokens
    in scenes.
* **ofm-items:** expose `ofmItemsAffordanceUse` results with the actor, so tabula can offer the
  GM to log an affordance used by a linked character (an `event.raise` with a `note`).
* **ofm-blastzone:**
  * fix the v13 header control (`onClick`/`action`);
  * nothing listens to `ofmSharedWorldChange` yet, and tabula could log a blast as a party
    event if the GM wants.
* **All:**
  * Italian next to English;
  * `relationships.recommends` for `tabula` where a module reads the table's location.

## Suggested changes elsewhere

Done (December 2026, with module 0.2):

* **Lilienstern:** `GET /tabula/parties[?mine=1][&role=…]` lists the caller's parties with their
  role, from the rosters only (docs/TABULA.md).
* **AOTM** (charsheet `bureau`):
  * the master's view counts a seat as `rolled` by the result's `body.seat`, when the master
    or that seat's own player sent it (the server allows nothing else);
  * a master's receipt naming a character is read as that seat's state (SPEC §6).

Still open:

* **AOTM:**
  * a "Copy my Tabula token" link on the profile page;
  * show the Tabula party id on the party page;
  * AOTM's API refuses CORS from Foundry origins, which is why the module does not read
    AOTM's party list directly.
* **Zitadel:** allow the device code grant for AOTM's application, or add one for the module.
  Until then the module says so at once (above).

## Tests

* **Unit tests** (`node --test test/*.test.mjs`) run on a minimal fake Foundry:
  * effects from sheet changes, and updates from effects, for Blades and D&D 5e;
  * transfers;
  * the election;
  * stamps and Foundry-made entries (nothing twice);
  * echo suppression, including status effects;
  * receipts;
  * rolls.
* **Since 0.2, also unit-tested:**
  * the Bastion view, from logs OpenBastion wrote at a table: a countryside bastion, and a
    crew's lair in one building at a Blades table, with their floor plans;
  * the GM's orders, and a player's order held and then committed as their character's;
  * the refused device grant, and the token refreshed ahead;
  * the party picker;
  * sealed copies for every AOTM device;
  * the Table tab on Foundry 12's and 13's sidebars.
* **Live, 0.2:** Foundry 12.343 (D&D 5e world), a local Lilienstern, OpenBastion's page served
  locally as the master's device, and OpenBastion's own code as a crew's master. The run covered:
  * the real Zitadel refusing the device grant;
  * the party picker;
  * a countryside bastion, a one-building bastion and a crew's lair, shown;
  * an order from Foundry, carried out by OpenBastion;
  * a Foundry player's proposed order, accepted;
  * a week and a downtime advanced from Foundry, with the reports back, agreeing;
  * a Foundry player's roll marked "rolled" in AOTM's master view.

  Foundry 13 was reviewed in the code only for 0.2.
* **End to end (0.1):** a scripted table, against a local lilienstern-server with
  `LIL_TABULA_ANY_ORIGIN=on` and a Foundry origin not in `LIL_ORIGINS`.
  * The players: a GM and two players in Foundry, and an AOTM player played by the reference
    client with AOTM's own holder and slot code.
  * What it checks: linking; changes both ways; rolls and requests; a proposal accepted;
    held changes; sealed handouts each way; time; a reload with nothing applied twice; no GM;
    the server going down and coming back.
