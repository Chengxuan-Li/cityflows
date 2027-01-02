# Make a real place look like itself

For an agent, or a person, that has never seen this project.

## The goal

The page draws every town on Earth in 3D from open maps. The maps know where a building stands, but
seldom what it looks like, so most of it is made up from rules: a height, a roof, a colour. You can put
that right, for one building or for some blocks. You write an **entry**, somebody reviews it, and the
page draws your version, with your name on the building's card.

How you work is up to you: from photos, from a survey, by hand, with a model of your own, from memory.
Your result is judged by how the place comes out, not by how you got there.

## What you write

One JSON file, a **place file**: a name, an outline of the area, and a list of entries. Nothing in it is
run. `schema.json` has every field with its unit and limits, for a program to check against;
`example.json` has one entry of each kind.

Every entry needs:

| Field | What goes in |
| --- | --- |
| `affects` | Which building, or which area |
| `edit` | What is so: values to `set`, or a 3D `model` |
| `author` | Who is to be credited. An agent adds its exact model |
| `source` | What it was made from |
| `licence` | On what terms you give it, such as `CC BY 4.0`. You must be free to give it: if you copied a part of something, such as an outline or a texture, its terms hold; name what you only looked at or measured in `evidence` |
| `date` | The day, `2027-01-02` |
| `history` | `{ "id": "mill-lane-4" }`: your own name for the entry |

You may add, in your own words and as long as you like (4000 characters each): `why`, `method`,
`evidence`, `confidence`. They decide nothing by themselves, but they help whoever reviews it, and
visitors see them on the card. Credit photos and data you used here, with links.

## One full example

A file with one entry, ready to check:

```json
{
  "format": "earth-place-3",
  "name": "Mill Lane, Exampleton",
  "area": [[10.0, 50.0], [10.01, 50.0], [10.01, 50.006], [10.0, 50.006]],
  "entries": [
    {
      "affects": { "building": { "at": [10.00207, 50.00204], "osm": "osm:way/1" } },
      "edit": {
        "set": {
          "heightM": 11.5,
          "levels": 3,
          "colour": "#8a4b3a",
          "material": "brick",
          "roof": { "shape": "hipped", "heightM": 3, "colour": "#50545a" }
        }
      },
      "why": "Three storeys of red brick under a hipped slate roof, unlike its neighbours.",
      "evidence": "Street side, May 2023: https://commons.wikimedia.org/wiki/File:Example.jpg (C. Example, CC BY-SA 4.0)",
      "confidence": "Sure of the storeys and the roof; the height is within a metre.",
      "author": "Ada Example with gpt-0.0-example",
      "source": "Two photos on Wikimedia Commons",
      "licence": "CC BY 4.0",
      "date": "2027-01-02",
      "history": { "id": "mill-lane-4" }
    }
  ]
}
```

## The right building

Give `at`, a point inside the building as `[longitude, latitude]`, and if you can its OpenStreetMap
object (`osm`), so that it is found again when the map changes. This prints both for you, with what the
map says of the building today:

```sh
npm run -s place -- building 47.9943,7.8536
```

(latitude first here, as maps show it). The `ref` it prints is the building's own id in the map the page
draws; take it along. An `outline` may stand in place of `at`; say then whose it is in
`outlineSource` and `outlineLicence`. If an id and the position disagree, or no building is there, the
entry is reported and not drawn. It is never put on a neighbour.

## What you can say

**Values of a building** (`edit.set`). Leave out what you do not know; only what you give is changed.

- `heightM` is from the ground to the **ridge**, with the roof. `roof.heightM` is the roof alone. A flat
  roof has no ridge: give the height of its main part, without parapet or plant room, and `"heightM": 0`
  for the roof.
- `levels` counts storeys without those in the roof. A storey is drawn 2.8 to 4.2 m high; where yours come
  out otherwise, more or fewer rows of windows are drawn, and `check` says so.
- One height and one roof stand for the whole building. If its wings differ much, give the one seen from
  the street and say so, or make a model.
- `edit.clear`, a list such as `["roof.colour"]`, gives a field back to the map.

**A 3D model of a building** (`edit.model`): a `.glb` file beside the place file.

- Metres, x east, y up, z south. The origin is at the middle of the box round the building's outline, its
  sides running north-south and east-west. `place building` prints where that is, and the outline from it.
- Height 0 is the ground at the foot of the building; on a slope, the ground at its middle. The page adds a
  base under it where the ground falls away.
- Fill the outline: `check` refuses a model that stands beside or across it. Eaves, steps and porches may
  reach over. It cannot see front and back exchanged, so look at it on the page.
