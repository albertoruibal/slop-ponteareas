import * as THREE from 'three/webgpu';
import {
  createWaterMaterial, createRoadSurfaceMaterial, createSidewalkMaterial,
  createStoneArchBridgeMaterial, createCobbleBridgeDeckMaterial
} from './tsl-materials.js';
import { WATER_POLYGONS, WATER_LINES } from './ponteareas-water.js';
import {
  ROADS, BRIDGES, TERRAIN, terrainGridHeight, terrainHeightAt,
  rawTerrainHeightAt, createRoadBridgeProfile, createStoneBridgeProfile, isStoneBridge, isInCity,
  corridorAffectsRect, corridorCoreMarginAt, terrainMeshHeightAt, waterCorridorHeightAt
} from './city-config.js';

// Ponteareas ground shell: SRTM terrain, OSM water bodies/watercourses, raised sidewalks and asphalt road ribbons,
// all generated from the OpenStreetMap snapshot. The drivable graph comes from ponteareas-geodata.js.

const baseTerrainHeightAt = typeof rawTerrainHeightAt === 'function' ? rawTerrainHeightAt : terrainHeightAt;
const makeRoadBridgeProfile = typeof createRoadBridgeProfile === 'function'
  ? createRoadBridgeProfile
  : fallbackRoadBridgeProfile;
const makeStoneBridgeProfile = typeof createStoneBridgeProfile === 'function'
  ? createStoneBridgeProfile
  : fallbackStoneBridgeProfile;
const isStoneSpan = typeof isStoneBridge === 'function'
  ? isStoneBridge
  : (bridge) => /remedios|roman/i.test(bridge?.name || '') || bridge?.surface === 'cobblestone';
const ROAD_BRIDGE_CLASSES = new Set([
  'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'pedestrian', 'service'
]);

// Minimal duplicate of ponteareas-terrain.js's profile builder for isolated unit harnesses that stub out
// city-config without the shared helper.
function fallbackRoadBridgeProfile(bridge, heightAt) {
  const rawPts = bridge?.pts || [];
  const pts = [];
  if (rawPts.length && typeof rawPts[0] === 'number') {
    for (let i = 0; i + 1 < rawPts.length; i += 2) pts.push({ x: rawPts[i], z: rawPts[i + 1] });
  } else {
    for (const p of rawPts) if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) pts.push({ x: p.x, z: p.z });
  }
  if (pts.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const length = cum[cum.length - 1];
  if (!(length > 2)) return null;
  const width = Math.max(2, bridge.width || 7);
  const halfW = width * 0.5;
  const footHalfW = halfW + 2.5 + 0.25;
  const hA = heightAt(pts[0].x, pts[0].z);
  const hB = heightAt(pts[pts.length - 1].x, pts[pts.length - 1].z);
  const pointAt = (s) => {
    const dist = Math.max(0, Math.min(length, s));
    let i = 0;
    while (i + 1 < cum.length - 1 && cum[i + 1] < dist) i++;
    const segLen = cum[i + 1] - cum[i] || 1;
    const t = Math.max(0, Math.min(1, (dist - cum[i]) / segLen));
    const a = pts[i], b = pts[i + 1];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const tangentAt = (s) => {
    const dist = Math.max(0, Math.min(length, s));
    let i = 0;
    while (i + 1 < cum.length - 1 && cum[i + 1] < dist) i++;
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z;
    const len = Math.hypot(dx, dz) || 1;
    return { x: dx / len, z: dz / len };
  };
  let camber = Math.min(4.2, Math.max(1.2, length * 0.045));
  for (let i = 1; i < 32; i++) {
    const t = i / 32;
    const p = pointAt(length * t);
    const raw = heightAt(p.x, p.z);
    const linear = hA + (hB - hA) * t;
    const sin = Math.sin(Math.PI * t);
    const rise = raw + 0.35 - linear;
    if (sin > 0.1 && rise > 0.2) camber = Math.max(camber, rise / sin);
  }
  camber = Math.min(camber, Math.max(6, length * 0.12));
  const refAtS = (s) => {
    const t = Math.max(0, Math.min(1, s / length));
    return hA + (hB - hA) * t + camber * Math.sin(Math.PI * t);
  };
  const project = (x, z) => {
    let bestS = 0, bestD2 = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      const ax = pts[i].x, az = pts[i].z;
      const dx = pts[i + 1].x - ax, dz = pts[i + 1].z - az;
      const l2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      const px = ax + dx * t, pz = az + dz * t;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = cum[i] + Math.sqrt(l2) * t;
      }
    }
    return { s: bestS, distance: Math.sqrt(bestD2) };
  };
  return { bridge, pts, cum, length, width, halfW, footHalfW, camber, hA, hB, pointAt, tangentAt, refAtS, project };
}

// Minimal duplicate of ponteareas-terrain.js's stone bridge profile builder for isolated unit harnesses.
function fallbackStoneBridgeProfile(bridge, heightAt) {
  const rawPts = bridge?.pts || [];
  const pts = [];
  if (rawPts.length && typeof rawPts[0] === 'number') {
    for (let i = 0; i + 1 < rawPts.length; i += 2) pts.push({ x: rawPts[i], z: rawPts[i + 1] });
  } else {
    for (const p of rawPts) if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) pts.push({ x: p.x, z: p.z });
  }
  if (pts.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const length = cum[cum.length - 1];
  if (!(length > 4)) return null;
  const width = Math.max(2.8, bridge.width || 4.8);
  const halfW = Math.max(1.4, width * 0.5);
  const parapetT = Math.min(0.45, halfW * 0.22);
  const deckHalfW = halfW - parapetT;
  const hA = heightAt(pts[0].x, pts[0].z) + 0.22;
  const hB = heightAt(pts[pts.length - 1].x, pts[pts.length - 1].z) + 0.22;
  const pointAt = (s) => {
    const dist = Math.max(0, Math.min(length, s));
    let i = 0;
    while (i + 1 < cum.length - 1 && cum[i + 1] < dist) i++;
    const segLen = cum[i + 1] - cum[i] || 1;
    const t = Math.max(0, Math.min(1, (dist - cum[i]) / segLen));
    const a = pts[i], b = pts[i + 1];
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const tangentAt = (s) => {
    const dist = Math.max(0, Math.min(length, s));
    let i = 0;
    while (i + 1 < cum.length - 1 && cum[i + 1] < dist) i++;
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z;
    const len = Math.hypot(dx, dz) || 1;
    return { x: dx / len, z: dz / len };
  };
  let camber = Math.min(2.3, length * 0.032);
  for (let i = 1; i < 32; i++) {
    const t = i / 32;
    const p = pointAt(length * t);
    const raw = heightAt(p.x, p.z);
    const linear = hA + (hB - hA) * t;
    const sin = Math.sin(Math.PI * t);
    const need = raw + 0.55 - linear;
    if (sin > 0.1 && need > 0.2) camber = Math.max(camber, need / sin);
  }
  camber = Math.min(camber, Math.max(6, length * 0.12));
  const deckY = (s) => {
    const t = Math.max(0, Math.min(1, s / length));
    return hA + (hB - hA) * t + camber * Math.sin(Math.PI * t);
  };
  const deckTop = (s) => deckY(s) + 0.02;
  return {
    bridge, pts, cum, length, width, halfW, footHalfW: deckHalfW, deckHalfW, parapetT,
    parapetH: 0.95, slab: 0.5, camber, hA, hB, stone: true,
    deckY, deckTop, refAtS: deckTop, pointAt, tangentAt
  };
}

let parkClearings = null;
const parkTreeSites = [];
const parkLampSites = [];
const pavedPlazaRects = [];
const sidewalkBlocks = [];
const fdrViaduct = null;

function getStreetGroundHeight(x, z) {
  return terrainHeightAt(x, z) + 0.22;
}

const SIDEWALK_Y = 0.22;
const ROAD_SURFACE_Y = 0.02;
const SIDEWALK_WIDTH = 2.5; // sidewalk band either side of the road, matching blockAt() in city-config.js
const CORRIDOR_QUERY_RADIUS = 4; // how far a water ribbon centreline may sit from its graded channel profile
const WATER_POLYGON_REACH = 80; // riverbank polygons sit within this distance of their watercourse centreline

// Clip a convex polygon against one terrain triangle (vertices ordered up-facing). Keeps the subject's winding so the
// clipped pieces still face up.
function clipPolygonToTriangle(poly, tri) {
  let out = poly;
  for (let e = 0; e < 3 && out.length; e++) {
    const [px, pz] = tri[e];
    const [qx, qz] = tri[(e + 1) % 3];
    const ex = qx - px, ez = qz - pz;
    const next = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[i];
      const b = out[(i + 1) % out.length];
      const da = ez * (a[0] - px) - ex * (a[1] - pz);
      const db = ez * (b[0] - px) - ex * (b[1] - pz);
      if (da >= -1e-9) next.push(a);
      if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) {
        const t = da / (da - db);
        next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    out = next;
  }
  return out;
}

function pushClippedPolygon(positions, indices, poly, y, heightAt = baseTerrainHeightAt) {
  const cleaned = [];
  for (const p of poly) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.abs(prev[0] - p[0]) > 1e-6 || Math.abs(prev[1] - p[1]) > 1e-6) cleaned.push(p);
  }
  if (cleaned.length > 1) {
    const first = cleaned[0], last = cleaned[cleaned.length - 1];
    if (Math.abs(first[0] - last[0]) <= 1e-6 && Math.abs(first[1] - last[1]) <= 1e-6) cleaned.pop();
  }
  if (cleaned.length < 3) return;
  const base = positions.length / 3;
  for (const [x, z] of cleaned) positions.push(x, heightAt(x, z) + y, z);
  for (let i = 1; i + 1 < cleaned.length; i++) {
    const ax = cleaned[0][0], az = cleaned[0][1];
    const bx = cleaned[i][0], bz = cleaned[i][1];
    const cx = cleaned[i + 1][0], cz = cleaned[i + 1][1];
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (crossY > 1e-9) indices.push(base, base + i, base + i + 1);
  }
}

