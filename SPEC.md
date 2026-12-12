# Tabula: a shared table protocol for tabletop RPG groups

**Draft 0.1** · wire version `tabula/0.1` · December 2026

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
| **sequencer** | Whoever gives entries their place in the log: AOTM, or the master's client while offline. |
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
  T[TTT on a phone] -- context token --> L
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
| `app` | an app acting for the table without a user session, such as TTT on a phone | a context token the master made (§9.3) |
| `holding` | a service that runs one holding, such as a headless OpenBastion | a holding token the master made |
| `observer` | someone who may watch: a stream overlay, a spectator | an observer token the master made |
| `aotm` | AOTM itself, stating the party (`party.sync`) and recording conflicts | — |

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
  "rev": 30,
  "head": "46a2810a5a2c66f5acdcb8f732435348542ab72064270c86b7bcae746e799553",
  "view": {
    "role": "player",
    "seat": "s1"
  },
  "system": {
    "model": "fitd",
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
        "hash": "8c6b8a05dfccc8038811e77f680415e76473ff200c5007e3691539c658f98107"
      },
      "projection": {
        "model": "fitd",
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
            "value": 1,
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
        "rev": 0,
        "name": "Pell Orrin",
        "hash": "021638235eec2507b2828ffbf77ba2e14fe7f7a53b8295e8daf555d94661538b"
      },
      "projection": {
        "model": "fitd",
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
            "value": 2,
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
      "heat": 2,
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
| `v` | REQUIRED | `"tabula/0.1"` |
| `id` | REQUIRED | Chosen by the sender, unique in the party. Appending an entry whose `id` is already in the log MUST return the logged entry and change nothing (idempotency). The reference library uses time, a counter and randomness. |
| `party` | REQUIRED | The party id. |
| `type` | REQUIRED | One of the catalogue (§6). |
| `mode` | REQUIRED | `commit` (it takes effect when sequenced) or `propose` (it waits for an `accept`, §7). |
| `from` | REQUIRED | `role`, and as they apply `user`, `seat`, `holding`, `app`, `device`. |
| `to` | REQUIRED | Recipients: `*` (everyone, observers too), `table` (master and players), `master`, `seat:<id>`, `holding:<id>`. It decides who reads the entry (§8). |
| `at` | REQUIRED | `real`: when it was sent (RFC 3339); `game`: the in-game time the sender believed it was. |
| `causes` | OPTIONAL | Entry ids this one follows from: the proposal an `accept` decides, the suggestion a declaration confirms, the transfer a patch writes. |
| `body` | REQUIRED | The message, by `type` (§6). |
| `sig` | OPTIONAL | The sender device's ES256 signature over the fields above (§10.4). REQUIRED for provisional entries (§9.4). |

The **sequencer** adds:

| Field | |
|---|---|
| `seq` | The entry's place: 1, 2, 3... with no gaps. |
| `prev` | The `hash` of the entry before it (`null` for the first). |
| `auth` | Who the sequencer authenticated: `by` (`aotm`), `user`, `role`, `seat`, `at`, and `provisional: true` for entries uploaded after offline play. |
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
| `character.patch` | `character`, `format`, `base` {rev, hash}, `ops[]` (RFC 6902), `reason` | master; a player on their own sheet (self-service paths commit, others propose) | the sheet, its revision |
| `event.raise` | `event` (a model's master-send id), `target`, `tracks` {id: delta}, `clocks[]`, `effects[]`, `roll`, `text`, `location` | master | tracks, clocks, table effects, the party's (or a holding's) location |
| `handout.send` | `title`, and `public` {text, media} or `sealed` (§10) | master; players (notes to the master or seats) | handout list |
| `handout.reveal` | `handout`, `salt`, `content` | the handout's sender | marks it revealed after checking the commitment |
| `holding.attach` | `holding` {id, type, name, engine, package, owners, location, init} | master (players propose) | a new holding (and its engine state) |
| `holding.order` | `holding`, `order` (the engine's own command) | master; owners propose | the engine applies it |
| `holding.report` | `holding`, `through`, `tick`, `fingerprint`, `stores`, `delta`, `notes` | master or the holding's service | the holding's last report |
| `session.start` | `number`, `room` {url, game, code}, `transcript` {whip} | master | session live |
| `session.end` | `number`, `summary`, `xp[]` | master | session over |
| `transcript.segment` | `session`, `segment`, `speaker` {label, index, seat, character, role}, `text`, `t0`, `t1`, `lang`, `confidence` | app (TTT or its backend) | transcript count |
| `transcript.suggest` | `session`, `segments[]`, `for` (master or a seat), `draft` {type, mode, body}, `confidence`, `why` | app | an open suggestion |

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

**`handout.send`** is §10. **`holding.*`** is §14. **`transcript.*`** is §9.3.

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
  "prev": "7b2e961ddc177395fa06fb2cdcd0055c7f3fe1a5d38cf57e5c0457e746ce7b26",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:30:00.000Z"
  },
  "hash": "0e4d0e860792ea50fbc47ae7be66475c5078119baf3d32324d731a159913fde7"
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
  "prev": "bdcc0379f3d990c4fe6d84a15974fd15d15c8f49039a3ed8b83478edc9b5df6f",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:49:00.000Z"
  },
  "hash": "eeb0c4d8be83c1ffae3105737752561364e8699baf60824210dd4bb04743079a"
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

| Type | master | player | app (context token) | holding (token) |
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
| `event.raise` | commit | — | — | — |
| `handout.send` | commit | commit, to `table`, `master` or seats | — | — |
| `handout.reveal` | commit, own handouts | commit, own handouts | — | — |
| `holding.attach` | commit | propose | — | — |
| `holding.order` | commit | propose, holdings the party or their seat owns | — | propose, own holding |
| `holding.report` | commit | — | — | commit, own holding |
| `session.start`, `session.end` | commit | — | — | — |
| `transcript.segment`, `transcript.suggest` | commit | commit from an app (`from.app`) | commit, with `transcript:write` | — |

Every check also requires that `from.role` is the caller's role, `from.user` the caller's user,
and `from.seat` one of the caller's seats. `party.sync` is written by AOTM alone.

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

### 9.1 AOTM: the log, between sessions and during them

AOTM is the **sequencer** and the store: it keeps the party log (append-only, hash-chained) next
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

### 9.2 Live: Lilienstern realtime rooms

During a session the table also shares a **Lilienstern realtime room**
(`wss://lilienstern.fantasymaps.org/rt`, game `tabula`): presence, an ordered event stream, and
first-come claims, relayed by a server that runs no game and keeps a room in memory for a day at
most. The room is a fast path and a presence channel; **the log stays in AOTM.**

| Room feature | Tabula's use |
|---|---|
| open / join | the master opens the room at `session.start` and puts its URL and code in the entry; others join with the code |
| `meta` (host) | `{party, master: <peer id>, rev}` |
| event `tabula` | `{seq, id, hash, entry?}`: a sequenced entry, inline when its JSON is at most 1,800 bytes, otherwise without `entry` (readers fetch it from AOTM) |
| event `tabula-prov` | `{entry}`: a signed provisional entry (§9.4) |
| claim `seat:<id>` | the device that speaks for a seat at the table (one per seat; TTT maps it to a speaker) |
| claim `scribe` | the one device that uploads provisional entries (the master's) |
| `presence`, `join`, `leave` | who is at the table now |

Rules:

* A client that appends an entry SHOULD announce it in the room as a `tabula` event.
* A reader receiving a `tabula` event whose `seq` is the next one, whose `prev` is its head and
  whose hash checks MAY fold it at once; otherwise it MUST fetch from AOTM (`after=` its rev).
* A reader MUST NOT fold anything it did not verify against the chain, and MUST NOT trust a room
  event's `from` for authority: authority comes from AOTM's `auth` (or a signature, offline).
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

### 9.3 TTT: transcripts that know who speaks

TTT joins a table with a **context token** that the master's app makes (`POST /tokens` with
`role: app`, `scope: ["context:read", "transcript:write"]`) and shows as a QR code. The QR holds a
JSON object that today's TTT already reads, plus one member:

```json
{ "url": "https://gm.example/whip/7f3a", "context": "https://aotm.example/api/table/context?token=…", "speakers": ["GM", "Isra Kell", "Pell Orrin"] }
```

* TTT MUST fetch `context` and build its speakers from it: index 0 is the master, then one per
  seat, labelled with the character's name; `speakers` stays as a fallback for older backends.
* Each segment's speaker MUST carry the seat and character the index maps to.
* Segments reach the log as `transcript.segment` entries written with the token, either by TTT or
  (RECOMMENDED) by the transcription backend behind the WHIP URL, which already produces them. The
  WHIP request carries the token as its bearer.
* A **suggester** (the backend, a rule matcher like `suggestDowntime`, or a language model) MAY
  turn segments into `transcript.suggest` entries: a draft message for a seat or the master to
  confirm. A suggestion MUST NOT take effect by itself: the seat or the master sends the drafted
  message (a player's declaration is still a proposal) with the suggestion in `causes`, and the
  suggestion is then `taken`.

```mermaid
sequenceDiagram
  participant T as TTT (phone)
  participant W as WHIP backend (STT)
  participant A as AOTM
  participant P as bo's app (seat s2)
  participant M as master
  T->>A: GET /table/context?token
  A-->>T: seats → speakers
  T->>W: WHIP offer (bearer token), audio
  W->>A: transcript.segment {speaker s2, text}
  W->>A: transcript.suggest {for seat:s2, draft downtime.declare reduce-heat}
  P->>A: downtime.declare (propose, causes: [suggestion])
  M->>A: accept
  M->>A: downtime.resolve (seeded roll)
```

Details of the app changes are in [integrations/ttt.md](integrations/ttt.md).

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
fold. A late joiner of a room gets the room's events but MUST still verify them against AOTM's
chain.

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
* A reader MUST check the commitment after decrypting and treat a mismatch as not decryptable.
* The additional data binds the ciphertext to its entry and each wrap to its recipient: moving a
  sealed body into another entry, or a wrap to another recipient, makes it undecryptable.

The relay and AOTM only ever handle ciphertext; the reference tests check that neither saw the
plaintext of any handout.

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
  moves the sheet one revision.

The **table fingerprint** is SHA-256 of the canonical JSON of the whole table state; the
conformance vectors (`vectors/replay/`) give, for each example log, the `rev`, `head`, table
fingerprint and holding fingerprints a conforming fold must reach.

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

## 13. System models

A **system model** (`models/<id>/model.json`, `schemas/model.schema.json`) is everything Tabula
knows about one game system:

| Part | |
|---|---|
| `id`, `version`, `name`, `compatibility`, `family`, `rulesets` | identity; `rulesets` are AOTM `Ruleset.slug`s it serves; `compatibility` is the only place a game's name appears, to say what it is compatible with |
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
| `srd52` | fifth edition, SRD 5.2.1 | `foundry:dnd5e` (dnd5e 2.4.1–6.x), `roll20:5th Edition Legacy` | currencies, Exhaustion, crafting (materials half the price, a day per 10 GP), brewing Potions of Healing (25 GP, 1 day), scribing scrolls and lifestyle as parameterised activities, SRD item ids (from Nat20); the `tabula-stronghold` holding; OpenBastion as the `bastion` holding | the 2024 rules' downtime activities and bastions (not in the SRD), a setting's calendar |
| `fitd` | Blades in the Dark, SRD | `foundry:blades-in-the-dark`, `foundry:bitd` (community fork), `roll20:Blades in the Dark` | the six downtime activities with their dice and results; heat (9, rolling into wanted level 4), rep, Tier, hold; stress, trauma, harm, healing clock, coin and stash, xp tracks; the `tabula-hideout` holding | playbooks' abilities and items, crew types and upgrades, the setting |
| `fitd-space` | Scum and Villainy (structure) | `foundry:scum-and-villainy`, `roll20:Scum and Villainy` | the Blades SRD's shared mechanics; field slots; the `tabula-freighter` holding | playbooks, ships and their systems, its own downtime and entanglement tables, the setting |
| `2d20-crew` | Star Trek Adventures (structure) | `foundry:sta`, `roll20:Star Trek Adventures` | field slots; momentum and threat pools; a generic 2d20 roll (dice at or under a target succeed); the `tabula-vessel` holding | everything of the game and its setting |
| `d100-horror` | Mothership (structure) | `aotm:mothership1e`, `foundry:mosh`, `roll20:Mothership` | field slots; generic words (stress, panic check, wounds, credits, shore leave); buying gear; the `tabula-hauler` holding | panic and stress tables, shore-leave rules and prices, classes, ships |

### 13.2 Bring your own book

A group enters what its books say — the 2024 bastion rules, a Scum and Villainy ship's systems, a
Mothership panic table — as its own **group package**: a model extension or a holding package with
`origin: "group"` and a hash. Group packages are private to the party: they live in AOTM next to
the party (or in an app's local library, as OpenBastion keeps them), are referenced by id and hash
from entries (`holding.attach.package`), and are never published with the models. Apps MUST say,
wherever such rules are named, that they are the group's own.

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
| `srd52` | day, week (7 days) | adventure, downtime |
| `fitd` | score (→ downtime), downtime phase (→ free play), day | free play, score, downtime |
| `fitd-space` | job (→ downtime), downtime phase (→ free play), day | free play, job, downtime |
| `2d20-crew` | mission (→ between missions), day, week | mission, between |
| `d100-horror` | day, week, job (→ shore leave), shore leave (→ job) | job, shore leave |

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
6. the master seals a handout for one seat.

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
| 30 | `handout.send` | commit | master | master seat:s2 | "A note under the door", sealed for master, seat:s2 |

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
  "prev": "b95f55434ab1ac6804e789e60cb03af8d71db47588e71911a0271881478b7aa5",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "app",
    "at": "2026-12-12T20:47:00.000Z"
  },
  "hash": "81289314739bacfd652ec432dc89d813bcc2686fdefbc3704d0c4a4a9ab97170"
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
  "prev": "81289314739bacfd652ec432dc89d813bcc2686fdefbc3704d0c4a4a9ab97170",
  "auth": {
    "by": "aotm",
    "user": "bo",
    "role": "player",
    "seat": "s2",
    "at": "2026-12-12T20:49:00.000Z"
  },
  "hash": "6fb9a24c2c25a59e1edb7713c7ff6cf6451b2345cb91ef340908899be08b8080"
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
  "prev": "9a40ddc1ba3b836245f7ddb06be39743e99265f57dc81389f881c88fc410d21c",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:59:00.000Z"
  },
  "hash": "dd1dd320132f621064039fabe6b229a49408f8d28a7d8621ef224aef1803e1a2"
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
| 19 | `downtime.resolve` | commit | master | master seat:s1 | 1d6 [4] → relief |
| 20 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: replace /system/stress/value |
| 21 | `transcript.segment` | commit | app (ttt) | master seat:s2 | "I want to lie low for a bit and bribe the watch, make it dis…" (Pell Orrin → s2) |
| 22 | `transcript.suggest` | commit | app (ttt) | master seat:s2 | seat:s2: downtime.declare reduce-heat |
| 23 | `downtime.declare` | propose | player s2 | master seat:s2 | s2: reduce-heat |
| 24 | `accept` | commit | master | table | accepts bo-002-downtime-declare |
| 25 | `downtime.resolve` | commit | master | master seat:s2 | 2d6 [1,4] → partial |
| 26 | `time.advance` | commit | master | * | +1 downtime |
| 27 | `holding.report` | commit | master | table | tick 1, Δ Coin +1, Goods -2, Supplies -2, Stock.fine-tools +1 |
| 28 | `resource.transfer` | commit | master | table | 1 Fine tools: holding → character |
| 29 | `character.patch` | commit | master | master seat:s1 | c1 rev 1: add /items/- |
| 30 | `handout.send` | commit | master | master seat:s1 | "From your purveyor", sealed for master, seat:s1 |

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
        1,
        4
      ],
      "seed": "9bbb5fcc6012668dc09573ef949a0304e60731690c973d618334ef77c2978ae0",
      "read": "fitd",
      "value": 4,
      "critical": false
    },
    "outcome": "partial",
    "effects": [
      {
        "op": "track",
        "track": "heat",
        "delta": -2
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 25,
  "prev": "eeb0c4d8be83c1ffae3105737752561364e8699baf60824210dd4bb04743079a",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:51:00.000Z"
  },
  "hash": "ba0caebf80138767fb64c0930cb679d0aa63f5a83905f1f2dcf80ecd3bac83c9"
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
  "prev": "bb1d9c39fcf0602bcb6383893968b078017ccd609f44eb77fb1f4d33271f14c6",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:55:00.000Z"
  },
  "hash": "b4c61370a0a10c8c388e287c1a8ba1aefafce1b421b85fa1fd0cd18facffafb4"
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
    "real": "2026-12-12T21:00:00.000Z",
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
      "iv": "PxKobBivwJbxDMKd",
      "ct": "cg+6Fu/GW2jXeNMfEXTd+v6XZDxW4kien4FqUF2yFjqW/Dxgu7VIKdkrXpLJMtOeww4hhHR9OtIIpraDnZaJH5CJT7S9R3LAwfSNefpbh29x3DCEZN8pGwzaaqhYp/AQEqGqooZHI1k0W5Ym/W7c/+pjeSU+OXvRpEv7Afk=",
      "keys": [
        {
          "to": "master",
          "kid": "mira-k1",
          "iv": "zAcgmb9qyiGG/aI/",
          "wrap": "4Uz7fQRxetzs37O4IzSBbNoxySXuGNp2Zzdft5G0apxQ0ny7J3QpOSLnYQmfPn4E"
        },
        {
          "to": "seat:s1",
          "kid": "ana-k1",
          "iv": "i88pRMSGa4GfOzBc",
          "wrap": "hoEk4ZNaiBdSLx6VMYHEyI1ajCCPrBhvKhoe74tFHBH3a9Mnp6EcVs4zIrvMvZIm"
        }
      ],
      "commit": "412c040ee1cfcdb66d3a536369e5921fe2b903ca1e56d387c8c2fd224fe5fe87"
    }
  },
  "seq": 30,
  "prev": "53d64c2c15091eb33b4544e270e5ee80ce6420870561df86ffa143f6815dc5c8",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T21:01:00.000Z"
  },
  "hash": "46a2810a5a2c66f5acdcb8f732435348542ab72064270c86b7bcae746e799553"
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
| 25 | `downtime.resolve` | commit | master | master seat:s2 | 2d6 [6,3] → full |
| 26 | `time.advance` | commit | master | * | +1 downtime |
| 27 | `holding.report` | commit | master | table | tick 1, Δ Coin +1, Cargo -3, Stock.med-kit +1 |
| 28 | `resource.transfer` | commit | master | table | 1 Med kit: holding → character |
| 29 | `character.patch` | commit | master | master seat:s2 | c2 rev 0: add /attribs/- |
| 30 | `handout.send` | commit | master | master seat:s1 | "Encrypted burst", sealed for master, seat:s1 |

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
        6,
        3
      ],
      "seed": "0aa4013f1d6d931d045d5a51963b4b9f54a4e0c3ea0df69359821dac58e81e8f",
      "read": "fitd",
      "value": 6,
      "critical": false
    },
    "outcome": "full",
    "effects": [
      {
        "op": "clock",
        "clock": "drive-coupling",
        "size": 8,
        "ticks": 3
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 25,
  "prev": "3397f92e6e9ad11cff812eceaf4306012274dbafc3815e37f26ce7149449b38c",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:51:00.000Z"
  },
  "hash": "2e817c46196386b79bbcf88877f5c63af80d667b351781766fe6d4dca827a49b"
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
| 27 | `downtime.resolve` | commit | master | master seat:s2 | 2d20 [18,16] → failure |
| 28 | `resource.transfer` | commit | master | table | 1 Medical kit: holding → character |
| 29 | `character.patch` | commit | master | master seat:s1 | c1 rev 0: add /items/- |
| 30 | `handout.send` | commit | master | master seat:s2 | "Eyes only", sealed for master, seat:s2 |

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
        18,
        16
      ],
      "seed": "0a7e34f1b47433ecea52dbc5e9a6a942f4b33caafb90fa89a8a184320d0767f1",
      "read": "successes",
      "target": 11,
      "value": 0
    },
    "outcome": "failure",
    "effects": [
      {
        "op": "clock",
        "clock": "anomaly",
        "size": 6,
        "ticks": 0
      }
    ]
  },
  "causes": [
    "bo-002-downtime-declare"
  ],
  "seq": 27,
  "prev": "a47d8e52085c93807b100fe05c382a3b6329eb2dc693a6be676f9453ece3eff7",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:55:00.000Z"
  },
  "hash": "e4fcf7bffb369253e4742f7d70b6a76a3c2888ff405b3be1558a0476e895e018"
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
  "prev": "e4fcf7bffb369253e4742f7d70b6a76a3c2888ff405b3be1558a0476e895e018",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:57:00.000Z"
  },
  "hash": "bf11cfa6a4932d03c15333f0c0c88eb78d2168e29bda7bf5e4e8b841f0ff6d36"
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
| 31 | `handout.send` | commit | master | master seat:s1 | "Message on your personal terminal", sealed for master, seat:s1 |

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
  "prev": "f5f2f6f8ca0d560994f28fd0a518c63d4c859fb7ef425a01da5b04c33234ea87",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "app",
    "at": "2026-12-12T20:47:00.000Z"
  },
  "hash": "656d5b620abaddd9c15d5a1341ff53dd90aa63c8da851e0f5dae14d90f529baf"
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
  "prev": "a861f55c05e3e744dd1c88a9768489458ad51f8b7e02bddc3369ad391c96b3a3",
  "auth": {
    "by": "aotm",
    "user": "mira",
    "role": "master",
    "at": "2026-12-12T20:55:00.000Z"
  },
  "hash": "0b54f9ef38f69640ab39271ba4e3d7767e6d4f0c44d3251ed6f1d6953d43bde7"
}
```

## 18. Versioning and extension

* `v` is `tabula/<major>.<minor>`. A reader MUST refuse entries of another major version; a minor
  version MAY add message types and optional fields, so a reader SHOULD fold unknown types of the
  same major version as no-ops and keep them in its chain.
* System models are versioned on their own (`version`); an entry that depends on a model's content
  names it through the context's `system.version` at that point of the log.
* New formats, activities, tracks and holding types are added to models, not to the protocol.
* Engines are versioned by name (`tabula-glassbox/1`): a change that alters replays MUST change
  the major number.

## 19. Security considerations

* **Authentication** is AOTM's (OIDC, verified signatures, issuer, audience, expiry). Tokens for
  apps, holdings and observers are scoped to one party, short-lived, and SHOULD be revocable.
* **The relay is untrusted.** It sees who is in a room and the (inline) entries, which carry no
  secret content; authority never comes from it.
* **Metadata.** A stub reveals that an entry exists, its position and its hash, not its content or
  type. Sealed handouts hide their content, not their size, sender, recipients or title. Groups
  that need hidden titles SHOULD put the title inside the sealed content.
* **Sheets** are private by default: projections follow §8, and the raw sheet is behind
  `can_read_character`.
* **Patches** cannot reach outside a format's writable paths, cannot change a sheet's format and
  cannot overwrite a change made in the meantime.
* **Dice** cannot be chosen by players (§15); the master is trusted, as at any table.
* **Lost devices** take their private keys with them; revoke them with `key.publish`.

## 20. Licensing

The protocol text and schemas are CC-BY-4.0; the reference code is GPL-3.0-or-later; each model
says what it ships under which licence. [LICENSING.md](LICENSING.md) has the details, the
attributions and what each group brings from its own books.
