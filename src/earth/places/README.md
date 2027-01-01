# Place files, for an agent that writes one

A draft. One JSON file holds what people and their agents have said of one place. It is data: the page
reads it with `readPlace` (`read.ts`), draws what was accepted, and runs nothing in it. `example.json`
has one entry of each kind; `types.ts` has every field. All texts are short: 400 characters, and 200
for an area's `why` once it becomes a rule's reason.

## An entry says one thing

| Field | What goes in |
| --- | --- |
| `affects` | One of: `area` (an outline) with `only` (a filter by `kinds`, `groundM2`, `heightM`); `building`; `junction` |
| `edit` | `set` and `clear`. A field you leave out is not touched. Or, for a building, `model` |
| `why` | The reason, in a sentence someone else can check |
| `evidence` | A list of what shows it (`what`, `url`, `credit`), or the word `"estimate"`. Never call a guess evidence. Name the public source and link it: nobody else has your working files |
| `author`, `source`, `licence`, `date` | Who made it (an agent gives its exact model), from what, on what terms, which day |
| `history` | `id`, `basedOn`, `rejected`, `state`, `log` |

- **Area:** `set` takes the rules' names (`roofShapes`, `wallColours`; `RuleEdit` in `../contract.ts`).
  One entry is about one subject: heights, roofs or walls (`subjectsOf` in `types.ts`). Within roofs
  too, put what you counted and what you guess into two entries: `evidence` holds for all of an entry.
- **Building:** `set` takes the names of `ContextAreaFeature`: `heightM`, `levels`, `colour`, `material`
  and `roof` with `shape`, `heightM`, `colour` and so on. In `clear` a roof's field is `"roof.colour"`.
- **`clear`** gives a field back to the map or, where the map says nothing, to the generator. No rule
  fills it. It cannot say "the map is wrong and I do not know better".
- **Coordinates** are `[longitude, latitude]`. Do not repeat the first corner of an outline.
- **Storeys or metres:** give `levels` if you counted storeys, `heightM` only if it was measured. If you
  counted the one and guess the other, put the guess into an entry of its own: both are drawn.
- **What the map knows better:** with evidence your value stands before the map's. A height worked out
  from a photo is no better than a surveyed one (one given to a tenth of a metre), so leave that one
  alone unless it is plainly wrong, and say why. Leave out a `sub` of `"yes"`: it says nothing.

## Which building

Give its `ref`, its OpenStreetMap id and its outline as they are in the tile today. The outline is a
copy, so say in `outlineSource` and `outlineLicence` whose it is: one from OpenStreetMap is under
`ODbL 1.0`, whatever the entry's own `licence` is. The building is looked for by
`ref`, then by that id, then by its outline: 60% must be the same and no other building may come near.
What is not found for sure is reported and not drawn. It is never put on a neighbour.

## Who wins

For each field by itself, from the strongest (`decide.ts`):

1. an accepted entry for this building, with evidence
2. what the map says
3. an accepted entry for this building, without evidence
4. a height that a machine worked out from pictures (`machine.ts`), unless the map has storeys too
5. an accepted area rule
6. the region's rule
7. the generator

So storeys you can only estimate do replace a machine's height. Look at it first: it may be as good.

Two accepted entries of the same rank that set one field differently are in conflict. Both are kept,
the one accepted first stays drawn, the card shows both, and a person decides.

## Changing what is there

- Never rewrite an entry. Add one below it, with its own `id` and the old one's in `basedOn`.
- Read the old entry's `why` and `rejected` first. Put what you tried and dropped into `rejected`.
- A new entry begins as `proposed`. Who made it never accepts it. `move.ts` does each step.
- A revision may replace the area rule it is based on, if both are about the same subject. An accepted
  entry for a building is replaced by its author or a person only.
- An entry turned back twice is `locked`: it stays as drawn until a person decides.

## From an issue to an entry

`bench/earth-place.ts propose <issue> <place>` reads a GitHub issue: an entry, an edit of the rules or a
whole set of them. It checks what it finds, writes it into the place file as `proposed` and names what
to look at. An issue about rules tells only where the view was, so the reviewer gives the blocks. What an
issue says of its own state is ignored. `decide <place> <id> accepted --person "Name"` is a person's.

## Not drawn yet

Models and junctions are checked and kept, but not drawn. For a building that is mapped in parts, only
kind, colour and material are. The app's own scene (`scene=app`) shows no entries at all.

## Heights and roofs

**An area's `defaultHeightM` and `apartmentHeightM` are to the eaves**, as a region's are: the roof of the
area's shapes and pitch is set on top. From houses measured to the ridge, take the roof off first. Only
where the map itself gives a roof's shape and no height is the roof cut out of the rule's height.

A roof whose shape you give stands on the storeys you counted, or on a machine's height, with the area's
pitch (35 degrees without one). A `heightM` that you measured is to the ridge: the roof is cut out of it,
so give `roof.heightM` too if you know it. Where the map has no height at all, give `levels` with the
shape, or the roof is cut out of the height that the rules fill in.
