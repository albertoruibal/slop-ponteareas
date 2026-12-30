// Ponteareas spatial configuration in the shared local tangent plane frame:
// x = east, z = south (north = -z), origin at 42.17426, -8.50506, bearing 0 deg (true north on -z).
//
// The street layer is generated from OpenStreetMap centrelines (js/ponteareas-geodata.js); the bounding box comes
// from the saved OSM snapshot bbox 42.155,-8.541,42.193,-8.470, with a 100 m ground margin.

import { GEO } from './ponteareas-geodata.js';
import {
  TERRAIN,
  terrainGridHeight,
  rawHeightAt as rawTerrainHeightAt,
  rawHeightAt,
  waterCorridorHeightAt,
  corridorAffectsRect,
  corridorCoreMarginAt,
  terrainMeshHeightAt,
  terrainTiltAt,
  surfaceHeightAt,
  createRoadBridgeProfile,
  createStoneBridgeProfile,
  isStoneBridge
} from './ponteareas-terrain.js';

// The world height used by roads, vehicles and pedestrians follows the terrain, but rides over bridge decks.
function terrainHeightAt(x, z) {
  return surfaceHeightAt(x, z);
}

const toPts = (flat) => {
  const out = [];
  for (let i = 0; i < flat.length; i += 2) out.push({ x: flat[i], z: flat[i + 1] });
  return out;
};

const BOUNDS = { minX: -3050, maxX: 3000, minZ: -2200, maxZ: 2250 };
const ISLAND_BOUNDS = {
  ...BOUNDS,
  sidewalkHeight: 0.22,
  waterLevel: -2.2
};

const WORLD_OUTLINE = [
  { x: BOUNDS.minX, z: BOUNDS.minZ },
  { x: BOUNDS.maxX, z: BOUNDS.minZ },
  { x: BOUNDS.maxX, z: BOUNDS.maxZ },
  { x: BOUNDS.minX, z: BOUNDS.maxZ }
];

const CENTRAL_PARK_BOUNDS = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };

const ALL_AVENUES = [];
const AVENUES = [];
const STREETS = [];
const ALL_STREETS = [];
const CITY_POLYGONS = GEO.cityPolygons || [];
function pointInCityRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1];
    const xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function isInCity(x, z) {
  if (!CITY_POLYGONS.length) return true;
  return CITY_POLYGONS.some((ring) => pointInCityRing(x, z, ring));
}
const ROADS = GEO.roads.map(([name, w, dir, lanes, hw, flat, roundabout, inCity]) => ({
  name, raw: name, w, dir, lanes, highway: !!hw, roundabout: !!roundabout,
  inCity: inCity === undefined ? true : !!inCity, pts: toPts(flat)
}));
const BRIDGES = (GEO.bridges || []).map((bridge) => ({
  ...bridge,
  pts: toPts(bridge.pts)
}));
const BLOCKS = [];
const ROAD_GRAPH = GEO.roadGraph;

// Spatial index of OSM road segments: nearestRoads labels, and the synthetic sidewalk band around every road.
const ROAD_CELL = 32;
const ROAD_SEGMENTS = [];
const ROAD_GRID = new Map();
{
  const nodes = ROAD_GRAPH.nodes;
  const pointAt = (i) => [nodes[i * 2], nodes[i * 2 + 1]];
  const add = (seg) => {
    ROAD_SEGMENTS.push(seg);
    const ix0 = Math.floor(Math.min(seg.ax, seg.bx) / ROAD_CELL);
    const ix1 = Math.floor(Math.max(seg.ax, seg.bx) / ROAD_CELL);
    const iz0 = Math.floor(Math.min(seg.az, seg.bz) / ROAD_CELL);
    const iz1 = Math.floor(Math.max(seg.az, seg.bz) / ROAD_CELL);
    for (let ix = ix0; ix <= ix1; ix++) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const k = ix + ',' + iz;
        let list = ROAD_GRID.get(k);
        if (!list) ROAD_GRID.set(k, (list = []));
        list.push(seg);
      }
    }
  };
  for (const link of ROAD_GRAPH.links) {
    const [a, b, nameIndex, w, lanes, dir, inner] = link;
    const pts = [pointAt(a)];
    for (let i = 0; i < inner.length; i += 2) pts.push([inner[i], inner[i + 1]]);
    pts.push(pointAt(b));
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      if (ax === bx && az === bz) continue;
      add({ ax, az, bx, bz, half: w / 2, name: ROAD_GRAPH.names[nameIndex], nameIndex, dir, width: w });
    }
  }
}
function roadSegmentsNear(x, z, radius) {
  const r = Math.max(radius, 1);
  const ix0 = Math.floor((x - r) / ROAD_CELL), ix1 = Math.floor((x + r) / ROAD_CELL);
  const iz0 = Math.floor((z - r) / ROAD_CELL), iz1 = Math.floor((z + r) / ROAD_CELL);
  const seen = new Set();
  const out = [];
  for (let ix = ix0; ix <= ix1; ix++) {
    for (let iz = iz0; iz <= iz1; iz++) {
      for (const seg of ROAD_GRID.get(ix + ',' + iz) || []) {
        if (seen.has(seg)) continue;
        seen.add(seg);
        out.push(seg);
      }
    }
  }
  return out;
}
function distanceToSegment(x, z, seg) {
  const dx = seg.bx - seg.ax, dz = seg.bz - seg.az;
  const l2 = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((x - seg.ax) * dx + (z - seg.az) * dz) / l2));
  return { d: Math.hypot(seg.ax + t * dx - x, seg.az + t * dz - z), dx, dz };
}

