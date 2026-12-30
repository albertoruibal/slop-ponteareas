#!/usr/bin/env node
// tools/build-pnoa-roofs.mjs — samples the PNOA max-actuality orthophoto over the Cadastre building
// footprints and writes per-building roof colour/material hints to js/roof-geodata.js.
//
// usage:
//   node tools/build-pnoa-roofs.mjs [options]
//
// options:
//   --input <png>             cached PNOA WMS PNG instead of downloading
//   --save <png>              save the downloaded PNOA WMS PNG
//   --buildings <bin.gz>      default js/building-geodata.bin.gz
//   --out <js>                default js/roof-geodata.js
//   --bbox <south,west,north,east>  default 42.155,-8.541,42.193,-8.470
//   --origin <lat,lon>        default 42.17426,-8.50506
//   --bearing <degrees>       default 0
//   --width <px>              WMS image width (default 4096, max 4096)
//   --spacing <m>             roof sample grid spacing (default 1 m)
//   --help
//
// Roof imagery: © Instituto Geográfico Nacional (IGN), PNOA máxima actualidad — CC BY 4.0.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFrame } from './build-osm.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PNOA_WMS_URL = 'https://www.ign.es/wms-inspire/pnoa-ma';
const PNOA_LAYER = 'OI.OrthoimageCoverage';
const ROOF_CLASSES = ['unknown', 'tile', 'slate', 'flat', 'green'];
const ROOF_CLASS_INDEX = Object.fromEntries(ROOF_CLASSES.map((name, i) => [name, i]));

export function buildWmsUrl({ bbox, width, height }) {
  const [south, west, north, east] = bbox;
  const params = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetMap',
    LAYERS: PNOA_LAYER,
    STYLES: '',
    CRS: 'EPSG:4326',
    BBOX: `${south},${west},${north},${east}`,
    WIDTH: String(width),
    HEIGHT: String(height),
    FORMAT: 'image/png'
  });
  return `${PNOA_WMS_URL}?${params}`;
}

export function wmsHeightFor(bbox, width) {
  const [south, west, north, east] = bbox;
  const midLat = (south + north) * 0.5 * Math.PI / 180;
  return Math.round(width * ((north - south) / ((east - west) * Math.cos(midLat))));
}

export function decodePng(buffer) {
  if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47 || buffer.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Not a PNG image');
  }
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  for (let pos = 8; pos + 8 <= buffer.length;) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const start = pos + 8;
    if (start + length + 4 > buffer.length) throw new Error('Truncated PNG chunk');
    const data = buffer.subarray(start, start + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos = start + length + 4;
  }
  if (!width || !height) throw new Error('PNG has no header');
  if (bitDepth !== 8 || interlace !== 0 || ![0, 2, 4, 6].includes(colorType)) {
    throw new Error(`Unsupported PNG format (bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace})`);
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error('Truncated PNG pixel data');
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[dst + x - channels] : 0;
      const b = y > 0 ? pixels[prev + x] : 0;
      const c = x >= channels && y > 0 ? pixels[prev + x - channels] : 0;
      let value = raw[src + x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) {
        throw new Error(`Unsupported PNG filter ${filter}`);
      }
      pixels[dst + x] = value & 255;
    }
  }
  if (channels === 3) return { width, height, rgb: pixels };
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0, j = 0; i < width * height; i++) {
    if (channels === 1) { const v = pixels[i]; rgb[j++] = v; rgb[j++] = v; rgb[j++] = v; }
    else if (channels === 2) { const v = pixels[i * 2]; rgb[j++] = v; rgb[j++] = v; rgb[j++] = v; }
    else { rgb[j++] = pixels[i * 4]; rgb[j++] = pixels[i * 4 + 1]; rgb[j++] = pixels[i * 4 + 2]; }
  }
  return { width, height, rgb };
}

