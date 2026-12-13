# Licensing

Tabula ships **only open content**: its own code, text and structure, and material from rules
documents that are openly licensed, each with its attribution. Everything else a group needs to
play a game with Tabula — rules text, tables, lists, setting material — is **brought by the group
from its own books** and entered privately, the way OpenBastion lets a group load a bastion
package written from a book it owns.

## What is under which licence

| What | Licence | Why |
|---|---|---|
| The reference library (`reference/`), tools (`tools/`), tests (`test/`) | **GPL-3.0-or-later** ([LICENSE](LICENSE)) | As the user's other projects (OpenBastion, Lilienstern): improvements to the reference implementation stay open. |
| The vendored GlassBox port (`reference/vendor/glassbox/`) | GPL-3.0-or-later | Copied from OpenStrata (GlassBox crate by Marco Montanari); each file says where it came from. |
| The protocol text (`SPEC.md`, `integrations/*.md`, this file, `README.md`) | **CC-BY-4.0** ([LICENSES/CC-BY-4.0.txt](LICENSES/CC-BY-4.0.txt)) | So that anyone can implement the protocol in any app under any licence — a Foundry module (often MIT), a closed VTT, AOTM's Python — quoting and adapting the spec with credit. A GPL spec would put that in doubt. |
| The JSON Schemas (`schemas/`), conformance vectors (`vectors/`) and examples (`examples/`) | **CC-BY-4.0** | They are part of the specification and are copied into implementations. CC0 was considered and not chosen (below). |
| The system models' structure (`models/*/model.json`: field slots, projections, write maps, calendars, activity kinds, generic words) | **CC-BY-4.0** | Structure is not anybody's rules text: field names read from open-source sheet code, generic English words, and the shape of the data. |
| Rules material inside models that comes from an SRD | **the SRD's licence**, with its attribution (below) | `dnd-5.2` (SRD 5.2.1, CC-BY-4.0) and `blades`, `scum-and-villainy` (Blades in the Dark SRD, CC-BY-3.0). |
| Holding packages (`models/*/holdings/*.json`, `*.gbx`) | **GPL-3.0-or-later** | Original GlassBox rules written for Tabula, like OpenBastion's original rules package. Where a package uses SRD numbers it says so and carries the SRD's attribution. |
| Sample sheets (`models/*/samples/`) | CC-BY-4.0 | Invented characters only. Their shapes follow the formats; their content is ours. |

### Decided

**GPL for code, CC-BY-4.0 for the spec, the schemas, the vectors and the model structure.** CC0
was considered for the schemas and vectors and not chosen: CC-BY-4.0 asks only for credit.

## Attributions

### System Reference Document 5.2.1 (the `dnd-5.2` model)

> This work includes material from the System Reference Document 5.2.1 (“SRD 5.2.1”) by Wizards of
> the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the
> Creative Commons Attribution 4.0 International License, available at
> https://creativecommons.org/licenses/by/4.0/legalcode.

What `dnd-5.2` takes from it, restated in its own words: the five currencies; Exhaustion levels (0
to 6); the crafting rules (raw materials worth half the price, rounded down; a day of 8 hours per
10 GP of price, rounded up); Brewing Potions of Healing (25 GP of raw material, 1 day); Scribing
Spell Scrolls and Lifestyle Expenses (as parameterised activities, the player entering the numbers);
the skilled hireling's pay (2 GP a day, in `tabula-stronghold`); SRD item ids and prices (from the
openfantasymap/nat20 dataset, itself CC-BY-4.0 from the SRD).

Wizards' terms ask that no other attribution to Wizards be included, and allow a statement that a
work is "compatible with fifth edition" or "5E compatible". Tabula says **"Compatible with fifth
edition"** and uses no Wizards trademark (no "Dungeons & Dragons", no "D&D") in its names, model
ids or branding.

**Not in SRD 5.2.1**, so brought by the group: the 2024 rules' downtime activities and the bastion
rules (facilities, orders, events). OpenBastion's original rules, or a group package written from
the book, fill the `bastion` holding.

### Blades in the Dark SRD (the `blades` and `scum-and-villainy` models)