// One synthetic open block represents every OSM sidewalk band (road edge + 0.15..2.5 m). Phase 3 has no parcels yet.
const SIDEWALK_BLOCK = {
  id: 0, poly: WORLD_OUTLINE, open: true, park: 0, parkName: '', median: false, rect: true, rects: [],
  area: 0, minX: BOUNDS.minX, maxX: BOUNDS.maxX, minZ: BOUNDS.minZ, maxZ: BOUNDS.maxZ,
  cx: 0, cz: 0, frames: null
};

const CUT_Z = BOUNDS.minZ;
// Hand-modelled landmarks on their real OSM footprints (bbox centre, principal long-axis angle in radians, ring).
const LANDMARK_SITES = {
  'Igrexa de San Miguel de Ponteareas': {
    x: 18.2, z: 37.32, w: 33.33, d: 19.6, angle: 1.2365, height: 26, type: 'church',
    ring: toPts([5.41,24.04, 11.3,21.98, 17.29,19.96, 21.1,30.72, 23.42,37.01, 26.56,35.87, 30.99,48.16, 25.86,50.08, 24.66,52.11, 23.13,53.16, 21.42,53.73, 19.52,53.65, 17.62,52.96, 12.51,54.68, 8.22,42.23, 11.54,41.21])
  },
  'Concello de Ponteareas': {
    x: 159.37, z: 85.41, w: 30.16, d: 21.1, angle: -1.5368, height: 18, type: 'townhall',
    ring: toPts([154.85,70.17, 170.32,73.93, 167.3,87.07, 163.89,100.66, 148.43,96.89, 151.74,83.7])
  },
  'Pazo dos Sarmiento': {
    x: 206.08, z: 358.98, w: 29.62, d: 25.65, angle: -0.0653, height: 17, type: 'manor',
    ring: toPts([190.68,352.8, 193.58,361.9, 210.23,356.97, 211.71,361.67, 213.29,361.02, 213.92,363.78, 201.09,364.68, 200.69,361.03, 195.2,362.09, 195.18,365.22, 195.5,365.2, 195.53,372.4, 221.48,370.03, 212.85,345.56])
  },
  'Capela dos Remedios': {
    x: -587.54, z: -421.74, w: 14.95, d: 9.84, angle: -1.2556, height: 13, type: 'chapel',
    ring: toPts([-592.47,-415.49, -584.81,-414.27, -582.62,-428, -590.28,-429.21])
  },
  'Capela de San Roque': {
    x: -502.36, z: -254.94, w: 8.68, d: 8.62, angle: 0.925, height: 11, type: 'chapel',
    ring: toPts([-505.36,-258.12, -499.35,-258.11, -499.36,-251.76, -505.37,-251.77])
  },
  'Auditorio Reveriano Soutullo': {
    x: -130.64, z: -8.94, w: 60.33, d: 24.89, angle: -0.1858, height: 15, type: 'auditorium',
    ring: toPts([-161.07,-7.51, -157.76,-8.15, -157.75,-9.71, -157.89,-15.12, -154.66,-15.75, -152.86,-17.48, -150.8,-18.12, -148.74,-18.25, -146.4,-17.31, -127.1,-20.87, -110.36,-23.97, -108.09,-24.24, -105.65,-24, -103.89,-22.56, -102.7,-21.12, -101.93,-19.46, -100.25,-10.17, -100.21,-7.69, -100.98,-5.95, -102.21,-4.37, -104.28,-3.08, -123.25,0.42, -142.24,3.92, -143.78,5.59, -146.23,6.35, -148.54,6.16, -150.24,5.44, -153.66,5.79, -155.78,0.93, -156.25,-0.53, -159.43,0, -160.2,-3.78])
  },
  'MercaTea': {
    x: 231.49, z: -135.23, w: 54.95, d: 29.65, angle: -0.0144, height: 11, type: 'market',
    ring: toPts([254.3,-147.42, 253.95,-140.26, 258.85,-140.02, 258.37,-129.84, 253.18,-130.08, 252.74,-120.74, 204.14,-123.03, 204.4,-128.36, 204.57,-132, 204.72,-135.26, 204.99,-141.01, 205.07,-142.71, 205.4,-149.72])
  },
  'Biblioteca Municipal de Ponteareas': {
    x: -273.18, z: -53.36, w: 18.75, d: 11.99, angle: 0.9565, height: 10, type: 'library',
    ring: toPts([-282.64,-58.1, -278.65,-60.58, -273.3,-63.9, -263.72,-48.51, -271.72,-43.66, -273.1,-42.82])
  },
  'A Ponte dos Remedios': {
    x: -495.9, z: -303.8, w: 15.6, d: 74.6, angle: 0, height: 6, type: 'bridge',
    ring: toPts([-493.7,-339, -504.1,-269.4, -498.1,-268.6, -487.7,-338.2])
  }
};

