# Slop Ponteareas

[Try it live](https://albertoruibal.github.io/slop-ponteareas/)

A Ponteareas (O Condado, Galicia) simulation built with [three.js](https://threejs.org/), WebGPURenderer, and TSL. Explore the town on foot, by car, by bicycle, or by helicopter through Cadastre building footprints, MFE25 woodland vegetation (piñeiros, eucaliptos, carballos, castiñeiros, bidueiros and ameneiros), OpenStreetMap water and streets.

Engine © mrdoob, MIT licensed. Original repository: [mrdoob/slop-newyork](https://github.com/mrdoob/slop-newyork).

## Data and generation

The Ponteareas world frame is centred on the town at `42.17426, -8.50506` with bearing `0°` (`x` east, `z` south). Geographic inputs come from the Spanish Directorate General for Cadastre (DGC) INSPIRE Buildings dataset and the saved OpenStreetMap snapshot in `data/osm-ponteareas.json` (bbox `42.155,-8.541,42.193,-8.470`):

- Buildings: `node tools/build-catastro.mjs --out-dir js/` (downloads municipality `36042` from the Cadastre ATOM feed, or use `--input /tmp/catastro-ponteareas.zip`; OSM height enrichment is opt-in with `--osm data/osm-ponteareas.json` and is off for the committed assets; writes `js/building-geodata.js` + `js/building-geodata.bin.gz` and `js/building-parts-geodata.js` + `.bin.gz` with stepped Cadastre building-part massing plus Cadastre land use, condition of construction, official floor area and dwelling/unit counts, used by `js/building-style.js` to infer facade materials/weathering and pitched roofs)
- Trees: `node tools/build-osm.mjs --bbox 42.155,-8.541,42.193,-8.470 --origin 42.17426,-8.50506 --bearing 0 --default-year 1955 --input data/osm-ponteareas.json --skip-buildings --out-dir js/`
- Roads and bridges: `node tools/build-ponteareas-geodata.mjs` (writes `js/ponteareas-geodata.js`)
- Roof sampling: `node tools/build-pnoa-roofs.mjs` (samples the IGN PNOA máxima actualidad WMS orthophoto over the Cadastre roofs and writes per-building roof colour/material hints to `js/roof-geodata.js`; `--save data/pnoa-ponteareas.png` caches the downloaded image)
- Water: `node tools/build-ponteareas-water.mjs` (writes `js/ponteareas-water.js` from the same snapshot)
- Terrain: `node tools/build-ponteareas-terrain.mjs` (samples the SRTM `N42W009` tile, writes `js/ponteareas-terrain-data.js`)
- Map land cover: `node tools/build-ponteareas-map.mjs` (writes `js/ponteareas-map.js`, whose parkland and meadow polygons also seed the 3D trees and low grass, fern, bush, gorse (toxo) and heather (queiruga) cover via `js/vegetation.js` and `js/ground-cover.js`)
- Woodland vegetation and species: `node tools/build-mfe.mjs --input data/mfe-ponteareas.json --out js/ponteareas-vegetation.js` (MFE25 WFS from MITECO; fetches the bbox when `--input` is omitted and `--save data/mfe-ponteareas.json` caches it)

## Run with Docker

Build the image and serve the game through Docker Compose:

```sh
docker compose up --build
```

Open <http://localhost:8080/>. The checkout is bind-mounted into the container, and the container's Python static server watches it and live-reloads the browser when files under the repository change on the host. Pick another host port with `PORT=9000 docker compose up --build`, or stop it with `docker compose down`.

Without Docker, the same server can be run directly (for example with `python3 tools/serve.py --port 8080`).

## Make it your own

Fork it, remix it, improve it, break it. Make games, animations, films, experiments, or something completely different. Use it as a starting point and take it wherever you want. Have fun!

Bringing it to your own town? [PORTING.md](PORTING.md) maps out what's reusable and what reads replaceable data.

## License and data

- Engine code: [MIT License](LICENSE), original copyright Mr.doob. Bundled data and generated geodata are not MIT licensed; [NOTICE](NOTICE) records their licenses.
- Buildings: © Dirección General del Catastro, Ministry of Finance, Spain — INSPIRE Buildings dataset (`ES_SDGC_BU`), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), dataset page https://www.catastro.hacienda.gob.es/webinspire/index.html and Cadastre INSPIRE access/use terms https://www.catastro.hacienda.gob.es/webinspire/documentos/Licencia.pdf. The generated `js/building-geodata.js` + `.bin.gz` and `js/building-parts-geodata.js` + `.bin.gz` are transformed to the local world frame and quantized for the simulation; they are not official Cadastre cartography and imply no endorsement by the Dirección General del Catastro. Download the raw ATOM archive outside the served web root (`--save /tmp/catastro-ponteareas.zip`); the raw archive is not committed to the repository.
- Woodland vegetation: © Ministerio para la Transición Ecológica y el Reto Demográfico (MITECO), Mapa Forestal de España 1:25.000 (MFE25), CC BY 4.0 (saved WFS response `data/mfe-ponteareas.json`).
- Roof imagery: © Instituto Geográfico Nacional (IGN), Plan Nacional de Ortofotografía Aérea (PNOA) máxima actualidad, CC BY 4.0, https://pnoa.ign.es/ (sampled over the Cadastre footprints via WMS `OI.OrthoimageCoverage` into `js/roof-geodata.js`).
- Geographic data: © OpenStreetMap contributors, available under the Open Database License (ODbL 1.0), https://www.openstreetmap.org/copyright. The committed building assets use Cadastre footprints/heights only; regenerate with `--osm` only if you accept the ODbL attribution/share-alike obligations for the combined data.
- Elevation: SRTM 1 arc-second tile `N42W009` (NASA/USGS, public domain), sampled by `tools/build-ponteareas-terrain.mjs`.
- The saved snapshot `data/osm-ponteareas.json` and OSM-derived geodata files retain the OpenStreetMap ODbL attribution.
