#!/usr/bin/env node
// tools/build-catastro.mjs — generates js/building-geodata.js and js/building-geodata.bin.gz from the Spanish
// Directorate General for Cadastre (DGC) INSPIRE Buildings dataset. No dependencies beyond Node 18+.
//
// usage:
//   node tools/build-catastro.mjs [options]
//
// options:
//   --municipality <code>     INE municipality code (default 36042 = Ponteareas)
//   --input <zip|dir>         read a saved ATOM zip or a directory containing .building.gml/.buildingpart.gml
//   --save <file.zip>         save the downloaded ATOM zip
//   --osm <file.json>         opt-in OSM snapshot for height enrichment (disabled by default to keep Cadastre geodata free of ODbL data)
//   --no-osm                  disable OSM enrichment (default)
//   --bbox <south,west,north,east>  default 42.155,-8.541,42.193,-8.470
//   --origin <lat,lon>        default 42.17426,-8.50506
//   --bearing <degrees>       default 0
//   --default-year <year>     construction year when Cadastre has none (default 1955)
//   --level-height <m>        storey height for floors above ground (default 3.2)
//   --out-dir <dir>           default js/
//   --no-parts                skip js/building-parts-geodata.* (Cadastre building-part massing)
//   --help
//
// Data: © Dirección General del Catastro, Ministry of Finance, Spain — CC BY 4.0.
// https://www.catastro.hacienda.gob.es/webinspire/index.html
// License: https://creativecommons.org/licenses/by/4.0/ and https://www.catastro.hacienda.gob.es/webinspire/documentos/Licencia.pdf
// Generated geodata is transformed to the local world frame and quantized; it is not official Cadastre cartography
// and implies no endorsement by the Dirección General del Catastro.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFrame, canonicalPolygons, extract, packBuildings, buildingModule, pointInRing } from './build-osm.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ATOM_ROOT = 'https://www.catastro.hacienda.gob.es/INSPIRE/buildings';

// =====================================================================================================================
// ETRS89 / UTM zone 29N (EPSG:25829) -> geographic latitude/longitude, then game frame
// =====================================================================================================================
const UTM_A = 6378137.0, UTM_F = 1 / 298.257223563, UTM_E2 = UTM_F * (2 - UTM_F), UTM_K0 = 0.9996;

export function utm29ToLatLon(easting, northing) {
  const x = easting - 500000, y = northing;
  const M = y / UTM_K0;
  const e1 = (1 - Math.sqrt(1 - UTM_E2)) / (1 + Math.sqrt(1 - UTM_E2));
  const mu = M / (UTM_A * (1 - UTM_E2 / 4 - 3 * UTM_E2 * UTM_E2 / 64 - 5 * UTM_E2 ** 3 / 256));
  const phi1 = mu
    + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
    + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const sin = Math.sin(phi1), cos = Math.cos(phi1), tan = Math.tan(phi1);
  const N1 = UTM_A / Math.sqrt(1 - UTM_E2 * sin * sin);
  const T1 = tan * tan;
  const C1 = UTM_E2 / (1 - UTM_E2) * cos * cos;
  const R1 = UTM_A * (1 - UTM_E2) / Math.pow(1 - UTM_E2 * sin * sin, 1.5);
  const D = x / (N1 * UTM_K0);
  const lat = phi1 - (N1 * tan / R1) * (
    D * D / 2
    - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * UTM_E2 / (1 - UTM_E2)) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * UTM_E2 / (1 - UTM_E2) - 3 * C1 * C1) * D ** 6 / 720
  );
  const lon0 = -9 * Math.PI / 180;
  const lon = lon0 + (
    D
    - (1 + 2 * T1 + C1) * D ** 3 / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * UTM_E2 / (1 - UTM_E2) + 24 * T1 * T1) * D ** 5 / 120
  ) / cos;
  return { lat: lat * 180 / Math.PI, lon: lon * 180 / Math.PI };
}

