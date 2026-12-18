# Foundry VTT: Tabula for Foundry VTT

**Built** (December 2026): the Foundry module `tabula`
([openfantasymap/tabula-foundry](https://github.com/openfantasymap/tabula-foundry)). It makes a
Foundry world a client of a party whose log a Lilienstern server keeps (SPEC §9.1). Players in
Foundry and players on AOTM's phone sheets then sit at the same table and share the same log.
It runs on Foundry 13 and on Foundry 12.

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
3. **Pasting a token.** This always works.

The tokens refresh with `offline_access`, where the provider gives a refresh token.

## Linking

* **The party.** The GM links the world to a Tabula party, by one of:
  * its id (AOTM shows it, since AOTM makes the party for its master);
  * a party linked before from this browser;
  * a new one (`POST /tabula/parties`, with the slot book's model).

  Lilienstern has no "my parties" route, so the module cannot list the parties where the
  master is master (see "Suggested changes"). The link (`tabula.party`) is a world setting.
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
| the GM's chat (off by default) | `chat.message` to `table`, or to the seats of a whisper's players |

| Entry | Foundry |
|---|---|
| `event.raise`, `resource.transfer`, an `accept` of a player's `event.raise` | applied to linked actors |
| `roll.result` from elsewhere | a chat card, spoken by the seat's actor |
| `roll.request` | a chat card with each seat's answer and a **Roll** button, shown to the owners of the seats' actors; the module rolls the slot's dice (`pool:d6`, `1d20+`, `2d20<=`, `1d100<=`) with Foundry's dice and judges them with AOTM's `rollSlot` |
| a player's proposal | **Pending** in the GM's Table tab: Accept or Refuse |
| `handout.send` | a journal entry in a *Tabula* folder, visible to everyone or only to the users of the seats it is for (sealed ones opened with the GM's device keys), with a chat notice |
| `holding.report`, `time.advance` | the Table tab, and a short chat notice |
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

* **Lilienstern:** `GET /tabula/parties` listing the caller's parties with their role, so that
  the module's party picker can show the parties a master has (today: by id, or those linked
  before from that browser).
* **AOTM:**
  * a "copy a sign-in token for a VTT" button on the profile page;
  * show the Tabula party id on the party page;
  * the master's grid counts a seat as `rolled` by `body.seat`, not only `from.seat` (a
    Foundry player's roll comes from the master's client);
  * read master receipts naming a character as that seat's state (SPEC §6);
  * AOTM's API refuses CORS from Foundry origins, which is why the module does not read
    AOTM's party list directly.
* **Zitadel:** allow the device code grant for AOTM's application, or add one for the module.

## Tests

* **Unit tests** (`node --test test/*.test.mjs`) run on a minimal fake Foundry:
  * effects from sheet changes, and updates from effects, for Blades and D&D 5e;
  * transfers;
  * the election;
  * stamps and Foundry-made entries (nothing twice);
  * echo suppression, including status effects;
  * receipts;
  * rolls.
* **End to end:** a scripted table, against a local lilienstern-server with
  `LIL_TABULA_ANY_ORIGIN=on` and a Foundry origin not in `LIL_ORIGINS`.
  * The players: a GM and two players in Foundry, and an AOTM player played by the reference
    client with AOTM's own holder and slot code.
  * What it checks: linking; changes both ways; rolls and requests; a proposal accepted;
    held changes; sealed handouts each way; time; a reload with nothing applied twice; no GM;
    the server going down and coming back.