export function decodeBuildingGeodata(compressed) {
  const data = compressed[0] === 0x1f && compressed[1] === 0x8b ? zlib.gunzipSync(compressed) : compressed;
  if (data.length < 12 || data.toString('latin1', 0, 4) !== 'NYB1') throw new Error('Invalid building geodata');
  const xStart = 12 + data.readUInt32LE(4), zStart = xStart + data.readUInt32LE(8);
  if (zStart > data.length) throw new Error('Invalid building geodata');
  const stream = (start, end) => {
    let cursor = start;
    return {
      uint() {
        let value = 0, shift = 0, byte;
        do {
          if (cursor >= end || shift >= 28) throw new Error('Invalid building geodata');
          byte = data[cursor++];
          value |= (byte & 127) << shift;
          shift += 7;
        } while (byte & 128);
        return value;
      },
      done: () => cursor === end
    };
  };
  const metadata = stream(12, xStart), xs = stream(xStart, zStart), zs = stream(zStart, data.length);
  const delta = (s) => { const v = s.uint(); return (v >>> 1) ^ -(v & 1); };
  const count = metadata.uint();
  let x = 0, z = 0;
  const buildings = [];
  for (let n = 0; n < count; n++) {
    const height = metadata.uint(), decade = metadata.uint();
    const polygons = [];
    for (let p = metadata.uint(); p > 0; p--) {
      const rings = [];
      for (let r = metadata.uint(); r > 0; r--) {
        const ring = [];
        for (let k = metadata.uint(); k > 0; k--) {
          x += delta(xs);
          z += delta(zs);
          ring.push([x * 0.5, z * 0.5]);
        }
        rings.push(ring);
      }
      polygons.push({ outer: rings[0], holes: rings.slice(1) });
    }
    buildings.push({ height, year: decade ? (decade + 159) * 10 : 0, polygons });
  }
  if (!metadata.done() || !xs.done() || !zs.done()) throw new Error('Invalid building geodata');
  return buildings;
}

function inverseFrame({ origin, bearing }) {
  const A = 6378137.0, E2 = 6.69437999014e-3;
  const phi = origin[0] * Math.PI / 180, s = Math.sin(phi);
  const kx = (Math.PI / 180) * (A / Math.sqrt(1 - E2 * s * s)) * Math.cos(phi);
  const ky = (Math.PI / 180) * ((A * (1 - E2)) / Math.pow(1 - E2 * s * s, 1.5));
  const theta = bearing * Math.PI / 180, c = Math.cos(theta), n = Math.sin(theta);
  return (x, z) => {
    const e = x * c - z * n;
    const nn = -x * n - z * c;
    return [origin[1] + e / kx, origin[0] + nn / ky];
  };
}

function ringContains(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function polygonContains(polygon, x, z) {
  return ringContains(polygon.outer, x, z) && !polygon.holes.some((hole) => ringContains(hole, x, z));
}

function ringDistanceSq(ring, x, z) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j], [bx, bz] = ring[i];
    const dx = bx - ax, dz = bz - az;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lenSq)) : 0;
    const px = ax + dx * t - x, pz = az + dz * t - z;
    const d = px * px + pz * pz;
    if (d < best) best = d;
  }
  return best;
}

function edgeDistanceSq(polygon, x, z) {
  let best = ringDistanceSq(polygon.outer, x, z);
  for (const hole of polygon.holes) best = Math.min(best, ringDistanceSq(hole, x, z));
  return best;
}

function polygonBounds(polygon) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of polygon.outer) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function interiorGrid(polygon, spacing, inset) {
  const { minX, maxX, minZ, maxZ } = polygonBounds(polygon);
  const points = [];
  const insetSq = inset * inset;
  const startX = minX + spacing * 0.5, startZ = minZ + spacing * 0.5;
  for (let z = startZ; z <= maxZ; z += spacing) {
    for (let x = startX; x <= maxX; x += spacing) {
      if (!polygonContains(polygon, x, z)) continue;
      if (inset > 0 && edgeDistanceSq(polygon, x, z) < insetSq) continue;
      points.push([x, z]);
    }
  }
  return points;
}