// Ribbon strip along a centreline, front face up (counter-clockwise seen from above), following the terrain height:
// `offset` shifts it sideways from the centreline, so a sidewalk can run beside the carriageway instead of over it.
// Each quad is clipped against the terrain mesh's own triangles so it matches the ground plane for plane and the
// terrain can never poke through a road, sidewalk or water ribbon on a hill.
// Bridge decks are curved along their span; resample their centrelines so long ribbon quads follow the camber
// instead of cutting a straight chord beneath the bridge deck.
function densifyPolyline(points, step) {
  if (!points || points.length < 2) return points;
  const out = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  const last = points[points.length - 1];
  out.push({ x: last.x, z: last.z });
  return out;
}

function isClosedPolyline(points) {
  if (!points || points.length < 3) return false;
  const a = points[0], b = points[points.length - 1];
  return Math.hypot(a.x - b.x, a.z - b.z) < 0.05;
}

function miterAt(points, closed, uniq, i) {
  const p = points[i];
  const normal = (a, b) => {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    return { x: -dz / len, z: dx / len };
  };
  const combine = (n1, n2) => {
    const dot = n1.x * n2.x + n1.z * n2.z;
    if (1 + dot < 1e-3) return n1;
    let x = (n1.x + n2.x) / (1 + dot);
    let z = (n1.z + n2.z) / (1 + dot);
    const len = Math.hypot(x, z);
    if (len > 2.5) { x *= 2.5 / len; z *= 2.5 / len; }
    return { x, z };
  };
  if (!closed) {
    if (i === 0) return normal(points[0], points[1]);
    if (i === points.length - 1) return normal(points[points.length - 2], p);
  }
  const k = closed && i === points.length - 1 ? 0 : i;
  const prev = closed ? points[(k - 1 + uniq) % uniq] : points[i - 1];
  const next = closed ? points[(k + 1) % uniq] : points[i + 1];
  return combine(normal(prev, p), normal(p, next));
}

function offsetPolyline(points, offset) {
  const out = [];
  const closed = isClosedPolyline(points);
  const uniq = closed ? points.length - 1 : points.length;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const m = miterAt(points, closed, uniq, i);
    out.push({ x: p.x + m.x * offset, z: p.z + m.z * offset });
  }
  return out;
}

function pointDistance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function polylineLength(points) {
  let length = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    length += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z);
  }
  return length;
}

function distanceToPolyline(x, z, points) {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / l2));
    const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
    if (d < best) best = d;
  }
  return best;
}

function fitCircleCenter(points) {
  let n = 0, sx = 0, sz = 0, sxx = 0, szz = 0, sxz = 0, sxr = 0, szr = 0, sr = 0;
  for (const p of points) {
    const r = p.x * p.x + p.z * p.z;
    n++; sx += p.x; sz += p.z;
    sxx += p.x * p.x; szz += p.z * p.z; sxz += p.x * p.z;
    sxr += p.x * r; szr += p.z * r; sr += r;
  }
  const m = [[sxx, sxz, sx, sxr], [sxz, szz, sz, szr], [sx, sz, n, sr]];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    if (Math.abs(m[pivot][col]) < 1e-9) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const f = m[row][col] / m[col][col];
      for (let k = col; k < 4; k++) m[row][k] -= f * m[col][k];
    }
  }
  return { x: m[0][3] / m[0][0] * 0.5, z: m[1][3] / m[1][1] * 0.5 };
}

function orderRoundaboutLoop(roads) {
  if (roads.length === 1) return roads[0].pts.map((p) => ({ x: p.x, z: p.z }));
  const unused = new Set(roads);
  const first = roads[0];
  unused.delete(first);
  let loop = first.pts.map((p) => ({ x: p.x, z: p.z }));
  while (unused.size) {
    const end = loop[loop.length - 1];
    let next = null;
    for (const road of unused) {
      if (pointDistance(road.pts[0], end) < 0.5 || pointDistance(road.pts[road.pts.length - 1], end) < 0.5) {
        next = road;
        break;
      }
    }
    if (!next) break;
    unused.delete(next);
    const pts = pointDistance(next.pts[0], end) < 0.5
      ? next.pts
      : [...next.pts].reverse();
    for (let i = 1; i < pts.length; i++) loop.push({ x: pts[i].x, z: pts[i].z });
  }
  return loop;
}

function buildRoundaboutGroups(roads) {
  const roundabouts = roads.filter((r) => r.roundabout && r.pts && r.pts.length >= 2);
  const parent = roundabouts.map((_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    a = find(a); b = find(b);
    if (a !== b) parent[b] = a;
  };
  for (let i = 0; i < roundabouts.length; i++) {
    for (let j = i + 1; j < roundabouts.length; j++) {
      if (roundabouts[i].pts.some((p) => roundabouts[j].pts.some((q) => pointDistance(p, q) < 0.5))) union(i, j);
    }
  }
  const byRoot = new Map();
  roundabouts.forEach((road, i) => {
    const root = find(i);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(road);
  });
  const groups = [];
  for (const members of byRoot.values()) {
    const loop = orderRoundaboutLoop(members);
    if (loop.length < 3) continue;
    const fit = fitCircleCenter(loop) || (() => {
      let x = 0, z = 0;
      for (const p of loop) { x += p.x; z += p.z; }
      return { x: x / loop.length, z: z / loop.length };
    })();
    let radius = 0;
    for (const p of loop) radius += Math.hypot(p.x - fit.x, p.z - fit.z);
    radius /= loop.length;
    const halfWidth = Math.max(...members.map((r) => r.w * 0.5));
    groups.push({
      roads: members, loop, denseLoop: densifyPolyline(loop, 1.5),
      cx: fit.x, cz: fit.z, radius, halfWidth,
      width: Math.max(...members.map((r) => r.w)), approaches: [], nearbyRoads: [], roadGroups: []
    });
  }
  const approachGroups = new Map();
  for (const road of roads) {
    if (road.roundabout || !road.pts || road.pts.length < 2) continue;
    const ends = [road.pts[0], road.pts[road.pts.length - 1]];
    const linked = [];
    for (const group of groups) {
      if (!group.loop.some((p) => ends.some((e) => pointDistance(p, e) < 0.5))) continue;
      linked.push(group);
      group.approaches.push(road);
    }
    if (linked.length) approachGroups.set(road, linked);
  }
  for (const group of groups) {
    const approachSet = new Set(group.approaches);
    const cutoff = group.radius + group.halfWidth + 25;
    for (const road of roads) {
      if (road.roundabout || !road.pts || road.pts.length < 2) continue;
      if (approachSet.has(road) || distanceToPolyline(group.cx, group.cz, road.pts) <= cutoff) {
        group.nearbyRoads.push(road);
      }
    }
  }
  return { groups, approachGroups };
}

function createSidewalkClipIndex(roads) {
  const CELL = 50;
  const grid = new Map();
  let maxThreshold = 0;
  for (const road of roads) {
    if (!road.pts || road.pts.length < 2) continue;
    const threshold = road.w * 0.5 + SIDEWALK_WIDTH * 0.5;
    const entry = { road, pts: road.pts, threshold };
    if (threshold > maxThreshold) maxThreshold = threshold;
    for (let i = 0; i + 1 < road.pts.length; i++) {
      const a = road.pts[i], b = road.pts[i + 1];
      const minX = Math.min(a.x, b.x) - threshold, maxX = Math.max(a.x, b.x) + threshold;
      const minZ = Math.min(a.z, b.z) - threshold, maxZ = Math.max(a.z, b.z) + threshold;
      const ix0 = Math.floor(minX / CELL), ix1 = Math.floor(maxX / CELL);
      const iz0 = Math.floor(minZ / CELL), iz1 = Math.floor(maxZ / CELL);
      for (let ix = ix0; ix <= ix1; ix++) {
        for (let iz = iz0; iz <= iz1; iz++) {
          const key = ix + ',' + iz;
          let list = grid.get(key);
          if (!list) grid.set(key, list = []);
          list.push(entry);
        }
      }
    }
  }
  return {
    collect(points, exclude) {
      const found = new Set();
      for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i], b = points[i + 1];
        const minX = Math.min(a.x, b.x) - maxThreshold, maxX = Math.max(a.x, b.x) + maxThreshold;
        const minZ = Math.min(a.z, b.z) - maxThreshold, maxZ = Math.max(a.z, b.z) + maxThreshold;
        const ix0 = Math.floor(minX / CELL), ix1 = Math.floor(maxX / CELL);
        const iz0 = Math.floor(minZ / CELL), iz1 = Math.floor(maxZ / CELL);
        for (let ix = ix0; ix <= ix1; ix++) {
          for (let iz = iz0; iz <= iz1; iz++) {
            for (const entry of grid.get(ix + ',' + iz) || []) {
              if (!exclude.has(entry.road)) found.add(entry);
            }
          }
        }
      }
      return [...found].map((entry) => ({ pts: entry.pts, threshold: entry.threshold }));
    }
  };
}

