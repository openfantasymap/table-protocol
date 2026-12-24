# Tabula: a shared table protocol for tabletop RPG groups

**Draft 0.2** · wire version `tabula/0.2` · December 2026

0.2 adds references to adventure graphs: an envelope field `refs` and the messages
`adventure.attach` and `adventure.mark` (§21). It changes nothing in 0.1: every 0.1 entry, log
and vector is a valid 0.2 one, and an entry that uses none of the additions still carries
`tabula/0.1` (§18).

Tabula lets the apps of one tabletop group share one picture of the table: who sits at it and with
which character, what system they play, what day it is in the game, where they are, what they own
together (a bastion, a ship, a lair), and what happens between and during sessions. The master
sends time, events, rewards and secrets; players declare what their characters do in downtime;
holdings work by deterministic rules; and every change reaches the character sheets in their own
formats, so a Foundry sheet stays a Foundry sheet and a Roll20 sheet a Roll20 sheet.

This document is normative where it says so. The reference library (`reference/`), the JSON
Schemas (`schemas/`), the system models (`models/`) and the conformance vectors (`vectors/`) are
part of the specification: where this text and a schema disagree, the schema wins and the text is
a bug.

## Contents

1. [Conventions](#1-conventions)
2. [Overview](#2-overview)
3. [People, roles, seats and devices](#3-people-roles-seats-and-devices)
4. [The table context](#4-the-table-context)
5. [The party log and the envelope](#5-the-party-log-and-the-envelope)
6. [Messages](#6-messages)
7. [Authority](#7-authority)
8. [Visibility](#8-visibility)
9. [Transports](#9-transports)
10. [Secrets](#10-secrets)
11. [Replay and determinism](#11-replay-and-determinism)
12. [Characters and sheets](#12-characters-and-sheets)
13. [System models](#13-system-models)
14. [Holdings](#14-holdings)
15. [Dice](#15-dice)
16. [Calendars and time](#16-calendars-and-time)
17. [Worked examples](#17-worked-examples)
18. [Versioning and extension](#18-versioning-and-extension)
19. [Security considerations](#19-security-considerations)
20. [Licensing](#20-licensing)
21. [Adventures](#21-adventures)

## 1. Conventions

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD
NOT**, **RECOMMENDED**, **MAY** and **OPTIONAL** are to be read as described in RFC 2119 and RFC
8174 when, and only when, they appear in capitals.

JSON examples marked as entries are real entries from `examples/`; the test suite checks that every
one of them is valid against `schemas/envelope.schema.json`.

Terms:

| Term | Meaning |
|---|---|
| **party** | A group that plays together: AOTM's `Party`. One party, one log, one context. |
| **master** | The person who runs the game (GM, DM, Warden, Keeper...): AOTM's `Party.master` (or its owner). |
| **seat** | A place at the table held by one player with one character: AOTM's accepted `PartyJoin`. |
| **character** | An AOTM `Character`: a raw sheet (`data`) in some format, with a revision. |
| **projection** | The canonical fields of a character read from its raw sheet by a system model. |
| **holding** | Something the party owns that works on its own between sessions: a bastion, a ship, a lair. |
| **system model** | A file that tells Tabula how one game system works: sheets, calendar, activities, holdings. |
| **entry** | One message in the party log. |
| **sequencer** | Whoever gives entries their place in the log: AOTM or a Lilienstern server (§9.1), or the master's client while offline. |
| **fold** | Applying entries in order to the table state. The context is a fold of the log. |

## 2. Overview

```mermaid
flowchart LR
  subgraph AOTM["AOTM (Django): the hub"]
    P[Party, seats] --- L[(party log)]
    C[(characters: raw sheets)] --- L
  end
  M[master's client] -- REST: append, read --> L
  A[player apps: sheet, VTT] -- REST --> L
  T[TTT and the scribe] -- app token --> L
  B[OpenBastion: a holding] -- REST or via the master --> L
  M <-. "live: Lilienstern realtime room" .-> A
  M <-. room .-> B
  T -. room .-> M
```

Five ideas hold the protocol together:

1. **One context.** Every app reads one document, the table context, instead of keeping its own
   copy of the party, the characters or the calendar (§4).
2. **One log.** Everything that changes the table is an entry in an append-only, hash-chained party
   log kept by AOTM. The context is the fold of the log (§5, §11).
3. **The master decides.** Players propose; the master accepts or the rules resolve (§7).
4. **Holdings are deterministic.** A holding's state is the replay of its orders by its engine
   (GlassBox rules), so anyone can check what it did (§14).
5. **Secrets stay secret.** Sealed handouts are encrypted for their recipients' devices; the relay
   and the log only ever carry ciphertext (§10).

And one rule about content: **the protocol and its models ship only open content.** Field slots,
time units and generic activity words are structure; rules text, tables and setting material that
are not openly licensed are brought by each group from its own books and entered privately
(§13, [LICENSING.md](LICENSING.md)).

## 3. People, roles, seats and devices

A **user** is an identity of AOTM's OIDC provider (Zitadel). Tabula names users by the token's
`preferred_username`, which is AOTM's `Agent.owner`.

At a table every caller has one **role**:

| Role | Who | Gets it from |
|---|---|---|
| `master` | the party's master (or owner) | AOTM: `is_party_master` |
| `player` | a user with an accepted seat | AOTM: an accepted `PartyJoin` |
| `app` | an app acting for the table without a user session, such as the scribe that transcribes the table | an app token the master made (§9.1, §9.3) |
| `holding` | a service that runs one holding, such as a headless OpenBastion | a holding token the master made |
| `observer` | someone who may watch: a stream overlay, a spectator | an observer token the master made |
| `aotm` | the sequencer itself (AOTM, or the Lilienstern server that keeps the log), stating the party (`party.sync`) and recording conflicts | — |

A **seat** has an id (`s1`, `s2`... stable for the life of the `PartyJoin`), a user and a
character. A user MAY hold more than one seat (troupe play); the master holds no seat.

A **device** is one installation of an app for one user. A device that sends sealed handouts,
opens them or signs offline entries MUST have device keys: an ECDH P-256 key pair (sealing) and an
ECDSA P-256 key pair (signing), published with `key.publish` (§10). The private halves never leave
the device. A user MAY have several devices; each publishes its own keys.

## 4. The table context

The **table context** is one JSON document per party (`schemas/context.schema.json`). Every Tabula
app — TTT, the VTT, the character sheet, OpenBastion — SHOULD read it instead of keeping its own
idea of the party. It holds:

| Field | What |
|---|---|
| `party` | id, name, AOTM URL |
| `rev`, `head` | the seq and hash of the last log entry folded in |
| `view` | the role (and seat, or holding) this view was made for |
| `system` | the system model id and version, and AOTM's `Ruleset.slug` |
| `master` | the master's user and published device keys |
| `seats[]` | seat, user, device keys, the character (id, format, revision, name, hash) and its **projection** as this reader may see it (§8, §12) |
| `calendar.now` | the in-game time: counters of the model's units and the phase of play (§16) |
| `location` | an OpenFantasyMap world and place, or null |
| `holdings[]` | each holding's type, name, engine, package, owners, order count and last report |
| `tracks` | table-level tracks by scope: `party` (heat, wanted level, threat, momentum...) and `holding:<id>` |
| `clocks` | progress clocks: label, size, ticks |
| `pending` | open proposals, declared downtime not yet resolved, transcript suggestions not yet taken |
| `handouts[]` | the handouts this reader may know about (titles; sealed bodies stay in the log) |
| `session` | live or not, the session number, the live room, the transcription endpoint |

**Derivation.** The context MUST be computable from the log (with the characters' sheets for the
projections): it is `contextFor(fold(log), reader)` in the reference library. AOTM serves it at
`GET /api/parties/{pid}/context` for the caller's role (integrations/aotm.md); a client that folds
the log itself gets the same document.

**Freshness.** A reader compares `rev` and `head` with the log. A context whose `head` is not in
the log's chain MUST be discarded.

Here is the context as ana (seat `s1`) sees it at the end of the Blades example (§17.2). Her own
character has every field; bo's shows only what the model shows at the table:

```json context
{
  "protocol": "tabula/0.1",
  "party": {
    "id": "p3",
    "name": "Forged in the Dark (Blades SRD): a test table"
  },
  "rev": 31,
  "head": "593a357bf165782c1f0a0caaed55bebfd7ff1c5b968691f27d31c177a61cbdf4",
  "view": {
    "role": "player",
    "seat": "s1"
  },
  "system": {
    "model": "blades",
    "version": "0.1.0",
    "ruleset": "bitd"
  },
  "master": {
    "user": "mira"
  },
  "seats": [
    {
      "seat": "s1",
      "user": "ana",
      "character": {
        "id": "c1",
        "format": "foundry:blades-in-the-dark",
        "rev": 2,
        "name": "Isra Kell",
        "hash": "dff20def453691683efd50f3873e2228691c624bcf95969c04db4ee5952704d2"
      },
      "projection": {
        "model": "blades",
        "format": "foundry:blades-in-the-dark",
        "name": "Isra Kell",
        "role": "Lurk",
        "level": {
          "kind": "none",
          "value": null
        },
        "currencies": {
          "coin": 2
        },
        "stash": {
          "coin": 7
        },
        "inventory": [
          {
            "id": "It2bbbbbbbbbbbbb",
            "name": "Fine lockpicks",
            "qty": 1,
            "kind": "item"
          },
          {
            "id": "It3ccccccccccccc",
            "name": "A blade or two",
            "qty": 1,
            "kind": "item"
          },
          {
            "id": "38g6npTps9w80jgI",
            "name": "Fine tools",
            "qty": 1,
            "kind": "item"
          }
        ],
        "tracks": {
          "stress": {
            "value": 0,
            "max": 9
          },
          "trauma": {
            "value": 1,
            "max": 4
          },
          "healing": {
            "value": 1,
            "max": 4
          }
        },
        "conditions": [
          {
            "id": "harm-lesser",
            "label": "Bruised ribs"
          },
          {
            "id": "trauma-paranoid"
          }
        ],
        "experience": {
          "value": 3,
          "max": 8,
          "tracks": {
            "insight": 1,
            "prowess": 4,
            "resolve": 0
          }
        },
        "relationships": [
          {
            "name": "Marrow",
            "stance": "friend",
            "note": "a dock fence"
          },
          {
            "name": "Sister Callow",
            "stance": "contact",
            "note": "a lamplighter"
          },
          {
            "name": "Fenn Drace",
            "stance": "rival",
            "note": "a rival burglar"
          }
        ]
      }
    },
    {
      "seat": "s2",
      "user": "bo",
      "character": {
        "id": "c2",
        "format": "roll20:Blades in the Dark",
        "rev": 1,
        "name": "Pell Orrin",
        "hash": "fa80892fdc7ddcb60d263c33966379faf77a07276b5231ee1afb336041039692"
      },
      "projection": {
        "model": "blades",
        "format": "roll20:Blades in the Dark",
        "name": "Pell Orrin",
        "role": "Cutter",
        "level": {
          "kind": "none",
          "value": null
        },
        "currencies": {
          "coin": 3
        },
        "tracks": {
          "stress": {
            "value": 3,
            "max": 9
          },
          "trauma": {
            "value": 0,
            "max": 4
          }
        },
        "conditions": [
          {
            "id": "harm-moderate",
            "label": "Deep cut"
          }
        ]
      }
    }
  ],
  "calendar": {
    "now": {
      "t": {
        "score": 1,
        "downtime": 1,
        "day": 0
      },
      "phase": "free-play"
    }
  },
  "location": null,
  "holdings": [
    {
      "id": "h-lair",
      "type": "lair",
      "name": "The Lamp Room",
      "engine": "tabula-glassbox/1",
      "package": {
        "id": "tabula-hideout",
        "version": "0.1.0"
      },
      "owners": [
        "party"
      ],
      "orders": 4,
      "report": {
        "through": "mira-016-time-advance",
        "tick": 1,
        "fingerprint": "0d43fe65ffca6be1",
        "stores": {
          "Coin": 2,
          "Goods": 2,
          "Supplies": 2,
          "Stock.fine-tools": 1
        }
      }
    }
  ],
  "tracks": {
    "party": {
      "heat": 1,
      "wanted": 0,
      "rep": 2,
      "tier": 0,
      "hold": 1
    }
  },
  "clocks": {},
  "pending": {
    "proposals": [],
    "downtime": [],
    "suggestions": []
  },
  "handouts": [
    {
      "id": "mira-020-handout-send",
      "title": "From your purveyor",
      "sealed": true,
      "to": [
        "master",
        "seat:s1"
      ],
      "revealed": false
    }
  ],
  "session": {
    "live": false,
    "number": 1
  }
}
```

(Device keys, which the context lists for the master and every seat, are left out here.)

## 5. The party log and the envelope

### 5.1 Entries

Every message is a **log entry** (`schemas/envelope.schema.json`). Its sender writes:

| Field | | |
|---|---|---|
| `v` | REQUIRED | The wire version: the lowest that defines everything the entry uses (§18). `"tabula/0.2"` for an entry with `refs` or of an `adventure.*` type, `"tabula/0.1"` for every other. |
| `id` | REQUIRED | Chosen by the sender, unique in the party. Appending an entry whose `id` is already in the log MUST return the logged entry and change nothing (idempotency). The reference library uses time, a counter and randomness. |
| `party` | REQUIRED | The party id. |
| `type` | REQUIRED | One of the catalogue (§6). |
| `mode` | REQUIRED | `commit` (it takes effect when sequenced) or `propose` (it waits for an `accept`, §7). |
| `from` | REQUIRED | `role`, and as they apply `user`, `seat`, `holding`, `app`, `device`. |
| `to` | REQUIRED | Recipients: `*` (everyone, observers too), `table` (master and players), `master`, `seat:<id>`, `holding:<id>`. It decides who reads the entry (§8). |
| `at` | REQUIRED | `real`: when it was sent (RFC 3339); `game`: the in-game time the sender believed it was. |
| `causes` | OPTIONAL | Entry ids this one follows from: the proposal an `accept` decides, the suggestion a declaration confirms, the transfer a patch writes. |
| `refs` | OPTIONAL (0.2) | The adventure nodes the entry is about, `adv:<adventure>[@<version>]/<node>`, at most 32 (§21.1). Not on a sealed handout (its refs go inside the sealed content), nor on `party.sync`, `key.publish`, `accept`, `reject`, `receipt` or `adventure.*`. |
| `body` | REQUIRED | The message, by `type` (§6). |
| `sig` | OPTIONAL | The sender device's ES256 signature over the fields above (§10.4). REQUIRED for provisional entries (§9.4). |

The **sequencer** adds:

| Field | |
|---|---|
| `seq` | The entry's place: 1, 2, 3... with no gaps. |
| `prev` | The `hash` of the entry before it (`null` for the first). |
| `auth` | Who the sequencer authenticated: `by` (`aotm` or `lilienstern`: which sequencer), `user`, `role`, `seat`, `at`, and `provisional: true` for entries uploaded after offline play. |
| `hash` | SHA-256 (hex) of the canonical JSON of the whole entry without `hash`. |

### 5.2 Hashes

**Canonical JSON** is JSON with object keys sorted by UTF-16 code units, no insignificant
whitespace, strings and numbers as ECMAScript's `JSON.stringify` writes them (which is RFC 8785's
serialisation), members whose value is undefined omitted; non-finite numbers are not allowed.
Every hash in Tabula is SHA-256 over canonical JSON (`reference/canonical.js`).

A reader of a run of entries MUST check that `seq` follows on, that each `prev` is the hash of the
entry before, and that each entry's `hash` is right (`verifyChain`). An entry the reader may not
see arrives as a **stub**, `{redacted, seq, id, prev, hash}`: its hash cannot be checked but the
chain through it can.

### 5.3 Appending

A client appends an entry with `POST /api/parties/{pid}/log` `{entry, ifHead?}`. The sequencer
MUST, in this order:

1. refuse an entry that already has `seq` or `hash`;
2. validate it against the envelope schema (and so its body against its body schema);
3. return the logged entry if its `id` is already in the log;
4. if `ifHead` is given and is not the log's head, answer 409 with the current head;
5. check authority (§7) and, for `character.patch`, the sheet adapter's checks (§12.3);
6. fold the entry on a copy of the table: if the fold reports an error (a transfer from an empty
   store, a resolution of an unknown declaration, a stale sheet revision), refuse it with 422;
7. give it `seq`, `prev`, `auth` and `hash`, keep it, and answer 201 with the sequenced entry.

Refusals are not logged; the sender learns of them from the answer. A refusal of an entry that was
uploaded after offline play IS logged, as a `reject` by `aotm` (§9.4), because other people may
have seen the provisional entry.

## 6. Messages

The catalogue is small and system-agnostic; what is particular to a game lives in its system model
(§13), referenced by id from the bodies. Each body has a schema in `schemas/bodies/`.

| Type | Body (main fields) | Sent by | Folds into |
|---|---|---|---|
| `party.sync` | `party` {name, ruleset, model}, `master`, `seats[]` {seat, user, character {id, format, rev, name}} | aotm | party, master, seats |
| `key.publish` | `keys[]` {kid, ecdh, ecdsa}, `revoke[]` | anyone, for their own devices | keys by user |
| `accept` | `ref` | master | the referenced proposal takes effect here |
| `reject` | `ref`, `code` (denied, invalid, conflict, withdrawn, expired), `why` | master; a player for their own proposal (`withdrawn`); aotm (`conflict`) | the proposal is dropped |
| `time.advance` | `by[]` {unit, n}, `phase`, `reason` | master (players propose) | calendar; holdings step by their tick unit |
| `downtime.declare` | `seat`, `character`, `activity`, `params`, `costs[]`, `holding`, `text` | player for their own seat (propose); master | pending downtime |
| `downtime.resolve` | `declare`, `roll`, `outcome`, `effects[]`, `text` | master (with the rules) | the declaration is resolved; table effects apply |
| `resource.transfer` | `from`, `to` (character, seat, holding, party, world), `items[]` {kind, id, name, qty} | master; a player proposes from their own character | holding stores, party pool |
| `character.patch` | `character`, `format`, `base` {rev, hash}, `ops[]` (RFC 6902), `reason`; for edits made outside the log `origin: external`, `source`, `result` {rev, hash} | master; a player on their own sheet (self-service paths commit, others propose); AOTM records external edits, authored by the editor (§12.5) | the sheet, its revision |
| `event.raise` | `event` (a model's master-send id), `target`, `tracks` {id: delta}, `clocks[]`, `effects[]`, `roll`, `text`, `location` | master | tracks, clocks, table effects, the party's (or a holding's) location |
| `handout.send` | `title`, and `public` {text, media} or `sealed` (§10) | master; players (notes to the master or seats) | handout list |
| `handout.reveal` | `handout`, `salt`, `content` | the handout's sender | marks it revealed after checking the commitment |
| `holding.attach` | `holding` {id, type, name, engine, package, owners, location, init} | master (players propose) | a new holding (and its engine state) |
| `holding.order` | `holding`, `order` (the engine's own command) | master; owners propose | the engine applies it |
| `holding.report` | `holding`, `through`, `tick`, `fingerprint`, `stores`, `delta`, `notes` | master or the holding's service | the holding's last report |
| `session.start` | `number`, `room` {url, game, code}, `transcript` {whip, listen} | master | session live |
| `session.end` | `number`, `summary`, `xp[]` | master | session over |
| `transcript.segment` | `session`, `segment`, `speaker` {label, index, seat, character, role, attribution, confidence}, `text`, `t0`, `t1`, `lang`, `confidence`, `source`, `overlap` | app (the scribe) | transcript count; a later entry for the same `segment` replaces it |
| `transcript.suggest` | `session`, `segments[]`, `for` (master or a seat), `draft` {type, mode, body}, `confidence`, `why` | app | an open suggestion |
| `roll.request` | `check` {slot, label}, `seats[]` (absent: everyone), `dc`, `difficulty`, `dice`, `text` | master | an open roll |
| `roll.result` | `request`, `seat`, `character`, `check`, `roll`, `total`, `dc`, `outcome`, `text` | player for their own seat; master | the roll's result for that seat |
| `chat.message` | `text`, `re` (the entry it answers) | master, players | nothing (it is kept in the log) |
| `receipt` | `refs[]`, `state` (seen, applied, refused, disputed), `character`, `why`, `sheet` {seq, hash} | player for their own seat; master | each entry's state for that seat |
| `adventure.attach` (0.2) | `adventure` {id, version, format, uri, hash, sources[] {id, productId}} | master | the adventure the party plays (§21.2) |
| `adventure.mark` (0.2) | `refs[]`, `state` (seen, revealed, resolved), `seats[]`, `current`, `why` | master; a player proposes for their own seats | node states (§21.4) |

Notes on each, beyond their schemas:

**`party.sync`** is AOTM's statement of the party as its database holds it. AOTM MUST append one
when the party is created and whenever its master, seats, or seated characters' formats change. A
client MUST take seats only from `party.sync`.

**`accept` / `reject`.** An accept's `ref` MUST name an open proposal. The proposal takes effect
**at the accept's place in the log**, not at its own: the order of effects is the order of
accepts. An `accept` SHOULD carry the proposal's id in `causes`.

**`time.advance`** is the master's. Units are the system model's calendar units (§16); a unit may
put the table in a phase (a score puts a Forged in the Dark table into downtime). Every holding
whose tick unit passed steps that many ticks, in the order holdings were attached.

**`downtime.declare`** names an activity of the model (or `custom`, which the master resolves from
the group's book). A player MUST declare only for their own seat and only as a proposal. **`downtime.resolve`**
MUST name an accepted, unresolved declaration; its effects are canonical (§12.4): those on
characters MUST also be written to their sheets as `character.patch` entries that name the
resolution in `causes`; those on tracks, clocks and holdings are folded by everyone.

**`resource.transfer`** moves currencies, items or holding resources. A transfer out of a holding
MUST be refused if the holding's store cannot cover it (the fold checks it, for every engine it
can run). The character side MUST be written as a `character.patch` caused by the transfer.

**`character.patch`** is §12.3.

**`event.raise`** carries what the model's `masterSends` list: a change to table tracks (heat,
threat), clocks, effects on characters (stress, harm, a condition), a check to make. Effects on
characters are written to sheets as for resolutions. With `location` it moves the party (or, with
a holding `target`, the holding): `{"event": "travel", "location": {"world": "toril", "place":
"Waterdeep"}}`.

**`handout.send`** is §10. **`holding.*`** is §14. **`transcript.*`** is §9.3. **`adventure.*`**
and the envelope's `refs` are §21. (A `receipt`'s `refs` are entry ids, not adventure nodes.)

**`event.raise` from a player** is a proposal of a change to their own character, in canonical
effects: a slot the master controls that they changed on their sheet ("stress -1: I indulged my
vice"), an item they want. Every effect MUST target the player's own character; the proposal
carries no table tracks, clocks, location or roll. Accepted, it takes effect at the accept like
any proposal, and its effects are written to the sheet (§12.4, §12.6).

**`roll.request`** asks for a roll of a **slot** (§13.3): a skill, a save, an attribute, from the
seats in `seats` or, without it, from every seat; `dc` (a number to reach) or `difficulty` (how
many successes, the 2d20 games' way) and `dice` when the slot does not say them. Each seat answers
with a **`roll.result`** naming the request in `request` and in `causes`; a result without a
request is a roll a player made of their own accord, shown to the table. The dice of a result are
`declared` (the player's app rolled them) unless the request asked for seeded dice.

**`chat.message`** is table talk, kept: to `table`, to `master` or to seats. `re` names the entry
it answers, which is how a player says "that's wrong" about a change the master made (and a
`receipt` with `disputed` marks the entry itself).

**`receipt`** tells the sender of entries what a seat did with them, so that every message has a
visible state: **sent** (in the log), **seen** (`seen`: the seat's app showed it), **applied**
(`applied`: the change is on the sheet, and `sheet` is the sheet's stamp, §12.6), **refused**
(`refused`: the sheet or the rules cannot take it, `why` says what: not enough coin, a format that
cannot write the slot) or **disputed** (`disputed`: the player says it is wrong). A proposal's
state is its `accept` or `reject`. Receipts are addressed to `master` and the seat; a reader folds
the latest state per entry and seat. When the master's own app holds a seat's sheet (a VTT,
integrations/foundry.md), its receipts come from the master and name the `character`: a reader
that shows states per seat takes such a receipt as the state of the seat that character sits in.

Two example entries: the master lets a score end, and AOTM records the master accepting a player's
proposal (both from §17.2).

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-009-time-advance",
  "party": "p3",
  "type": "time.advance",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "*"
  ],
  "at": {
    "real": "2026-12-12T20:29:00.000Z",
    "game": {
      "t": {
        "score": 0,
        "downtime": 0,
        "day": 0
      },
      "phase": "free-play"
    }
  },
  "body": {
    "by": [
      {
        "unit": "score",
        "n": 1
      }
    ],
    "reason": "The crew pulled off the score at the counting house."
  },
  "seq": 15,
  "prev": "486b5a5db675cfc3fcd53ec17b56468a5ce285d1a0d78b52f155cf0a7a6f1f8b",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:30:00.000Z"
  },
  "hash": "4f119668b623ebe5a55604b5156ff43a1938f0591b572d5654441a5b17708e01"
}
```

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-014-accept",
  "party": "p3",
  "type": "accept",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "table"
  ],
  "at": {
    "real": "2026-12-12T20:48:00.000Z",
    "game": {
      "t": {
        "score": 1,
        "downtime": 0,
        "day": 0
      },
      "phase": "downtime"
    }
  },
  "body": {
    "ref": "bo-002-downtime-declare"
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 24,
  "prev": "3b94e68665a0a14b57ea6fbc34b5db00509f2513702d76cf9607047b1091c7d5",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:49:00.000Z"
  },
  "hash": "248f95e8cc82f1305150d13fa6ce686c820ef6b9705de9f0818c13039f949521"
}
```

## 7. Authority

**The master is the authority.** Nothing a player sends changes the table until the master
accepts it, except what the protocol lets players commit for themselves (their keys, notes and
handouts, the self-service fields of their own sheet, withdrawing their own proposals).

**The rules resolve** where a model says how: a `roll` activity's dice are seeded from the log
(§15), a `fixed` activity's effects follow from its parameters, and a holding's work follows from
its orders by its engine. The master still sends the `downtime.resolve` and the `holding.report`,
and anyone can check them by replay; a client that finds a seeded roll or a report that its own
replay does not give MUST flag it.

**Holdings are deterministic.** A holding's state is the replay of its `holding.attach`, its
`holding.order`s, the `time.advance`s and the `resource.transfer`s that touch it. Its engine MUST
be pure and seeded (no clock, no unseeded randomness).

### 7.1 Who may append what

| Type | master | player | app (app token) | holding (token) |
|---|---|---|---|---|
| `party.sync` | — | — | — | — |
| `key.publish` | commit | commit | — | — |
| `accept` | commit | — | — | — |
| `reject` | commit | `withdrawn`, own proposals | — | — |
| `time.advance` | commit | propose | — | — |
| `downtime.declare` | commit | propose, own seat | — | — |
| `downtime.resolve` | commit | — | — | — |
| `resource.transfer` | commit | propose, from own character | — | — |
| `character.patch` | commit | own character: commit (self-service paths) or propose | — | — |
| `character.patch` with `origin: external` | — (recorded by AOTM, authored by the editor) | — (likewise) | — | — |
| `event.raise` | commit | — | — | — |
| `handout.send` | commit | commit, to `table`, `master` or seats | — | — |
| `handout.reveal` | commit, own handouts | commit, own handouts | — | — |
| `holding.attach` | commit | propose | — | — |
| `holding.order` | commit | propose, holdings the party or their seat owns | — | propose, own holding |
| `holding.report` | commit | — | — | commit, own holding |
| `session.start`, `session.end` | commit | — | — | — |
| `transcript.segment`, `transcript.suggest` | commit | commit from an app (`from.app`) | commit, with `transcript:write` | — |
| `event.raise` from a player | — | propose, effects on their own character only (§6) | — | — |
| `roll.request` | commit | — | — | — |
| `roll.result` | commit | commit, own seat | — | — |
| `chat.message` | commit | commit | — | — |
| `receipt` | commit | commit, own seat | — | — |
| `adventure.attach` | commit | — | — | — |
| `adventure.mark` | commit | propose, with `seats` naming only their own seats | — | — |

Every check also requires that `from.role` is the caller's role, `from.user` the caller's user,
and `from.seat` one of the caller's seats. `party.sync` is written by AOTM alone. An
`adventure.mark` whose `seats` name a seat that does not read it (§21.2) is refused, whoever sends
it. `refs` need no authority of their own: whoever may send an entry may say what it is about,
within §21.3.

In AOTM these map onto the existing checks (integrations/aotm.md): `is_party_master` gives
`master`; an accepted `PartyJoin` gives `player` and its seats; `can_edit_character` gates a
player's own `character.patch`; `can_read_character` gates the sheets behind projections; reading
the log requires `parties_visible_to`.

## 8. Visibility

**Entries.** A reader sees an entry in full when it is the master (or AOTM), when it sent it, when
`to` has `*`, or:

| Reader | also sees entries addressed to |
|---|---|
| player | `table`, and `seat:<id>` for their seats |
| holding | `holding:<id>`, and the time, holding and transfer entries that name its holding |
| app | `table` entries of types `party.sync`, `key.publish`, `session.*` |
| observer | nothing more |

Every other entry reaches the reader as a stub (§5.2). Senders SHOULD address entries narrowly:
a resolution to `master` and the seat, a patch to `master` and the seat, a holding report to
`table`.

**Adventure references** are seen with their entry: whoever reads the entry reads its `refs`. A
reference to a node a player may not see MUST NOT be in an entry that player reads (§21.3).

**Projections.** The master sees every field of every character; a player every field of their
own; others see by the model's `canonical.visibility`, defaulting to:

| Field | Default | |
|---|---|---|
| `name` | public | everyone, observers too |
| `role`, `level`, `tracks`, `conditions` | table | master and players |
| `currencies`, `stash`, `inventory`, `experience`, `relationships` | own | only the character's player (and the master) |

A model MAY widen fields for its genre: Blades shows coin and harm at the table; the 2d20 model
shows inventory. **Table tracks** have their own `visibility` (public, table or master). A
`location` or holding location with `hidden: true` is shown only to the master. A holding role sees
only its own holding.

## 9. Transports

### 9.1 The sequencer: AOTM or a Lilienstern server

A party's log has one **sequencer**, which gives entries their place (§5.3) and keeps the log.
It may be **AOTM** or a **Lilienstern server**; every client speaks to either the same way (the
same envelope, the same checks, the same chain), and `auth.by` says which one sequenced an entry.

**AOTM** is the sequencer and the store: it keeps the party log (append-only, hash-chained) next
to `Party` and `Character`, applies `character.patch` to `Character.data`, and serves the context.
Its endpoints are designed in [integrations/aotm.md](integrations/aotm.md):

| | |
|---|---|
| `GET /api/parties/{pid}/context` | the context for the caller's role |
| `GET /api/parties/{pid}/log?after=N` | entries after seq N, full or stubs, with `head` and `rev` |
| `POST /api/parties/{pid}/log` | append one entry (§5.3) |
| `POST /api/parties/{pid}/log/batch` | upload provisional entries after offline play (§9.4) |
| `POST /api/parties/{pid}/tokens` | (master) a context, holding or observer token |
| `GET /api/table/context?token=` | the context for a token |
| `POST /api/table/log?token=` | append as the token's role (a transcription backend writes segments here) |

Clients authenticate with AOTM's OIDC bearer tokens, as for every other AOTM endpoint; apps with
the tokens above.

**A Lilienstern server** (`lilienstern-server` with `LIL_TABULA=on`; its docs/TABULA.md) is a
sequencer and a home for parties that AOTM does not keep yet, and the live channel too:

| | |
|---|---|
| `POST /tabula/parties` | `{name, model, ruleset, world?, id?}`: a new party; the caller is its master (first come) |
| `GET /tabula/parties/{pid}` | the roster, `rev`, `head`, the caller's role and seats |
| `GET /tabula/parties/{pid}/log?after=N&limit=L` | as AOTM's (stubs by §8) |
| `GET /tabula/parties/{pid}/entries/{seq}` | one entry: what a room event's pointer names |
| `POST /tabula/parties/{pid}/log`, `.../log/batch` | as AOTM's (§5.3, §9.4) |
| `POST /tabula/parties/{pid}/invites` | (master) `{seat?, ttl?}` → a one-time invitation `<pid>~<secret>` |
| `POST /tabula/parties/{pid}/seats` | `{invite, character {id, format, rev, name}}`: take the seat |
| `PUT`, `DELETE /tabula/parties/{pid}/seats/{seat}` | the seat's character; leave it (or the master frees it) |
| `GET /tabula/parties/{pid}/room` | the party's realtime room (§9.2), which the server holds; with a `ticket` when the server takes pages from any origin (below) |
| `POST /tabula/parties/{pid}/apps`, `DELETE .../apps/{id}` | (master) an app token for one app of the party (`{app, scope, ttl}` → `lilapp.<party>.<id>.<secret>`, shown once), and its revocation (§9.3) |

* **Identity**: the same OIDC bearer tokens as AOTM's (Zitadel), verified against the issuer's
  JWKS (`iss`, `aud`, `exp`); the user is the token's `preferred_username`.
* **The roster** is the master's: the party's creator is its master; seats are given by
  invitations the master makes and players redeem with their character. The server states every
  change of the roster in the log as a `party.sync` in its own voice (`from.role: aotm`,
  `auth.by: lilienstern`), so clients take the seats from the log as everywhere else. A party can
  later move to AOTM (its `Party` and accepted `PartyJoin`s state the same roster) or be read
  from AOTM's `/parties/{id}` by a server given the user's token.
* **Checks**: the envelope against the schemas, the chain, and the authority of §7.1 (master
  and players, proposals and accepts, withdrawals, players' own seats and characters,
  self-service paths from the models' `selfService`), plus what needs no system model: an accept
  names an open proposal, a resolution an accepted declaration, an order or report an attached
  holding, a patch the sheet's current revision, a reveal its handout's commitment. It runs no
  model and no holding engine, and holds no sheets: a player's patch on a Roll20 sheet (whose
  attributes only a holder of the sheet can name) is proposed, and readers that hold sheets check
  the paths and bounds when they fold.
* **No plaintext secrets**: a `handout.send` addressed to some readers only (not `*` or `table`)
  MUST be sealed there.
* **Pages from anywhere** (a server's choice, `LIL_TABULA_ANY_ORIGIN`): a client whose page has
  an origin nobody could list in advance (a self-hosted VTT, integrations/foundry.md) calls
  `/tabula/` with its bearer token like any other (tokens, not cookies: there is no ambient
  authority to forge), and joins the party's room at `/rt?ticket=<ticket>` with the ticket
  `GET .../room` gave it: a ticket names one room for a day, and a connection let in by it joins
  that room only. Clients SHOULD use the ticket when one is given (`reference/lilienstern.js`).

### 9.2 Live: Lilienstern realtime rooms

During a session the table also shares a **Lilienstern realtime room**
(`wss://lilienstern.fantasymaps.org/rt`, game `tabula`): presence, an ordered event stream, and
first-come claims, relayed by a server that runs no game and keeps a room in memory for a day at
most. The room is a fast path and a presence channel; **the log stays with the sequencer.** When
the sequencer is the Lilienstern server itself, it holds the party's room (no peer is its host),
announces every entry it appends in it as a `tabula` event from the server (`from` 0), and opens
a new room when the last one has ended; clients do not send `tabula` events there.

| Room feature | Tabula's use |
|---|---|
| open / join | the master opens the room at `session.start` and puts its URL and code in the entry; others join with the code |
| `meta` (host) | `{party, master: <peer id>, rev}`; in a room the server holds, `{party, sequencer: "lilienstern", rev}` |
| event `tabula` | `{seq, id, hash, entry?}`: a sequenced entry, inline when it is addressed to `*` or `table` and its JSON is at most 1,800 bytes, otherwise without `entry` (a pointer: readers fetch it from the sequencer, which gives each reader its view, §8) |
| event `tabula-prov` | `{entry}`: a signed provisional entry (§9.4) |
| claim `seat:<id>` | the device that speaks for a seat at the table (one per seat; TTT maps it to a speaker) |
| claim `scribe` | the one device that uploads provisional entries (the master's) |
| `presence`, `join`, `leave` | who is at the table now |

Rules:

* A client that appends an entry SHOULD announce it in the room as a `tabula` event, unless the
  sequencer announces it (a Lilienstern server does).
* An entry is inlined only when it is addressed to `*` or `table`: anyone in the room may read
  it. Others go as pointers.
* A reader receiving a `tabula` event whose `seq` is the next one, whose `prev` is its head and
  whose hash checks MAY fold it at once; otherwise it MUST fetch from the sequencer (`after=` its
  rev).
* A reader MUST NOT fold anything it did not verify against the chain, and MUST NOT trust a room
  event's `from` for authority: authority comes from the sequencer's `auth` (or a signature,
  offline).
* Room events are at most 2 KB: sealed handouts, sheet patches with whole items and snapshots go
  as pointers.

```mermaid
sequenceDiagram
  participant P as player app
  participant A as AOTM (log)
  participant R as realtime room
  participant M as master's client
  P->>A: POST log {downtime.declare, mode: propose}
  A-->>P: 201 {entry seq 23}
  P->>R: ev tabula {seq 23, id, hash, entry}
  R-->>M: ev tabula (seq 23)
  M->>M: fold 23 (prev = head, hash ok)
  M->>A: POST log {accept ref 23}
  A-->>M: 201 {seq 24}
  M->>R: ev tabula {seq 24, ...}
  R-->>P: ev tabula (seq 24)
```

### 9.3 TTT and the scribe: transcripts that know who speaks

A table's talk reaches the log through a **scribe**, a transcription service the master's app
starts a session on (integrations/ttt.md has the whole protocol):

* The master's app makes an **app token** for the scribe at the sequencer (Lilienstern: `POST
  /tabula/parties/{pid}/apps {app: "scribe", scope: ["transcript:write", "context:read"], ttl}`;
  AOTM: `POST /tokens` with `role: app` and the same scope). The scribe appends with it as
  `from: {role: "app", app: "scribe"}` and reads the roster; it MUST NOT be given the master's own
  token.
* The scribe's session gives a **QR code** for TTT, the central microphone: a JSON object today's
  TTT already reads (`url`, the WHIP endpoint with its token; `speakers`), plus `whip`, `token`,
  `seats` (index 0 the master, then one per seat, labelled with the character's name, with seat
  and character), `listen`, `party` and `lang`. The master announces the session with
  `session.start` {`transcript`: {`whip`, `listen`}}, without secrets.
* **Who speaks** is found by the scribe, not tapped by hand: each seat's device (the player's
  sheet, the master's laptop) MAY listen and send the scribe a **voice-activity envelope, never
  audio** (10 frames a second of voice probability, level and spectral flux, clock-synced:
  `reference/listen.js`); the segment's speaker is the seat whose device shows the strongest
  activity relative to its own noise floor. Seats without a device fall back to clustering the
  voices of the central audio, seeded by the device-attributed segments; Discord players are
  their own streams; a person's correction wins over all.
* Each segment's `speaker` MUST carry the seat and character its index maps to, and SHOULD say
  how it was found (`attribution`: `device`, `discord`, `diarization`, `manual`, `hint`, `none`)
  and how sure (`confidence`). Segments are addressed to the master and the speaker's seat. A
  later `transcript.segment` with the same `segment` **replaces** the earlier one (a
  correction): readers take the latest entry per `segment`.
* No audio from a player's device ever leaves it; the central audio is not kept unless the table
  opts in and the scribe's operator allows it.
* A **suggester** (the scribe, a rule matcher like `suggestDowntime`, or a language model) MAY
  turn segments into `transcript.suggest` entries: a draft message for a seat or the master to
  confirm. A suggestion MUST NOT take effect by itself: the seat or the master sends the drafted
  message (a player's declaration is still a proposal) with the suggestion in `causes`, and the
  suggestion is then `taken`.

```mermaid
sequenceDiagram
  participant M as master's app
  participant L as Lilienstern (log)
  participant S as scribe
  participant T as TTT (central mic)
  participant P as bo's sheet (seat s2)
  M->>L: POST /apps {app: scribe} → app token
  M->>S: POST /sessions {party, app token} → QR, listen links
  M->>L: session.start {transcript: {whip, listen}}
  T->>S: WHIP offer (the QR's token), audio
  P->>S: /listen (bo's own token): envelope only
  S->>L: transcript.segment {speaker s2, attribution device} (app token)
  S->>L: transcript.suggest {for seat:s2, draft downtime.declare reduce-heat}
  P->>L: downtime.declare (propose, causes: [suggestion])
  M->>L: accept
```

Details, the Discord bridge and the app changes are in [integrations/ttt.md](integrations/ttt.md).

### 9.4 Offline: provisional entries, catch-up, conflicts

When the master's device cannot reach AOTM (no network at the venue, AOTM down), play goes on:

1. The master's client makes **provisional entries**: complete sender entries, signed with its
   device key (§10.4), kept in an outbox, folded into a provisional view, and shown to the room as
   `tabula-prov` events.
2. A player whose device cannot reach AOTM MAY send signed proposals as `tabula-prov` events; the
   master's client (holding the `scribe` claim) keeps them in its outbox too.
3. When AOTM is reachable again, the scribe uploads the outbox, in order, to
   `POST /log/batch {entries}`. AOTM MUST, for each entry:
   * verify its signature against a key its `from.user` published in the log, or refuse it;
   * return the logged entry if its id is already there (so uploads can be retried);
   * check and sequence it exactly as a fresh append (§5.3), with `auth.provisional: true`;
   * if it no longer holds (a sheet revision moved, a store ran out, a proposal was decided),
     append a `reject` {ref, code: conflict, why} by `aotm` instead.
4. Everyone then catches up from AOTM; provisional views are dropped for the log.

Conflicts are therefore always explicit and always in the log. Because effects on sheets are
patches with a base revision and `test` operations, a patch never silently overwrites a change
made meanwhile: it is rejected and the master writes it again.

```mermaid
sequenceDiagram
  participant M as master (offline)
  participant R as room
  participant P as player (online)
  participant A as AOTM
  M->>M: time.advance (signed, provisional)
  M->>R: tabula-prov {entry}
  M->>M: character.patch c1 base rev 3 (provisional)
  P->>A: character.patch c1 base rev 3 (self-service) → rev 4
  Note over M: back online
  M->>A: POST log/batch [time.advance, patch]
  A-->>M: time.advance appended (provisional); patch: conflict
  A->>A: append reject {ref: patch, code: conflict}
  M->>A: GET log?after=…
```

**Catch-up** is always the same: `GET /log?after=<rev>`, verify the chain from the local head,
fold. A late joiner of a room gets the room's events but MUST still verify them against the
sequencer's chain. A Lilienstern sequencer takes the upload at `POST
/tabula/parties/{pid}/log/batch` and does exactly what is said here of AOTM.

## 10. Secrets

### 10.1 Sealed handouts

A sealed `handout.send` body carries `sealed`:

| Field | |
|---|---|
| `alg` | `ECDH-P256+HKDF-SHA256+A256GCM` |
| `from` | the sender's device key id |
| `iv`, `ct` | AES-256-GCM of the canonical JSON `{salt, content}` under a random content key, with additional data `tabula|<entry id>` |
| `keys[]` | for each recipient device: `to` (the recipient), `kid`, and `iv`, `wrap`: the content key encrypted with AES-256-GCM under the key the sender's and that device's ECDH P-256 keys share (HKDF-SHA-256, info `tabula-handout`), with additional data `tabula|<entry id>|<to>|<kid>` |
| `commit` | SHA-256 of `<salt>|<canonical content>` |

Rules:

* The sender MUST wrap the content key for every published, unrevoked device of each recipient,
  and SHOULD include the master's devices, so the master can read every handout again.
* The entry's `to` MUST list exactly the recipients (so the log hands the ciphertext only to them;
  others get a stub).
* A sealed handout MUST NOT carry `refs` on its envelope, which the sequencer and the relay read.
  The adventure nodes it is about go inside the sealed content, as `content.refs` (§21.1).
* A reader MUST check the commitment after decrypting and treat a mismatch as not decryptable.
* The additional data binds the ciphertext to its entry and each wrap to its recipient: moving a
  sealed body into another entry, or a wrap to another recipient, makes it undecryptable.

The relay and the sequencer only ever handle ciphertext; the reference tests check that neither
saw the plaintext of any handout.

### 10.2 Reveals

The sender MAY later make a handout public with `handout.reveal` {handout, salt, content}. Every
reader MUST check it against the commitment, so a master cannot reveal something other than what
was sent (OpenCongress's commit-reveal, applied to handouts).

### 10.3 Keys

Devices publish keys with `key.publish` (to `*`); `revoke` lists kids no longer to be used. A
device that loses its keys loses access to handouts sealed for it; the master can send them again.

### 10.4 Signatures

`sig` is an ES256 (ECDSA P-256, SHA-256) signature by a device key over the canonical JSON of the
entry without `seq`, `prev`, `auth`, `hash` and `sig`. AOTM's `auth` is what authenticates normal
entries; signatures matter for provisional entries (§9.4) and for anyone who wants end-to-end
proof of who sent what.

## 11. Replay and determinism

The table state is the fold of the log (`fold`, `replay` in `reference/table.js`). A fold MUST be
deterministic: the same entries (and the same starting sheets) give the same state everywhere.

* Entries are folded in `seq` order; a proposal is held until its `accept` (or dropped at its
  `reject`); `accept` folds the proposal at the accept's place.
* Stubs advance `rev` and `head` and change nothing else.
* Holdings run their engine for every `holding.order` and every tick of a `time.advance`, and
  adjust stores for transfers; an engine the reader cannot run is skipped, and its
  `holding.report` is taken as stated.
* A `holding.report` whose fingerprint differs from the reader's own replay is an error the reader
  MUST surface; the reference fold records it in `errors`.
* Sheets fold `character.patch` when the reader has them (AOTM, the master's client); each patch
  moves the sheet one revision. Because edits made outside the log are logged too (§12.5), the
  log is a character's whole history at the table: from the sheets at the start of the log, a
  replay gives every sheet exactly (a patch with a `result` MUST give that revision and hash).
* A fold that runs no holding engine (AOTM's Python core) reaches the same **core** (the table
  without the engines' own state); `vectors/replay/` gives its fingerprint too.

The **table fingerprint** is SHA-256 of the canonical JSON of the whole table state; the
conformance vectors (`vectors/replay/`) give, for each example log, the `rev`, `head`, table
fingerprint and holding fingerprints a conforming fold must reach.

The **adventure fold** (§21.4) is a fold of its own over the same log. It is not part of the
table state: `adventure.*` entries and `refs` change no table fingerprint, and the table fold
takes `adventure.*` as no-ops.

## 12. Characters and sheets

### 12.1 Formats

A character's raw sheet stays in the format of the app it came from, so that app can still open
it. Tabula names formats `<origin>:<id>`:

* `foundry:<systemId>` — a Foundry VTT actor export (v10+ `system`; pre-v10 `data` is read, but
  only written after re-export), detected by `_stats.systemId`;
* `roll20:<sheet>` — a Roll20 character as the API and its exports give it (`attribs: [{name,
  current, max}]`, repeating rows as `repeating_<section>_<rowid>_<field>`), detected by AOTM's
  `game` field and the presence of the sheet's own attributes;
* `aotm:<slug>` — AOTM's own JSON for a system, detected by `game`.

AOTM always stores `game` on a character (`apply_character_data`), so a format can always be
told even when the sheet itself is ambiguous.

### 12.2 Projection rules

A format's `project` maps canonical fields to rules over the raw sheet
(`schemas/model.schema.json#/$defs/rule`, `reference/projection.js`):

| Rule | Gives |
|---|---|
| `{"path": "a.b[?type=class].c"}` | the first value at a path; `"all": true` for every one. Paths: dotted keys, `[]` every element, `[n]` one, `[?k=v]` elements whose `k` equals `v`, `*` every member; `""` is the element itself |
| `{"first": [r, ...]}` | the first non-empty result |
| `{"sum": [r, ...]}` | the sum of the numbers found (e.g. a Foundry D&D level: the class items' levels) |
| `{"concat": [r, ...]}` | the lists joined |
| `{"each": "<path>", "map": {field: r}}` | one object per element |
| `{"r20": "<attr>", "field": "current"\|"max"}` | a Roll20 attribute (`max`, or the `<attr>_max` attribute) |
| `{"r20rep": "<section>", "map": {field: {"r20f": "<field>"}}}` | one object per row of a Roll20 repeating section; row ids may contain underscores, so fields are matched from the end |
| `{"keysWhere": "<path>", "equals": v}`, `{"r20keys": [...]}` | the keys (attributes) that are set: checkboxes of traumas, conditions |
| `{"nonEmpty": ["id=path", ...]}` | `{id, label}` for each non-empty slot: harm boxes |
| `{"count": "<path>"}` | how many |
| `{"const": v}` | a value |
| modifiers: `as` (int, number, string, bool, list), `default`, `lookup` (raw to canonical, `*` for the rest), `prefix` | |

The canonical result (`schemas/projection.schema.json`) has `name`, `role`, `level` {kind, value},
`currencies`, `stash`, `inventory[]` {id, name, qty, kind}, `tracks` {id: {value, max}},
`conditions[]` {id, label, value}, `experience` {value, max, tracks}, `relationships[]` {name,
stance, note}. A projection MUST NOT fail on missing or odd values: they become `null`.

### 12.3 Writing to sheets: `character.patch`

A `character.patch` carries RFC 6902 operations on the raw sheet, in the sheet's format, with the
revision it was made against. Before applying one, AOTM (and anyone checking a log) MUST:

1. **check the revision**: `base.rev` MUST be the character's current revision, otherwise 409
   (offline: a conflict, §9.4);
2. **check the paths**: every operation (and `from`) MUST be allowed by the format's `writable`
   patterns, or by its `selfService` patterns when a player commits on their own sheet. Patterns
   are JSON Pointers where `*` is one segment and `**` anything below; for Roll20, `r20:<name>`
   globs name the attributes that may change, so a patch may not rename an attribute, replace a
   whole attribute or add one outside the list;
3. **apply it atomically**: all operations or none; a failed `test` is a conflict;
4. **check the result**: the sheet MUST still be detected as its format, every `required` path
   MUST still exist, the projection MUST still compute, and its numbers MUST stay within the
   model's bounds (no negative money, no stress past its maximum, no negative quantities).

Patches made by the reference library begin with `test` operations on the values they change.

### 12.4 Canonical effects and lowering

Resolutions, events and transfers speak in **canonical effects** (`common.schema.json#/$defs/effect`):

| op | |
|---|---|
| `adjust` / `set` | `field` (`currencies.<id>`, `stash.<id>`, `tracks.<id>`, `experience[.<track>]`) by `delta`, or to `value` |
| `item.add` / `item.remove` | an `item` (a quantity: kind, id, name, qty) |
| `condition.add` / `condition.remove` | a `condition` id |
| `track` | a table track (`track`, `delta`) of the party or a holding |
| `clock` | a clock (`clock`, `ticks`, `size`, `label`) |
| `note` | text |

Effects on characters are **lowered** into a patch by the format's `write` map
(`reference/patch.js: lower`): a scalar field to `{pointer}` or `{r20}` with its type (Blades'
Foundry system stores strings, so a coin is `"2"`); an item to a new array element or repeating row
from a `template` (`${name}`, `${qty}`, `${id}`, `${id16}`: a deterministic 16-letter Foundry id),
stacking on an element of the same name where the format has a quantity. Tracks stop at their
bounds; money does not (it is refused instead). Ids of new elements are derived from the causing
entry, so the same lowering gives the same patch everywhere.

A canonical track with `overflow` (`{"into": "trauma"}`) that an `adjust` takes to its max adds 1
to the other track and clears (keeping the excess with `rollover`), as table tracks do: Blades'
stress past 9 is a trauma and stress back to 0, written as both values. A condition the format
keeps as its own flag (a checkbox, a Roll20 attribute) has its own write, `conditions.<id>`;
`values.<id>` writes a plain value (`set` only). `vectors/slots/` has the same effects lowered on
Foundry, Roll20 and AOTM sheets.

### 12.5 Edits made outside the log

Players and masters keep editing characters where they always have: in the sheet app, in Foundry
or Roll20 (re-imported into AOTM), by importing a new export. So that the log stays the whole
history and replays exactly, **every write to a seated character that does not come from a
`character.patch` MUST be logged as one**:

1. AOTM (the only writer of such entries) computes the diff between the stored sheet and the new
   one with the deterministic `diff` of `reference/patch.js` (members in sorted order; removals,
   then changes and additions; equal-length arrays element by element, others replaced whole; a
   `test` of every old value before it changes; `vectors/diff/`);
2. it appends, in every party where the character is seated, a `character.patch` with
   `origin: "external"`, `source` (`charsheet`, `foundry`, `roll20`, `import`...), `base.rev` the
   revision before the edit, `ops` the diff, and `result` {rev: base + 1, hash: SHA-256 of the new
   sheet's canonical JSON}, addressed to `master` and the character's seats;
3. its **author is the editor**: `from.user` is the editor and `from.role` the editor's role at
   that table (`player` with the seat, or `master`); `auth.by` is `aotm`. An editor who is not at
   that table (the character's owner, for a pregen seated with someone else) is recorded with
   `from.role: aotm` and their `from.user`;
4. the edit is allowed by AOTM's own rules for writing characters (`can_edit_character`), not by
   the format's `writable` paths: an external edit may touch anything, even change the format,
   which the next `party.sync` then states;
5. if the patch cannot be logged in a party (its sequencer refuses it), the write MUST fail as a
   whole.

A client MUST NOT send a `character.patch` with `origin: external`; the sequencer refuses one that
does not come from its own write path. A patch the table makes and an edit made outside meet at the
revision: whichever is second finds `base.rev` stale (409, or an offline conflict) and is made again
against the new sheet.

### 12.6 Sheets held by their players

A sequencer that keeps no sheets (a Lilienstern server, §9.1) cannot record edits made outside the
log, and cannot write effects to sheets. There the **holder of a sheet** — the player's sheet app,
which reads and saves the character in AOTM — does it, and the log keeps the meaning:

1. **Effects are applied by the holder.** When the holder folds a committed (or accepted) entry
   with effects on its character (`event.raise`, `downtime.resolve`, `resource.transfer` to or
   from it), it lowers them on the sheet it holds (§12.4, with the model or the slot table of
   §13.3), saves the sheet, and appends a `receipt` `applied` with the sheet's new stamp; if the
   sheet cannot take them (not enough coin, a slot the format cannot write) it appends a `receipt`
   `refused` with the reason instead, and changes nothing.
2. **The stamp.** The saved sheet carries `_tabula: {"<party>": {"seq": N, "hash": H}}`: the
   last entry of that party's log it reflects. A holder applies only entries after its stamp, so
   a reload, a second device or a player who was offline catches up from the log
   (`GET .../log?after=`) without applying anything twice; anyone who reads the stored sheet knows
   which entries are on it.
3. **A player's own edits.** A change the player makes on a slot the master controls (§13.3
   `control`) is not saved: it becomes a proposal (`event.raise`, §6), applied when accepted.
   Slots that are the player's (`control: player`, the model's `selfService`) and fields no slot
   names (notes, a portrait) are saved as edits outside the log; the master's app reads them from
   the stored sheet.
4. **No `character.patch` is needed** in such a log; a holder MAY still append the patches it
   applied (self-service paths commit, the rest propose) for a reader that replays raw sheets.

AOTM, when it is the sequencer, keeps doing §12.3–§12.5 itself; a party can move there (§9.1)
with its stamps as its sheets' starting point.

## 13. System models

A **system model** (`models/<id>/model.json`, `schemas/model.schema.json`) is everything Tabula
knows about one game system:

| Part | |
|---|---|
| `id`, `version`, `name`, `compatibility`, `family`, `rulesets` | identity; `rulesets` are AOTM `Ruleset.slug`s it serves; ids are plain identifiers (`dnd-5.2`, `blades`, `scum-and-villainy`, `sta`, `mothership`) used nominatively, to say which game a model is compatible with, as `compatibility` says in words |
| `content[]` | what it ships and under which licence (SRD material with its attribution; `structure` otherwise) |
| `canonical` | the canonical slots: level kind, role label, currencies, stash, tracks with bounds, conditions, experience tracks, visibility |
| `formats[]` | for each known sheet format: `detect`, `project`, `write`, `writable`, `selfService`, `required`, and `source`: where its field names were verified |
| `calendar` | units (with bases and the phase they lead to), phases, the starting time |
| `tableTracks[]` | party- or holding-level tracks with bounds and overflow (heat rolling into wanted level) |
| `activities[]` | the downtime catalogue: id, label, phase, `cues` (generic words for suggestions), `params`, and `resolve`: `roll` (dice, read, outcome bands, effects per outcome), `fixed` (effects) or `master`; `byob` marks those whose rules come from the group's book |
| `holdings[]` | holding types: engine and package |
| `masterSends[]` | what the master can send in this system: tracks, clocks, events, checks, effects |
| `byob[]` | the slots a group fills from its own book |

Effect templates in activities use `$character`, `$party`, `$holding` for targets, `${param.x}` in
strings and `=<expression>` (or `{=expression}` inside a string) for numbers: `+ - * / ( )`,
`floor ceil min max abs`, `$roll`, `$param.<name>` (`reference/activities.js`, no `eval`).

### 13.1 The first five models

| Model | For | Formats (verified sources) | Ships | Left to the group |
|---|---|---|---|---|
| `dnd-5.2` | fifth edition, SRD 5.2.1 | `foundry:dnd5e` (dnd5e 2.4.1–6.x), `roll20:5th Edition Legacy` | currencies, Exhaustion, crafting (materials half the price, a day per 10 GP), brewing Potions of Healing (25 GP, 1 day), scribing scrolls and lifestyle as parameterised activities, SRD item ids (from Nat20); the `tabula-stronghold` holding; OpenBastion as the `bastion` holding | the 2024 rules' downtime activities and bastions (not in the SRD), a setting's calendar |
| `blades` | Blades in the Dark, SRD | `foundry:blades-in-the-dark`, `foundry:bitd` (community fork), `roll20:Blades in the Dark` | the six downtime activities with their dice and results; heat (9, rolling into wanted level 4), rep, Tier, hold; stress, trauma, harm, healing clock, coin and stash, xp tracks; the `tabula-hideout` holding | playbooks' abilities and items, crew types and upgrades, the setting |
| `scum-and-villainy` | Scum and Villainy (structure) | `foundry:scum-and-villainy`, `roll20:Scum and Villainy` | the Blades SRD's shared mechanics; field slots; the `tabula-freighter` holding | playbooks, ships and their systems, its own downtime and entanglement tables, the setting |
| `sta` | Star Trek Adventures (structure) | `foundry:sta`, `roll20:Star Trek Adventures` | field slots; momentum and threat pools; a generic 2d20 roll (dice at or under a target succeed); the `tabula-vessel` holding | everything of the game and its setting |
| `mothership` | Mothership (structure) | `aotm:mothership1e`, `foundry:mosh`, `roll20:Mothership` | field slots; generic words (stress, panic check, wounds, credits, shore leave); buying gear; the `tabula-hauler` holding | panic and stress tables, shore-leave rules and prices, classes, ships |

### 13.2 Bring your own book

A group enters what its books say — the 2024 bastion rules, a Scum and Villainy ship's systems, a
Mothership panic table — as its own **group package**: a model extension or a holding package with
`origin: "group"` and a hash. Group packages are private to the party: they live in AOTM next to
the party (or in an app's local library, as OpenBastion keeps them), are referenced by id and hash
from entries (`holding.attach.package`), and are never published with the models. Apps MUST say,
wherever such rules are named, that they are the group's own.

### 13.3 Slot tables

A **slot table** (`schemas/slots.schema.json`) names the things of a system's sheets that a table
talks about, for the apps that show and change them, and says where each lives in each sheet
origin:

| | |
|---|---|
| `id` | a canonical field (`tracks.stress`, `currencies.coin`, `stash.coin`, `experience`, `experience.insight`, `conditions.prone`, `values.armor`, `inventory`) or a rollable (`roll.hunt`, `roll.save-wis`) |
| `kind` | `counter`, `track` (with `min`, `max` or `maxAt`), `value`, `flag`, `list`, `rollable` |
| `control` | `master` (a player's change is a proposal, §12.6) or `player` |
| `at` | per origin, a path: `foundry` and `aotm` dotted keys (`system.stress.value`), `roll20` an attribute (`@stress`, `@hp.max`); a list's place (`{array, type, name, qty}`, Roll20 `{section, name, qty}`) |

* **With a model**, the slots are the model's canonical names, and the model's rules apply: its
  formats, bounds and overflow. The table adds the rollables, and writes for slots the model's
  formats do not write (`modelForSlots`: the model's own writes win).
* **Without one**, the table derives a model (`modelFromSlots`, id `slots.<ruleset>`): its
  canonical fields are the slots, and it has one format per origin the slots have paths for
  (`foundry:<systemId>` when the table names the Foundry system, `roll20:<sheet>`, `aotm:<ruleset>`),
  whose projections, writes, writable and self-service paths come from the paths. Every canonical
  effect then lowers the same way on any of them. It ships structure only, like the models of
  §13.1, and has no calendar, activities or holdings beyond a day.

AOTM's charsheet keeps a slot table for each of its systems in its `rules.json` (`slots`).

## 14. Holdings

A **holding** is attached with `holding.attach`: `id`, `type` (one of the model's holding types),
`name`, `engine`, `package` {id, version, hash, origin}, `owners` (`party` or `seat:<id>`),
`location`, and `init` {seed, params, stores}.

**Engines.** An engine is named `<name>/<major>`:

* `tabula-glassbox/1` is the reference engine (`reference/holding.js`): a holding of parts (a
  garden, a fence, a cargo hold), each running one order; each order is a GlassBox unit kind whose
  unit rules take resources in and give resources out of the holding's stores, one GlassBox tick
  per tick unit. Orders: `build {part}` (pays the part's cost), `order {slot, order}`,
  `idle {slot}`.
* `openbastion/1` is OpenBastion's engine and command language (`build`, `order`, `hire`, ...);
  OpenBastion runs it, and its fingerprint is OpenBastion's ([integrations/openbastion.md](integrations/openbastion.md)).
* `openizakaya/1` is OpenIzakaya's GM runner: a tavern evening (holding type `tavern`, which
  any model takes), whose orders are the runner's commands. The master's client runs it; the
  runner's words for one player go to that seat sealed, its table words to the table, and its
  GM words nowhere in the log ([integrations/openizakaya.md](integrations/openizakaya.md),
  `reference/tavern.js`).

**Ticks.** A package names its tick unit (`day`, `downtime`); each `time.advance` steps every
holding by the number of its units that passed (a week is seven days, so seven ticks).

**Reports.** After a `time.advance` that stepped a holding, the master's client (or the holding's
service) SHOULD append a `holding.report` with the advance in `through`, the tick, the engine's
fingerprint, the stores and their change. A reader that runs the engine MUST compare the
fingerprint.

**Stores and characters.** A package's resources may stand for items (`item: "srd:potion-of-healing"`)
or currencies (`currency: "gp"`); `resource.transfer` between a holding and a character moves them,
and the character's side is written as a patch (§12.4).

## 15. Dice

A `roll` in a resolution is either:

* **seeded**: `results` are the generator's (mulberry32, `reference/vendor/glassbox/rng.js`) from
  `seed`, which MUST be `SHA-256("tabula-roll|<anchor hash>|<declaration id>")`, where the anchor is
  the hash of the `accept` of a proposed declaration (or of the declaration, when the master
  committed it). Nobody can choose an anchor in advance, and anyone can recompute the dice
  (`checkRoll`);
* **declared**: physical dice, results typed in.

`read` says how results become a value: `highest`, `lowest`, `sum`, `fitd` (the highest die; two
sixes are a critical; zero dice means two dice keeping the lowest) or `successes` (dice at or under
`target`). Outcome bands map the value (and `critical`) to an outcome.

## 16. Calendars and time

In-game time is a `gameTime`: `t`, counters of the model's units (`{"day": 143}`,
`{"score": 3, "downtime": 2}`, `{"mission": 4, "day": 12}`), and `phase` (`adventure`,
`downtime`, `free-play`, `shore-leave`...). A unit with a `base` is a multiple of another (a week
is 7 days) and has no counter of its own. A unit with a `phase` puts the table in it when it
advances (a Forged in the Dark score leads to downtime; a downtime phase back to free play); a
`time.advance` may also set the phase itself.

The models' calendars:

| Model | Units | Phases |
|---|---|---|
| `dnd-5.2` | day, week (7 days) | adventure, downtime |
| `blades` | score (→ downtime), downtime phase (→ free play), day | free play, score, downtime |
| `scum-and-villainy` | job (→ downtime), downtime phase (→ free play), day | free play, job, downtime |
| `sta` | mission (→ between missions), day, week | mission, between |
| `mothership` | day, week, job (→ shore leave), shore leave (→ job) | job, shore leave |

A setting's named calendar (months, holidays, stardates) is the group's: it labels dates with
`gameTime.label` and never needs the protocol to understand it. An OpenFantasyMap world with
temporal layers reads `calendar.now` through the group's mapping to a year (`atDate`,
[integrations/vtt.md](integrations/vtt.md)).

## 17. Worked examples

Each example is a downtime between two sessions, played by an invented table: **mira** is the
master; **ana** (seat `s1`) and **bo** (seat `s2`) play. Every one runs against the AOTM and relay
mocks in `npm test`, and its whole log is in `examples/`. They follow the same arc:

1. the master's `time.advance`;
2. the holding steps and the master reports it (`holding.report`);
3. ana declares an activity; the master accepts and resolves it, and the effects reach her sheet;
4. bo speaks at the table; TTT's backend writes a `transcript.segment` and a `transcript.suggest`;
   bo confirms the suggestion as his declaration; the master accepts and resolves it;
5. an item goes from the holding to a character (`resource.transfer`, then `character.patch`);
6. bo edits his own sheet in Roll20 and AOTM re-imports it: AOTM records the diff as a
   `character.patch` with `origin: external`, authored by bo (§12.5);
7. the master seals a handout for one seat.

Before step 1 (in the logs) AOTM states the party, everyone publishes device keys, the session
starts, the holding is attached and given orders (one of them proposed by ana and accepted), and
the session ends.

### 17.1 Fifth edition (SRD 5.2.1)

Brannoc Ashvale (a Foundry `dnd5e` actor) and Wenna Thistlecombe (Roll20, 5th Edition Legacy
sheet) spend a week in town. The stronghold's herb garden brews a Potion of Healing a day; Brannoc
brews two himself (SRD: 25 GP and a day each); Wenna's player says she will craft a light
crossbow, TTT hears it, and the SRD's crafting rule costs her 12 GP of materials (half of 25,
rounded down) and three days. Two potions go from the stronghold to Wenna's Roll20 sheet as a new
repeating inventory row, and a note under the door reaches only her.

| seq | entry | mode | from | to | what |
|---|---|---|---|---|---|
| 14 | `time.advance` | commit | master | * | +1 week → downtime |
| 15 | `holding.report` | commit | master | table | tick 7, Δ Coin -154, Herbs -7, Stock.potion-of-healing +7 |
| 16 | `event.raise` | commit | master | table | reward (1 effect) |
| 17 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: replace /system/currency/gp |
| 18 | `downtime.declare` | propose | player s1 | master seat:s1 | s1: brew-healing |
| 19 | `accept` | commit | master | table | accepts ana-003-downtime-declare |
| 20 | `downtime.resolve` | commit | master | master seat:s1 | done |
| 21 | `character.patch` | commit | master | master seat:s1 | c1 rev 1: replace /system/currency/gp, replace /items/2/system/quantity |
| 22 | `transcript.segment` | commit | app (ttt) | master seat:s2 | "While they rest I'll craft a crossbow, I'll forge it at the …" (Wenna Thistlecombe → s2) |
| 23 | `transcript.suggest` | commit | app (ttt) | master seat:s2 | seat:s2: downtime.declare craft-item |
| 24 | `downtime.declare` | propose | player s2 | master seat:s2 | s2: craft-item |
| 25 | `accept` | commit | master | table | accepts bo-002-downtime-declare |
| 26 | `downtime.resolve` | commit | master | master seat:s2 | done |
| 27 | `character.patch` | commit | master | master seat:s2 | c2 rev 0: replace /attribs/11/current, add /attribs/-, add /attribs/- |
| 28 | `resource.transfer` | commit | master | table | 2 Potion of Healing: holding → character |
| 29 | `character.patch` | commit | master | master seat:s2 | c2 rev 1: add /attribs/-, add /attribs/- |
| 30 | `character.patch` | commit | player s2 | master seat:s2 | c2 rev 2: replace /attribs/5/current (edited in roll20, recorded by AOTM) |
| 31 | `handout.send` | commit | master | master seat:s2 | "A note under the door", sealed for master, seat:s2 |

The suggestion TTT's backend made, and bo's declaration that confirms it:

```json entry
{
  "v": "tabula/0.1",
  "id": "ttt-002-transcript-suggest",
  "party": "p3",
  "type": "transcript.suggest",
  "mode": "commit",
  "from": {
    "role": "app",
    "app": "ttt"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:46:00.000Z",
    "game": {
      "t": {
        "day": 7
      },
      "phase": "downtime"
    }
  },
  "body": {
    "session": 1,
    "segments": [
      "seg-s2-1"
    ],
    "for": "seat:s2",
    "draft": {
      "type": "downtime.declare",
      "mode": "propose",
      "body": {
        "seat": "s2",
        "character": "c2",
        "activity": "craft-item",
        "label": "craft a nonmagical item",
        "text": "While they rest I'll craft a crossbow, I'll forge it at the smith's."
      }
    },
    "confidence": 0.8,
    "why": "\"craft\", \"forge\" in what Wenna Thistlecombe said"
  },
  "causes": [
    "ttt-001-transcript-segment"
  ],
  "seq": 23,
  "prev": "2af44949b56fff05d68291e855e79a238b0e60a840dbb0fac4b07848ccdad234",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "app",
    "at": "2026-12-12T20:47:00.000Z"
  },
  "hash": "4dde845a84213e349ad829847d27f4660c5da64b0a9e380ec74ce3229c8389d0"
}
```

```json entry
{
  "v": "tabula/0.1",
  "id": "bo-002-downtime-declare",
  "party": "p3",
  "type": "downtime.declare",
  "mode": "propose",
  "from": {
    "role": "player",
    "user": "bo",
    "seat": "s2",
    "device": "bo-k1"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:48:00.000Z",
    "game": {
      "t": {
        "day": 7
      },
      "phase": "downtime"
    }
  },
  "body": {
    "seat": "s2",
    "character": "c2",
    "activity": "craft-item",
    "label": "craft a nonmagical item",
    "text": "While they rest I'll craft a crossbow, I'll forge it at the smith's.",
    "params": {
      "item": "srd:light-crossbow",
      "name": "Light Crossbow",
      "price": 25
    }
  },
  "causes": [
    "ttt-002-transcript-suggest"
  ],
  "seq": 24,
  "prev": "4dde845a84213e349ad829847d27f4660c5da64b0a9e380ec74ce3229c8389d0",
  "auth": {
    "by": "aotm",
    "user": "bo",
    "role": "player",
    "seat": "s2",
    "at": "2026-12-12T20:49:00.000Z"
  },
  "hash": "0ef4e3115dff195bc524e1e53003a537dc2bbb0d8073461b702d3a8a3eafcfee"
}
```

The potions reach a Roll20 sheet: a new row of the `inventory` repeating section.

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-019-character-patch",
  "party": "p3",
  "type": "character.patch",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:58:00.000Z",
    "game": {
      "t": {
        "day": 7
      },
      "phase": "downtime"
    }
  },
  "body": {
    "character": "c2",
    "format": "roll20:5th Edition Legacy",
    "base": {
      "rev": 1
    },
    "ops": [
      {
        "op": "add",
        "path": "/attribs/-",
        "value": {
          "name": "repeating_inventory_-89vzcak2fax6lzzcjs2_itemname",
          "current": "Potion of Healing",
          "max": ""
        }
      },
      {
        "op": "add",
        "path": "/attribs/-",
        "value": {
          "name": "repeating_inventory_-89vzcak2fax6lzzcjs2_itemcount",
          "current": "2",
          "max": ""
        }
      }
    ]
  },
  "causes": [
    "mira-018-resource-transfer"
  ],
  "seq": 29,
  "prev": "3db69c3be699a61c8723f916ca7d05c1a6a0839e32f22ba057f6f6e48c1c9c4c",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:59:00.000Z"
  },
  "hash": "c944ae1bffebe80f70c86fb8838db3e4081fa470276da0a1836db43614d3b578"
}
```

### 17.2 Blades in the Dark (Forged in the Dark SRD)

Isra Kell (Foundry, Blades in the Dark system) and Pell Orrin (Roll20, official sheet) finish a
loud score. The master marks 4 heat and 2 rep; a score puts the table in downtime. Isra indulges
her vice (one die, the highest clears stress); Pell's player says he will lie low and bribe the
watch, which TTT turns into a *reduce heat* suggestion; his two dice come out 1 and 4: heat goes
down by two. The next `time.advance` closes downtime, and the hideout's fence and workshop work
once; a set of fine tools goes to Isra's Foundry sheet (the Foundry Blades system keeps numbers as
strings, so the patch writes `"1"`), and a message from her vice purveyor is sealed for her alone.

| seq | entry | mode | from | to | what |
|---|---|---|---|---|---|
| 15 | `time.advance` | commit | master | * | +1 score |
| 16 | `event.raise` | commit | master | table | heat heat +4, rep +2 |
| 17 | `downtime.declare` | propose | player s1 | master seat:s1 | s1: indulge-vice |
| 18 | `accept` | commit | master | table | accepts ana-003-downtime-declare |
| 19 | `downtime.resolve` | commit | master | master seat:s1 | 1d6 [6] → relief |
| 20 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: replace /system/stress/value |
| 21 | `transcript.segment` | commit | app (ttt) | master seat:s2 | "I want to lie low for a bit and bribe the watch, make it dis…" (Pell Orrin → s2) |
| 22 | `transcript.suggest` | commit | app (ttt) | master seat:s2 | seat:s2: downtime.declare reduce-heat |
| 23 | `downtime.declare` | propose | player s2 | master seat:s2 | s2: reduce-heat |
| 24 | `accept` | commit | master | table | accepts bo-002-downtime-declare |
| 25 | `downtime.resolve` | commit | master | master seat:s2 | 2d6 [6,3] → full |
| 26 | `time.advance` | commit | master | * | +1 downtime |
| 27 | `holding.report` | commit | master | table | tick 1, Δ Coin +1, Goods -2, Supplies -2, Stock.fine-tools +1 |
| 28 | `resource.transfer` | commit | master | table | 1 Fine tools: holding → character |
| 29 | `character.patch` | commit | master | master seat:s1 | c1 rev 1: add /items/- |
| 30 | `character.patch` | commit | player s2 | master seat:s2 | c2 rev 0: replace /attribs/4/current (edited in roll20, recorded by AOTM) |
| 31 | `handout.send` | commit | master | master seat:s1 | "From your purveyor", sealed for master, seat:s1 |

The roll, seeded from the hash of the master's accept, and the heat it took away:

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-015-downtime-resolve",
  "party": "p3",
  "type": "downtime.resolve",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:50:00.000Z",
    "game": {
      "t": {
        "score": 1,
        "downtime": 0,
        "day": 0
      },
      "phase": "downtime"
    }
  },
  "body": {
    "declare": "bo-002-downtime-declare",
    "roll": {
      "mode": "seeded",
      "dice": "2d6",
      "results": [
        6,
        3
      ],
      "seed": "dfee51b1e8f19f11493a967eb4e024bd99d23cbc6a86674ecb38ba88c7fea541",
      "read": "fitd",
      "value": 6,
      "critical": false
    },
    "outcome": "full",
    "effects": [
      {
        "op": "track",
        "track": "heat",
        "delta": -3
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 25,
  "prev": "248f95e8cc82f1305150d13fa6ce686c820ef6b9705de9f0818c13039f949521",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:51:00.000Z"
  },
  "hash": "1f4709fba29202cef00d0797cc9ad5fb3bbfbd2c21e0e905eae93f65f28419f4"
}
```

The hideout's report: anyone who replays the orders gets the same fingerprint.

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-017-holding-report",
  "party": "p3",
  "type": "holding.report",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "table"
  ],
  "at": {
    "real": "2026-12-12T20:54:00.000Z",
    "game": {
      "t": {
        "score": 1,
        "downtime": 1,
        "day": 0
      },
      "phase": "free-play"
    }
  },
  "body": {
    "holding": "h-lair",
    "through": "mira-016-time-advance",
    "tick": 1,
    "fingerprint": "0d43fe65ffca6be1",
    "stores": {
      "Coin": 2,
      "Goods": 2,
      "Supplies": 2,
      "Stock.fine-tools": 1
    },
    "delta": {
      "Coin": 1,
      "Goods": -2,
      "Supplies": -2,
      "Stock.fine-tools": 1
    }
  },
  "seq": 27,
  "prev": "99166cf3376d65225a0488d82cbe4f855aecb383284729242a518540d61fefea",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:55:00.000Z"
  },
  "hash": "9e312a72b599f80382284f22e90313f8d3241ae937829a18c27c4961d5ef193f"
}
```

The sealed handout (only `master` and `seat:s1` receive it; bo's log has a stub in its place):

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-020-handout-send",
  "party": "p3",
  "type": "handout.send",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "master",
    "seat:s1"
  ],
  "at": {
    "real": "2026-12-12T21:02:00.000Z",
    "game": {
      "t": {
        "score": 1,
        "downtime": 1,
        "day": 0
      },
      "phase": "free-play"
    }
  },
  "body": {
    "title": "From your purveyor",
    "sealed": {
      "alg": "ECDH-P256+HKDF-SHA256+A256GCM",
      "from": "mira-k1",
      "iv": "c84LIQVPc/j4n7f5",
      "ct": "nuKwyFa6VEptEmR956/LyqsLlBUo+AM1KZCoR9ThcVULaiK0DeVquG7hybfAv0oUSKr1d5hIx47DUQlmKpdsKs+pm/cA7sbzY3OMlx36MQp9x0xM0xbv0Hn4vwaAYbEeiDpIdzJttr4P+AzrYzQTXxkiEzMForj6e5HPbUI=",
      "keys": [
        {
          "to": "master",
          "kid": "mira-k1",
          "iv": "2/2A1/FCziR74Nd7",
          "wrap": "7cb/d4Wos+XXHU06X1UCD2knCJCmBrUt+rQRj117aOT+YZX8jpNqxg/fMesCy5nJ"
        },
        {
          "to": "seat:s1",
          "kid": "ana-k1",
          "iv": "Lnvol1rv7znTs3sR",
          "wrap": "WN8f7pn3hyx4fQ7cYw7m145jkAjdJmQi24R0tR+656q3euOzS0zGyQ4+S6B51qxy"
        }
      ],
      "commit": "c0839d22f31f2a0568b491f68bd305c9aa7f653b3e79d301bd95e7cc3f09585d"
    }
  },
  "seq": 31,
  "prev": "4d51329b5603b8f3b4efede67ed1a045bc78f1013f6001d27b00418172e5a79d",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T21:03:00.000Z"
  },
  "hash": "593a357bf165782c1f0a0caaed55bebfd7ff1c5b968691f27d31c177a61cbdf4"
}
```

### 17.3 Scum and Villainy (structure)

Tamsin Rook (Foundry, Scum and Villainy system) and Dex Halloran (Roll20) finish a job. The model
ships only the Blades SRD's shared mechanics: Tamsin trains (one xp on prowess, written to her
Foundry sheet as a number, as that system keeps it); Dex's player talks about the drive coupling
project, which becomes a long-term project with an 8-segment clock. The ship's cargo hold and
galley work through the downtime phase, and a med kit goes to Dex's Roll20 sheet.

| seq | entry | mode | from | to | what |
|---|---|---|---|---|---|
| 15 | `time.advance` | commit | master | * | +1 job |
| 16 | `event.raise` | commit | master | table | heat heat +2 |
| 17 | `downtime.declare` | propose | player s1 | master seat:s1 | s1: train |
| 18 | `accept` | commit | master | table | accepts ana-003-downtime-declare |
| 19 | `downtime.resolve` | commit | master | master seat:s1 | done |
| 20 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: replace /system/attributes/prowess/exp |
| 21 | `transcript.segment` | commit | app (ttt) | master seat:s2 | "I'll work on the project, the drive coupling, I'll research …" (Dex Halloran → s2) |
| 22 | `transcript.suggest` | commit | app (ttt) | master seat:s2 | seat:s2: downtime.declare long-term-project |
| 23 | `downtime.declare` | propose | player s2 | master seat:s2 | s2: long-term-project |
| 24 | `accept` | commit | master | table | accepts bo-002-downtime-declare |
| 25 | `downtime.resolve` | commit | master | master seat:s2 | 2d6 [5,2] → partial |
| 26 | `time.advance` | commit | master | * | +1 downtime |
| 27 | `holding.report` | commit | master | table | tick 1, Δ Coin +1, Cargo -3, Stock.med-kit +1 |
| 28 | `resource.transfer` | commit | master | table | 1 Med kit: holding → character |
| 29 | `character.patch` | commit | master | master seat:s2 | c2 rev 0: add /attribs/- |
| 30 | `character.patch` | commit | player s2 | master seat:s2 | c2 rev 1: replace /attribs/3/current (edited in roll20, recorded by AOTM) |
| 31 | `handout.send` | commit | master | master seat:s1 | "Encrypted burst", sealed for master, seat:s1 |

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-015-downtime-resolve",
  "party": "p3",
  "type": "downtime.resolve",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:50:00.000Z",
    "game": {
      "t": {
        "job": 1,
        "downtime": 0,
        "day": 0
      },
      "phase": "downtime"
    }
  },
  "body": {
    "declare": "bo-002-downtime-declare",
    "roll": {
      "mode": "seeded",
      "dice": "2d6",
      "results": [
        5,
        2
      ],
      "seed": "7107cec17e1a62b3ed232555d213075a1cc181c43adf1cdaf75158a922d0330f",
      "read": "fitd",
      "value": 5,
      "critical": false
    },
    "outcome": "partial",
    "effects": [
      {
        "op": "clock",
        "clock": "drive-coupling",
        "size": 8,
        "ticks": 2
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 25,
  "prev": "8187da6d1f5a7443251f5555f9f8a29f73708e1c10137d6ac6e18229a69dfde1",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:51:00.000Z"
  },
  "hash": "85bfbdf83a29663e5b4f35d2068facbf79182cd9e3edb04d7d881a06036e4b75"
}
```

### 17.4 Star Trek Adventures (structure)

Lt. Imre Castellan (Foundry, STA system) and Ensign Talo Mirren (Roll20) spend four days at a
station after a mission. The model ships no game content: Imre's personal matter is resolved by
the master from the group's book; Talo's player wants to analyse the samples, which becomes a
generic 2d20 study roll against a target of 11 whose successes tick a clock. The vessel's
engineering, laboratory and medical stations work for four days, and a medical kit goes to Imre.

| seq | entry | mode | from | to | what |
|---|---|---|---|---|---|
| 17 | `time.advance` | commit | master | * | +1 mission, +4 day |
| 18 | `holding.report` | commit | master | table | tick 4, Δ Spares -10, Repairs +4, Samples -3, Findings +3, Stock.medkit +2 |
| 19 | `event.raise` | commit | master | table | threat threat +2, momentum -1 |
| 20 | `downtime.declare` | propose | player s1 | master seat:s1 | s1: personal |
| 21 | `accept` | commit | master | table | accepts ana-003-downtime-declare |
| 22 | `downtime.resolve` | commit | master | master seat:s1 | milestone |
| 23 | `transcript.segment` | commit | app (ttt) | master seat:s2 | "I'd like to research the samples in the lab and run the numb…" (Ensign Talo Mirren → s2) |
| 24 | `transcript.suggest` | commit | app (ttt) | master seat:s2 | seat:s2: downtime.declare study |
| 25 | `downtime.declare` | propose | player s2 | master seat:s2 | s2: study |
| 26 | `accept` | commit | master | table | accepts bo-002-downtime-declare |
| 27 | `downtime.resolve` | commit | master | master seat:s2 | 2d20 [12,2] → success |
| 28 | `resource.transfer` | commit | master | table | 1 Medical kit: holding → character |
| 29 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: add /items/- |
| 30 | `character.patch` | commit | player s2 | master seat:s2 | c2 rev 0: replace /attribs/4/current (edited in roll20, recorded by AOTM) |
| 31 | `handout.send` | commit | master | master seat:s2 | "Eyes only", sealed for master, seat:s2 |

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-017-downtime-resolve",
  "party": "p3",
  "type": "downtime.resolve",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:54:00.000Z",
    "game": {
      "t": {
        "mission": 1,
        "day": 4
      },
      "phase": "between"
    }
  },
  "body": {
    "declare": "bo-002-downtime-declare",
    "roll": {
      "mode": "seeded",
      "dice": "2d20",
      "results": [
        12,
        2
      ],
      "seed": "dc701745ae037b49e769e319f8ce6f250dfb373c517404db4c8b17105bf77b59",
      "read": "successes",
      "target": 11,
      "value": 1
    },
    "outcome": "success",
    "effects": [
      {
        "op": "clock",
        "clock": "anomaly",
        "size": 6,
        "ticks": 1
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 27,
  "prev": "ea8fd8c70e1f7cf607e3c8a299a75aef3c23bd10a4c6eaf6c30decca9abbeee6",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:55:00.000Z"
  },
  "hash": "ea2241af8083fb5b0310b9a8c1849dbf64a7ddbb52a9dc0d1e42a89f8497bf9e"
}
```

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-018-resource-transfer",
  "party": "p3",
  "type": "resource.transfer",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "table"
  ],
  "at": {
    "real": "2026-12-12T20:56:00.000Z",
    "game": {
      "t": {
        "mission": 1,
        "day": 4
      },
      "phase": "between"
    }
  },
  "body": {
    "from": {
      "holding": "h-vessel"
    },
    "to": {
      "character": "c1"
    },
    "items": [
      {
        "kind": "item",
        "id": "vessel:medkit",
        "name": "Medical kit",
        "qty": 1
      }
    ],
    "reason": "Taken from the holding's stores."
  },
  "seq": 28,
  "prev": "ea2241af8083fb5b0310b9a8c1849dbf64a7ddbb52a9dc0d1e42a89f8497bf9e",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:57:00.000Z"
  },
  "hash": "ecb6c80653bddb0b19b78056cd3fe086a13884f5acdcfbd59bd0f6de74bcbbc8"
}
```

### 17.5 Mothership (structure)

Ruth Okonkwo-Lind (AOTM's own Mothership JSON) and Abel Quist (Roll20) dock for three days. The
master sends one stress to Ruth; she buys a flashlight (30 credits); Abel's player says he needs
to unwind at the bar, which becomes a shore-leave activity that the master resolves from the
group's book (100 credits, two stress). The hauler sells cargo and fills oxygen tanks; two tanks go
to Abel's Roll20 sheet.

| seq | entry | mode | from | to | what |
|---|---|---|---|---|---|
| 15 | `time.advance` | commit | master | * | +1 job, +3 day |
| 16 | `holding.report` | commit | master | table | tick 3, Δ Credits +600, Cargo -3, Supplies -3, Stock.oxygen-tank +3 |
| 17 | `event.raise` | commit | master | table | stress (1 effect) |
| 18 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: replace /stress |
| 19 | `downtime.declare` | propose | player s1 | master seat:s1 | s1: buy |
| 20 | `accept` | commit | master | table | accepts ana-003-downtime-declare |
| 21 | `downtime.resolve` | commit | master | master seat:s1 | done |
| 22 | `character.patch` | commit | master | master seat:s1 | c1 rev 1: replace /credits, add /equipment/- |
| 23 | `transcript.segment` | commit | app (ttt) | master seat:s2 | "First thing, shore leave: I need to unwind at the bar." (Abel Quist → s2) |
| 24 | `transcript.suggest` | commit | app (ttt) | master seat:s2 | seat:s2: downtime.declare relieve-stress |
| 25 | `downtime.declare` | propose | player s2 | master seat:s2 | s2: relieve-stress |
| 26 | `accept` | commit | master | table | accepts bo-002-downtime-declare |
| 27 | `downtime.resolve` | commit | master | master seat:s2 | relieved |
| 28 | `character.patch` | commit | master | master seat:s2 | c2 rev 0: replace /attribs/7/current, replace /attribs/4/current |
| 29 | `resource.transfer` | commit | master | table | 2 Oxygen tank: holding → character |
| 30 | `character.patch` | commit | master | master seat:s2 | c2 rev 1: add /attribs/-, add /attribs/- |
| 31 | `character.patch` | commit | player s2 | master seat:s2 | c2 rev 2: replace /attribs/4/current (edited in roll20, recorded by AOTM) |
| 32 | `handout.send` | commit | master | master seat:s1 | "Message on your personal terminal", sealed for master, seat:s1 |

```json entry
{
  "v": "tabula/0.1",
  "id": "ttt-001-transcript-segment",
  "party": "p3",
  "type": "transcript.segment",
  "mode": "commit",
  "from": {
    "role": "app",
    "app": "ttt"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:46:00.000Z",
    "game": {
      "t": {
        "day": 0,
        "job": 0,
        "leave": 0
      },
      "phase": "job"
    }
  },
  "body": {
    "session": 1,
    "segment": "seg-s2-1",
    "speaker": {
      "label": "Abel Quist",
      "index": 2,
      "seat": "s2",
      "character": "c2",
      "role": "player"
    },
    "text": "First thing, shore leave: I need to unwind at the bar.",
    "t0": "2026-12-12T20:45:00.000Z",
    "lang": "en",
    "confidence": 0.91
  },
  "seq": 23,
  "prev": "1fdd360d1cbdf94c9d081c9f196e61543deb569093abb24e3ce09e49ea8ca7ef",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "app",
    "at": "2026-12-12T20:47:00.000Z"
  },
  "hash": "d531c1b5f662ee5b2765b90ac38e6833fb0a1690194718684fa5f3b154c0b71b"
}
```

```json entry
{
  "v": "tabula/0.1",
  "id": "mira-017-downtime-resolve",
  "party": "p3",
  "type": "downtime.resolve",
  "mode": "commit",
  "from": {
    "role": "master",
    "user": "mira",
    "device": "mira-k1"
  },
  "to": [
    "master",
    "seat:s2"
  ],
  "at": {
    "real": "2026-12-12T20:54:00.000Z",
    "game": {
      "t": {
        "day": 3,
        "job": 1,
        "leave": 0
      },
      "phase": "shore-leave"
    }
  },
  "body": {
    "declare": "bo-002-downtime-declare",
    "outcome": "relieved",
    "effects": [
      {
        "op": "adjust",
        "target": {
          "character": "c2"
        },
        "field": "currencies.credits",
        "delta": -100
      },
      {
        "op": "adjust",
        "target": {
          "character": "c2"
        },
        "field": "tracks.stress",
        "delta": -2
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 27,
  "prev": "8a2c0bc69f52a826a1eed9e98fd81f4706aef39fecffded79ee494e107e41f8e",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:55:00.000Z"
  },
  "hash": "4930bdd825db8fdc28a672a2ed6eb592f5d18e47b8ceace57c86186ce28b7fdb"
}
```

## 18. Versioning and extension

* `v` is `tabula/<major>.<minor>`. A reader MUST refuse entries of another major version; a minor
  version MAY add message types and optional fields, so a reader SHOULD fold unknown types of the
  same major version as no-ops and keep them in its chain.
* A sender writes in `v` the **lowest** minor version that defines everything the entry uses, so
  that a sequencer or reader that knows only an older minor version keeps taking every entry
  that does not use the additions. The schemas hold a sender to it: an entry with `refs` or of an
  `adventure.*` type MUST be `tabula/0.2`.
* **0.2** (this draft) adds `refs` on the envelope, `adventure.attach` and `adventure.mark` (§21).
  A sequencer that validates against the 0.1 schemas refuses those entries (422) and still takes
  the rest; a table whose sequencer does not take them yet does without them.
* System models are versioned on their own (`version`); an entry that depends on a model's content
  names it through the context's `system.version` at that point of the log.
* New formats, activities, tracks and holding types are added to models, not to the protocol.
* Engines are versioned by name (`tabula-glassbox/1`): a change that alters replays MUST change
  the major number.

## 19. Security considerations

* **Authentication** is AOTM's (OIDC, verified signatures, issuer, audience, expiry); a
  Lilienstern sequencer verifies the same tokens against the issuer's keys. Tokens for apps,
  holdings and observers are scoped to one party, short-lived, and SHOULD be revocable.
* **The relay is untrusted.** It sees who is in a room and the (inline) entries, which carry no
  secret content; authority never comes from it.
* **Metadata.** A stub reveals that an entry exists, its position and its hash, not its content or
  type. Sealed handouts hide their content, not their size, sender, recipients or title. Groups
  that need hidden titles SHOULD put the title inside the sealed content.
* **Adventure references** are metadata too: an envelope's `refs` tell the sequencer, the relay
  (for inline room events) and every reader of the entry which nodes it is about. Hence §10.1
  (no `refs` on a sealed envelope) and §21.3 (no GM-only node where a player reads). A commercial
  adventure is named by productId, never by its text (§21.2).
* **Sheets** are private by default: projections follow §8, and the raw sheet is behind
  `can_read_character`.
* **Patches** cannot reach outside a format's writable paths, cannot change a sheet's format and
  cannot overwrite a change made in the meantime.
* **Dice** cannot be chosen by players (§15); the master is trusted, as at any table.
* **Lost devices** take their private keys with them; revoke them with `key.publish`.

## 20. Licensing

The protocol text, schemas and models' structure are CC-BY-4.0; the reference code is
GPL-3.0-or-later; each model says what it ships under which licence. [LICENSING.md](LICENSING.md)
has the details, the attributions and what each group brings from its own books.

**Trademarks.** The model ids `dnd-5.2`, `blades`, `scum-and-villainy`, `sta` and `mothership` are
plain identifiers, used nominatively to state compatibility ("compatible with fifth edition",
"compatible with Blades in the Dark", and so on): they are not product branding and imply no
affiliation with or endorsement by Wizards of the Coast, One Seven Design, Evil Hat Productions,
Off Guard Games, Modiphius Entertainment, the owners of Star Trek, or Tuesday Knight Games.
Tabula uses none of their logos.

## 21. Adventures

*Added in 0.2.* An **adventure graph** is a published adventure as nodes and links: scenes, NPCs,
places, clues, secrets, handouts (openfantasymap/adventure-graph, format `ofm-adventure/1`, kept
in a Relate store). The graph is the preparation, reusable by any group; what happened at **this**
table stays in the party's log. Entries cite the graph's nodes, and a fold of the log over those
citations gives each node's state for the table, for each seat and for the master.
[integrations/adventure-graph.md](integrations/adventure-graph.md) has the integration: AOTM's
panel, the players' view, Foundry, and the conformance with adventure-graph's own fold.

### 21.1 References

```
adv:<adventure>/<node>              adv:crooked-milestone/k_lease
adv:<adventure>@<version>/<node>    adv:crooked-milestone@1/k_lease   (pinned to adventure.version)
```

* `<adventure>` is the graph's `adventure.id`, `<node>` a node's stable `id`; both
  `[a-z0-9][a-z0-9._-]*` (`common.schema.json#/$defs/advRef`). Ids never change meaning: a
  reference to a node the graph no longer has folds like any other and a reader MAY say "no
  longer in the adventure". A pinned version is for readers; the fold matches nodes by id.
* A reference may appear in three places, and nowhere else:
  * **`refs` on the envelope** of any entry except `party.sync`, `key.publish`, `accept`,
    `reject`, `receipt`, `adventure.attach` and `adventure.mark`, and except a sealed
    `handout.send`. At most 32, each once.
  * **`body.refs` of an `adventure.mark`** (§21.2).
  * **`refs` inside a sealed handout's content** (`content.refs`, beside `text`): what a sealed
    handout is about. Only its readers learn it, when they open it. A sender MUST NOT copy a
    sealed handout's refs to its envelope. A `handout.reveal` (§10.2) does not fold the content's
    refs; it may cite nodes on its own envelope like any entry.
* What a reference does, for the entry's readers:
  * on a `handout.send`, the handout **reveals** its nodes (state `revealed`);
  * on any other entry (a `chat.message`, a `roll.request` for a check node, an `event.raise`),
    the entry makes its nodes **seen**.
* A player's entries MAY carry refs, as citations: a player SHOULD cite only nodes their seat
  already knows (§21.4, `knownTo`). The sequencer cannot check that (it holds no graph); the
  master's client can, and SHOULD flag the others.

### 21.2 Messages

**`adventure.attach`** {`adventure` {`id`, `version`, `format`, `uri`, `hash`, `sources[]`}} is
the master's (players do not send it): the party plays this adventure. `version` is
`adventure.version`, `format` `ofm-adventure/1`, `uri` where the graph is read and `hash` the
SHA-256 of that file. It is usually addressed to `table`; a master preparing in secret MAY send it
to `master` only.

* **A commercial adventure** (one derived from a product sold on a marketplace) names each product
  in `sources[]` by its **`productId`** (`drivethrurpg:999001`) and, optionally, the source's id
  in the graph, and by nothing else: no title, no text. The schema allows no other field. `uri`
  is then the service that serves the graph to callers whose purchases it verified (gm-central,
  the entitlement broker), never a copy of the graph.
* A party MAY attach several adventures over time. The fold folds one adventure at a time: the
  first attached unless the reader asks for another (§21.4); references to the others are kept
  apart in `foreign`.

**`adventure.mark`** {`refs[]`, `state`, `seats[]`?, `current`?, `why`?} sets the state of nodes:

* `state` is `seen`, `revealed` or `resolved` (§21.4); states only go up, so a mark never lowers
  one.
* `to` says who reads the mark and, without `seats`, for whom it is: `table` (or `*`) for
  everyone at the table, `seat:<id>` for those seats, `master` alone for the master's own tracking
  ("they are close to this secret"), which only the master's fold has.
* `seats` narrows whose knowledge the mark is: only those seats. Every seat in `seats` MUST read
  the mark (`to` has `table` or `*`, or that `seat:<id>`), so that each seat's own fold agrees with
  the master's; a sequencer MUST refuse a mark that breaks this. `to` still decides who reads it:
  a mark to `table` with `seats: [s2]` tells every seat what s2 knows. To keep it between the
  master and s2, address it to `master` and `seat:s2`.
* `current: true` marks the nodes (a scene, an act) as being played now; `current: false` closes
  them. `why` is a note for the mark's readers.
* **Authority.** The master commits marks. A player MAY **propose** a mark whose `seats` name
  only their own seats ("we found the milestone"), addressed to `master` and those seats; it takes
  effect at the master's `accept`, as every proposal does (§7). A player does not mark for the
  table, for another seat, or for the master.

### 21.3 Nothing GM-only reaches a player

A node of the graph has a `visibility`: `gm` (the default: only the GM), `players`, or `pcs` (only
the characters in `visible_to`). A reference to a node MUST NOT be anywhere a player who may not
see that node reads it:

* **a GM-only node** (`gm`) is cited only in entries **addressed to `master` alone**: the master's
  own marks and notes, sealed or not. It MUST NOT be in the `refs`, the mark body or the sealed
  content of an entry addressed to `*`, `table` or any seat, nor in an entry a player sends;
* **a node for some characters** (`pcs`) is cited only in entries whose seats hold those
  characters (`seat:<id>` for each), never to `table` or `*`; a handout that cites it is sealed
  for those seats (content refs, §21.1);
* sealing is not an exception: it hides a reference from the sequencer, the relay and the other
  seats, never from the handout's own readers.

The master's client SHOULD check every entry before sending it (`refLeaks` in
`reference/adventure.js`, with the graph's nodes). What players are *shown* of the graph is a
separate matter: a players' view is computed from the players-visible part of the graph only, over
the states of §21.4 (integrations/adventure-graph.md §4).

### 21.4 The fold

`foldAdventure(entries, {adventure, opened, taverns})` (`reference/adventure.js`) folds a log, in
`seq` order, into the states of one adventure's nodes. It is adventure-graph's
`adventure_graph.tabula.fold`: the same input gives the same output, which the conformance vectors
check (§21.5).

```json
{"format": "ofm-adventure-fold/1", "adventure": "crooked-milestone", "through": 14,
 "table": {"oduya-1": {"state": "resolved", "seq": 13}, "handout-credits": {"state": "revealed", "seq": 4}},
 "seats": {"s1": {"k_lease": {"state": "revealed", "seq": 7}}},
 "gm": {"secret-chiselled": {"state": "seen", "seq": 12}},
 "current": [], "foreign": []}
```

* **States.** `seen` (the players met it: a scene played, an NPC met), `revealed` (its content
  reached them: a clue heard, a handout received), `resolved` (it is done: a scene finished, a
  secret brought to light). They only go up: `seen` < `revealed` < `resolved`. Each node keeps its
  highest state and the `seq` where it got it.
* **Scopes.** `table`: what every player knows. `seats.<id>`: what that seat knows beyond the
  table. `gm`: the master's own marks (entries to `master` alone). A reader's state of a node for a
  seat is the higher of the table's and the seat's: `knownTo(fold, seat)`.
* **Entries.** In order:
  * a stub sets `through` and nothing else; `through` is the last `seq` read;
  * a proposal waits; at its `accept` it takes effect with the accept's `seq` (a `reject` drops
    it); an `accept` or `reject` has no refs of its own;
  * `adventure.attach` sets the adventure, if none is set yet (by the reader, an earlier attach,
    or the first reference folded);
  * `adventure.mark` applies `state` to its `refs` for `seats` if given, otherwise for its `to`
    (`table` or `*` → the table; each `seat:<id>` → that seat; neither → `gm`), and records
    `current`;
  * any other entry with envelope `refs` applies `revealed` (a `handout.send`) or `seen` to them,
    for its `to` in the same way;
  * a `handout.send` the reader has opened (`opened`: entry id → content) applies `revealed` to
    `content.refs`, for its `to`; and the tavern rule below.
* **References to another adventure** go, once each, to `foreign`, in the order met. `current`
  is the sorted list of nodes whose last `current` was true.
* **The tavern rule** (integrations/openizakaya.md §2.4, unchanged). An OpenIzakaya module turned
  into a graph keeps the module's ids, so a clue's node id is the **note id** the tavern's notebook
  already carries. A sealed `handout.send` whose `tavern.holding` (or first cause) is a holding
  attached with the engine `openizakaya/1` is, once its reader opens it, that seat's notebook:
  every `tavern.you.notes[].id` is **revealed for the seat** `tavern.pc` (or `you.pc`), as a node
  of the adventure whose id is the holding's `init.params.module`. The notes are read only from
  sealed notes the reader holds and opened: the master's device holds all of them, a seat's device
  its own.
* **Each reader folds what it reads.** The master's fold covers the whole log. A player's device
  folds its own view (stubs for what it may not read, its own sealed notes opened): it gets the
  table's states and its own seat's (and another seat's only where a mark it reads says so), and
  no `gm`. The tavern's attach goes to the master only
  (integrations/openizakaya.md §2.1), so a player's device does not see the module id: it passes
  it as `taverns` (holding id → module id) when it knows it (the adventure the table attached, or
  the credits handout), and without it the notebook cites nothing.
* The fold is not part of the table state (§11).

### 21.5 Conformance

* **Schemas.** `schemas/bodies/adventure.attach.schema.json`, `adventure.mark.schema.json`; the
  envelope's `refs` and the version rule (§18); `common.schema.json` `advRef`, `advRefs`,
  `adventureId`, `protocol`. `vectors/envelopes/` has valid and invalid entries of each.
* **The evening vector.** `vectors/adventure/crooked-milestone-evening.json` is adventure-graph's
  example evening of The Crooked Milestone (`adventures/crooked-milestone/examples/`, two seats)
  as full Tabula entries: sequenced and chained, its two tavern notes sealed for the master and
  each seat (the keys are in the vector). A conforming reader MUST verify the chain, open the
  notes, fold the log to `expect.fold` (which is adventure-graph's `examples/fold.json`
  unchanged), fold each seat's own view to that seat's `expect.seats`, and find no leak (§21.3).
  `tools/adventure-vectors.mjs` makes it from an adventure-graph checkout.
* **Tests.** `test/adventure.test.mjs` checks all of that, and, with an adventure-graph checkout
  (`ADVENTURE_GRAPH`) and Python, that `adventure_graph.tabula.fold` gives the same fold.

### 21.6 Sequencers

A sequencer takes the 0.2 additions when it validates against the 0.2 schemas and checks §7.1's
two rows and the `seats` rule of §21.2 (the reference: `reference/authority.js`, the AOTM mock).
It runs no fold for them: the adventure fold has no errors to refuse an entry for. A sequencer
that knows only 0.1 refuses every entry with `refs` or of an `adventure.*` type (422) and takes
the rest; the master's client SHOULD then send its entries without `refs`, and keep its marks
locally until the sequencer is updated.