> This work is based on Blades in the Dark (found at http://www.bladesinthedark.com/), product of
> One Seven Design, developed and authored by John Harper, and licensed for our use under the
> Creative Commons Attribution 3.0 Unported license (http://creativecommons.org/licenses/by/3.0/).

The licence asks that this text appear wherever the work's copyright notice does, at the same size;
apps that show Tabula's credits SHOULD show it when a Forged in the Dark model is in use.

What `blades` and `scum-and-villainy` take from the SRD, in their own words: the six downtime activities
(acquire an asset, long-term project, recover, reduce heat, train, indulge vice) with their dice
and result levels; heat (a track of 9 that rolls over into wanted level, at most 4), rep, Tier and
hold; stress (9), trauma (4), harm levels, the healing clock; coin and stash; xp tracks; the heat
an operation earns and the payoff (as text for the master).

The SRD's licence excludes everything that is not in the SRD: the setting (the city, its
districts, factions and people), the playbooks' and crews' actual abilities and items, artwork and
maps. Those are the group's. One Seven Design asks that the Blades in the Dark logo not be used
without asking and that its name not be in a product's title; Tabula uses neither, and names
Blades in the Dark only to say what a model is compatible with. "Forged in the Dark" names the
family of games built on the SRD; Tabula uses the words, not the logo (whose use would require the
notice "Blades in the Dark™ is a trademark of One Seven Design. The Forged in the Dark Logo is ©
One Seven Design, and is used with permission.").

### Scum and Villainy (`scum-and-villainy`)

Scum and Villainy (Stras Acimovic and John LeBoeuf-Little, Off Guard Games, published by Evil Hat
Productions) has **no SRD and no open licence**. `scum-and-villainy` ships only:

* the Forged in the Dark mechanics it shares with the Blades SRD (above, CC-BY-3.0);
* **structure**: the field names of the open-source Foundry system and of the Roll20 sheet (read,
  not copied as text), generic words.

Its playbooks, ships, ship systems and upgrades, its own downtime and entanglement tables, and its
setting are **brought by the group**.

### Star Trek Adventures (`sta`)

Star Trek Adventures is Modiphius Entertainment's game under a licence from the owners of Star
Trek. Modiphius's 2d20 System Reference Document is a free toolkit for its licensees and its
community programme, not an open licence, and no licence covers Star Trek content. `sta`
ships **structure only**: the field names of the open-source Foundry system and the Roll20 sheets,
generic words for pools and tracks (momentum, threat, stress, determination, reputation), and a
generic "dice at or under a target succeed" roll. Talents, species, values, roles, ship and station
classes, rules text and every name of the setting are **brought by the group**. The sample sheets
use invented names and generic gear.

### Mothership (`mothership`)

Mothership is Tuesday Knight Games'. Its Third Party Publishing licence is a signed, per-product,
approval-based agreement (with its own compatibility logo and notice), not an open licence, and
there is no SRD. `mothership` ships **structure only**: field names of AOTM's own Mothership JSON,
the open-source Foundry system and the Roll20 sheets, and generic words (stress, panic check,
wounds, health, credits, shore leave). The panic and stress tables, the shore-leave rules and
prices, classes, skills and ship rules are **brought by the group**. Tabula does not use the
Mothership logo, and names Mothership only to say what the model is compatible with ("Mothership®
is a registered trademark of Tuesday Knight Games"). Whether a free software protocol that names the
game needs the 3PP agreement is still pending (README, "Decisions and open questions").

## Bring your own book

What a group enters from its own books is **its own business and responsibility**, as in OpenBastion:

* it lives with the group: in AOTM next to the party (integrations/aotm.md, `TablePackage`), or in
  an app's local library;
* it is referenced from the log by id and hash (`holding.attach.package` with `origin: "group"`,
  a model extension), never copied into this repository or published with the models;
* apps MUST say, wherever such rules are named, that they are the group's own and not part of
  Tabula.

## Trademarks

Tabula is not affiliated with or endorsed by Wizards of the Coast, One Seven Design, Evil Hat
Productions, Off Guard Games, Modiphius Entertainment, the owners of Star Trek, or Tuesday Knight
Games. Their games' names appear only to say what a model is compatible with: in each model's
`compatibility` field, in documentation, and in the model ids (`dnd-5.2`, `blades`,
`scum-and-villainy`, `sta`, `mothership`). The ids are **plain identifiers used nominatively**, the
way a file format names the program that reads it: they are not product branding, do not name
Tabula or any of its parts, and imply no affiliation, licence or endorsement. Tabula uses no logo
of any of these games, and keeps to each publisher's wording for compatibility ("compatible with
fifth edition"; "compatible with Blades in the Dark"; "Mothership® is a registered trademark of
Tuesday Knight Games").