function splitPolylineOutsideCorridors(points, corridors, step = 1) {
  if (!corridors.length) return [points];
  const boxes = [];
  for (const corridor of corridors) {
    for (let i = 0; i + 1 < corridor.pts.length; i++) {
      const a = corridor.pts[i], b = corridor.pts[i + 1];
      boxes.push({
        minX: Math.min(a.x, b.x) - corridor.threshold, maxX: Math.max(a.x, b.x) + corridor.threshold,
        minZ: Math.min(a.z, b.z) - corridor.threshold, maxZ: Math.max(a.z, b.z) + corridor.threshold
      });
    }
  }
  const inside = (p) => corridors.some((c) => distanceToPolyline(p.x, p.z, c.pts) < c.threshold);
  const near = (minX, maxX, minZ, maxZ) => {
    for (const box of boxes) {
      if (maxX < box.minX || minX > box.maxX || maxZ < box.minZ || minZ > box.maxZ) continue;
      return true;
    }
    return false;
  };
  const dense = [];
  const emit = (a, b, depth) => {
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minZ = Math.min(a.z, b.z), maxZ = Math.max(a.z, b.z);
    if (!near(minX, maxX, minZ, maxZ)) {
      dense.push({ x: a.x, z: a.z });
      return;
    }
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length <= step || depth >= 24) {
      dense.push({ x: a.x, z: a.z });
      return;
    }
    const mid = { x: (a.x + b.x) * 0.5, z: (a.z + b.z) * 0.5 };
    emit(a, mid, depth + 1);
    emit(mid, b, depth + 1);
  };
  for (let i = 0; i + 1 < points.length; i++) emit(points[i], points[i + 1], 0);
  const last = points[points.length - 1];
  dense.push({ x: last.x, z: last.z });
  const closed = pointDistance(dense[0], dense[dense.length - 1]) < 0.05;
  let ordered = dense;
  if (closed) {
    const uniq = dense.slice(0, -1);
    const startIdx = uniq.findIndex(inside);
    if (startIdx < 0) return [dense];
    ordered = [];
    for (let k = 0; k < uniq.length; k++) ordered.push(uniq[(startIdx + k) % uniq.length]);
    ordered.push(ordered[0]);
  }
  const pieces = [];
  let current = null;
  const boundary = (a, b, fa) => {
    let lo = 0, hi = 1;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      const p = { x: a.x + (b.x - a.x) * mid, z: a.z + (b.z - a.z) * mid };
      if (inside(p) === fa) lo = mid; else hi = mid;
    }
    const t = (lo + hi) * 0.5;
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  for (let i = 0; i + 1 < ordered.length; i++) {
    const a = ordered[i], b = ordered[i + 1];
    const fa = inside(a), fb = inside(b);
    if (!fa && !fb) {
      if (!current) { current = []; pieces.push(current); }
      current.push(b);
    } else if (!fa && fb) {
      if (!current) { current = []; pieces.push(current); }
      current.push(boundary(a, b, false));
      current = null;
    } else if (fa && !fb) {
      current = [boundary(a, b, true), b];
      pieces.push(current);
    }
  }
  return pieces.filter((p) => p.length >= 2);
}