// =====================================================================================================================
// Minimal ZIP reader (stored or deflated entries) so the tool stays dependency-free
// =====================================================================================================================
export function readZip(buffer) {
  const eocd = (() => {
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
      if (buffer.readUInt32LE(i) === 0x06054b50) return i;
    }
    throw new Error('Not a ZIP archive');
  })();
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Corrupt ZIP central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;
    if (!/\.(building|buildingpart|otherconstruction)\.gml$/i.test(name)) continue;
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Corrupt ZIP local header');
    const lNameLen = buffer.readUInt16LE(localOffset + 26);
    const lExtraLen = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buffer.subarray(start, start + compressedSize);
    if (method === 0) files.set(name, raw);
    else if (method === 8) files.set(name, zlib.inflateRawSync(raw));
    else throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
  }
  return files;
}

// =====================================================================================================================
// INSPIRE GML parsing
// =====================================================================================================================
export function parseBuildingParts(xml) {
  // Cadastral reference -> highest number of floors above ground among the building's homogeneous parts.
  const floors = new Map();
  const re = /<bu-ext2d:BuildingPart\b[^>]*\bgml:id="ES\.SDGC\.BU\.([^"]+?)_part\d+"[^>]*>([\s\S]*?)<\/bu-ext2d:BuildingPart>/g;
  let m;
  while ((m = re.exec(xml))) {
    const ref = m[1];
    const floorsTag = /<bu-ext2d:numberOfFloorsAboveGround(?![^>]*xsi:nil)[^>]*>\s*(\d+)\s*<\/bu-ext2d:numberOfFloorsAboveGround>/.exec(m[2]);
    if (!floorsTag) continue;
    const n = Number(floorsTag[1]);
    if (n > (floors.get(ref) ?? -1)) floors.set(ref, n);
  }
  return floors;
}