// OSM-verified places in the Ponteareas snapshot (no Praza de España, Estación or Rons tags exist in the file).
const LANDMARKS = [
  { id: 'praza', name: 'Praza Maior', short: 'Praza Maior', x: -85.8, z: -148.8, district: 'Ponteareas' },
  { id: 'sanmiguel', name: 'Igrexa de San Miguel', short: 'San Miguel', x: 18.25, z: 37.25, district: 'Ponteareas' },
  { id: 'concello', name: 'Concello de Ponteareas', short: 'Concello', x: 159.5, z: 85.25, district: 'Ponteareas' },
  { id: 'rioTea', name: 'Río Tea', short: 'Río Tea', x: -541, z: -597, district: 'Río Tea' },
  { id: 'remedios', name: 'A Ponte dos Remedios', short: 'Ponte dos Remedios', x: -495.9, z: -303.8, district: 'Río Tea' },
  { id: 'pazo', name: 'Pazo dos Sarmiento', short: 'Pazo Sarmiento', x: 206, z: 359, district: 'Ponteareas' }
];
const PONTEAREAS_LANDMARKS = LANDMARKS;
const PONTEAREAS_SPAWN = { x: -85.8, z: -148.8, heading: 0 };

// Street-level arrivals shared by every travel mode. Heading 0 faces south (+z), PI north.
const TELEPORT_LOCATIONS = {
  praza: { x: -85.8, z: -148.8, heading: 0 },
  sanmiguel: { x: 17.4, z: 62.5, heading: Math.atan2(18.25 - 17.4, 37.25 - 62.5) },
  concello: { x: 153.4, z: 115.8, heading: Math.atan2(159.5 - 153.4, 85.25 - 115.8) },
  remedios: { x: -495.9, z: -303.8, heading: Math.atan2(-501.1 + 490.7, -269 + 338.6) }
};

