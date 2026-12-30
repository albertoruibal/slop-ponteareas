# Porting to another city

Most of the engine doesn't care which city it draws. This guide lists what you can keep, what reads replaceable
data, and what you need to change, so you know where to start when you fork it for your own town.

## The world frame

Everything is in metres on a flat plane: **x** points east along the world axes, **z** points south (north is −z),
**y** is up. This repository's world frame is centred on Ponteareas (`42.17426, -8.50506`) with bearing 0°, so −z is
true north.

The projection lives in `tools/build-osm.mjs` (`createFrame`), and the other generators in `tools/` use the same local
tangent-plane maths. For your city, pick an origin near the area you want to explore, and a bearing that lines the main
streets up with the axes (or 0 if there is no dominant grid).

## Data files

All geographic data is generated ahead of time into `js/`. Each file names its generator in its first line.

| File | Generator | Source | Format |
|---|---|---|---|
| `js/building-geodata.js` + `.bin.gz` | `tools/build-catastro.mjs` or `tools/build-osm.mjs` | Spanish Cadastre (CC BY 4.0) or OpenStreetMap (ODbL) | **City-agnostic.** Footprints with courtyards, roof height (m) and construction decade, on a 0.5 m grid |
| `js/building-parts-geodata.js` + `.bin.gz` | `tools/build-catastro.mjs` | Spanish Cadastre (CC BY 4.0) | **City-agnostic.** Stepped part massing plus land use, condition, official floor area and dwelling/unit counts aligned with `building-geodata.js` |
| `js/tree-geodata.js` + `.bin.gz` | `tools/build-osm.mjs` | OpenStreetMap trees | **City-agnostic.** Tree positions on a 0.5 m grid |
| `js/subway-geodata.js` | empty stub | — | City-agnostic points, styled after a subway; Ponteareas has none |
| `js/ponteareas-geodata.js` | `tools/build-ponteareas-geodata.mjs` | OpenStreetMap centrelines and bridges | **Ponteareas-specific.** Streets, bridges and the road graph |

The binary formats are documented in the generators (`pack()`), and the loaders in the generated `.js` files don't
depend on any particular city. Replacing buildings and trees with your city's data is mostly a matter of feeding the
generators a different source and projection.

### Buildings and trees from OpenStreetMap

[`tools/build-osm.mjs`](tools/build-osm.mjs) writes `js/building-geodata.js` and `js/tree-geodata.js` for any area
covered by OpenStreetMap, in the same formats, so the game loads them unchanged. It only needs Node 18 or newer:

```sh
node tools/build-osm.mjs --bbox 52.505,13.36,52.53,13.42 --bearing 0 --default-year 1900 --save /tmp/berlin.json
```

- `--bbox south,west,north,east` is the area to download from the Overpass API. Areas of a few kilometres across work
  well; much larger ones can time out on the public servers.
- `--origin lat,lon` and `--bearing degrees` set the world frame (by default the centre of the bbox, with true north
  on −z).
- Heights come from OSM's `height`, then `building:levels` (3.2 m per storey, `--level-height`), then a guess from the
  building type. Construction years come from `start_date`; few buildings have one, so set `--default-year` (see the
  facade styles below).
- `--save` keeps the Overpass response so you can rerun with `--input` without downloading again.

OpenStreetMap data is © OpenStreetMap contributors under the ODbL: credit it in your README.

`js/ponteareas-geodata.js` is the hard part: `js/city-config.js` and `js/city-grid.js` build the streets, blocks and
sidewalks from its centrelines, and the road network, traffic and pedestrians are derived from what `city-grid.js`
builds.

## The runtime, module by module

### Reusable as-is

These modules know nothing about any particular city:

- Rendering: `main.js` (setup and frame loop), `lighting.js`, `post-processing.js`, `scene-culling.js`
- Vehicles: `vehicles.js`, `cars.js`, `bus.js`, `helicopter.js`, `vehicle-physics.js`, `vehicle-lights.js`
- People: `pedestrians.js` (characters and animation), `controllers.js` (walking, driving, cycling, flying)
- Buildings: `building-footprints.js`, `building-collision.js`, `building-details.js`
- Trees: `trees.js`
- Input and audio: `cameras.js`, `touch-controls.js`, `gamepad-controls.js`, `audio-*.js`

A few of these have small local touches: `controllers.js`, `cameras.js` and `street-details.js` import
`bryantParkLawn` from `landmarks.js`, `cameras.js` has scenic presets aimed at local landmarks, and `main.js` wires up
the landmark list and teleports from `city-config.js`.

### Generic logic that reads city data

These work for any city once their inputs exist:

- `buildings.js`: builds every surveyed building from `building-geodata.js` (with stepped Cadastre part volumes from
  `building-parts-geodata.js`) and streams awnings and construction sheds around the player. It also
  keeps a list of landmark lots clear (`LANDMARK_RESERVE`) and can add billboards; both are skipped gracefully if the
  sites are missing.