const attr = (xml, tag) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(xml);
  return m ? m[1].trim() : '';
};
const attrInt = (xml, tag) => Number.parseInt(attr(xml, tag), 10);
const parseYear = (value) => {
  const m = /(1[6-9]\d\d|20\d\d|2100)/.exec(value || '');
  return m ? Number(m[1]) : 0;
};
const USE_CODES = {
  '1_residential': 'residential',
  '2_agriculture': 'agriculture',
  '3_industrial': 'industrial',
  '4_3_publicServices': 'publicServices',
  '4_2_retail': 'retail',
  '4_1_office': 'office'
};
const CONDITION_CODES = { functional: 'functional', declined: 'declined', ruin: 'ruin' };
const parseUse = (value) => USE_CODES[value] || 'unknown';
const parseCondition = (value) => CONDITION_CODES[value] || 'unknown';
const parseIntAttr = (block, tag) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>\\s*(\\d+)\\s*</${tag}>`).exec(block);
  return m ? Number(m[1]) : 0;
};
const parseOfficialArea = (block) => {
  const m = /<bu-ext2d:officialArea>[\s\S]*?<bu-ext2d:value\b[^>]*>\s*([\d.]+)\s*<\/bu-ext2d:value>/.exec(block);
  const value = m ? Number(m[1]) : 0;
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
};

// Parse every PolygonPatch in a GML feature into world-space rings (UTM 29N -> geographic -> game frame).
export function parsePolygonBlocks(block, frame) {
  const patches = block.match(/<gml:PolygonPatch>[\s\S]*?<\/gml:PolygonPatch>/g) || [];
  const polygons = [];
  const parseRing = (fragment) => {
    const pos = /<gml:posList[^>]*>([\s\S]*?)<\/gml:posList>/.exec(fragment);
    if (!pos) return null;
    const values = pos[1].trim().split(/\s+/).map(Number);
    const ring = [];
    for (let i = 0; i + 1 < values.length; i += 2) {
      const { lat, lon } = utm29ToLatLon(values[i], values[i + 1]);
      ring.push(frame.toWorld(lon, lat));
    }
    return ring;
  };
  for (const patch of patches) {
    const exterior = /<gml:exterior>([\s\S]*?)<\/gml:exterior>/.exec(patch);
    if (!exterior) continue;
    const outer = parseRing(exterior[1]);
    if (!outer || outer.length < 3) continue;
    const holes = [];
    for (const inner of patch.match(/<gml:interior>[\s\S]*?<\/gml:interior>/g) || []) {
      const hole = parseRing(inner);
      if (hole && hole.length >= 3) holes.push(hole);
    }
    polygons.push({ outer, holes });
  }
  return polygons;
}

export function parseBuildingsGml(xml, {
  frame, bbox, defaultYear = 1955, levelHeight = 3.2, floorsByRef = new Map(), skipped = null
} = {}) {
  const [south, west, north, east] = bbox;
  const corners = [frame.toWorld(west, south), frame.toWorld(east, south), frame.toWorld(west, north), frame.toWorld(east, north)];
  const rect = {
    minX: Math.min(...corners.map((c) => c[0])), maxX: Math.max(...corners.map((c) => c[0])),
    minZ: Math.min(...corners.map((c) => c[1])), maxZ: Math.max(...corners.map((c) => c[1]))
  };
  const out = [];
  const blocks = xml.match(/<gml:featureMember>[\s\S]*?<\/gml:featureMember>/g) || [];
  for (const block of blocks) {
    if (!/<bu-ext2d:Building\b/.test(block)) continue;
    const refMatch = /<bu-ext2d:Building\b[^>]*\bgml:id="ES\.SDGC\.BU\.([^"]+)"/.exec(block);
    if (!refMatch) continue;
    const ref = refMatch[1];
    const endLifespan = /<bu-core2d:endLifespanVersion([^>]*)>/.exec(block);
    if (endLifespan && !/xsi:nil="true"/.test(endLifespan[1])) { if (skipped) skipped.ended++; continue; }
    const polygons = parsePolygonBlocks(block, frame);
    if (!polygons.length) { if (skipped) skipped.empty++; continue; }
    const allPts = polygons.flatMap((p) => [p.outer, ...p.holes].flat());
    const minX = Math.min(...allPts.map((p) => p[0])), maxX = Math.max(...allPts.map((p) => p[0]));
    const minZ = Math.min(...allPts.map((p) => p[1])), maxZ = Math.max(...allPts.map((p) => p[1]));
    if (maxX < rect.minX || minX > rect.maxX || maxZ < rect.minZ || minZ > rect.maxZ) {
      if (skipped) skipped.outside++; continue;
    }
    const canonical = canonicalPolygons(polygons);
    if (!canonical) { if (skipped) skipped.invalid++; continue; }
    const floors = floorsByRef.get(ref);
    let height = Math.round((floors > 0 ? floors : 2) * levelHeight);
    height = Math.max(1, Math.min(1000, height));
    const yearRaw = parseYear(attr(block, 'bu-core2d:beginning'));
    const year = yearRaw >= 1600 && yearRaw <= 2100 ? Math.floor(yearRaw / 10) * 10
      : (defaultYear >= 1600 && defaultYear <= 2100 ? Math.floor(defaultYear / 10) * 10 : 0);
    out.push({
      height, year,
      polygons: canonical,
      cadastralRef: ref,
      use: parseUse(attr(block, 'bu-ext2d:currentUse')),
      condition: parseCondition(attr(block, 'bu-core2d:conditionOfConstruction')),
      officialArea: parseOfficialArea(block),
      dwellings: parseIntAttr(block, 'bu-ext2d:numberOfDwellings'),
      units: parseIntAttr(block, 'bu-ext2d:numberOfBuildingUnits')
    });
  }
  return out;
}

// =====================================================================================================================
// Cadastre building parts: each building can be made up of several homogeneous volumes with their own floor counts
// (naves, towers, annexes). Their polygons tile the building footprint, giving surveyed buildings stepped massing.
// =====================================================================================================================
export function parseBuildingPartGeometry(xml, { frame, refs = null } = {}) {
  const out = new Map();
  const blocks = xml.match(/<gml:featureMember>[\s\S]*?<\/gml:featureMember>/g) || [];
  for (const block of blocks) {
    if (!/<bu-ext2d:BuildingPart\b/.test(block)) continue;
    const id = /<bu-ext2d:BuildingPart\b[^>]*\bgml:id="ES\.SDGC\.BU\.([^"]+?)_part(\d+)"/.exec(block);
    if (!id) continue;
    const ref = id[1];
    if (refs && !refs.has(ref)) continue;
    const floorsTag = /<bu-ext2d:numberOfFloorsAboveGround(?![^>]*xsi:nil)[^>]*>\s*(\d+)\s*<\/bu-ext2d:numberOfFloorsAboveGround>/.exec(block);
    const floors = floorsTag ? Number(floorsTag[1]) : 0;
    if (!(floors > 0)) continue;
    const belowTag = /<bu-ext2d:numberOfFloorsBelowGround(?![^>]*xsi:nil)[^>]*>\s*(\d+)\s*<\/bu-ext2d:numberOfFloorsBelowGround>/.exec(block);
    const floorsBelow = belowTag ? Number(belowTag[1]) : 0;
    const polygons = parsePolygonBlocks(block, frame);
    if (!polygons.length) continue;
    const canonical = canonicalPolygons(polygons);
    if (!canonical) continue;
    let list = out.get(ref);
    if (!list) out.set(ref, (list = []));
    list.push({ part: Number(id[2]), floors, floorsBelow, polygons: canonical });
  }
  return out;
}

// Signed area (m²) of one canonical polygon ([outer, ...holes] on the 0.5 m grid).
function canonicalPolygonArea(polygon) {
  let sum = 0;
  for (const ring of polygon) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    }
  }
  return Math.abs(sum) * 0.125;
}

function polygonWithin(inner, outer) {
  const outerShell = outer[0];
  const outerHoles = outer.slice(1);
  for (const [x, z] of inner[0]) {
    if (!pointInRing([x, z], outerShell)) return false;
    if (outerHoles.some((hole) => pointInRing([x, z], hole))) return false;
  }
  return true;
}

// Align filtered part volumes with the kept buildings: drop zero-floor, tiny, duplicate or contained parts, cap the
// count per building and keep only buildings with more than one remaining part (single-part buildings extrude the
// building footprint unchanged). Heights are storey counts, scaled to the building's roof height at runtime.
export function buildBuildingParts(buildings, partsByRef, { minArea = 6, maxParts = 24 } = {}) {
  return buildings.map((building) => {
    const candidates = (partsByRef.get(building.cadastralRef) || [])
      .filter((part) => part.floors > 0)
      .map((part) => ({ ...part, area: part.polygons.reduce((sum, polygon) => sum + canonicalPolygonArea(polygon), 0) }))
      .filter((part) => part.area >= minArea)
      .sort((a, b) => b.area - a.area || b.floors - a.floors || a.part - b.part);
    const kept = [];
    for (const part of candidates) {
      if (kept.length >= maxParts) break;
      const duplicate = kept.some((other) => other.floors >= part.floors && other.area >= part.area * 0.9
        && part.polygons.every((polygon) => other.polygons.length === 1 && polygonWithin(polygon, other.polygons[0])));
      if (duplicate) continue;
      kept.push(part);
    }
    if (kept.length < 2) return [];
    return kept.map(({ floors, floorsBelow, polygons }) => ({ floors, floorsBelow: floorsBelow || 0, polygons }));
  });
}

// =====================================================================================================================
// OSM attribute enrichment: Cadastre footprints are complete, while OSM often records better roof heights for the
// buildings it does know. Keep the surveyed OSM height where the two footprints identify the same building.
// =====================================================================================================================
function ringContains(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0] * 0.5, zi = ring[i][1] * 0.5;
    const xj = ring[j][0] * 0.5, zj = ring[j][1] * 0.5;
    if (((zi > z) !== (zj > z)) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function polygonContains(polygon, x, z) {
  return Array.isArray(polygon[0][0])
    ? ringContains(polygon[0], x, z) && !polygon.slice(1).some((hole) => ringContains(hole, x, z))
    : ringContains(polygon, x, z);
}
function boundsOfBuilding(b) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const polygon of b.polygons) for (const point of polygon[0]) {
    const x = Array.isArray(point) ? point[0] * 0.5 : point.x;
    const z = Array.isArray(point) ? point[1] * 0.5 : point.z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
}

export function transferOsmHeights(cadastre, osm) {
  const CELL = 64;
  const cells = new Map();
  const osmItems = osm.map((b) => {
    const bounds = boundsOfBuilding(b);
    const polygons = b.polygons.map((polygon) => polygon.map((ring) => ring.map(([x, z]) => [x * 2, z * 2])));
    const item = { b, bounds, polygons };
    const k = Math.floor(bounds.cx / CELL) + ',' + Math.floor(bounds.cz / CELL);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(item);
    return item;
  });
  let matched = 0;
  for (const c of cadastre) {
    const bounds = boundsOfBuilding(c);
    const ix0 = Math.floor(bounds.minX / CELL) - 1, ix1 = Math.floor(bounds.maxX / CELL) + 1;
    const iz0 = Math.floor(bounds.minZ / CELL) - 1, iz1 = Math.floor(bounds.maxZ / CELL) + 1;
    let best = null, bestDist = Infinity;
    for (let ix = ix0; ix <= ix1; ix++) for (let iz = iz0; iz <= iz1; iz++) {
      for (const o of cells.get(ix + ',' + iz) || []) {
        if (o.bounds.maxX < bounds.minX || o.bounds.minX > bounds.maxX || o.bounds.maxZ < bounds.minZ || o.bounds.minZ > bounds.maxZ) continue;
        const d = Math.hypot(o.bounds.cx - bounds.cx, o.bounds.cz - bounds.cz);
        const same = c.polygons.some((p) => polygonContains(p, o.bounds.cx, o.bounds.cz))
          || o.polygons.some((p) => polygonContains(p, bounds.cx, bounds.cz));
        if ((same || d < 2.5) && d < bestDist) { best = o; bestDist = d; }
      }
    }
    if (best) {
      c.height = Math.max(c.height, best.b.height);
      matched++;
    }
  }
  return matched;
}

// =====================================================================================================================
// ATOM download / CLI
// =====================================================================================================================
async function download(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'slop-city-builder/1.0 (three.js city sim)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function resolveAtomZip(municipality) {
  const province = String(municipality).slice(0, 2);
  const feedUrl = `${ATOM_ROOT}/${province}/ES.SDGC.bu.atom_${province}.xml`;
  const feed = await download(feedUrl);
  const text = feed.toString('latin1');
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = entryRe.exec(text))) {
    if (!m[1].includes(`${municipality}-`)) continue;
    const link = /<link\b[^>]*rel="enclosure"[^>]*href="([^"]+)"/.exec(m[1]);
    if (link) return link[1];
  }
  throw new Error(`Municipality ${municipality} not found in ${feedUrl}`);
}

export function parseArgs(argv) {
  const opts = {
    municipality: '36042',
    osm: null,
    outDir: path.join(ROOT, 'js'),
    bbox: [42.155, -8.541, 42.193, -8.470],
    origin: [42.17426, -8.50506],
    bearing: 0,
    defaultYear: 1955,
    levelHeight: 3.2,
    parts: true
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => {
      if (++i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--municipality') opts.municipality = next();
    else if (a === '--input') opts.input = path.resolve(next());
    else if (a === '--save') opts.save = path.resolve(next());
    else if (a === '--osm') opts.osm = path.resolve(next());
    else if (a === '--no-osm') opts.osm = null;
    else if (a === '--bbox') opts.bbox = next().split(',').map(Number);
    else if (a === '--origin') opts.origin = next().split(',').map(Number);
    else if (a === '--bearing') opts.bearing = Number(next());
    else if (a === '--default-year') opts.defaultYear = Number(next());
    else if (a === '--level-height') opts.levelHeight = Number(next());
    else if (a === '--out-dir') opts.outDir = path.resolve(next());
    else if (a === '--no-parts') opts.parts = false;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (opts.help) return opts;
  if (!/^\d{5}$/.test(opts.municipality)) throw new Error('--municipality expects a 5-digit INE code');
  if (!Array.isArray(opts.bbox) || opts.bbox.length !== 4 || opts.bbox.some((v) => !Number.isFinite(v))) throw new Error('--bbox expects south,west,north,east');
  if (!Array.isArray(opts.origin) || opts.origin.length !== 2 || opts.origin.some((v) => !Number.isFinite(v))) throw new Error('--origin expects lat,lon');
  if (!Number.isFinite(opts.bearing)) throw new Error('--bearing expects degrees');
  if (!(opts.defaultYear >= 1600 && opts.defaultYear <= 2100)) throw new Error('--default-year expects a year from 1600 to 2100');
  if (!(opts.levelHeight > 0)) throw new Error('--level-height expects metres');
  return opts;
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(`${e.message}\nRun with --help for usage.`);
    process.exit(1);
  }
  if (opts.help) {
    const head = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l) => l.startsWith('//'));
    console.log(head.map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return;
  }
  let buildingXml, partXml;
  if (opts.input) {
    const stat = fs.statSync(opts.input);
    if (stat.isDirectory()) {
      const names = fs.readdirSync(opts.input);
      const b = names.find((n) => /building\.gml$/i.test(n)), p = names.find((n) => /buildingpart\.gml$/i.test(n));
      if (!b) throw new Error(`No *.building.gml in ${opts.input}`);
      buildingXml = fs.readFileSync(path.join(opts.input, b), 'latin1');
      if (p) partXml = fs.readFileSync(path.join(opts.input, p), 'latin1');
    } else if (/\.gml$/i.test(opts.input)) {
      buildingXml = fs.readFileSync(opts.input, 'latin1');
    } else {
      const zip = fs.readFileSync(opts.input);
      const files = readZip(zip);
      for (const [name, buf] of files) {
        if (/buildingpart\.gml$/i.test(name)) partXml = buf.toString('latin1');
        else if (/building\.gml$/i.test(name)) buildingXml = buf.toString('latin1');
      }
      if (!buildingXml) throw new Error(`No building.gml inside ${opts.input}`);
    }
  } else {
    const url = await resolveAtomZip(opts.municipality);
    console.log(`[cadastre] downloading ${url}`);
    const zip = await download(url);
    if (opts.save) { fs.mkdirSync(path.dirname(opts.save), { recursive: true }); fs.writeFileSync(opts.save, zip); }
    const files = readZip(zip);
    for (const [name, buf] of files) {
      if (/buildingpart\.gml$/i.test(name)) partXml = buf.toString('latin1');
      else if (/building\.gml$/i.test(name)) buildingXml = buf.toString('latin1');
    }
    if (!buildingXml) throw new Error('Downloaded archive has no building.gml');
  }
  const frame = createFrame({ lat: opts.origin[0], lon: opts.origin[1], bearing: opts.bearing });
  const floorsByRef = partXml ? parseBuildingParts(partXml) : new Map();
  const skipped = { ended: 0, outside: 0, empty: 0, invalid: 0 };
  const buildings = parseBuildingsGml(buildingXml, {
    frame, bbox: opts.bbox, defaultYear: opts.defaultYear, levelHeight: opts.levelHeight, floorsByRef, skipped
  });
  if (!buildings.length) throw new Error('No Cadastre buildings in the bbox; nothing written.');
  if (opts.osm && fs.existsSync(opts.osm)) {
    const osm = JSON.parse(fs.readFileSync(opts.osm, 'utf8'));
    const osmBuildings = extract(osm, { toWorld: frame.toWorld, bbox: opts.bbox, defaultYear: opts.defaultYear, levelHeight: opts.levelHeight }).buildings;
    const matched = transferOsmHeights(buildings, osmBuildings);
    console.log(`[cadastre] kept OSM roof height for ${matched} matched buildings`);
  }
  // Pack the same NYB1 payload as build-osm.mjs (height, decade, integer rings).
  const packedInput = buildings.map((b) => ({ height: b.height, year: b.year, polygons: b.polygons }));
  const packed = packBuildings(packedInput);
  const asset = 'building-geodata.bin.gz';
  const compressed = zlib.gzipSync(packed, { level: 6 });
  compressed[4] = compressed[5] = compressed[6] = compressed[7] = 0;
  compressed[9] = 255;
  const source = `municipality ${opts.municipality}, bbox ${opts.bbox.join(',')}`;
  const osmNote = opts.osm
    ? '\n// OSM roof heights: © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright).'
    : '';
  const cadastreHeader = `// © Dirección General del Catastro, Ministry of Finance, Spain — CC BY 4.0: ${source}\n// Transformed (world frame, 0.5 m grid); not official Cadastre cartography; no endorsement implied.\n// License: https://creativecommons.org/licenses/by/4.0/ and https://www.catastro.hacienda.gob.es/webinspire/documentos/Licencia.pdf${osmNote}`;
  const generated = buildingModule(buildings.length, asset, source)
    .replace(/^\/\/ Generated by tools\/build-osm\.mjs; do not edit\.\n\/\/ [^\n]*/,
      `// Generated by tools/build-catastro.mjs; do not edit.\n${cadastreHeader}`);
  fs.mkdirSync(opts.outDir, { recursive: true });
  fs.writeFileSync(path.join(opts.outDir, asset), compressed);
  fs.writeFileSync(path.join(opts.outDir, 'building-geodata.js'), generated);
  const heights = buildings.map((b) => b.height);
  console.log(`[cadastre] ${buildings.length} buildings (skipped ${skipped.outside} outside bbox, ${skipped.ended} ended, ${skipped.empty} without geometry, ${skipped.invalid} invalid outlines)`);
  console.log(`[cadastre] ${Math.min(...heights)}–${Math.max(...heights)} m; ${buildings.filter((b) => b.year).length} with a construction decade; ${compressed.length} bytes gzip data`);

  // Building-part massing asset aligned 1:1 with the buildings in building-geodata (ROOF_SAMPLES stays aligned too).
  let parts = buildings.map(() => []);
  if (opts.parts && partXml) {
    const refs = new Set(buildings.map((b) => b.cadastralRef));
    parts = buildBuildingParts(buildings, parseBuildingPartGeometry(partXml, { frame, refs }));
  }
  const partsAsset = 'building-parts-geodata.bin.gz';
  const useCodes = { unknown: 0, residential: 1, agriculture: 2, industrial: 3, publicServices: 4, retail: 5, office: 6 };
  const conditionCodes = { unknown: 0, functional: 1, declined: 2, ruin: 3 };
  const attributes = buildings.map((b) => ({
    useCode: useCodes[b.use] ?? 0, conditionCode: conditionCodes[b.condition] ?? 0,
    officialArea: b.officialArea || 0, dwellings: b.dwellings || 0, units: b.units || 0
  }));
  const partsPacked = packBuildingParts(parts, attributes);
  const partsCompressed = zlib.gzipSync(partsPacked, { level: 6 });
  partsCompressed[4] = partsCompressed[5] = partsCompressed[6] = partsCompressed[7] = 0;
  partsCompressed[9] = 255;
  fs.writeFileSync(path.join(opts.outDir, partsAsset), partsCompressed);
  fs.writeFileSync(path.join(opts.outDir, 'building-parts-geodata.js'), buildingPartsModule(buildings.length, partsAsset, source));
  const multi = parts.filter((list) => list.length > 1).length;
  const partCount = parts.reduce((sum, list) => sum + list.length, 0);
  console.log(`[cadastre] ${multi} buildings with stepped part massing, ${partCount} parts total; ${partsCompressed.length} bytes gzip data`);
}

