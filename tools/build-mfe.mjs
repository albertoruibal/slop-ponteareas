#!/usr/bin/env node
// tools/build-mfe.mjs — fetches the Spanish MFE25 (Mapa Forestal de España 1:25.000, IFN4) vegetation polygons
// from MITECO's public WFS and writes js/ponteareas-vegetation.js for the 3D tree scatter. No dependencies.
//
// usage:
//   node tools/build-mfe.mjs [options]
//
// options:
//   --input <file.json>       read a saved WFS GeoJSON instead of downloading
//   --save <file.json>        save the downloaded WFS GeoJSON
//   --bbox <south,west,north,east>  default 42.155,-8.541,42.193,-8.470
//   --origin <lat,lon>        default 42.17426,-8.50506
//   --bearing <degrees>       default 0
//   --out <file.js>           default js/ponteareas-vegetation.js
//   --help
//
// Data: © Ministerio para la Transición Ecológica y el Reto Demográfico (MITECO), CC BY 4.0.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFrame } from './build-osm.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WFS = 'https://iepnb.gob.es/geoserver/foto_fija_mfe/wfs';
const TYPENAME = 'foto_fija_mfe:ff_form_arbolada';

// Map MFE tree species names to the game's Galician tree species: 0 castiñeiro (sweet chestnut), 1 bidueiro
// (silver birch), 2 ameneiro / salgueiro (alder / willow, including other damp broadleaves), 3 eucalipto, 4 piñeiro
// (maritime / radiata pine), 5 carballo (oak and other broad-crowned native or invasive broadleaves). MFE lists up
// to three co-dominant species per tessela.
export function speciesIndex(name) {
  const n = String(name || '').toLowerCase();
  if (/eucalypt/.test(n)) return 3;
  if (/pinus|pine|piñeiro|pino/.test(n)) return 4;
  if (/castanea|castañ|castiñeir|chestnut/.test(n)) return 0;
  if (/betula|abedul|bidueir/.test(n)) return 1;
  if (/alnus|salix|sauce|aliso|ameneiro|salgueir|salgueira|riber|chopo|populus|freixo|fraxinus|pradairo|acer|platanus/.test(n)) return 2;
  if (/quercus|roble|carballo|encina|alcorno|sobreira|quejigo|robinia|acacia/.test(n)) return 5;
  return null;
}

export function kindForClass(descrClamfe, descrUso) {
  const c = String(descrClamfe || '').toLowerCase();
  const u = String(descrUso || '').toLowerCase();
  if (c === 'arbolado') return 'forest';
  if (c === 'arbolado ralo') return 'woodland';
  if (c === 'arbolado disperso') return 'scattered';
  if (/arbolad/.test(u) && !/desarbol/.test(u)) return 'woodland';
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
      } else if (prevIn) out.push(intersect(prev, cur));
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
  return Math.abs(a) * 0.5;
};

export function buildVegetation(geojson, opts) {
  const frame = createFrame({ lat: opts.origin[0], lon: opts.origin[1], bearing: opts.bearing });
  const [s, w, n, e] = opts.bbox;
  const corners = [frame.toWorld(w, s), frame.toWorld(e, s), frame.toWorld(w, n), frame.toWorld(e, n)];
  const rect = {
    minX: Math.min(...corners.map((c) => c[0])), maxX: Math.max(...corners.map((c) => c[0])),
    minZ: Math.min(...corners.map((c) => c[1])), maxZ: Math.max(...corners.map((c) => c[1]))
  };
  const q = (v) => Math.round(v * 10) / 10;
  const areas = [];
  for (const feature of geojson.features || []) {
    const p = feature.properties || {};
    const kind = kindForClass(p.descr_clamfe, p.descr_uso_pda);
    if (!kind) continue;
    const geom = feature.geometry;
    if (!geom) continue;
    const speciesNames = [p.nom_sp1, p.nom_sp2, p.nom_sp3].filter(Boolean);
    const mapped = [...new Set(speciesNames.map(speciesIndex).filter((v) => v != null))];
    if (!mapped.length) {
      const desc = String(p.descr_forarb || '');
      const fallback = speciesIndex(desc);
      if (fallback != null) mapped.push(fallback);
    }
    const species = mapped[0] ?? 4;
    const species2 = mapped.length > 1 ? mapped[1] : null;
    const cover = Number.isFinite(Number(p.nm_fccarb)) ? Number(p.nm_fccarb) : 0;
    const polygons = geom.type === 'Polygon' ? [geom.coordinates]
      : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    for (const polygon of polygons) {
      if (!polygon.length) continue;
      const project = (ring) => ring.map(([lon, lat]) => { const [x, z] = frame.toWorld(lon, lat); return [x, z]; });
      let outer = clipRing(project(polygon[0]), rect);
      if (outer.length < 3) continue;
      const cleaned = [];
      for (const pt of outer) {
        const last = cleaned[cleaned.length - 1];
        if (!last || Math.hypot(pt[0] - last[0], pt[1] - last[1]) > 0.05) cleaned.push(pt);
      }
      if (cleaned.length > 1 && Math.hypot(cleaned[0][0] - cleaned[cleaned.length - 1][0], cleaned[0][1] - cleaned[cleaned.length - 1][1]) < 0.05) cleaned.pop();
      if (cleaned.length < 3 || ringArea(cleaned) < 25) continue;
      const holes = [];
      for (let h = 1; h < polygon.length; h++) {
        let hole = clipRing(project(polygon[h]), rect);
        if (hole.length < 3 || ringArea(hole) < 4) continue;
        holes.push(hole.flatMap(([x, z]) => [q(x), q(z)]));
      }
      areas.push({
        kind, species, ...(species2 != null ? { species2 } : {}),
        cover, name: p.descr_forarb || p.descr_clamfe || '',
        ring: cleaned.flatMap(([x, z]) => [q(x), q(z)]),
        ...(holes.length ? { holes } : {})
      });
    }
  }
  return areas;
}