- `road-network.js`, `traffic.js`, `road-paint.js`: the drivable road graph, traffic and road markings, derived from
  the layout `city-grid.js` builds. Traffic drives on the right (the lane offsets in `road-network.js`).
- `pedestrian-system.js`, `pedestrian-routes.js`: crowds on the generated sidewalks and crosswalks.
- `street-details.js`, `street-props.js`, `tree-placements.js`, `subway-entrances.js`: street furniture, signals,
  trees fitted to the curbs, subway stairs.
- `city-map.js`: the minimap and full map, drawn from the same geography.

### City-specific

Replace or remove these:

- `city-config.js`: the street database (`streetZ`, `avenueX`, `STREETS`, `AVENUES`), park bounds, world outline,
  bridges, landmark sites, teleport locations and signal timing.
- `city-grid.js`: builds the town's roads, blocks, sidewalks, parks and bridges from the street database.
- `boroughs.js`: a placeholder for surrounding landforms and distant skylines.
- `landmarks.js`: hand-built models of local landmarks.
- `tsl-materials.js`: the materials are generic, but the canyon sky occlusion (`canyonSkyAONode`) opens up over the
  park bounds, and the billboard canvases show local names.

## Things that look generic but encode the city

- **Facade styles follow construction year.** In `buildings.js`, every surveyed building is drawn from the masonry
  facade styles (`createPreWarBuildingMaterial`: townhouse limestone/whitewash, terracotta render, Galician granite and
  utilitarian concrete); the glass curtain-wall materials (`createCurtainWallMaterial`) are still exported by
  `tsl-materials.js` but no longer used. Facade family, weather wear and pitched roofs are chosen from the Cadastre land
  use, condition, dwellings/units, floor counts and the PNOA roof sample by `js/building-style.js`.
- **Right-hand traffic.** Lane offsets and turns assume driving on the right.
- **The spawn point.** The first stream of building details is centred on the town centre (`update(0, 62, true)` in
  `buildings.js`), and the player's last position is restored from `localStorage` (`ponteareas-player-state`).
- **The UI.** The teleport menu and location labels in `index.html` and `city-config.js` name Ponteareas places.
- **Tests.** Some tests pin local data, for example the building and tree counts in `tests/building-geodata.test.cjs`
  and `tests/tree-geodata.test.cjs`, and the geography in `tests/teleports.test.cjs`, `tests/controllers.test.cjs`,
  `tests/pedestrians.test.cjs` and `tests/water-material.test.cjs`. Update them alongside your data.

## A suggested order

1. **Pick your frame**: an origin and bearing (`--origin` and `--bearing` in `tools/build-osm.mjs` and the other
   generators in `tools/`).
2. **Regenerate buildings and trees**, from OpenStreetMap with `tools/build-osm.mjs` or from your city's own open data.
   Buildings alone already make the town recognisable.
3. **Remove or replace the landmarks**: `buildLandmarks()` in `main.js`, `LANDMARK_RESERVE` in `buildings.js`, the
   scenic cameras in `cameras.js` and the teleports in `city-config.js` and `index.html`.
4. **Replace the surroundings**: `boroughs.js` and the shorelines read by the water material.
5. **Rebuild the streets**: `ponteareas-geodata.js`, `city-config.js` and `city-grid.js`. This is the biggest job;
   everything that moves (traffic, pedestrians, road markings) follows from it.
6. **Update the tests, the page title and the data credits** in `README.md`.

## Licenses

The code is MIT licensed, but bundled data and generated geodata have their own licenses; see `NOTICE`. Keep the license and
attribution of any data you use:

- **Spanish Cadastre buildings** (DGC INSPIRE Buildings, CC BY 4.0; also cite the Cadastre INSPIRE access/use terms
  https://www.catastro.hacienda.gob.es/webinspire/documentos/Licencia.pdf). The generated
  `js/building-geodata.js` + `.bin.gz` and `js/building-parts-geodata.js` + `.bin.gz` are transformed to the local
  world frame and quantized: state the Cadastre credit, license link, modification notice, non-official/no-endorsement
  disclaimer, and do not label the product as official "cartografía catastral"/"información catastral". Keep the raw
  Cadastre ATOM archive out of the repository and the served web root unless you have confirmed a basis for
  redistributing it.
- **OpenStreetMap data** is © OpenStreetMap contributors under the ODbL and must be credited
  (https://www.openstreetmap.org/copyright). OSM-derived files and the combined database carry ODbL attribution and
  share-alike obligations. To keep the building geodata purely Cadastre-derived, build it without `--osm` (the
  default); `--osm` opts into OSM height enrichment and adds the ODbL credit to the generated building header.
- **IGN PNOA roof samples** (`js/roof-geodata.js`) are © Instituto Geográfico Nacional, CC BY 4.0, sampled over the
  Cadastre building footprints.
- **MITECO MFE25** (`js/ponteareas-vegetation.js`), **SRTM** terrain (NASA/USGS public domain), and the **MIT** engine
  code have their own credits in `README.md` and `NOTICE`. Update the credits and `NOTICE` when you port the project
  to another city.
