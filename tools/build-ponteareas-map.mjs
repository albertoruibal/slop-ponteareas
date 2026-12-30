import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrame } from './build-osm.mjs';

// Generates js/ponteareas-map.js from a saved Overpass response (data/osm-ponteareas.json):
// land-cover polygons for the 2D map (parks, built-up areas, farmland) and vegetation areas for the 3D trees,
// clipped to the OSM bbox.
// Usage: node tools/build-ponteareas-map.mjs [--input file] [--out file] [--origin lat,lon] [--bearing deg] [--bbox s,w,n,e]

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PARK_LEISURE = new Set([
  'park', 'garden', 'playground', 'pitch', 'stadium', 'sports_centre', 'sports_hall', 'horse_riding',
  'recreation_ground', 'nature_reserve', 'golf_course'
]);
const PARK_LANDUSE = new Set([
  'forest', 'grass', 'meadow', 'recreation_ground', 'cemetery', 'village_green', 'allotments', 'greenfield',
  'flowerbed'
]);
const PARK_NATURAL = new Set(['wood', 'scrub', 'heath', 'grassland', 'wetland']);
const FARM_LANDUSE = new Set(['farmland', 'vineyard', 'orchard']);
const BUILT_LANDUSE = new Set([
  'residential', 'retail', 'industrial', 'commercial', 'religious', 'education', 'farmyard', 'brownfield',
  'construction', 'landfill', 'military'
]);