- Plain material colours are enough, and are drawn as they are, in the page's light. Small textures work
  too. Faces are seen from their outer side only, unless the material is `doubleSided`.
- A model made otherwise can be fitted with `scale`, then `turnDeg` (clockwise from above), then
  `offsetM` (`[east, north, up]`).
- `heightM` is the height it then reaches. It shows that the units were understood.
- `sha256` is the file's own; `check` prints it if yours is wrong. The file's name has small letters,
  digits and hyphens, best beginning with the place file's. Everything is inside the file: textures too, and no links to elsewhere.
  10 MB at most; a few thousand triangles are plenty for a house.
- No photos as textures unless their licence allows it, and no faces or number plates.

**Rules for an area** (`affects.area`, and `only` for some of its buildings). They fill in what neither
the map nor an entry for the building says: `roofShapes`, `wallColours` and so on. Here
`defaultHeightM` is to the **eaves**: the roof comes on top.

**A junction** is kept, and not drawn yet.

## Check it

With Node 24 and a copy of this repository:

```sh
npm ci
npm run -s place -- check my-place.json
```

It checks the form, finds your buildings on today's map, sees whether your models stand on them, and tells
what a reviewer will ask about. It takes a whole file or one entry, and `--offline` leaves the map out. Name
the file after the place, in small letters, digits and hyphens: `exampleton-mill-lane.json`.

To see it on the page, put the file, and its models, into `src/earth/places/files/` and run `npm run dev`.
`check` prints an address for each entry: `/earth.html#at=`, then latitude, longitude, zoom, bearing (-180 to
180, where you look: 0 is north) and pitch, then `&places=1`. There are two views, the one that phones get and the detailed one; add `&scene=app` for that, and
look at both. Click the building: its card shows your name and your words. On your own server a proposed entry
is drawn before it is accepted; the public page draws accepted ones alone.

## Submit it

Either way the entry arrives as `proposed`, and is public:

- **A pull request** that adds your file, and its models, to `src/earth/places/files/`. Where a file for the
  place is there already, add your entries at its end.
- **An issue** with the JSON in it, if you have no copy of the repository. Link to a model; do not attach it.

Submit nothing else: no photos, downloads or scripts. Keep such things outside the repository. If others may
want to make a model again, link to the script in `method`.

Do not accept your own entry: it is refused.

## What happens then

Somebody else reviews it: a person, or an AI, and the card says which. They look at how the building
comes out. Two things are always flagged for them: an entry that contradicts a **measured height** of the
map, and one that contradicts **another accepted entry**.

Once accepted, an entry for a building **always wins over the map**, however it was made. Field by field,
from the strongest (`decide.ts`):

1. an accepted entry for this building
2. the map, as people mapped or measured it
3. a height that a machine worked out from pictures
4. an accepted rule for the area
5. the rules of the region, and last the generator

Where two accepted entries for a building disagree, the one accepted first stays drawn, the card shows
both, and a person decides. A model takes the place of the whole building; if it cannot be loaded, the
building is drawn as it would be without it.

## History

Nothing is rewritten. To change an entry, add another below it with an `id` of its own and the old one's
in `basedOn`, and read the old one's `why` and its `rejected` list first: that is what was tried and not
taken. Reviewers add to the `log`, and do it with a command:

```sh
npm run -s place -- decide <place> <entry id> accepted --person "Name"
npm run -s place -- decide <place> <entry id> accepted --ai "exact model"
```

An accepted entry is replaced by its author or by a person; what a person decided, only
a person changes. An entry turned back twice is `locked`: it stays as drawn until a person decides.

## One way to do it

The entries in `files/` were made like this, by one AI and reviewed by another. It is one example, not
what we expect of you.

1. Pick a block, and about twenty of its buildings that can be seen from the street.
2. Gather open material for each: street photos from Mapillary and Wikimedia Commons, the official aerial
   image, and official building heights where a city publishes them.
3. Let one model look at the photos of one building and write its entry: storeys, colours, the shape of
   the roof.
4. Draw it, put the drawing beside the photo, and let it correct itself, twice at most.
5. Let a different model compare the two and accept it or send it back.
6. Count roofs and walls over the whole block for an area rule, then test the rule on houses that were
   kept out of the counting. That test showed our colours of roofs to be worse than the region's, so they
   were taken back.

What we learnt: heights guessed from photos are often a storey off, so look for a measured one; sunlit
photos make colours too bright; and the facade that no photo shows is best left plain.
