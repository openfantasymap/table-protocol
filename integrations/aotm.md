# AOTM: the party log, the context and the sheets

Design notes for adding Tabula to AOTM (`/srv/aotm/aotm`, Django 5.2, django-ninja-extra, Zitadel
OIDC). Nothing here is implemented in AOTM yet; a Lilienstern server is a sequencer already
(see "Parties kept by a Lilienstern server" below), and AOTM can mirror its logs or take over. Everything goes in `core/` (the only active app),
next to the existing `Party`, `PartyJoin`, `Character` and `Ruleset`, and every endpoint keeps the
existing access checks (`is_party_master`, `can_read_character`, `can_edit_character`,
`parties_visible_to`).

## What AOTM does in Tabula

1. **It is the sequencer.** It gives entries their `seq`, `prev`, `auth` and `hash`, in one
   transaction per append (SPEC §5.3).
2. **It holds the sheets** and applies `character.patch` to `Character.data` (SPEC §12.3).
3. **It states the party** (`party.sync`) whenever `Party` or `PartyJoin` change.
4. **It serves the context** for the caller's role (SPEC §4, §8).
5. **It issues tokens** for TTT, holding services and observers.

It does **not** run holding engines: the master's client (and OpenBastion) run them and report.
Its fold is a Python core (see "The fold" below).

## Models

```python
# core/models.py (additions)

class Party(models.Model):
    ...                                   # existing fields
    model = models.CharField(max_length=64, blank=True, default="")   # Tabula system model id ("blades"); default from Ruleset.rules["tabula"]["model"]
    world = models.CharField(max_length=80, blank=True, default="")   # OpenFantasyMap world slug (party.sync.party.world)
    log_rev = models.IntegerField(default=0)                          # seq of the last entry
    log_head = models.CharField(max_length=64, blank=True, default="")  # its hash

class PartyJoin(models.Model):
    ...                                   # existing fields
    seat = models.CharField(max_length=32, blank=True, default="")    # "s1", "s2"...: given on accept, never reused in the party

class Character(models.Model):
    ...                                   # existing fields
    rev = models.IntegerField(default=0)  # +1 on every write: PUT /characters/{cid} and character.patch
    projection = models.JSONField(null=True, blank=True)  # cache, recomputed by apply_character_data()

class TableEntry(models.Model):
    """One entry of a party log (Tabula). Append-only: never updated, never deleted."""
    party = models.ForeignKey(Party, on_delete=models.PROTECT, related_name="table_entries")
    seq = models.IntegerField()
    entry_id = models.CharField(max_length=128)
    type = models.CharField(max_length=32)
    mode = models.CharField(max_length=8)                 # commit | propose
    recipients = models.JSONField()                       # entry["to"], for filtering reads
    sender = models.CharField(max_length=200, blank=True) # auth.user
    role = models.CharField(max_length=16)                # auth.role
    seat = models.CharField(max_length=32, blank=True)
    prev = models.CharField(max_length=64, blank=True)
    hash = models.CharField(max_length=64)
    data = models.JSONField()                             # the whole sequenced entry, as served
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["party", "seq"], name="table_entry_seq"),
            models.UniqueConstraint(fields=["party", "entry_id"], name="table_entry_id"),
        ]
        ordering = ["party", "seq"]

class TableToken(models.Model):
    """A scoped token for an app (TTT), a holding service or an observer."""
    party = models.ForeignKey(Party, on_delete=models.CASCADE, related_name="table_tokens")
    digest = models.CharField(max_length=64, unique=True)   # SHA-256 of the token; the token itself is shown once
    role = models.CharField(max_length=16)                  # app | holding | observer
    scope = models.JSONField(default=list)                  # ["context:read", "transcript:write"]
    seat = models.CharField(max_length=32, blank=True)
    holding = models.CharField(max_length=128, blank=True)
    created_by = models.ForeignKey(Agent, on_delete=models.PROTECT)
    expires = models.DateTimeField()
    revoked = models.BooleanField(default=False)

class TablePackage(models.Model):
    """A group's own package (bring your own book): private to the party, never published."""
    party = models.ForeignKey(Party, on_delete=models.CASCADE, related_name="table_packages")
    package_id = models.CharField(max_length=64)
    version = models.CharField(max_length=32)
    hash = models.CharField(max_length=64)
    kind = models.CharField(max_length=32)                  # holding | model-extension
    data = models.JSONField()                               # the package's files
    created_by = models.ForeignKey(Agent, on_delete=models.PROTECT)
    created = models.DateTimeField(auto_now_add=True)
```