function fallbackPoint(polygon) {
  const { minX, maxX, minZ, maxZ } = polygonBounds(polygon);
  const candidates = [
    [(minX + maxX) / 2, (minZ + maxZ) / 2],
    ...polygon.outer.map(([x, z]) => [x, z])
  ];
  for (const [x, z] of candidates) if (polygonContains(polygon, x, z)) return [x, z];
  return null;
}

function samplePixel(image, u, v) {
  const x = Math.max(0, Math.min(image.width - 1, Math.floor(u)));
  const y = Math.max(0, Math.min(image.height - 1, Math.floor(v)));
  const i = (y * image.width + x) * 3;
  return [image.rgb[i], image.rgb[i + 1], image.rgb[i + 2]];
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

function isVegetationColor(r, g, b) {
  const { h, s, v } = rgbToHsv(r, g, b);
  return (s >= 0.16 && h >= 65 && h <= 175 && v >= 0.12) || (g >= r + 5 && g >= b + 3);
}

export function classifyRoofColor(r, g, b) {
  const lum = (r + g + b) / 3;
  const redness = r - (g + b) / 2;
  const greenness = g - (r + b) / 2;
  const blue = b - r;
  if (greenness >= 4) return 'green';
  if (redness >= 4) return 'tile';
  if (lum < 135 || (blue >= 4 && lum < 165)) return 'slate';
  return 'flat';
}

export function summarizeRoof(colors) {
  if (!colors.length) return { roofClass: 'unknown', rgb: [0, 0, 0], samples: 0, nonGreen: 0 };
  const usable = colors.filter(([r, g, b]) => !isVegetationColor(r, g, b));
  const greenShare = 1 - usable.length / colors.length;
  if (greenShare >= 0.55) {
    return {
      roofClass: 'green',
      rgb: averageRgb(colors),
      samples: colors.length,
      nonGreen: Math.round((1 - greenShare) * 100)
    };
  }
  const source = usable.length ? usable : colors;
  const rgb = averageRgb(source);
  return {
    roofClass: classifyRoofColor(...rgb),
    rgb,
    samples: colors.length,
    nonGreen: Math.round((source.length / colors.length) * 100)
  };
}

function averageRgb(colors) {
  let r = 0, g = 0, b = 0;
  for (const [pr, pg, pb] of colors) { r += pr; g += pg; b += pb; }
  const n = colors.length || 1;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

export function sampleRoofs(buildings, image, opts) {
  const toLonLat = inverseFrame(opts);
  const [south, west, north, east] = opts.bbox;
  const midLat = (south + north) * 0.5 * Math.PI / 180;
  const metersPerPixel = ((east - west) * Math.PI / 180 * 6378137 * Math.cos(midLat)) / image.width;
  const inset = Math.max(0.5, metersPerPixel * 0.8);
  const results = [];
  for (const building of buildings) {
    const colors = [];
    for (const polygon of building.polygons) {
      let points = interiorGrid(polygon, opts.spacing, inset);
      if (!points.length) points = interiorGrid(polygon, opts.spacing, 0.25);
      if (!points.length) {
        const point = fallbackPoint(polygon);
        if (point) points = [point];
      }
      for (const [x, z] of points) {
        const [lon, lat] = toLonLat(x, z);
        const u = ((lon - west) / (east - west)) * image.width;
        const v = ((north - lat) / (north - south)) * image.height;
        if (u < 0 || v < 0 || u >= image.width || v >= image.height) continue;
        colors.push(samplePixel(image, u, v));
      }
    }
    const summary = summarizeRoof(colors);
    results.push({
      ...summary,
      roofClassIndex: ROOF_CLASS_INDEX[summary.roofClass]
    });
  }
  return results;
}

export function parseArgs(argv) {
  const opts = {
    input: null,
    save: null,
    buildings: path.join(ROOT, 'js/building-geodata.bin.gz'),
    out: path.join(ROOT, 'js/roof-geodata.js'),
    bbox: [42.155, -8.541, 42.193, -8.470],
    origin: [42.17426, -8.50506],
    bearing: 0,
    width: 4096,
    spacing: 1
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => {
      if (++i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--input') opts.input = path.resolve(next());
    else if (a === '--save') opts.save = path.resolve(next());
    else if (a === '--buildings') opts.buildings = path.resolve(next());
    else if (a === '--out') opts.out = path.resolve(next());
    else if (a === '--bbox') opts.bbox = next().split(',').map(Number);
    else if (a === '--origin') opts.origin = next().split(',').map(Number);
    else if (a === '--bearing') opts.bearing = Number(next());
    else if (a === '--width') opts.width = Number(next());
    else if (a === '--spacing') opts.spacing = Number(next());
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (opts.help) return opts;
  if (!Array.isArray(opts.bbox) || opts.bbox.length !== 4 || opts.bbox.some((v) => !Number.isFinite(v))) {
    throw new Error('--bbox expects south,west,north,east');
  }
  if (!Array.isArray(opts.origin) || opts.origin.length !== 2 || opts.origin.some((v) => !Number.isFinite(v))) {
    throw new Error('--origin expects lat,lon');
  }
  if (!Number.isFinite(opts.bearing)) throw new Error('--bearing expects degrees');
  if (!Number.isInteger(opts.width) || opts.width < 64 || opts.width > 4096) {
    throw new Error('--width expects an integer from 64 to 4096');
  }
  if (!(opts.spacing > 0 && opts.spacing <= 10)) throw new Error('--spacing expects metres from 0 to 10');
  return opts;
}

export function roofModule(results, meta) {
  const count = results.length;
  const rows = results.map((r) => `[${[r.roofClassIndex, ...r.rgb, r.samples].join(',')}]`);
  return `// Generated by tools/build-pnoa-roofs.mjs; do not edit.
// Roof imagery: © Instituto Geográfico Nacional (IGN), PNOA máxima actualidad — CC BY 4.0.
// ${count.toLocaleString('en-US')} buildings. Each row: [class, r, g, b, samples]; class order:
// ${ROOF_CLASSES.join(', ')}.
export const ROOF_CLASSES = ${JSON.stringify(ROOF_CLASSES)};
export const ROOF_META = ${JSON.stringify(meta)};
export const ROOF_SAMPLES = [${rows.join(',')}];
`;
}

async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'slop-city-builder/1.0 (three.js city sim)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for PNOA WMS`);
  const type = res.headers.get('content-type') || '';
  if (!type.startsWith('image/png')) throw new Error(`PNOA WMS returned ${type || 'no content type'}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`${e.message}\nRun with --help for usage.`);
    process.exit(1);
  }
  if (opts.help) {
    const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
    let end = 1;
    while (end < lines.length && lines[end].startsWith('//')) end++;
    console.log(lines.slice(1, end).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  let png;
  if (opts.input) {
    png = fs.readFileSync(opts.input);
  } else {
    const height = wmsHeightFor(opts.bbox, opts.width);
    if (height > 4096) throw new Error(`Computed WMS height ${height} exceeds 4096; use a smaller --width`);
    const url = buildWmsUrl({ bbox: opts.bbox, width: opts.width, height });
    console.log(`[pnoa] downloading ${opts.width}x${height} orthophoto`);
    png = await download(url);
    if (opts.save) {
      fs.mkdirSync(path.dirname(opts.save), { recursive: true });
      fs.writeFileSync(opts.save, png);
    }
  }
  const image = decodePng(png);
  const buildings = decodeBuildingGeodata(fs.readFileSync(opts.buildings));
  const results = sampleRoofs(buildings, image, opts);
  const counts = Object.fromEntries(ROOF_CLASSES.map((name) => [name, 0]));
  for (const r of results) counts[r.roofClass]++;
  const meta = {
    source: 'IGN PNOA máxima actualidad (WMS OI.OrthoimageCoverage)',
    license: 'CC BY 4.0',
    bbox: opts.bbox,
    image: [image.width, image.height],
    origin: opts.origin,
    bearing: opts.bearing,
    spacing: opts.spacing
  };
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, roofModule(results, meta));
  console.log(`[pnoa] wrote ${path.relative(ROOT, opts.out)}: ${results.length} buildings; ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`[pnoa] ${e.message}`); process.exit(1); });
}