// =====================================================================================================================
// NYP1 building-part asset & loader (same varint / zigzag stream encoding as NYB1)
// =====================================================================================================================
class Bytes {
  constructor() { this.data = []; }
  uint(v) {
    while (v > 127) { this.data.push((v & 127) | 128); v = Math.floor(v / 128); }
    this.data.push(v);
  }
  sint(v) { this.uint(v >= 0 ? v * 2 : -v * 2 - 1); }
}

export function packBuildingParts(parts, attributes = null) {
  const meta = new Bytes(), xs = new Bytes(), zs = new Bytes();
  meta.uint(parts.length);
  let x = 0, z = 0;
  for (let i = 0; i < parts.length; i++) {
    const list = parts[i];
    const attr = attributes?.[i];
    meta.uint(attr ? attr.useCode : 0);
    meta.uint(attr ? attr.conditionCode : 0);
    meta.uint(attr ? attr.officialArea : 0);
    meta.uint(attr ? attr.dwellings : 0);
    meta.uint(attr ? attr.units : 0);
    meta.uint(list.length);
    for (const part of list) {
      meta.uint(part.floors);
      meta.uint(part.floorsBelow || 0);
      meta.uint(part.polygons.length);
      for (const polygon of part.polygons) {
        meta.uint(polygon.length);
        for (const ring of polygon) {
          meta.uint(ring.length);
          for (const [px, pz] of ring) { xs.sint(px - x); zs.sint(pz - z); x = px; z = pz; }
        }
      }
    }
  }
  const header = Buffer.alloc(12);
  header.write('NYP1', 0, 'latin1');
  header.writeUInt32LE(meta.data.length, 4);
  header.writeUInt32LE(xs.data.length, 8);
  return Buffer.concat([header, Buffer.from(meta.data), Buffer.from(xs.data), Buffer.from(zs.data)]);
}