The existing `PartyLog` (party, ts, data) is a free-form log with no order guarantee; `TableEntry`
replaces it for Tabula. Existing rows can be kept, or imported once as `handout.send` (public)
entries by a migration if they hold notes.

`Ruleset.rules` gains `"tabula": {"model": "blades"}` so a party's model defaults from its ruleset
(`bitd` → `blades`, `snv` → `scum-and-villainy`, `sta1e`/`sta2e` → `sta`, `mothership1e` →
`mothership`, `dnd5e` → `dnd-5.2`). AOTM keeps a copy of the published models (a management command
`sync_tabula_models`, or a pinned package) to compute projections and check patches.

## Endpoints

On the same `NinjaExtraAPI` (auth `[AuthBearer(), django_auth]`, or `DevAuth` on test stacks).

| Method and path | Who | What |
|---|---|---|
| `GET /parties/{pid}/context` | `parties_visible_to` | the context for the caller's role and seats |
| `GET /parties/{pid}/log?after=N&limit=500` | `parties_visible_to` | `{head, rev, entries}`: full entries or stubs by SPEC §8 |
| `POST /parties/{pid}/log` | master, seated players | `{entry, ifHead?}` → 201 `{entry}`; 409 `{head, rev}`; 403/422 `{code, why}` |
| `POST /parties/{pid}/log/batch` | master | `{entries}` (signed, provisional) → `{results, head, rev}` |
| `POST /parties/{pid}/tokens` | `is_party_master` | `{role, scope, seat?, holding?, ttl}` → `{token, context, log, expires}` |
| `DELETE /parties/{pid}/tokens/{digest}` | `is_party_master` | revoke |
| `GET /table/context?token=` | a token | the context for the token's role |
| `POST /table/log?token=` | a token | append as the token's role (TTT's backend writes segments here) |
| `GET/POST /parties/{pid}/packages` | master (players read) | group packages |

`GET /characters/{cid}` already lets the master read seated characters (`can_read_character`); it
SHOULD also return the revision (`_rev`, or an `ETag: "<rev>"` header) so the master's client can
make patches against it.

## Appending: the transaction

```python
@transaction.atomic
def append(party, entry, caller):
    party = Party.objects.select_for_update().get(pk=party.pk)    # one sequencer per party
    if "seq" in entry or "hash" in entry: raise HttpError(400, ...)
    validate(entry, "envelope")                                    # jsonschema with schemas/ (draft 2020-12)
    if dup := party.table_entries.filter(entry_id=entry["id"]).first(): return dup.data
    who = role_of(party, caller)                                   # below
    check_authority(party, entry, who)                             # SPEC §7.1, below
    if patch := patch_of(party, entry):                            # character.patch, or the accept of one
        c = Character.objects.select_for_update().get(pk=patch["character"])
        if patch["base"]["rev"] != c.rev: raise HttpError(409, ...)
        new = check_and_apply(model_of(party), c.data, patch, self_service=...)   # SPEC §12.3
        c.data = new; c.rev += 1; apply_character_data(c, c.data); c.save()
    fold_check(party, entry)                                       # see "The fold"
    seq = party.log_rev + 1
    seqd = {**entry, "seq": seq, "prev": party.log_head or None,
            "auth": {"by": "aotm", "user": who.user, "role": who.role, "at": now_iso(), **seat_of(entry)}}
    seqd["hash"] = sha256(canonical(seqd))
    TableEntry.objects.create(party=party, seq=seq, entry_id=entry["id"], ..., data=seqd)
    party.log_rev, party.log_head = seq, seqd["hash"]; party.save(update_fields=["log_rev", "log_head"])
    return seqd
```

**Canonical JSON in Python.** `json.dumps(sort_keys=True, separators=(",", ":"),
ensure_ascii=False)` is not enough: Python writes `1.0` where JavaScript writes `1`, and sorts keys
by code point rather than UTF-16 units. Use an RFC 8785 implementation (the `rfc8785` package, or
a small port of `reference/canonical.js`), and keep the entry exactly as received (no
re-serialisation of `body`) before hashing. The vectors in `vectors/replay/` check it.