export function parseArgs(argv) {
  const opts = {
    out: path.join(ROOT, 'js/ponteareas-vegetation.js'),
    bbox: [42.155, -8.541, 42.193, -8.470],
    origin: [42.17426, -8.50506],
    bearing: 0
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => {
      if (++i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--input') opts.input = path.resolve(next());
    else if (a === '--save') opts.save = path.resolve(next());
    else if (a === '--out') opts.out = path.resolve(next());
    else if (a === '--bbox') opts.bbox = next().split(',').map(Number);
    else if (a === '--origin') opts.origin = next().split(',').map(Number);
    else if (a === '--bearing') opts.bearing = Number(next());
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (opts.help) return opts;
  if (!Array.isArray(opts.bbox) || opts.bbox.length !== 4 || opts.bbox.some((v) => !Number.isFinite(v))) throw new Error('--bbox expects south,west,north,east');
  if (!Array.isArray(opts.origin) || opts.origin.length !== 2 || opts.origin.some((v) => !Number.isFinite(v))) throw new Error('--origin expects lat,lon');
  if (!Number.isFinite(opts.bearing)) throw new Error('--bearing expects degrees');
  return opts;
}

async function download(opts) {
  const url = new URL(WFS);
  url.searchParams.set('service', 'WFS');
  url.searchParams.set('version', '2.0.0');
  url.searchParams.set('request', 'GetFeature');
  url.searchParams.set('typeNames', TYPENAME);
  url.searchParams.set('outputFormat', 'application/json');
  url.searchParams.set('SRSNAME', 'EPSG:4326');
  url.searchParams.set('BBOX', `${opts.bbox[1]},${opts.bbox[0]},${opts.bbox[3]},${opts.bbox[2]},EPSG:4326`);
  const res = await fetch(url, { headers: { 'User-Agent': 'slop-city-builder/1.0 (three.js city sim)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) {
    console.error(`${err.message}\nRun with --help for usage.`);
    process.exit(1);
  }
  if (opts.help) {
    const head = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l) => l.startsWith('//'));
    console.log(head.map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  let text;
  if (opts.input) text = fs.readFileSync(opts.input, 'utf8');
  else {
    const buf = await download(opts);
    if (opts.save) { fs.mkdirSync(path.dirname(opts.save), { recursive: true }); fs.writeFileSync(opts.save, buf); }
    text = buf.toString('utf8');
  }
  const geojson = JSON.parse(text);
  const areas = buildVegetation(geojson, opts);
  const lines = [
    '// Generated from MFE25 (Mapa Forestal de España 1:25.000, IFN4) WFS.',
    '// © Ministerio para la Transición Ecológica y el Reto Demográfico (MITECO), CC BY 4.0 — https://www.miteco.gob.es/',
    `export const MFE_AREAS = ${JSON.stringify(areas)};`,
    ''
  ];
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, lines.join('\n'));
  const counts = {};
  for (const a of areas) counts[a.kind] = (counts[a.kind] || 0) + 1;
  console.log(`[mfe] wrote ${path.relative(ROOT, opts.out)}: ${areas.length} vegetation polygons (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(`[mfe] ${err.message}`); process.exit(1); });
}