export function buildingPartsModule(count, asset, source) {
  return `// Generated by tools/build-catastro.mjs; do not edit.
// © Dirección General del Catastro, Ministry of Finance, Spain — CC BY 4.0: ${source}
// Transformed (world frame, 0.5 m grid); not official Cadastre cartography; no endorsement implied.
// License: https://creativecommons.org/licenses/by/4.0/ and https://www.catastro.hacienda.gob.es/webinspire/documentos/Licencia.pdf
// ${count.toLocaleString('en-US')} building records; stepped part massing, use, condition and floor area aligned
// with building-geodata.js. Part heights are storey counts (scaled to each building's roof height at runtime),
// polygons on the 0.5 m grid.
export const BUILDING_USES = ['unknown', 'residential', 'agriculture', 'industrial', 'publicServices', 'retail', 'office'];
export const BUILDING_CONDITIONS = ['unknown', 'functional', 'declined', 'ruin'];
const response = await fetch(new URL('./${asset}', import.meta.url));
if (!response.ok) throw new Error(\`Building parts data request failed: \${response.status}\`);
// Servers that send .gz files as Content-Encoding: gzip hand over bytes the browser has already inflated
const body = new Uint8Array(await response.arrayBuffer());
const data = body[0] === 0x1f && body[1] === 0x8b
  ? new Uint8Array(await new Response(new Response(body).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  : body;
const invalidData = () => new Error('Invalid building parts data.');
if (data.length < 12) throw invalidData();
const header = new DataView(data.buffer);
const xStart = 12 + header.getUint32(4, true), zStart = xStart + header.getUint32(8, true);
if (header.getUint32(0, true) !== 0x3150594e || zStart > data.length) throw invalidData();
function stream(start, end) {
  let cursor = start;
  return {
    uint() {
      let value = 0, shift = 0, byte;
      do {
        if (cursor >= end || shift >= 28) throw invalidData();
        byte = data[cursor++];
        value |= (byte & 127) << shift;
        shift += 7;
      } while (byte & 128);
      return value;
    },
    done: () => cursor === end
  };
}
const metadata = stream(12, xStart), xs = stream(xStart, zStart), zs = stream(zStart, data.length);
const uint = () => metadata.uint();
const delta = stream => { const value = stream.uint(); return (value >>> 1) ^ -(value & 1); };
const count = uint();
if (count > xStart - 12) throw invalidData();
let x = 0, z = 0;
export const BUILDING_PARTS = [];
export const BUILDING_ATTRIBUTES = [];
for (let b = 0; b < count; b++) {
  const useCode = uint(), conditionCode = uint(), officialArea = uint(), dwellings = uint(), units = uint();
  const parts = [];
  for (let p = uint(); p > 0; p--) {
    const floors = uint(), floorsBelow = uint(), polygons = [];
    for (let n = uint(); n > 0; n--) {
      const rings = [];
      for (let n = uint(); n > 0; n--) {
        const ring = [];
        for (let n = uint(); n > 0; n--) {
          x += delta(xs); z += delta(zs);
          ring.push({ x: x * 0.5, z: z * 0.5 });
        }
        rings.push(ring);
      }
      polygons.push({ outer: rings[0], holes: rings.slice(1) });
    }
    parts.push({ floors, floorsBelow, polygons });
  }
  BUILDING_PARTS.push(parts);
  BUILDING_ATTRIBUTES.push({ use: BUILDING_USES[useCode] || 'unknown', condition: BUILDING_CONDITIONS[conditionCode] || 'unknown',
    officialArea, dwellings, units });
}
if (!metadata.done() || !xs.done() || !zs.done()) throw invalidData();
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`[cadastre] ${e.message}`); process.exit(1); });
}