## Authority, mapped onto AOTM's checks

```python
def role_of(party, caller):
    if caller.token: return TokenRole(caller.token)                # app | holding | observer
    me = get_me(request)
    if is_party_master(me, party): return Role("master", me.owner)
    seats = list(party.players.filter(player=me, accepted=True).values_list("seat", flat=True))
    if seats: return Role("player", me.owner, seats)
    raise HttpError(403, "Not at this table")
```

| SPEC §7.1 | AOTM |
|---|---|
| master | `is_party_master(agent, party)` (owner or master) |
| player, and their seats | `PartyJoin(accepted=True, player=agent)`, `seat` |
| a player's own `character.patch` | `can_edit_character(agent, c)` **and** the character is seated at this party; commits only on the format's `selfService` paths, otherwise `mode: propose` |
| projections of others | `can_read_character` holds for every seated character; the context then filters fields by the model's visibility |
| reading the log | `parties_visible_to(agent)` |
| app / holding / observer | a `TableToken` of the party, not revoked, not expired, with the scope the entry needs |

## party.sync

`create_party`, `join_party`, `accept_join`, `leave_party` (and the admin) call
`sync_party(party)` after their change, which appends a `party.sync` by `aotm` with the party's
name, ruleset, model, world, master, and every accepted seat with its user, character id, format
(`detect_format(model, c.data)`), revision and name. Seats get their `seat` id on accept
(`s{n}`, the next unused number).

## Sheets edited outside the log (SPEC §12.5)

Players and masters keep editing characters in the sheet app (`PUT /characters/{cid}`), and
Foundry or Roll20 exports keep being imported (`POST /agents/{id}/characters` with an existing
`aotm` id, the importers). Every such write to a character that is seated at a party MUST be logged
as a `character.patch` with `origin: "external"`. In `update_character` (and wherever an import
replaces `Character.data`):

```python
@transaction.atomic
def write_character(request, c, new_data, source="charsheet"):
    me = get_me(request)
    if not can_edit_character(me, c): raise HttpError(403, "Forbidden")      # the existing rule
    c = Character.objects.select_for_update().get(pk=c.pk)
    new_data = {**new_data, "aotm": c.id, "game": new_data.get("game") or c.game}
    ops = tabula.diff(c.data, new_data)                    # deterministic RFC 6902 diff (vectors/diff/)
    if not ops: return c
    base, result = c.rev, {"rev": c.rev + 1, "hash": tabula.sha256(tabula.canonical(new_data))}
    for join in PartyJoin.objects.filter(character=c, accepted=True).select_related("party"):
        party = join.party
        role, seat = table_role(party, me)                 # master | player (+ seat) | None
        entry = tabula.make_entry(
            party=party.id, type="character.patch", mode="commit",
            body={"character": c.id, "format": detect_format(party, new_data), "base": {"rev": base},
                  "ops": ops, "origin": "external", "source": source, "result": result,
                  "reason": f"edited in {source}"},
            from_={"role": role or "aotm", "user": me.owner, **({"seat": seat} if seat else {})},
            to=["master", *[f"seat:{s}" for s in seats_of(party, c)]])
        tabula_append(party, entry, internal=True)         # raises: the whole write fails
    apply_character_data(c, new_data); c.rev = result["rev"]; c.save()
    return c
```

* **Author.** The editor: `from.user` is `me.owner`; `from.role` is `master` if
  `is_party_master(me, party)`, `player` (with the seat that holds the character) if the editor
  sits at that table, otherwise `aotm` (the owner of a pregen that someone else plays). `auth.by` is
  always `aotm`.
* **Permissions.** `can_edit_character` decides, as today: the owner, or the player seated with a
  pregen. The format's `writable` paths do not apply (an external edit may change anything, even
  the format; `sync_party` then states the new format).
* **Clients cannot forge one.** `append` refuses `origin: "external"` unless called with
  `internal=True` from this write path.
* **One revision.** `Character.rev` moves once per write, and every party's patch carries the same
  `base.rev` and `result`; a table patch made against the old revision then fails with 409.
* **Atomic.** If any party refuses the patch, the transaction rolls back and the write fails.
* Characters seated nowhere are written as today, only bumping `rev`.

## Projections