function buildRibbon(points, width, y, offset = 0, heightAt = baseTerrainHeightAt, sectionHeights = null) {
  const positions = [];
  const indices = [];
  const half = width * 0.5;
  const { minX, minZ, cellX, cellZ } = TERRAIN;
  const crossSections = [];
  const closed = isClosedPolyline(points);
  const uniq = closed ? points.length - 1 : points.length;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const m = miterAt(points, closed, uniq, i);
    crossSections.push([
      [p.x + m.x * (offset + half), p.z + m.z * (offset + half)],
      [p.x + m.x * (offset - half), p.z + m.z * (offset - half)]
    ]);
  }
  for (let i = 0; i + 1 < crossSections.length; i++) {
    const [l0, r0] = crossSections[i];
    const [l1, r1] = crossSections[i + 1];
    const quad = [l0, l1, r1, r0];
    let quadHeightAt = heightAt;
    if (sectionHeights) {
      const a = points[i], b = points[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1e-9;
      const ha = sectionHeights[i], hb = sectionHeights[i + 1];
      quadHeightAt = (qx, qz) => {
        const t = Math.max(0, Math.min(1, ((qx - a.x) * dx + (qz - a.z) * dz) / l2));
        return ha + (hb - ha) * t;
      };
    }
    const minQX = Math.min(l0[0], l1[0], r0[0], r1[0]);
    const maxQX = Math.max(l0[0], l1[0], r0[0], r1[0]);
    const minQZ = Math.min(l0[1], l1[1], r0[1], r1[1]);
    const maxQZ = Math.max(l0[1], l1[1], r0[1], r1[1]);
    const col0 = Math.floor((minQX - minX) / cellX);
    const col1 = Math.floor((maxQX - minX) / cellX);
    const row0 = Math.floor((minQZ - minZ) / cellZ);
    const row1 = Math.floor((maxQZ - minZ) / cellZ);
    for (let row = row0; row <= row1; row++) {
      const z0 = minZ + row * cellZ, z1 = z0 + cellZ;
      for (let col = col0; col <= col1; col++) {
        const x0 = minX + col * cellX, x1 = x0 + cellX;
        const triA = [[x0, z0], [x0, z1], [x1, z0]];
        const triB = [[x1, z0], [x0, z1], [x1, z1]];
        pushClippedPolygon(positions, indices, clipPolygonToTriangle(quad, triA), y, quadHeightAt);
        pushClippedPolygon(positions, indices, clipPolygonToTriangle(quad, triB), y, quadHeightAt);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildWaterRibbon(points, width, step = 6) {
  const flat = points.map(([x, z]) => ({ x, z }));
  // Densely resample the centreline and sample its graded water profile: each cross-section then shares one level
  // instead of the left and right banks picking up different hillside heights at bends.
  const dense = densifyPolyline(flat, step);
  const sampleHeight = (x, z) => {
    if (typeof waterCorridorHeightAt === 'function') {
      const h = waterCorridorHeightAt(x, z, CORRIDOR_QUERY_RADIUS);
      if (Number.isFinite(h)) return h;
    }
    return baseTerrainHeightAt(x, z);
  };
  const sectionHeights = dense.map((p) => sampleHeight(p.x, p.z));
  // Streams sit just above the terrain but below the asphalt ribbon (0.02), so culverted road crossings stay dry
  // even where OSM does not tag a bridge.
  return buildRibbon(dense, width, 0.012, 0, baseTerrainHeightAt, sectionHeights);
}


// A hand-modelled Romanesque stone arch bridge from the surveyed OSM centreline (A Ponte dos Remedios): a cambered
// cobbled deck between ashlar parapets, semicircular arch barrels springing below the river surface, projecting
// voussoir rings, a moulded string course, pointed cutwater piers and abutment pilasters. The walking surface comes
// from the shared profile (ponteareas-terrain.js `createStoneBridgeProfile`), so the rendered deck and the ground
// height agree; `stoneBridgeColliders` keeps walkers between the parapets.
function buildStoneArchBridge(bridge, profile, terrainHeightAt, stoneMatIn, deckMatIn) {
  const pts = profile?.pts || bridge?.pts;
  if (!pts || pts.length < 2) return null;
  const A = pts[0], B = pts[pts.length - 1];
  const dx = B.x - A.x, dz = B.z - A.z;
  const chord = Math.hypot(dx, dz);
  const L = profile?.length || chord;
  if (!(L > 4)) return null;
  const ux = dx / (chord || 1), uz = dz / (chord || 1);
  const nx = -uz, nz = ux;
  const halfW = profile?.halfW ?? Math.max(1.4, (bridge.width || 4.8) * 0.5);
  const parapetT = profile?.parapetT ?? Math.min(0.45, halfW * 0.22);
  const deckHalfW = profile?.deckHalfW ?? halfW - parapetT;
  const slab = profile?.slab ?? 0.5;
  const parapetH = profile?.parapetH ?? 0.95;
  const copingH = 0.14;
  const copingOver = 0.06;
  const ringW = 0.42; // voussoir ring radial thickness
  const ringOut = 0.07; // how far the ring stands proud of the spandrel wall
  const hA = profile?.hA ?? terrainHeightAt(A.x, A.z) + 0.22;
  const hB = profile?.hB ?? terrainHeightAt(B.x, B.z) + 0.22;
  const camber = profile?.camber ?? Math.min(2.3, L * 0.032);
  const deckY = profile?.deckY || ((s) => {
    const t = Math.max(0, Math.min(1, s / L));
    return hA + (hB - hA) * t + camber * Math.sin(Math.PI * t);
  });
  const deckTopY = (s) => deckY(s) + 0.02;
  const topY = (s) => deckY(s) + parapetH;
  const copeY = (s) => topY(s) + copingH;
  const toWorld = (s, u) => [A.x + ux * s + nx * u, A.z + uz * s + nz * u];
  const pt = (s, u, y) => {
    const [x, z] = toWorld(s, u);
    return [x, y, z];
  };

  const terrainSamples = [];
  for (let i = 0; i <= 20; i++) terrainSamples.push(terrainHeightAt(...toWorld(L * i / 20, 0)));
  const minTerrain = Math.min(...terrainSamples);

  const archCount = L >= 35 ? 3 : L >= 18 ? 1 : 0;
  const span = Math.min(12.5, L * 0.42);
  const pier = archCount > 1 ? Math.min(2.6, Math.max(1.4, L * 0.032)) : 0;
  const total = archCount * span + Math.max(0, archCount - 1) * pier;
  const start = Math.max(2, (L - total) * 0.5 + L * 0.05);
  const openings = [];
  for (let k = 0; k < archCount; k++) {
    const xc = start + span * 0.5 + k * (span + pier);
    const r = span * 0.5;
    const crown = deckY(xc) - slab - 0.16;
    openings.push({ xc, r, crown, spring: crown - r });
  }
  const baseY = Math.min(minTerrain, ...openings.map((o) => o.spring)) - 1.2;
  const archY = (o, s) => {
    const d = Math.min(o.r, Math.abs(s - o.xc));
    return o.spring + Math.sqrt(Math.max(0, o.r * o.r - d * d));
  };
  const ringInnerY = (o, s) => (Math.abs(s - o.xc) <= o.r ? archY(o, s) : o.spring);
  const ringOuterY = (o, s) => {
    const d = Math.abs(s - o.xc);
    const rr = o.r + ringW;
    return d < rr ? o.spring + Math.sqrt(Math.max(0, rr * rr - d * d)) : o.spring;
  };

  const stonePos = [], stoneIdx = [], deckPos = [], deckIdx = [];
  const pushTri = (pos, idx, p0, p1, p2) => {
    const base = pos.length / 3;
    pos.push(...p0, ...p1, ...p2);
    idx.push(base, base + 1, base + 2);
  };
  const pushQuad = (pos, idx, p0, p1, p2, p3) => {
    const base = pos.length / 3;
    pos.push(...p0, ...p1, ...p2, ...p3);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  // Vertical strip on one face (constant u) between per-sample low and high curves.
  const faceStrip = (s0, s1, u, lowFn, highFn, n) => {
    for (let i = 0; i < n; i++) {
      const a = s0 + (s1 - s0) * i / n, b = s0 + (s1 - s0) * (i + 1) / n;
      pushQuad(stonePos, stoneIdx, pt(a, u, lowFn(a)), pt(b, u, lowFn(b)), pt(b, u, highFn(b)), pt(a, u, highFn(a)));
    }
  };

  const along = Math.max(6, Math.ceil(L / 1.8));

  // Spandrel walls and abutments, cut by the arch openings.
  const solidIntervals = [];
  let cursor = 0;
  for (const o of openings) {
    solidIntervals.push([cursor, o.xc - o.r]);
    cursor = o.xc + o.r;
  }
  solidIntervals.push([cursor, L]);
  for (const side of [-1, 1]) {
    const u = side * halfW;
    for (const [s0, s1] of solidIntervals) {
      if (s1 - s0 < 1e-4) continue;
      const n = Math.max(1, Math.ceil((s1 - s0) / 2.5));
      for (let i = 0; i < n; i++) {
        const a = s0 + (s1 - s0) * i / n, b = s0 + (s1 - s0) * (i + 1) / n;
        pushQuad(stonePos, stoneIdx, pt(a, u, baseY), pt(b, u, baseY), pt(b, u, topY(b)), pt(a, u, topY(a)));
      }
    }
    for (const o of openings) {
      faceStrip(o.xc - o.r, o.xc + o.r, u, (s) => archY(o, s), topY, 24);
    }
    // Moulded string course projecting just below the parapets.
    const bandLo = (s) => deckY(s) - 0.28, bandHi = (s) => deckY(s) - 0.08;
    const uBand = side * (halfW + 0.1);
    faceStrip(0, L, uBand, bandLo, bandHi, along);
    for (let i = 0; i < along; i++) {
      const a = L * i / along, b = L * (i + 1) / along;
      const uW = side * halfW;
      // top of the band and its underside
      pushQuad(stonePos, stoneIdx, pt(a, uW, bandHi(a)), pt(a, uBand, bandHi(a)),
        pt(b, uBand, bandHi(b)), pt(b, uW, bandHi(b)));
      pushQuad(stonePos, stoneIdx, pt(a, uW, bandLo(a)), pt(a, uBand, bandLo(a)),
        pt(b, uBand, bandLo(b)), pt(b, uW, bandLo(b)));
    }
  }

  // Arch barrels, pier faces and projecting voussoir rings.
  for (const o of openings) {
    const sL = o.xc - o.r, sR = o.xc + o.r;
    for (let i = 0; i < 24; i++) {
      const a = sL + (sR - sL) * i / 24, b = sL + (sR - sL) * (i + 1) / 24;
      const ya = archY(o, a), yb = archY(o, b);
      pushQuad(stonePos, stoneIdx, pt(a, -halfW, ya), pt(a, halfW, ya), pt(b, halfW, yb), pt(b, -halfW, yb));
    }
    for (const sEdge of [sL, sR]) {
      pushQuad(stonePos, stoneIdx, pt(sEdge, -halfW, baseY), pt(sEdge, halfW, baseY),
        pt(sEdge, halfW, o.spring), pt(sEdge, -halfW, o.spring));
    }
    const rr = o.r + ringW;
    const rL = o.xc - rr, rR = o.xc + rr;
    for (const side of [-1, 1]) {
      const uFace = side * (halfW + ringOut);
      faceStrip(rL, rR, uFace, (s) => ringInnerY(o, s), (s) => ringOuterY(o, s), 28);
      const uIn = side * halfW;
      for (let i = 0; i < 28; i++) {
        const a = rL + (rR - rL) * i / 28, b = rL + (rR - rL) * (i + 1) / 28;
        const ya = ringOuterY(o, a), yb = ringOuterY(o, b);
        pushQuad(stonePos, stoneIdx, pt(a, uIn, ya), pt(a, uFace, ya), pt(b, uFace, yb), pt(b, uIn, yb));
      }
    }
  }

  // Pointed cutwaters on the interior piers, rising from the riverbed to the string course.
  for (let k = 0; k + 1 < openings.length; k++) {
    const oA = openings[k], oB = openings[k + 1];
    const s0 = oA.xc + oA.r, s1 = oB.xc - oB.r;
    if (s1 - s0 < 0.4) continue;
    const sP = (s0 + s1) * 0.5;
    const pw = Math.min(0.8, (s1 - s0) * 0.36);
    const reach = 1.1;
    const yTip = deckY(sP) - 0.32;
    for (const side of [-1, 1]) {
      const uWall = side * halfW, uTip = side * (halfW + reach);
      const tipBase = pt(sP, uTip, baseY), tipTop = pt(sP, uTip, yTip);
      for (const sEdge of [sP - pw, sP + pw]) {
        const wBase = pt(sEdge, uWall, baseY), wTop = pt(sEdge, uWall, yTip);
        pushQuad(stonePos, stoneIdx, wBase, tipBase, tipTop, wTop);
      }
      pushTri(stonePos, stoneIdx, pt(sP - pw, uWall, yTip), pt(sP + pw, uWall, yTip), tipTop);
    }
  }

  // Abutment end faces and flanking pilasters at both landings.
  for (const sEnd of [0, L]) {
    pushQuad(stonePos, stoneIdx, pt(sEnd, -halfW, baseY), pt(sEnd, halfW, baseY),
      pt(sEnd, halfW, topY(sEnd)), pt(sEnd, -halfW, topY(sEnd)));
    const dir = sEnd === 0 ? 1 : -1;
    const sA = sEnd, sB = sEnd + dir * 2.2;
    const pW = 0.55;
    const pilTop = (s) => copeY(s) + 0.06;
    for (const side of [-1, 1]) {
      const u0 = side * halfW, u1 = side * (halfW + pW);
      const uMin = Math.min(u0, u1), uMax = Math.max(u0, u1);
      pushQuad(stonePos, stoneIdx, pt(sA, u1, baseY), pt(sB, u1, baseY),
        pt(sB, u1, pilTop(sB)), pt(sA, u1, pilTop(sA)));
      pushQuad(stonePos, stoneIdx, pt(sA, uMin, pilTop(sA)), pt(sA, uMax, pilTop(sA)),
        pt(sB, uMax, pilTop(sB)), pt(sB, uMin, pilTop(sB)));
      for (const sFace of [sA, sB]) {
        const yy = pilTop(sFace);
        pushQuad(stonePos, stoneIdx, pt(sFace, uMin, baseY), pt(sFace, uMax, baseY),
          pt(sFace, uMax, yy), pt(sFace, uMin, yy));
      }
    }
  }

  // Parapets (inner faces + coping) and the lifted cobbled deck between them.
  for (let i = 0; i < along; i++) {
    const a = L * i / along, b = L * (i + 1) / along;
    for (const side of [-1, 1]) {
      const uInner = side * deckHalfW;
      // inner parapet face
      pushQuad(stonePos, stoneIdx, pt(a, uInner, deckY(a)), pt(b, uInner, deckY(b)),
        pt(b, uInner, topY(b)), pt(a, uInner, topY(a)));
      // projecting coping: outer face, inner face, top and the two small undersides
      const cIn = side * (deckHalfW - copingOver), cOut = side * (halfW + copingOver);
      pushQuad(stonePos, stoneIdx, pt(a, cOut, topY(a)), pt(b, cOut, topY(b)),
        pt(b, cOut, copeY(b)), pt(a, cOut, copeY(a)));
      pushQuad(stonePos, stoneIdx, pt(a, cIn, topY(a)), pt(b, cIn, topY(b)),
        pt(b, cIn, copeY(b)), pt(a, cIn, copeY(a)));
      const lo = Math.min(cIn, cOut), hi = Math.max(cIn, cOut);
      pushQuad(stonePos, stoneIdx, pt(a, lo, copeY(a)), pt(a, hi, copeY(a)),
        pt(b, hi, copeY(b)), pt(b, lo, copeY(b)));
      pushQuad(stonePos, stoneIdx, pt(a, side * halfW, topY(a)), pt(a, cOut, topY(a)),
        pt(b, cOut, topY(b)), pt(b, side * halfW, topY(b)));
      pushQuad(stonePos, stoneIdx, pt(a, side * deckHalfW, topY(a)), pt(a, cIn, topY(a)),
        pt(b, cIn, topY(b)), pt(b, side * deckHalfW, topY(b)));
    }
    // Cobbled deck facing up, 2 cm above the dressed stone deck (matching the walkable profile).
    pushQuad(deckPos, deckIdx, pt(a, -deckHalfW, deckTopY(a)), pt(a, deckHalfW, deckTopY(a)),
      pt(b, deckHalfW, deckTopY(b)), pt(b, -deckHalfW, deckTopY(b)));
  }
  // End caps of the coping at both landings.
  for (const sEnd of [0, L]) {
    for (const side of [-1, 1]) {
      const cIn = side * (deckHalfW - copingOver), cOut = side * (halfW + copingOver);
      const lo = Math.min(cIn, cOut), hi = Math.max(cIn, cOut);
      pushQuad(stonePos, stoneIdx, pt(sEnd, lo, topY(sEnd)), pt(sEnd, hi, topY(sEnd)),
        pt(sEnd, hi, copeY(sEnd)), pt(sEnd, lo, copeY(sEnd)));
    }
  }

  const stoneGeo = new THREE.BufferGeometry();
  stoneGeo.setAttribute('position', new THREE.Float32BufferAttribute(stonePos, 3));
  stoneGeo.setIndex(stoneIdx);
  stoneGeo.computeVertexNormals();
  if (stoneGeo.computeBoundingSphere) stoneGeo.computeBoundingSphere();

  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
  deckGeo.setIndex(deckIdx);
  deckGeo.computeVertexNormals();
  if (deckGeo.computeBoundingSphere) deckGeo.computeBoundingSphere();

  const group = new THREE.Group();
  group.name = bridge.name || 'Stone Arch Bridge';
  if (group.userData) group.userData.bridgeId = bridge.id;
  const stoneMat = stoneMatIn || new THREE.MeshStandardNodeMaterial({
    color: 0x8b8375, roughness: 0.93, metalness: 0.0, side: THREE.DoubleSide
  });
  const deckMat = deckMatIn || new THREE.MeshStandardNodeMaterial({
    color: 0x9b9382, roughness: 0.96, metalness: 0.0
  });
  const stone = new THREE.Mesh(stoneGeo, stoneMat);
  stone.name = `${group.name} Stone`;
  stone.castShadow = stone.receiveShadow = true;
  group.add(stone);
  const deck = new THREE.Mesh(deckGeo, deckMat);
  deck.name = `${group.name} Deck`;
  deck.castShadow = deck.receiveShadow = true;
  group.add(deck);
  return group;
}

// Oriented parapet colliders that keep walkers on the stone bridge's deck (the same span the profile walks along).
function stoneBridgeColliders(profile) {
  const out = [];
  if (!profile?.pts || profile.pts.length < 2) return out;
  const pts = profile.pts;
  const A = pts[0], B = pts[pts.length - 1];
  const dx = B.x - A.x, dz = B.z - A.z;
  const chord = Math.hypot(dx, dz) || 1;
  const ux = dx / chord, uz = dz / chord;
  const nx = -uz, nz = ux;
  const cs = ux, sn = -uz; // local x along the span, local z across it
  const hx = profile.length * 0.5;
  const ez = profile.parapetT * 0.5;
  const minY = Math.min(profile.hA, profile.hB) - 2;
  const maxY = Math.max(profile.hA, profile.hB) + profile.camber + profile.parapetH + 0.5;
  const mx = (A.x + B.x) * 0.5, mz = (A.z + B.z) * 0.5;
  for (const side of [-1, 1]) {
    const off = side * (profile.deckHalfW + ez);
    const cx = mx + nx * off, cz = mz + nz * off;
    const extX = Math.abs(cs) * hx + Math.abs(sn) * ez;
    const extZ = Math.abs(sn) * hx + Math.abs(cs) * ez;
    out.push({
      minX: cx - extX, maxX: cx + extX, minZ: cz - extZ, maxZ: cz + extZ, minY, maxY,
      obb: { cx, cz, hx, hz: ez, cs, sn },
      bridge: profile.bridge?.name || 'stone bridge'
    });
  }
  return out;
}

// Modern road bridge from an OSM bridge way: cambered concrete deck over the valley (matching the raised road and
// sidewalk ribbons), parapets along both edges and abutments/piers down to the terrain so the carriageway crosses
// above the river instead of dipping beneath the water surface.
function buildRoadBridge(bridge, profile, terrainHeightAt = baseTerrainHeightAt) {
  const { pts, cum, length: L, halfW, footHalfW, pointAt, tangentAt, refAtS } = profile;
  const slab = 0.75;
  const parapetH = 1.0;
  const parapetT = 0.35;
  const outerHalf = footHalfW - 0.25;
  // Keep the concrete deck top below the asphalt ribbon and road paint so a chord between deck sections can never
  // poke through the carriageway as missing asphalt.
  const deckY = (s) => refAtS(s) - 0.05;
  const sections = Math.max(2, Math.ceil(L / 2));
  const stonePos = [], stoneIdx = [], deckPos = [], deckIdx = [];
  const pushQuad = (pos, idx, p0, p1, p2, p3) => {
    const base = pos.length / 3;
    pos.push(...p0, ...p1, ...p2, ...p3);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const section = (s) => {
    const p = pointAt(s);
    const t = tangentAt(s);
    return { x: p.x, z: p.z, nx: -t.z, nz: t.x };
  };
  const at = (sec, u, y) => [sec.x + sec.nx * u, y, sec.z + sec.nz * u];
  for (let i = 0; i < sections; i++) {
    const s0 = L * i / sections, s1 = L * (i + 1) / sections;
    const a = section(s0), b = section(s1);
    const y0 = deckY(s0), y1 = deckY(s1);
    // Deck top sits 2 cm below the asphalt ribbon (which is laid over it at reference + 0.02).
    pushQuad(deckPos, deckIdx, at(a, -halfW, y0), at(a, halfW, y0), at(b, halfW, y1), at(b, -halfW, y1));
    // Underside soffit and the two outer parapet walls/copings.
    pushQuad(stonePos, stoneIdx, at(a, -outerHalf, y0 - slab), at(a, outerHalf, y0 - slab),
      at(b, outerHalf, y1 - slab), at(b, -outerHalf, y1 - slab));
    for (const side of [-1, 1]) {
      const uOuter = side * outerHalf;
      const uInner = side * (outerHalf - parapetT);
      pushQuad(stonePos, stoneIdx, at(a, uOuter, y0 - slab), at(b, uOuter, y1 - slab),
        at(b, uOuter, y1 + parapetH), at(a, uOuter, y0 + parapetH));
      pushQuad(stonePos, stoneIdx, at(a, uInner, y0), at(b, uInner, y1),
        at(b, uInner, y1 + parapetH), at(a, uInner, y0 + parapetH));
      const lo = Math.min(uInner, uOuter), hi = Math.max(uInner, uOuter);
      pushQuad(stonePos, stoneIdx, at(a, lo, y0 + parapetH), at(a, hi, y0 + parapetH),
        at(b, hi, y1 + parapetH), at(b, lo, y1 + parapetH));
    }
  }
  // End faces of the deck slab at both abutments.
  for (const sEnd of [0, L]) {
    const a = section(sEnd);
    const y = deckY(sEnd);
    pushQuad(stonePos, stoneIdx, at(a, -outerHalf, y - slab), at(a, outerHalf, y - slab),
      at(a, outerHalf, y), at(a, -outerHalf, y));
  }
  // Piers and abutments: vertical rectangular columns reaching below the riverbed.
  const addSupport = (sCenter, alongHalf, lateralHalf) => {
    const a = section(Math.max(0, sCenter - alongHalf));
    const b = section(Math.min(L, sCenter + alongHalf));
    const yTop = deckY(sCenter) - slab;
    const p = pointAt(sCenter);
    const yBase = Math.min(terrainHeightAt(p.x, p.z) - 1.5, yTop - 0.2);
    const corners = [
      at(a, -lateralHalf, yBase), at(a, lateralHalf, yBase),
      at(b, lateralHalf, yBase), at(b, -lateralHalf, yBase)
    ];
    const tops = [
      at(a, -lateralHalf, yTop), at(a, lateralHalf, yTop),
      at(b, lateralHalf, yTop), at(b, -lateralHalf, yTop)
    ];
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      pushQuad(stonePos, stoneIdx, corners[k], corners[n], tops[n], tops[k]);
    }
  };
  addSupport(0, 0.5, outerHalf * 0.92);
  addSupport(L, 0.5, outerHalf * 0.92);
  if (L > 22) {
    const piers = Math.max(1, Math.round(L / 28));
    for (let k = 1; k <= piers; k++) {
      addSupport(L * k / (piers + 1), 0.85, outerHalf * 0.72);
    }
  }

  const stoneGeo = new THREE.BufferGeometry();
  stoneGeo.setAttribute('position', new THREE.Float32BufferAttribute(stonePos, 3));
  stoneGeo.setIndex(stoneIdx);
  stoneGeo.computeVertexNormals();
  if (stoneGeo.computeBoundingSphere) stoneGeo.computeBoundingSphere();
  const deckGeo = new THREE.BufferGeometry();
  deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
  deckGeo.setIndex(deckIdx);
  deckGeo.computeVertexNormals();
  if (deckGeo.computeBoundingSphere) deckGeo.computeBoundingSphere();

  const group = new THREE.Group();
  group.name = bridge.name || bridge.ref || bridge.altName || `Road Bridge ${bridge.id}`;
  if (group.userData) {
    group.userData.bridgeId = bridge.id;
    group.userData.highway = bridge.highway;
  }
  const stoneMat = new THREE.MeshStandardNodeMaterial({
    color: 0x8c8f90, roughness: 0.92, metalness: 0.0, side: THREE.DoubleSide
  });
  const deckMat = new THREE.MeshStandardNodeMaterial({
    color: 0x70757a, roughness: 0.95, metalness: 0.0
  });
  const stone = new THREE.Mesh(stoneGeo, stoneMat);
  stone.name = `${group.name} Structure`;
  stone.castShadow = stone.receiveShadow = true;
  group.add(stone);
  const deck = new THREE.Mesh(deckGeo, deckMat);
  deck.name = `${group.name} Deck`;
  deck.castShadow = deck.receiveShadow = true;
  group.add(deck);
  return group;
}

function mergeGeometries(geometries) {
  let vertexCount = 0;
  let indexCount = 0;
  for (const g of geometries) {
    vertexCount += g.getAttribute('position').count;
    indexCount += g.getIndex() ? g.getIndex().count : g.getAttribute('position').count;
  }
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(indexCount);
  let vOffset = 0, iOffset = 0;
  for (const g of geometries) {
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    positions.set(pos.array, vOffset * 3);
    if (nrm) normals.set(nrm.array, vOffset * 3);
    const idx = g.getIndex();
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices[iOffset + i] = idx.getX(i) + vOffset;
      iOffset += idx.count;
    } else {
      for (let i = 0; i < pos.count; i++) indices[iOffset + i] = vOffset + i;
      iOffset += pos.count;
    }
    vOffset += pos.count;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setIndex(new THREE.Uint32BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

function buildTerrainGeometry() {
  const { cols, rows, minX, maxX, minZ, maxZ, cellX, cellZ } = TERRAIN;
  const positions = [];
  const indices = [];
  const normals = [];
  const refine = typeof corridorAffectsRect === 'function';
  if (!refine) {
    for (let row = 0; row < rows; row++) {
      const z = minZ + row * cellZ;
      for (let col = 0; col < cols; col++) positions.push(minX + col * cellX, terrainGridHeight(row, col), z);
    }
    for (let row = 0; row < rows - 1; row++) {
      for (let col = 0; col < cols - 1; col++) {
        const a = row * cols + col, b = a + 1, c = (row + 1) * cols + col, d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  } else {
    const REFINE = 6;
    const cellCols = cols - 1, cellRows = rows - 1;
    const affected = new Uint8Array(cellCols * cellRows);
    for (let row = 0; row < cellRows; row++) {
      const z0 = minZ + row * cellZ, z1 = z0 + cellZ;
      for (let col = 0; col < cellCols; col++) {
        const x0 = minX + col * cellX, x1 = x0 + cellX;
        if (corridorAffectsRect(x0, x1, z0, z1)) affected[row * cellCols + col] = 1;
      }
    }
    const heightAt = typeof terrainMeshHeightAt === 'function' ? terrainMeshHeightAt : baseTerrainHeightAt;
    const coreMarginAt = typeof corridorCoreMarginAt === 'function' ? corridorCoreMarginAt : null;
    const normalAt = (x, z) => {
      const eps = 0.4;
      const hL = heightAt(x - eps, z), hR = heightAt(x + eps, z);
      const hD = heightAt(x, z - eps), hU = heightAt(x, z + eps);
      if (!Number.isFinite(hL) || !Number.isFinite(hR) || !Number.isFinite(hD) || !Number.isFinite(hU)) return [0, 1, 0];
      let gx = (hR - hL) / (2 * eps), gz = (hU - hD) / (2 * eps);
      if (!Number.isFinite(gx) || !Number.isFinite(gz) || Math.abs(gx) > 20 || Math.abs(gz) > 20) return [0, 1, 0];
      const inv = 1 / Math.hypot(gx, 1, gz);
      return [-gx * inv, inv, -gz * inv];
    };
    const pushTriangle = (a, b, c) => {
      const base = positions.length / 3;
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
      const an = a.n || normalAt(a.x, a.z), bn = b.n || normalAt(b.x, b.z), cn = c.n || normalAt(c.x, c.z);
      normals.push(an[0], an[1], an[2], bn[0], bn[1], bn[2], cn[0], cn[1], cn[2]);
      indices.push(base, base + 1, base + 2);
    };
    const emitTriangle = (a, b, c) => {
      if (a.idx !== undefined && b.idx !== undefined && c.idx !== undefined) {
        indices.push(a.idx, b.idx, c.idx);
      } else {
        pushTriangle(a, b, c);
      }
    };
    const emitPoly = (poly) => {
      for (let i = 1; i + 1 < poly.length; i++) pushTriangle(poly[0], poly[i], poly[i + 1]);
    };
    const clipCore = (verts) => {
      if (!coreMarginAt) { emitTriangle(verts[0], verts[1], verts[2]); return; }
      if (!verts.every((v) => Number.isFinite(v.m))) { emitTriangle(verts[0], verts[1], verts[2]); return; }
      const hasIn = verts.some((v) => v.m <= 0);
      const hasOut = verts.some((v) => v.m > 0);
      if (!hasIn || !hasOut) { emitTriangle(verts[0], verts[1], verts[2]); return; }
      const clipSide = (keepInside) => {
        const poly = [];
        for (let i = 0; i < 3; i++) {
          const a = verts[i], b = verts[(i + 1) % 3];
          const ina = keepInside ? a.m <= 0 : a.m >= 0;
          const inb = keepInside ? b.m <= 0 : b.m >= 0;
          if (ina) poly.push(a);
          if (ina !== inb) {
            const denom = a.m - b.m;
            const t = Math.abs(denom) > 1e-9 ? a.m / denom : 0;
            const x = a.x + (b.x - a.x) * t;
            const z = a.z + (b.z - a.z) * t;
            const toward = keepInside ? (ina ? a : b) : (ina ? b : a);
            const tx2 = toward.x - x, tz2 = toward.z - z;
            const tl = Math.hypot(tx2, tz2) || 1;
            const eps = Math.min(0.05, tl * 0.25);
            const sx = x + (tx2 / tl) * eps, sz = z + (tz2 / tl) * eps;
            poly.push({ x, y: heightAt(sx, sz), z, m: 0, n: normalAt(sx, sz) });
          }
        }
        return poly;
      };
      for (const keepInside of [true, false]) {
        emitPoly(clipSide(keepInside));
      }
    };
    for (let row = 0; row < cellRows; row++) {
      const z0 = minZ + row * cellZ, z1 = z0 + cellZ;
      for (let col = 0; col < cellCols; col++) {
        const x0 = minX + col * cellX, x1 = x0 + cellX;
        const refined = affected[row * cellCols + col] === 1;
        const n = refined ? REFINE : 1;
        const h00 = heightAt(x0, z0), h10 = heightAt(x1, z0);
        const h01 = heightAt(x0, z1), h11 = heightAt(x1, z1);
        const grid = new Array((n + 1) * (n + 1));
        const baseVertex = positions.length / 3;
        for (let j = 0; j <= n; j++) {
          const tz = j / n;
          const z = z0 + (z1 - z0) * tz;
          for (let i = 0; i <= n; i++) {
            const tx = i / n;
            const x = x0 + (x1 - x0) * tx;
            let h = heightAt(x, z);
            if (refined) {
              // Match the straight coarse edge of an unrefined neighbour so the refined patch has no cracks.
              if (j === 0 && row > 0 && !affected[(row - 1) * cellCols + col]) {
                h = h00 + (h10 - h00) * tx;
              } else if (j === n && row < cellRows - 1 && !affected[(row + 1) * cellCols + col]) {
                h = h01 + (h11 - h01) * tx;
              }
              if (i === 0 && col > 0 && !affected[row * cellCols + col - 1]) {
                h = h00 + (h01 - h00) * tz;
              } else if (i === n && col < cellCols - 1 && !affected[row * cellCols + col + 1]) {
                h = h10 + (h11 - h10) * tz;
              }
            }
            const idx = baseVertex + j * (n + 1) + i;
            const nrm = normalAt(x, z);
            positions.push(x, h, z);
            normals.push(nrm[0], nrm[1], nrm[2]);
            const vert = { x, y: h, z, idx, n: nrm };
            vert.m = coreMarginAt ? coreMarginAt(x, z) : Infinity;
            grid[j * (n + 1) + i] = vert;
          }
        }
        for (let j = 0; j < n; j++) {
          for (let i = 0; i < n; i++) {
            const a = grid[j * (n + 1) + i];
            const b = grid[j * (n + 1) + i + 1];
            const c = grid[(j + 1) * (n + 1) + i];
            const d = grid[(j + 1) * (n + 1) + i + 1];
            clipCore([a, c, b]);
            clipCore([b, c, d]);
          }
        }
      }
    }
  }
  // Four far skirts keep the horizon closed outside the DEM grid without adding triangles to the town.
  const far = 30000;
  const edgeHeight = refine && typeof terrainMeshHeightAt === 'function' ? terrainMeshHeightAt : null;
  const addSkirt = (edge, outer, flip) => {
    const start = positions.length / 3;
    for (let i = 0; i < edge.length; i++) {
      positions.push(edge[i][0], edge[i][1], edge[i][2], outer[i][0], outer[i][1], outer[i][2]);
      if (refine) normals.push(0, 1, 0, 0, 1, 0);
      if (i > 0) {
        const a = start + (i - 1) * 2, b = a + 1, c = a + 2, d = a + 3;
        if (flip) indices.push(a, b, c, c, b, d);
        else indices.push(a, c, b, c, d, b);
      }
    }
  };
  const northEdge = [], northOuter = [];
  const southEdge = [], southOuter = [];
  for (let col = -1; col <= cols; col++) {
    const x = col < 0 ? minX - far : col === cols ? maxX + far : minX + col * cellX;
    const c = Math.max(0, Math.min(cols - 1, col));
    const xh = col < 0 ? minX : col === cols ? maxX : x;
    const hN = edgeHeight ? edgeHeight(xh, minZ) : terrainGridHeight(0, c);
    const hS = edgeHeight ? edgeHeight(xh, maxZ) : terrainGridHeight(rows - 1, c);
    northEdge.push([x, hN, minZ]); northOuter.push([x, hN, minZ - far]);
    southEdge.push([x, hS, maxZ]); southOuter.push([x, hS, maxZ + far]);
  }
  addSkirt(northEdge, northOuter, false);
  addSkirt(southEdge, southOuter, true);
  const westEdge = [], westOuter = [];
  const eastEdge = [], eastOuter = [];
  for (let row = 0; row < rows; row++) {
    const z = minZ + row * cellZ;
    const hW = edgeHeight ? edgeHeight(minX, z) : terrainGridHeight(row, 0);
    const hE = edgeHeight ? edgeHeight(maxX, z) : terrainGridHeight(row, cols - 1);
    westEdge.push([minX, hW, z]); westOuter.push([minX - far, hW, z]);
    eastEdge.push([maxX, hE, z]); eastOuter.push([maxX + far, hE, z]);
  }
  addSkirt(westEdge, westOuter, true);
  addSkirt(eastEdge, eastOuter, false);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (refine) geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setIndex(indices);
  if (!refine) geometry.computeVertexNormals();
  return geometry;
}

function splitSidewalkRuns(points, inCity) {
  if (!inCity) return points.length >= 2 ? [points] : [];
  const runs = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) runs.push(run);
    run = [];
  };
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (inCity((a.x + b.x) * 0.5, (a.z + b.z) * 0.5)) {
      if (!run.length) run.push(a);
      run.push(b);
    } else {
      flush();
    }
  }
  flush();
  return runs;
}

function roadCityFlag(road) {
  if (typeof road.inCity === 'boolean') return road.inCity;
  if (typeof road.city === 'boolean') return road.city;
  if (typeof road.urban === 'boolean') return road.urban;
  if (typeof road.sidewalk === 'boolean') return road.sidewalk;
  return null;
}

function buildCityGrid(scene) {
  const group = new THREE.Group();
  group.name = 'PonteareasCityGrid';

  // The terrain mesh is the base layer and sits only centimetres below the road, sidewalk and water ribbons built
  // above it. Draw it first and keep its depth: the sky dome must not paint over the empty countryside, and the
  // positive polygon offset pushes the terrain behind the ribbons laid over it so they never z-fight and blink.
  const groundMat = new THREE.MeshStandardNodeMaterial({
    color: 0x4f5d3e, roughness: 0.95, metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2
  });
  const groundGeo = buildTerrainGeometry();
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.position.y = 0;
  ground.renderOrder = -100;
  ground.receiveShadow = true;
  group.add(ground);

  // Raised sidewalk bands either side of each road (0.22 m, matching building plinths and controller curb height) and
  // the asphalt road ribbons between them. The road deck must stay clear of the bands, or the raised walks hide the
  // carriageway (and its paint) from above.
  const bridgeProfiles = [];
  const bridgeProfileByKey = new Map();
  const stoneProfiles = new Map();
  const pointList = (pts) => {
    const out = [];
    if (!pts || !pts.length) return out;
    if (typeof pts[0] === 'number') {
      for (let i = 0; i + 1 < pts.length; i += 2) out.push({ x: pts[i], z: pts[i + 1] });
    } else {
      for (const p of pts) if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) out.push({ x: p.x, z: p.z });
    }
    return out;
  };
  const ptsKey = (pts) => pointList(pts).map((p) => `${p.x.toFixed(1)},${p.z.toFixed(1)}`).join(';');
  for (const bridge of BRIDGES || []) {
    if (!bridge || !bridge.pts || bridge.pts.length < 2) continue;
    if (ROAD_BRIDGE_CLASSES.has(bridge.highway)) {
      const profile = makeRoadBridgeProfile(bridge, baseTerrainHeightAt);
      if (!profile) continue;
      bridgeProfiles.push(profile);
      bridgeProfileByKey.set(ptsKey(bridge.pts), profile);
    } else if (isStoneSpan(bridge)) {
      const profile = makeStoneBridgeProfile(bridge, baseTerrainHeightAt);
      if (profile) stoneProfiles.set(ptsKey(bridge.pts), profile);
    }
  }
  const findRoadProfile = (road) => {
    const key = ptsKey(road.pts);
    if (bridgeProfileByKey.has(key)) return bridgeProfileByKey.get(key);
    const roadPts = pointList(road.pts);
    for (const profile of bridgeProfiles) {
      if (profile.pts.length !== roadPts.length) continue;
      if (profile.pts.every((p, i) => Math.hypot(p.x - roadPts[i].x, p.z - roadPts[i].z) < 0.2)) return profile;
    }
    return null;
  };

  const sidewalkGeos = [];
  const roadGeos = [];
  const cityTest = typeof isInCity === 'function' ? isInCity : null;
  const { groups: roundaboutGroups } = buildRoundaboutGroups(ROADS);
  const clipIndex = createSidewalkClipIndex(ROADS);
  const roundaboutRoads = new Set();
  for (const group of roundaboutGroups) {
    for (const road of group.roads) roundaboutRoads.add(road);
    const profileRoad = group.roads[0];
    const profile = findRoadProfile(profileRoad);
    const heightAt = profile
      ? (x, z) => profile.refAtS(profile.project(x, z).s)
      : baseTerrainHeightAt;
    const loop = group.denseLoop;
    const bandOffset = group.width * 0.5 + SIDEWALK_WIDTH * 0.5;
    // Only the outer side of a roundabout carries a sidewalk, and it opens where other roads meet the ring.
    const outer = offsetPolyline(loop, profileRoad.dir < 0 ? -bandOffset : bandOffset);
    const corridors = clipIndex.collect(outer, new Set(group.roads));
    const outerLength = polylineLength(outer);
    const noSidewalk = group.roads.every((road) => roadCityFlag(road) === false);
    if (!noSidewalk) {
      for (const piece of splitPolylineOutsideCorridors(outer, corridors)) {
        for (const run of splitSidewalkRuns(piece, cityTest)) {
          if (polylineLength(run) < 4 && outerLength - polylineLength(run) > 0.5) continue;
          sidewalkGeos.push(buildRibbon(run, SIDEWALK_WIDTH, SIDEWALK_Y, 0, heightAt));
        }
      }
    }
    roadGeos.push(buildRibbon(loop, group.width, ROAD_SURFACE_Y, 0, heightAt));
  }
  for (const road of ROADS) {
    if (!road.pts || road.pts.length < 2 || roundaboutRoads.has(road)) continue;
    const profile = findRoadProfile(road);
    const heightAt = profile
      ? (x, z) => profile.refAtS(profile.project(x, z).s)
      : baseTerrainHeightAt;
    const renderPts = profile ? densifyPolyline(road.pts, 2) : road.pts;
    const bandOffset = road.w * 0.5 + SIDEWALK_WIDTH * 0.5;
    const sidewalkRuns = roadCityFlag(road) === false ? [] : splitSidewalkRuns(renderPts, cityTest);
    const excludeSelf = new Set([road]);
    for (const run of sidewalkRuns) {
      for (const side of [1, -1]) {
        const offsetPts = offsetPolyline(run, side * bandOffset);
        const corridors = clipIndex.collect(offsetPts, excludeSelf);
        if (!corridors.length) {
          sidewalkGeos.push(buildRibbon(run, SIDEWALK_WIDTH, SIDEWALK_Y, side * bandOffset, heightAt));
          continue;
        }
        const totalLength = polylineLength(offsetPts);
        for (const piece of splitPolylineOutsideCorridors(offsetPts, corridors, 1)) {
          if (piece.length < 2) continue;
          const length = polylineLength(piece);
          if (length < 4 && totalLength - length > 0.5) continue;
          sidewalkGeos.push(buildRibbon(piece, SIDEWALK_WIDTH, SIDEWALK_Y, 0, heightAt));
        }
      }
    }
    roadGeos.push(buildRibbon(renderPts, road.w, ROAD_SURFACE_Y, 0, heightAt));
  }
  const sidewalkMat = createSidewalkMaterial();
  const roadMat = createRoadSurfaceMaterial();
  if (sidewalkGeos.length) {
    const mesh = new THREE.Mesh(mergeGeometries(sidewalkGeos), sidewalkMat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (roadGeos.length) {
    const mesh = new THREE.Mesh(mergeGeometries(roadGeos), roadMat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  const waterMat = createWaterMaterial();
  for (const ring of WATER_POLYGONS) {
    if (ring.length < 3) continue;
    const shape = new THREE.Shape();
    ring.forEach(([x, z], i) => (i === 0 ? shape.moveTo(x, -z) : shape.lineTo(x, -z)));
    shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position');
    const baseHeights = [];
    const waterHeights = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      baseHeights.push(baseTerrainHeightAt(x, z));
      waterHeights.push(typeof waterCorridorHeightAt === 'function'
        ? waterCorridorHeightAt(x, z, WATER_POLYGON_REACH)
        : NaN);
    }
    const known = waterHeights.filter((h) => Number.isFinite(h));
    const flatLevel = known.length
      ? known.reduce((sum, h) => sum + h, 0) / known.length
      : baseHeights.reduce((sum, h) => sum + h, 0) / Math.max(1, baseHeights.length);
    for (let i = 0; i < pos.count; i++) {
      const y = Number.isFinite(waterHeights[i]) ? waterHeights[i] : flatLevel;
      // Sit just above the sampled bed (same as the water ribbons) so a pond polygon can never rise over a road ribbon.
      pos.setY(i, y + 0.012);
    }
    pos.needsUpdate = true;
    const mesh = new THREE.Mesh(geo, waterMat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  for (const line of WATER_LINES) {
    if (!line.pts || line.pts.length < 2) continue;
    const width = line.kind === 'river' ? 16 : 4;
    const step = line.kind === 'river' ? 8 : 4;
    const mesh = new THREE.Mesh(buildWaterRibbon(line.pts, width, step), waterMat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // Hand-modelled bridges from the OSM bridge survey: road bridges carry the carriageway over water, and stone
  // arches model A Ponte dos Remedios over the Río Tea.
  const bridgeGroup = new THREE.Group();
  bridgeGroup.name = 'PonteareasBridges';
  const bridgeColliders = [];
  let stoneMat = null, deckMat = null;
  for (const bridge of BRIDGES || []) {
    if (!bridge || !bridge.pts || bridge.pts.length < 2) continue;
    if (ROAD_BRIDGE_CLASSES.has(bridge.highway)) {
      const profile = bridgeProfiles.find((p) => p.bridge === bridge) ||
        bridgeProfiles.find((p) => p.bridge?.id === bridge.id) ||
        bridgeProfiles.find((p) => ptsKey(p.bridge?.pts) === ptsKey(bridge.pts));
      const model = profile ? buildRoadBridge(bridge, profile, baseTerrainHeightAt) : null;
      if (model) bridgeGroup.add(model);
      continue;
    }
    if (!isStoneSpan(bridge)) continue;
    const profile = stoneProfiles.get(ptsKey(bridge.pts)) || makeStoneBridgeProfile(bridge, baseTerrainHeightAt);
    stoneMat ||= typeof createStoneArchBridgeMaterial === 'function' ? createStoneArchBridgeMaterial({
      // Damp and moss cling to the lowest part of the span, around the river line
      dampY: (() => {
        let low = Infinity;
        for (let i = 0; i <= 16; i++) {
          const p = profile ? profile.pointAt(profile.length * i / 16) : bridge.pts[0];
          low = Math.min(low, baseTerrainHeightAt(p.x, p.z));
        }
        return low;
      })()
    }) : null;
    deckMat ||= typeof createCobbleBridgeDeckMaterial === 'function' ? createCobbleBridgeDeckMaterial() : null;
    const model = buildStoneArchBridge(bridge, profile, baseTerrainHeightAt, stoneMat, deckMat);
    if (model) {
      bridgeGroup.add(model);
      if (profile) bridgeColliders.push(...stoneBridgeColliders(profile));
    }
  }
  if (bridgeGroup.children.length) group.add(bridgeGroup);

  scene.add(group);
  return { group, sidewalks: [], footprints: [], highwayLanes: [], colliders: bridgeColliders, roadPaint: null };
}

export {
  buildCityGrid,
  getStreetGroundHeight,
  parkClearings,
  parkTreeSites,
  parkLampSites,
  pavedPlazaRects,
  sidewalkBlocks,
  fdrViaduct
};
