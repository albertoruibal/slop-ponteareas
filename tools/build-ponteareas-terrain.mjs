import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createFrame } from './build-osm.mjs';

// Builds js/ponteareas-terrain-data.js from a SRTM 1 arc-second .hgt (or .hgt.gz) tile.
// Usage:
//   node tools/build-ponteareas-terrain.mjs --input /tmp/N42W009.hgt.gz
//   node tools/build-ponteareas-terrain.mjs            # downloads the N42W009 tile from the AWS terrain-tile mirror
// Options: --input file, --out file, --origin lat,lon, --bearing deg, --bbox s,w,n,e, --margin metres,
//          --cols N, --rows N, --reference lat,lon

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi/N42/N42W009.hgt.gz';

function parseArgs(argv) {
  const opts = {
    input: null,
    out: path.join(ROOT, 'js/ponteareas-terrain-data.js'),
    origin: [42.17426, -8.50506],
    bearing: 0,
    bbox: [42.155, -8.541, 42.193, -8.470],
    margin: 1000,
    cols: 257,
    rows: 205,
    reference: [42.17426, -8.50506]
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
    else if (a === '--margin') opts.margin = Number(next());
    else if (a === '--cols') opts.cols = Number(next());
    else if (a === '--rows') opts.rows = Number(next());
    else if (a === '--reference') opts.reference = next().split(',').map(Number);
    else if (a === '--help' || a === '-h') {
      console.log('usage: node tools/build-ponteareas-terrain.mjs [--input tile.hgt[.gz]] [--out file] [--origin lat,lon] [--bearing deg] [--bbox s,w,n,e] [--margin m] [--cols N] [--rows N] [--reference lat,lon]');
      process.exit(0);
    } else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

function readTile(input) {
  let bytes = fs.readFileSync(input);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes);
  const side = Math.round(Math.sqrt(bytes.length / 2));
  if (side * side * 2 !== bytes.length) throw new Error(`Not a square SRTM .hgt tile: ${bytes.length} bytes`);
  if (side !== 3601 && side !== 1201) throw new Error(`Unsupported SRTM tile size: ${side}x${side}`);
  return { side, bytes };
}


async function loadTileFor(input, lat, lon) {
  if (input) return readTile(input);
  const name = tileNameFor(lat, lon);
  const ns = name.slice(0, 3), ew = name.slice(3);
  const url = DEFAULT_URL.replace('/N42/N42W009', `/${ns}/${name}`);
  console.log(`downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Elevation tile download failed: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return readTileBuffer(zlib.gunzipSync(bytes));
  return readTileBuffer(bytes);
}

function readTileBuffer(bytes) {
  const side = Math.round(Math.sqrt(bytes.length / 2));
  if (side * side * 2 !== bytes.length) throw new Error(`Not a square SRTM .hgt tile: ${bytes.length} bytes`);
  return { side, bytes };
}

// Tile georeference from its name: N42W009 spans lat 42..43, lon -9..-8.
function tileOrigin(name) {
  const m = /^([NS])(\d{2})([EW])(\d{3})$/.exec(name);
  if (!m) throw new Error(`Cannot parse SRTM tile name ${name}`);
  const lat = Number(m[2]) * (m[1] === 'N' ? 1 : -1);
  const lon = Number(m[4]) * (m[3] === 'E' ? 1 : -1);
  return { south: lat, north: lat + 1, west: lon, east: lon + 1 };
}

function tileName(lat, lon) {
  const latS = Math.floor(lat), lonW = Math.floor(lon);
  const ns = latS >= 0 ? 'N' : 'S', ew = lonW < 0 ? 'W' : 'E';
  return `${ns}${String(Math.abs(latS)).padStart(2, '0')}${ew}${String(Math.abs(lonW)).padStart(3, '0')}`;
}

function sampleTile(tile, tileGeo, lat, lon) {
  const { side, bytes } = tile;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const max = side - 1;
  const rowF = (tileGeo.north - lat) / (tileGeo.north - tileGeo.south) * max;
  const colF = (lon - tileGeo.west) / (tileGeo.east - tileGeo.west) * max;
  const r0 = Math.max(0, Math.min(max - 1, Math.floor(rowF)));
  const c0 = Math.max(0, Math.min(max - 1, Math.floor(colF)));
  const r1 = Math.min(max, r0 + 1), c1 = Math.min(max, c0 + 1);
  const tr = Math.max(0, Math.min(1, rowF - r0)), tc = Math.max(0, Math.min(1, colF - c0));
  const at = (r, c) => {
    const v = view.getInt16((r * side + c) * 2, false);
    return v === -32768 ? null : v;
  };
  const h00 = at(r0, c0), h10 = at(r0, c1), h01 = at(r1, c0), h11 = at(r1, c1);
  if (h00 == null || h10 == null || h01 == null || h11 == null) return null;
  return (h00 * (1 - tc) + h10 * tc) * (1 - tr) + (h01 * (1 - tc) + h11 * tc) * tr;
}

async function build(opts) {
  const frame = createFrame({ lat: opts.origin[0], lon: opts.origin[1], bearing: opts.bearing });
  const [s, w, n, e] = opts.bbox;
  const corners = [frame.toWorld(w, s), frame.toWorld(e, s), frame.toWorld(w, n), frame.toWorld(e, n)];
  const minX = Math.min(...corners.map((c) => c[0])) - opts.margin;
  const maxX = Math.max(...corners.map((c) => c[0])) + opts.margin;
  const minZ = Math.min(...corners.map((c) => c[1])) - opts.margin;
  const maxZ = Math.max(...corners.map((c) => c[1])) + opts.margin;
  const cols = opts.cols, rows = opts.rows;
  if (!(cols >= 2 && rows >= 2)) throw new Error('--cols/--rows must be at least 2');
  if (maxX <= minX || maxZ <= minZ) throw new Error('Empty terrain bounds');

  // Inverse of createFrame for sampling world grid points back to lat/lon.
  const A = 6378137.0, E2 = 6.69437999014e-3;
  const phi = (opts.origin[0] * Math.PI) / 180, sp = Math.sin(phi);
  const kx = (Math.PI / 180) * (A / Math.sqrt(1 - E2 * sp * sp)) * Math.cos(phi);
  const ky = (Math.PI / 180) * ((A * (1 - E2)) / Math.pow(1 - E2 * sp * sp, 1.5));
  const theta = (opts.bearing * Math.PI) / 180, c = Math.cos(theta), sn = Math.sin(theta);
  const toLatLon = (x, z) => {
    const e0 = x * c + (-z) * sn;
    const n0 = -x * sn + (-z) * c;
    return [opts.origin[0] + n0 / ky, opts.origin[1] + e0 / kx];
  };

  // Reference elevation (terrain is stored relative to this point so spawn stays near y = 0).
  const refName = tileName(opts.reference[0], opts.reference[1]);
  const refTile = await loadTileFor(opts.input, opts.reference[0], opts.reference[1]);
  const refGeo = tileOrigin(refName);
  const referenceElevation = sampleTile(refTile, refGeo, opts.reference[0], opts.reference[1]);
  if (referenceElevation == null) throw new Error('No elevation at reference point');

  const heights = new Int16Array(cols * rows);
  const tiles = new Map();
  let min = Infinity, max = -Infinity, missing = 0;
  for (let r = 0; r < rows; r++) {
    const z = minZ + (maxZ - minZ) * (r / (rows - 1));
    for (let col = 0; col < cols; col++) {
      const x = minX + (maxX - minX) * (col / (cols - 1));
      const [lat, lon] = toLatLon(x, z);
      const name = tileName(lat, lon);
      let entry = tiles.get(name);
      if (!entry) {
        const tile = await loadTileFor(opts.input, lat, lon);
        entry = { tile, geo: tileOrigin(name) };
        tiles.set(name, entry);
      }
      let h = sampleTile(entry.tile, entry.geo, lat, lon);
      if (h == null) { missing++; h = referenceElevation; }
      const rel = h - referenceElevation;
      min = Math.min(min, rel);
      max = Math.max(max, rel);
      heights[r * cols + col] = Math.max(-32767, Math.min(32767, Math.round(rel * 10)));
    }
  }
  return {
    cols, rows, minX, maxX, minZ, maxZ,
    cellX: (maxX - minX) / (cols - 1), cellZ: (maxZ - minZ) / (rows - 1),
    referenceElevation, min, max, missing, heights
  };
}

const opts = parseArgs(process.argv.slice(2));
const grid = await build(opts);
const bytes = Buffer.alloc(grid.heights.length * 2);
for (let i = 0; i < grid.heights.length; i++) bytes.writeInt16LE(grid.heights[i], i * 2);
const b64 = bytes.toString('base64');
const lines = [
  '// Generated by tools/build-ponteareas-terrain.mjs; do not edit.',
  '// Elevation: SRTM 1 arc-second tile N42W009 (NASA/USGS, public domain).',
  `// Heights are decimetres relative to ${opts.reference[0]},${opts.reference[1]} (SRTM elevation ${grid.referenceElevation.toFixed(1)} m).`,
  `// Grid ${grid.cols} x ${grid.rows} over x ${grid.minX.toFixed(1)}..${grid.maxX.toFixed(1)}, z ${grid.minZ.toFixed(1)}..${grid.maxZ.toFixed(1)}.`,
  `export const TERRAIN_META = ${JSON.stringify({
    cols: grid.cols, rows: grid.rows,
    minX: grid.minX, maxX: grid.maxX, minZ: grid.minZ, maxZ: grid.maxZ,
    referenceElevation: grid.referenceElevation
  })};`,
  `export const TERRAIN_HEIGHTS_B64 = '${b64}';`,
  ''
];
fs.writeFileSync(opts.out, lines.join('\n'));
console.log(`wrote ${path.relative(ROOT, opts.out)}: ${grid.cols}x${grid.rows}, ${grid.min.toFixed(1)}..${grid.max.toFixed(1)} m relative, reference ${grid.referenceElevation} m, missing ${grid.missing}`);
