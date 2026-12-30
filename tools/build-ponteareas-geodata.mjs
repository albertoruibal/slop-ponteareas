import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrame } from './build-osm.mjs';

// Generates js/ponteareas-geodata.js from a saved Overpass response (data/osm-ponteareas.json).
// Usage: node tools/build-ponteareas-geodata.mjs [--input file] [--out file] [--origin lat,lon] [--bearing deg]

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROAD_CLASSES = new Set([
  'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'pedestrian', 'service'
]);
const WIDTH_BY_CLASS = {
  trunk: 12, trunk_link: 7, primary: 10, primary_link: 7, secondary: 9, secondary_link: 7,
  tertiary: 8, tertiary_link: 7, unclassified: 6.5, residential: 6, living_street: 5.5, pedestrian: 5, service: 5
};
const HIGHWAY_CLASSES = new Set(['trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link']);
const CITY_LANDUSE = new Set(['residential']);

function parseArgs(argv) {
  const opts = {
    input: path.join(ROOT, 'data/osm-ponteareas.json'),
    out: path.join(ROOT, 'js/ponteareas-geodata.js'),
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
      console.log('usage: node tools/build-ponteareas-geodata.mjs [--input file] [--out file] [--origin lat,lon] [--bearing deg] [--bbox south,west,north,east]');
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

const parseNumber = (value) => {
  const match = /([0-9]+(?:\.[0-9]+)?)/.exec(String(value ?? ''));
  return match ? Number(match[1]) : null;
};

function widthFor(tags, cls) {
  const def = WIDTH_BY_CLASS[cls] ?? 6;
  if (tags.width) {
    let w = parseNumber(tags.width);
    if (w != null && /ft|'/.test(String(tags.width))) w *= 0.3048;
    if (w != null && w >= 2 && w <= 40) return Math.round(w * 10) / 10;
  }
  const lanes = parseNumber(tags.lanes);
  if (lanes && lanes >= 1 && lanes <= 8) {
    return Math.round(Math.min(def * 1.6, Math.max(def * 0.8, lanes * 3.0 + 0.8)) * 10) / 10;
  }
  return def;
}

function lanesFor(tags, cls, dir) {
  const n = parseNumber(tags.lanes);
  if (n && n >= 1 && n <= 8) return Math.round(n);
  if (dir) return 1;
  return 2;
}

function directionFor(tags) {
  const oneway = String(tags.oneway ?? '').toLowerCase();
  if (['yes', 'true', '1'].includes(oneway) || tags.junction === 'roundabout') return 1;
  if (['-1', 'reverse'].includes(oneway)) return -1;
  return 0;
}

function pointInFlatRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1];
    const xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function clipSegment(a, b, rect) {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const p = [-dx, dx, -dz, dz];
  const q = [a[0] - rect.minX, rect.maxX - a[0], a[1] - rect.minZ, rect.maxZ - a[1]];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    [a[0] + dx * t0, a[1] + dz * t0],
    [a[0] + dx * t1, a[1] + dz * t1]
  ];
}

function clipPolyline(pts, rect) {
  const pieces = [];
  let current = [];
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
  for (let i = 0; i + 1 < pts.length; i++) {
    const clipped = clipSegment(pts[i], pts[i + 1], rect);
    if (!clipped) {
      if (current.length >= 2) pieces.push(current);
      current = [];
      continue;
    }
    const [start, end] = clipped;
    if (current.length && same(current[current.length - 1], start)) current.push(end);
    else {
      if (current.length >= 2) pieces.push(current);
      current = [start, end];
    }
  }
  if (current.length >= 2) pieces.push(current);
  return pieces;
}

function build(osm, opts) {
  const frame = createFrame({ lat: opts.origin[0], lon: opts.origin[1], bearing: opts.bearing });
  const [s, w, n, e] = opts.bbox;
  const corners = [frame.toWorld(w, s), frame.toWorld(e, s), frame.toWorld(w, n), frame.toWorld(e, n)];
  const rect = {
    minX: Math.min(...corners.map((c) => c[0])), maxX: Math.max(...corners.map((c) => c[0])),
    minZ: Math.min(...corners.map((c) => c[1])), maxZ: Math.max(...corners.map((c) => c[1]))
  };
  const q = (v) => Math.round(v * 10) / 10;

  // Built-up town footprint: residential landuse polygons. Roads outside them are countryside roads and carry
  // no sidewalks; sidewalks inside a polygon are clipped to its bounds at render time.
  const cityPolygons = [];
  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 3) continue;
    const tags = el.tags || {};
    if (!CITY_LANDUSE.has(tags.landuse)) continue;
    const ring = [];
    for (const g of el.geometry) {
      const [x, z] = frame.toWorld(g.lon, g.lat);
      if (Number.isFinite(x) && Number.isFinite(z)) ring.push([q(x), q(z)]);
    }
    if (ring.length >= 3) cityPolygons.push(ring.flat());
  }
  const inCity = (x, z) => cityPolygons.some((ring) => pointInFlatRing(x, z, ring));
  const polylineInCity = (pts) => {
    if (!cityPolygons.length) return true;
    let total = 0, inside = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const len = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      total += len;
      if (inCity((pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2)) inside += len;
    }
    return total > 0 && inside > 0;
  };

  const ways = [];
  for (const e of osm.elements) {
    if (e.type !== 'way' || !e.geometry || e.geometry.length < 2) continue;
    const tags = e.tags || {};
    const cls = tags.highway;
    if (!ROAD_CLASSES.has(cls) || tags.area === 'yes') continue;
    const rawPts = [];
    for (const g of e.geometry) {
      const [x, z] = frame.toWorld(g.lon, g.lat);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      rawPts.push([q(x), q(z)]);
    }
    if (rawPts.length < 2) continue;
    const dir = directionFor(tags);
    const width = widthFor(tags, cls);
    const lanes = lanesFor(tags, cls, dir);
    const name = tags.name || `Unnamed ${cls.replace('_', ' ')}`;
    for (const clipped of clipPolyline(rawPts, rect)) {
      const pts = [];
      for (const p of clipped) {
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.05) pts.push([q(p[0]), q(p[1])]);
      }
      if (pts.length >= 2) ways.push({ id: e.id, tags, cls, pts, dir, width, lanes, name,
        roundabout: tags.junction === 'roundabout', inCity: polylineInCity(pts) });
    }
  }

  // Shared vertices (same OSM node reused by several ways) split ways into links; endpoints are always nodes.
  const key = ([x, z]) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
  const keyWays = new Map();
  ways.forEach((w, wi) => {
    for (const p of w.pts) {
      const k = key(p);
      let s = keyWays.get(k);
      if (!s) keyWays.set(k, (s = new Set()));
      s.add(wi);
    }
  });
  const isShared = (p) => (keyWays.get(key(p))?.size ?? 0) > 1;

  const nodes = [];
  const nodeCells = new Map();
  const CELL = 1.25;
  const nodeAt = (x, z) => {
    const ix = Math.floor(x / CELL), iz = Math.floor(z / CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const id of nodeCells.get(`${ix + dx},${iz + dz}`) || []) {
          if (Math.hypot(nodes[id][0] - x, nodes[id][1] - z) <= 1.2) return id;
        }
      }
    }
    const id = nodes.length;
    nodes.push([x, z]);
    const k = `${ix},${iz}`;
    if (!nodeCells.has(k)) nodeCells.set(k, []);
    nodeCells.get(k).push(id);
    return id;
  };

  const names = [];
  const nameIds = new Map();
  const nameId = (name) => {
    if (!nameIds.has(name)) {
      nameIds.set(name, names.length);
      names.push(name);
    }
    return nameIds.get(name);
  };

  // Bridges are kept apart from the drivable graph so footbridges and arch bridges can be modelled and drawn
  // without turning them into asphalt carriageways. Geometry is the surveyed OSM centreline in world metres.
  const bridges = [];
  for (const e of osm.elements) {
    if (e.type !== 'way' || !e.geometry || e.geometry.length < 2) continue;
    const tags = e.tags || {};
    if (!tags.bridge || tags.bridge === 'no' || tags.area === 'yes') continue;
    const pts = [];
    for (const g of e.geometry) {
      const [x, z] = frame.toWorld(g.lon, g.lat);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      pts.push([q(x), q(z)]);
    }
    if (pts.length < 2) continue;
    const cls = tags.highway || 'bridge';
    const isPath = cls === 'footway' || cls === 'path' || cls === 'cycleway';
    const width = tags.width ? widthFor(tags, cls)
      : isPath ? 4.8
      : WIDTH_BY_CLASS[cls] != null ? widthFor(tags, cls)
      : 7;
    bridges.push({
      id: e.id,
      name: tags.name || tags.ref || '',
      altName: tags.alt_name || '',
      ref: tags.ref || '',
      highway: cls,
      surface: tags.surface || '',
      bridge: tags.bridge,
      width,
      pts: pts.flatMap(([x, z]) => [q(x), q(z)])
    });
  }

  const links = [];
  const roads = [];
  for (const w of ways) {
    const pts = w.pts;
    const ni = nameId(w.name);
    roads.push([w.name, w.width, w.dir === 1 ? 1 : w.dir === -1 ? -1 : 0, w.lanes,
      HIGHWAY_CLASSES.has(w.cls) ? 1 : 0, pts.flatMap(([x, z]) => [q(x), q(z)]),
      w.roundabout ? 1 : 0, w.inCity ? 1 : 0]);
    const splits = [];
    for (let i = 0; i < pts.length; i++) {
      if (i === 0 || i === pts.length - 1 || isShared(pts[i])) splits.push({ i, id: nodeAt(pts[i][0], pts[i][1]) });
    }
    // A closed loop with only one node splits into two arcs.
    if (splits.length === 2 && splits[0].id === splits[1].id && pts.length >= 4) {
      const mid = Math.floor(pts.length / 2);
      splits.splice(1, 0, { i: mid, id: nodeAt(pts[mid][0], pts[mid][1]) });
    }
    for (let s = 0; s + 1 < splits.length; s++) {
      const a = splits[s], b = splits[s + 1];
      if (a.i === b.i || a.id === b.id && b.i - a.i < 2) continue;
      const inner = [];
      for (let k = a.i + 1; k < b.i; k++) inner.push(q(pts[k][0]), q(pts[k][1]));
      if (a.id === b.id && !inner.length) continue;
      links.push([a.id, b.id, ni, w.width, w.lanes, w.dir, inner]);
    }
  }

  // Keep only nodes used by links and renumber compactly.
  const used = new Map();
  const outNodes = [];
  const nodeMap = (id) => {
    if (!used.has(id)) {
      used.set(id, outNodes.length / 2);
      outNodes.push(q(nodes[id][0]), q(nodes[id][1]));
    }
    return used.get(id);
  };
  const outLinks = links.map(([a, b, n, w, lanes, dir, inner]) =>
    [nodeMap(a), nodeMap(b), n, w, lanes, dir, inner]);

  const stats = {
    ways: ways.length,
    nodes: outNodes.length / 2,
    links: outLinks.length,
    named: ways.filter((w) => !w.name.startsWith('Unnamed ')).length,
    cityRoads: ways.filter((w) => w.inCity).length,
    bridges: bridges.length
  };
  console.log(`[ponteareas-geodata] ${stats.ways} ways, ${stats.nodes} nodes, ${stats.links} links, ${stats.named} named, ${stats.cityRoads} city roads, ${stats.bridges} bridges`);

  return {
    version: 1,
    frame: {
      bearingDeg: opts.bearing,
      origin: `${opts.origin[0]}, ${opts.origin[1]}`,
      units: 'm'
    },
    roads,
    bridges,
    cityPolygons,
    roadGraph: { nodes: outNodes, links: outLinks, names },
    stats
  };
}

const opts = parseArgs(process.argv.slice(2));
const osm = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
const GEO = build(osm, opts);
const out = `// Generated by tools/build-ponteareas-geodata.mjs from ${path.relative(ROOT, opts.input)}.\n` +
  `// © OpenStreetMap contributors, ODbL 1.0. Ponteareas road centrelines in the world frame (metres, bearing ${opts.bearing}°).\n` +
  `export const GEO = ${JSON.stringify(GEO)};\n`;
fs.mkdirSync(path.dirname(opts.out), { recursive: true });
fs.writeFileSync(opts.out, out);
console.log(`[ponteareas-geodata] wrote ${path.relative(ROOT, opts.out)} (${out.length} bytes)`);