function parseArgs(argv) {
  const opts = {
    input: path.join(ROOT, 'data/osm-ponteareas.json'),
    out: path.join(ROOT, 'js/ponteareas-map.js'),
    origin: [42.17426, -8.50506],
    bearing: 0,
    bbox: [42.155, -8.541, 42.193, -8.470]
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (++i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--input') opts.input = path.resolve(next());
    else if (a === '--out') opts.out = path.resolve(next());
    else if (a === '--origin') opts.origin = next().split(',').map(Number);
    else if (a === '--bearing') opts.bearing = Number(next());
    else if (a === '--bbox') opts.bbox = next().split(',').map(Number);
    else if (a === '--help' || a === '-h') {
      console.log('usage: node tools/build-ponteareas-map.mjs [--input file] [--out file] [--origin lat,lon] [--bearing deg] [--bbox south,west,north,east]');
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

function classify(tags) {
  const lu = tags.landuse, le = tags.leisure, na = tags.natural;
  if (le === 'swimming_pool' || na === 'water' || tags.water) return null;
  if (le && PARK_LEISURE.has(le)) return 'park';
  if (lu && PARK_LANDUSE.has(lu)) return 'park';
  if (na && PARK_NATURAL.has(na)) return 'park';
  if (lu && FARM_LANDUSE.has(lu)) return 'farm';
  if (lu && BUILT_LANDUSE.has(lu)) return 'built';
  return null;
}

// Tree scatter class for green areas: dense woodland, open parkland, or sparse meadow. Sports pitches, playgrounds,
// flowerbeds and allotments stay clear of trees.
const FOREST_LANDUSE = new Set(['forest']);
const FOREST_NATURAL = new Set(['wood', 'scrub']);
const MEADOW_LANDUSE = new Set(['grass', 'meadow', 'village_green', 'greenfield']);
const MEADOW_NATURAL = new Set(['grassland', 'heath', 'wetland']);
const PARK_LEISURE_VEG = new Set(['park', 'garden', 'recreation_ground', 'nature_reserve']);
function vegetationKind(tags) {
  const lu = tags.landuse, le = tags.leisure, na = tags.natural;
  if (le === 'swimming_pool' || na === 'water' || tags.water) return null;
  if (FOREST_LANDUSE.has(lu) || FOREST_NATURAL.has(na)) return 'forest';
  if (PARK_LEISURE_VEG.has(le) || lu === 'cemetery' || lu === 'recreation_ground') return 'park';
  if (MEADOW_LANDUSE.has(lu) || MEADOW_NATURAL.has(na)) return 'meadow';
  return null;
}

function clipRing(ring, rect) {
  const edges = [
    [(p) => p[0] >= rect.minX, (a, b) => [rect.minX, a[1] + (b[1] - a[1]) * (rect.minX - a[0]) / (b[0] - a[0])]],
    [(p) => p[0] <= rect.maxX, (a, b) => [rect.maxX, a[1] + (b[1] - a[1]) * (rect.maxX - a[0]) / (b[0] - a[0])]],
    [(p) => p[1] >= rect.minZ, (a, b) => [a[0] + (b[0] - a[0]) * (rect.minZ - a[1]) / (b[1] - a[1]), rect.minZ]],
    [(p) => p[1] <= rect.maxZ, (a, b) => [a[0] + (b[0] - a[0]) * (rect.maxZ - a[1]) / (b[1] - a[1]), rect.maxZ]]
  ];
  let pts = ring;
  for (const [inside, intersect] of edges) {
    if (!pts.length) break;
    const out = [];
    let prev = pts[pts.length - 1];
    let prevIn = inside(prev);
    for (const cur of pts) {
      const curIn = inside(cur);
      if (curIn) {
        if (!prevIn) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect(prev, cur));
      }
      prev = cur;
      prevIn = curIn;
    }
    pts = out;
  }
  return pts;
}

const ringArea = (pts) => {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return a * 0.5;
};

function build(osm, opts) {
  const frame = createFrame({ lat: opts.origin[0], lon: opts.origin[1], bearing: opts.bearing });
  const [s, w, n, e] = opts.bbox;
  const corners = [frame.toWorld(w, s), frame.toWorld(e, s), frame.toWorld(w, n), frame.toWorld(e, n)];
  const rect = {
    minX: Math.min(...corners.map((c) => c[0])), maxX: Math.max(...corners.map((c) => c[0])),
    minZ: Math.min(...corners.map((c) => c[1])), maxZ: Math.max(...corners.map((c) => c[1]))
  };
  const q = (v) => Math.round(v * 10) / 10;
  const layers = { park: [], built: [], farm: [], treeAreas: [] };
  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const tags = el.tags || {};
    const kind = classify(tags);
    if (!kind) continue;
    let ring = [];
    for (const g of el.geometry) {
      const [x, z] = frame.toWorld(g.lon, g.lat);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      ring.push([x, z]);
    }
    if (ring.length < 3) continue;
    const first = ring[0], last = ring[ring.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.05) ring.pop();
    ring = clipRing(ring, rect);
    if (ring.length < 3) continue;
    const cleaned = [];
    for (const p of ring) {
      const lastP = cleaned[cleaned.length - 1];
      if (!lastP || Math.hypot(p[0] - lastP[0], p[1] - lastP[1]) > 0.05) cleaned.push(p);
    }
    if (cleaned.length < 3 || Math.abs(ringArea(cleaned)) < 4) continue;
    const flat = cleaned.flatMap(([x, z]) => [q(x), q(z)]);
    layers[kind].push(flat);
    const vegetation = kind === 'park' ? vegetationKind(tags) : null;
    if (vegetation) layers.treeAreas.push({ kind: vegetation, ring: flat });
  }
  return layers;
}

const opts = parseArgs(process.argv.slice(2));
const osm = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
const layers = build(osm, opts);
const lines = [
  '// Generated from data/osm-ponteareas.json (© OpenStreetMap contributors, ODbL 1.0).',
  '// Map land-cover polygons in the Ponteareas world frame (metres; origin 42.17426,-8.50506, bearing 0).',
  `export const PARK_POLYGONS = ${JSON.stringify(layers.park)};`,
  `export const BUILT_POLYGONS = ${JSON.stringify(layers.built)};`,
  `export const FARM_POLYGONS = ${JSON.stringify(layers.farm)};`,
  '// Vegetation areas for the 3D tree scatter: dense forest/woodland, parkland and sparse meadows.',
  `export const TREE_AREAS = ${JSON.stringify(layers.treeAreas)};`,
  ''
];
fs.writeFileSync(opts.out, lines.join('\n'));
console.log(`wrote ${path.relative(ROOT, opts.out)}: ${layers.park.length} park, ${layers.built.length} built, ${layers.farm.length} farm, ${layers.treeAreas.length} vegetation polygons`);
