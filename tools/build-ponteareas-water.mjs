import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrame } from './build-osm.mjs';

// Generates js/ponteareas-water.js from a saved Overpass response (data/osm-ponteareas.json):
// natural=water polygons (ponds, rivers) and river/stream centrelines, including waterway relation members.
// Usage: node tools/build-ponteareas-water.mjs [--input file] [--out file] [--origin lat,lon] [--bearing deg] [--bbox s,w,n,e]

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = {
    input: path.join(ROOT, 'data/osm-ponteareas.json'),
    out: path.join(ROOT, 'js/ponteareas-water.js'),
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
      console.log('usage: node tools/build-ponteareas-water.mjs [--input file] [--out file] [--origin lat,lon] [--bearing deg] [--bbox south,west,north,east]');
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

function build(osm, opts) {
  const frame = createFrame({ lat: opts.origin[0], lon: opts.origin[1], bearing: opts.bearing });
  const q = (v) => Math.round(v * 2) / 2;
  const project = (geometry) => geometry
    .map((g) => frame.toWorld(g.lon, g.lat))
    .filter(([x, z]) => Number.isFinite(x) && Number.isFinite(z))
    .map(([x, z]) => [q(x), q(z)]);

  const polygons = [];
  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const tags = el.tags || {};
    if (tags.natural !== 'water' || tags.water === 'wastewater') continue;
    const pts = project(el.geometry);
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (pts.length >= 3) polygons.push(pts);
  }

  const lines = [];
  const seen = new Set();
  const addLine = (el, relationKind, relationName) => {
    if (!el.geometry || el.geometry.length < 2) return;
    const tags = el.tags || {};
    const kind = tags.waterway === 'river' || relationKind === 'river' ? 'river' : 'stream';
    const pts = project(el.geometry);
    if (pts.length < 2) return;
    lines.push({ name: tags.name || relationName || '', kind, pts });
  };
  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.geometry) continue;
    const tags = el.tags || {};
    if (tags.waterway !== 'river' && tags.waterway !== 'stream') continue;
    addLine(el, tags.waterway, tags.name || '');
    seen.add(el.id);
  }
  const wayById = new Map(osm.elements.filter((e) => e.type === 'way').map((e) => [e.id, e]));
  for (const rel of osm.elements) {
    if (rel.type !== 'relation' || !rel.members) continue;
    const tags = rel.tags || {};
    if (tags.type !== 'waterway' && !tags.waterway) continue;
    const relationKind = tags.waterway === 'river' ? 'river' : 'stream';
    for (const member of rel.members) {
      if (member.type !== 'way') continue;
      const way = member.geometry && member.geometry.length ? member : wayById.get(member.ref);
      if (!way || seen.has(way.id ?? member.ref)) continue;
      seen.add(way.id ?? member.ref);
      addLine(way, relationKind, tags.name || '');
    }
  }

  return { polygons: polygons.map((pts) => pts.map(([x, z]) => [x, z])), lines };
}

const opts = parseArgs(process.argv.slice(2));
const osm = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
const { polygons, lines } = build(osm, opts);
const out = [
  '// Generated from data/osm-ponteareas.json (© OpenStreetMap contributors, ODbL 1.0).',
  `// Water polygons (natural=water) and river/stream centrelines in the Ponteareas world frame (metres; origin ${opts.origin[0]},${opts.origin[1]}).`,
  `export const WATER_POLYGONS = ${JSON.stringify(polygons)};`,
  `export const WATER_LINES = ${JSON.stringify(lines)};`,
  ''
].join('\n');
fs.mkdirSync(path.dirname(opts.out), { recursive: true });
fs.writeFileSync(opts.out, out);
console.log(`wrote ${path.relative(ROOT, opts.out)}: ${polygons.length} water polygons, ${lines.length} water lines`);