function streetZ(n) {
  return PONTEAREAS_SPAWN.z + (37 - n) * 80;
}
function avenueX(id) {
  return 0;
}
function getIslandBoundsAtZ(z) {
  return { westX: BOUNDS.minX, eastX: BOUNDS.maxX };
}
function districtAt(x, z) {
  return 'ponteareas';
}
function blockAt(x, z) {
  let nearSidewalk = false;
  for (const seg of roadSegmentsNear(x, z, 16)) {
    const { d } = distanceToSegment(x, z, seg);
    if (d <= seg.half + 0.05) return null;
    if (d <= seg.half + 2.5 && isInCity(x, z)) nearSidewalk = true;
  }
  return nearSidewalk ? SIDEWALK_BLOCK : null;
}
function isOnRoad(x, z, margin = 0) {
  const clear = Math.max(0, Number.isFinite(margin) ? margin : 0);
  for (const seg of roadSegmentsNear(x, z, clear + 24)) {
    if (distanceToSegment(x, z, seg).d <= seg.half + clear) return true;
  }
  return false;
}
const onRoad = isOnRoad;
function nearestRoads(x, z, radius = 60) {
  const best = new Map();
  for (const seg of roadSegmentsNear(x, z, radius)) {
    const { d, dx, dz } = distanceToSegment(x, z, seg);
    if (d > radius) continue;
    const name = seg.name;
    const prev = best.get(name);
    if (!prev || d < prev.dist) {
      best.set(name, {
        road: { name, raw: name, w: seg.width, dir: seg.dir, highway: seg.width >= 9 },
        dist: d, horizontal: Math.abs(dx) > Math.abs(dz)
      });
    }
  }
  return [...best.values()].sort((a, b) => a.dist - b.dist);
}
function getBlockBounds(col, row) {
  return { col, row, minX: 0, maxX: 0, minZ: 0, maxZ: 0, cx: 0, cz: 0, width: 0, depth: 0,
    sidewalkMinX: 0, sidewalkMaxX: 0, sidewalkMinZ: 0, sidewalkMaxZ: 0 };
}
function getLocationLabel(x, z) {
  let best = 'Ponteareas';
  let bestD = 55;
  for (const lm of LANDMARKS) {
    const d = Math.hypot(x - lm.x, z - lm.z);
    if (d < bestD) {
      bestD = d;
      best = lm.name;
    }
  }
  if (bestD < 55) return best;
  const near = nearestRoads(x, z, 45).filter((r) => !/^Unnamed/.test(r.road.name));
  if (!near.length) return 'Ponteareas';
  if (near.length > 1 && near[1].dist < 16 && near[0].road.name !== near[1].road.name) {
    return `${near[0].road.name} & ${near[1].road.name}`;
  }
  return near[0].road.name;
}
function fromOldFrame(x, z) {
  return { x, z };
}
function isTypingInField(e) {
  return e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT');
}

const SIGNAL_TIMING = { cycle: 60, avenueAmber: 26, avenueRed: 30, streetAmber: 56, walk: 7 };
function signalPhase(time, isAvenue) {
  const { cycle, avenueAmber, avenueRed, streetAmber } = SIGNAL_TIMING;
  const t = ((time % cycle) + cycle) % cycle;
  if (isAvenue) return t < avenueAmber ? 'green' : t < avenueRed ? 'amber' : 'red';
  return t < avenueRed ? 'red' : t < streetAmber ? 'green' : 'amber';
}
function walkSignal(time, isAvenue) {
  const { cycle, avenueRed, walk } = SIGNAL_TIMING;
  const t = (((time - (isAvenue ? 0 : avenueRed)) % cycle) + cycle) % cycle;
  return t < walk;
}

export {
  AVENUES,
  ALL_AVENUES,
  CENTRAL_PARK_BOUNDS,
  getIslandBoundsAtZ,
  WORLD_OUTLINE,
  STREETS,
  ALL_STREETS,
  ROADS,
  BRIDGES,
  ROAD_GRAPH,
  CITY_POLYGONS,
  isInCity,
  LANDMARKS,
  PONTEAREAS_LANDMARKS,
  PONTEAREAS_SPAWN,
  LANDMARK_SITES,
  TELEPORT_LOCATIONS,
  ISLAND_BOUNDS,
  BLOCKS,
  TERRAIN,
  terrainGridHeight,
  rawTerrainHeightAt,
  rawHeightAt,
  waterCorridorHeightAt,
  corridorAffectsRect,
  corridorCoreMarginAt,
  terrainMeshHeightAt,
  surfaceHeightAt,
  createRoadBridgeProfile,
  createStoneBridgeProfile,
  isStoneBridge,
  terrainHeightAt,
  terrainTiltAt,
  CUT_Z,
  SIGNAL_TIMING,
  streetZ,
  avenueX,
  districtAt,
  blockAt,
  isOnRoad,
  onRoad,
  nearestRoads,
  getBlockBounds,
  getLocationLabel,
  fromOldFrame,
  isTypingInField,
  signalPhase,
  walkSignal
};