`apply_character_data()` already derives `game`, `name` and `character_type` from the sheet. It
also computes `projection` with the party model's (or the ruleset's) projection rules: a Python
port of `reference/projection.js` (paths, rules, Roll20 attributes and repeating rows; about 200
lines), checked against `models/*/samples/*.projection.json`. The context serves the cached
projection, filtered by visibility.

## The fold: a Python core

AOTM implements Tabula's **core fold** in Python, in `core/tabula/`, and checks it against the
shared vectors. The core fold is the reference fold without holding engines: it keeps the party,
seats, keys, calendar, location, table tracks and clocks, proposals, downtime, suggestions,
handouts, session and the sheets (which it already holds), and records each holding's metadata and
its last `holding.report` as stated. Holding stores and report fingerprints are checked by the
clients that run the engines (the master's, OpenBastion) and by any full replay.

| Module | What | Port of |
|---|---|---|
| `core/tabula/canonical.py` | RFC 8785 canonical JSON (the `rfc8785` package, or a port: keys sorted by UTF-16 units, ECMAScript number formatting so `1.0` is written `1`), SHA-256 | `reference/canonical.js` |
| `core/tabula/schemas.py` | validation with `jsonschema` (`Draft202012Validator`, a `referencing` registry of `schemas/`) | `reference/schema.js` |
| `core/tabula/envelope.py` | entries, sequencing, `verify_chain`, stubs | `reference/envelope.js` |
| `core/tabula/projection.py` | paths, rules, Roll20 attributes and rows, visibility | `reference/projection.js` |
| `core/tabula/patch.py` | RFC 6902 (`jsonpatch`), pointer patterns, `check_patch`, `lower`, and `diff` (the same deterministic diff, not `jsonpatch.make_patch`, whose output differs) | `reference/patch.js` |
| `core/tabula/calendar.py`, `dice.py` | calendars; seeded dice (mulberry32) to check resolutions | `calendar.js`, `dice.js` |
| `core/tabula/fold.py` | the core fold and `core_fingerprint` | `reference/table.js` (`fold`, `coreOf`) |
| `core/tabula/authority.py`, `context.py` | `may_append`, `may_read`, the context per role | `authority.js`, `table.js` (`contextFor`) |
| `core/tabula/models/` | the published system models (a pinned copy, `sync_tabula_models`) | `models/` |

It MUST pass, in `core/tests.py`:

* `vectors/envelopes/` — valid entries validate, invalid ones do not;
* `vectors/patches/` — allowed, refused and conflicting patches, with their codes;
* `vectors/diff/` — `diff(before, after)` gives exactly `ops`, and they apply;
* `models/*/samples/*.projection.json` — every sample sheet's projection;
* `vectors/replay/` — each example log, folded from its sheets, reaches the stated `rev`, `head`,
  sheet revisions and **`coreFingerprint`** (the table without the engines' state; the full
  `fingerprint` needs the engines);
* `vectors/seal/` is for clients; AOTM never opens handouts.

An alternative, if AOTM ever needs to check holding stores itself, is to run the reference fold
(`reference/table.js` with the GlassBox port) as a small Node sidecar; the Python core comes first.

## Parties kept by a Lilienstern server

A party may start on a Lilienstern server (SPEC §9.1: `lilienstern-server` with `LIL_TABULA=on`,
its docs/TABULA.md), which is then its sequencer: same envelope, same checks, same chain, entries
with `auth.by: "lilienstern"`, and the roster stated by the server's own `party.sync` entries
(`from.role: "aotm"`, the sequencer's voice). It verifies the same Zitadel tokens AOTM does, so a
user is the same `preferred_username` on both. AOTM can join in two ways, neither of which
changes a byte of the log:

1. **Mirror.** AOTM reads the party's log from the server (`GET /tabula/parties/{pid}/log?after=N`
   with the master's token, or a server-to-server token added for it), checks the chain, and keeps
   the entries as `TableEntry` rows with their own `seq` and `hash`, read-only. AOTM can then serve
   the context and the sheets' projections for that party while the server stays the sequencer.
2. **Take over.** The master moves the party: AOTM imports the log as above, the server stops
   taking appends for it (a `moved` state that points at AOTM: not built yet), and AOTM appends from
   the server's head with `auth.by: "aotm"`, beginning with a `party.sync` of its own `Party` and
   accepted `PartyJoin`s (whose `seat` ids keep the server's, so seats keep their names). Sheets'
   revisions continue from the last `party.sync` and patches in the log.

The server keeps no sheets: on a party it sequences, the patches it accepted were checked for
revision and authority, not for the format's paths; AOTM SHOULD run `check_and_apply` over them as
it imports (a failing one is the server's acceptance of something AOTM would refuse: it is logged
as is, and flagged).

## AOTM's charsheet on a Lilienstern table (built)

AOTM's character-sheet app (openfantasymap/charsheet) talks to the master over a party log on a
Lilienstern server, before AOTM is a sequencer itself. What it does, and the small part of AOTM it
needs:

* **Linking without hijacking.** A Lilienstern party belongs to whoever creates it, and its seats
  to whoever redeems the master's one-time invites. So the AOTM master's app creates the Tabula
  party (the server makes its random id) and stores, in AOTM, the link and each seat's invite:
  `TableLink` (party, `transport`: `mqtt` | `tabula`, `server`, `tabula_party`) and `TableSeat`
  (the `PartyJoin`, `seat`, `invite`), behind `GET/PUT /parties/{pid}/table` and
  `PUT/DELETE /parties/{pid}/table/seats/{cid}`. Only the master writes them; the master reads all
  seats, a seated player only their own seat's invite. The player's sheet takes the seat with it
  (`POST /tabula/parties/{pid}/seats`). Nobody else learns the id before it exists, nor an invite
  that is not theirs. (The alternative, Lilienstern reading the roster from AOTM, would need the
  server to call AOTM with the user's token: not built.)
* **The sheets are held by the players' apps** (SPEC §12.6): the master's committed entries
  (`event.raise` with canonical effects, `resource.transfer`) are lowered on the sheet by its
  slot table (§13.3) and saved through `PUT /characters/{cid}` with the `_tabula` stamp; the sheet
  app answers with `receipt`s. A player's change to a slot the master controls is an `event.raise`
  proposal; rolls are `roll.request` and `roll.result`; table talk `chat.message`.
* **The transport is per party**: `mqtt` keeps the old broker (changes, rolls and messages, nothing
  kept) until the master switches.

When AOTM becomes a sequencer, such a party moves there (above, "Take over"), the stamps giving
each sheet's place in the log.

## Tests

The mock in `reference/mock/aotm.js` is the behaviour to match; AOTM's `core/tests.py` SHOULD run
`vectors/` (envelopes, patches, replays) through the Python implementation, against PostgreSQL as
the existing tests do.

## Tavern evenings

The live table runs OpenIzakaya tavern evenings: a Tavern panel on the master's view and a
notebook at the tavern on each player's sheet, over the party log as a holding with the engine
`openizakaya/1`. [openizakaya.md](openizakaya.md) has the design and what AOTM builds of it.

## Table honours

At the end of an adventure the master gives honours to the players (AOTM's "End the adventure:
honours", in the master's view and, for 7 days, on the party page). The award is part of the
table's history, so it is logged, **with an existing message**: no new type, no change to a
sequencer. AOTM's database stays the source of the signed credential (an Open Badges award that
AOTM issues "on the game master's word"), of who may give one, of the limits and of revocation.

* **The entry.** One public `handout.send` per honour, from the master, `to: ["table"]`:
  `title` "Table honour: <honour>" (in the master's language: "Onorificenza al tavolo: …"),
  `public.text` "<master> gave <character> “<honour>” at the end of <adventure>: <note>",
  `public.media` the honour's icon (an `https` URL of AOTM's `/api/honour-icons/<key>.svg`).
* **Refs (0.2).** An honour defined in the attached adventure graph (an `honour` node,
  adventure-graph MODEL.md §2.3) is cited on the envelope, `refs: ["adv:<adventure>/<node>"]`, which
  reveals it to the table (§21.1) only when the node is players-visible; a GM-only node is never
  cited (§21.3), and a free-form honour has no node. On a sequencer that knows only 0.1 the client
  sends it without refs.
* **No identities.** The text names the character, never the player's account or agent code; the
  credential itself is not in the log.
* **Revocation** is not logged as a correction of the handout: the entry stays as it happened, and
  the credential's status list says the honour was revoked.
* **Readers** show it as any handout. A client may recognise it by the title prefix and the icon,
  but nothing depends on that.
