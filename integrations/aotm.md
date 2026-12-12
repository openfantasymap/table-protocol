# AOTM: the party log, the context and the sheets

Design notes for adding Tabula to AOTM (`/srv/aotm/aotm`, Django 5.2, django-ninja-extra, Zitadel
OIDC). Nothing here is implemented in AOTM yet. Everything goes in `core/` (the only active app),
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

It does **not** need to run holding engines: the master's client (and OpenBastion) run them and
report; AOTM checks reports only if it ever runs the reference fold (see "The fold" below).

## Models

```python
# core/models.py (additions)

class Party(models.Model):
    ...                                   # existing fields
    model = models.CharField(max_length=64, blank=True, default="")   # Tabula system model id ("fitd"); default from Ruleset.rules["tabula"]["model"]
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

`Ruleset.rules` gains `"tabula": {"model": "fitd"}` so a party's model defaults from its ruleset
(`bitd` → `fitd`, `snv` → `fitd-space`, `sta1e`/`sta2e` → `2d20-crew`, `mothership1e` →
`d100-horror`, `dnd5e` → `srd52`). AOTM keeps a copy of the published models (a management command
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

## Sheets edited outside the log

A player still edits their character in the sheet app (`PUT /characters/{cid}`), and Foundry or
Roll20 imports replace whole sheets. AOTM increments `rev` on every write, so a patch made against
an older revision fails (409) instead of overwriting. For a log that replays sheets completely,
AOTM SHOULD record such edits as a `character.patch` computed as a JSON diff between the old and
new data (`from.role` the editor's, `auth.by: aotm`, `reason: "edited in the sheet"`). Whether to
do that, or only to bump `rev`, is an open question (README).

## Projections

`apply_character_data()` already derives `game`, `name` and `character_type` from the sheet. It
also computes `projection` with the party model's (or the ruleset's) projection rules: a Python
port of `reference/projection.js` (paths, rules, Roll20 attributes and repeating rows; about 200
lines), checked against `models/*/samples/*.projection.json`. The context serves the cached
projection, filtered by visibility.

## The fold

AOTM needs the fold for three things: which proposals are open (accept, reject), which seats exist
(from its own tables), and refusing entries that cannot hold (a resolution of an unknown
declaration, a transfer the stores cannot cover). Two ways:

1. **Core fold in Python** (recommended first): proposals, downtime states, suggestions,
   handouts, session, calendar, table tracks and clocks — everything but holding engines. Transfers
   out of holdings are then checked by the master's client (which runs the engine) and by every
   replay, not by AOTM.
2. **The reference fold as a sidecar**: a small Node service running `reference/table.js` (with
   the GlassBox port) that AOTM calls with the party's entries. It gives AOTM the full checks,
   including holding stores and report fingerprints.

## Tests

The mock in `reference/mock/aotm.js` is the behaviour to match; AOTM's `core/tests.py` SHOULD run
`vectors/` (envelopes, patches, replays) through the Python implementation, against PostgreSQL as
the existing tests do.
