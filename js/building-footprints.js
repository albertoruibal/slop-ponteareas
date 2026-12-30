import * as THREE from 'three/webgpu';
import { WALL_KINDS } from './tsl-materials.js';
import { polygonContains } from './building-collision.js';
import { surveyedVolumes } from './building-ground.js';
import { shopsAlong, shopAt } from './building-details.js';
import { wantsPitchedRoof } from './building-style.js';

const PITCHED_ROOF_MAX_HEIGHT = 24;
const PITCHED_ROOF_MAX_AREA = 1200;
const ROOF_PITCH = 0.5;
const ROOF_MIN_RISE = 0.6;
const ROOF_MAX_RISE = 3.2;
const GABLE_ASPECT_RATIO = 1.4;

const srgbToLinear = (v) => {
  const c = Math.max(0, Math.min(255, v ?? 0)) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return Math.abs(sum) * 0.5;
}

function footprintArea(record) {
  let area = 0;
  for (const polygon of record.polygons ?? []) {
    area += ringArea(polygon.outer);
    for (const hole of polygon.holes ?? []) area -= ringArea(hole);
  }
  return area;
}

function isSmallBuilding(record) {
  return record.height > 0 && record.height <= PITCHED_ROOF_MAX_HEIGHT
    && footprintArea(record) > 0 && footprintArea(record) <= PITCHED_ROOF_MAX_AREA;
}

function volumeArea(polygons) {
  let area = 0;
  for (const polygon of polygons) {
    area += ringArea(polygon.outer);
    for (const hole of polygon.holes ?? []) area -= ringArea(hole);
  }
  return area;
}

function cleanRing(ring) {
  const points = ring.map((p) => ({ x: p.x, z: p.z }));
  if (points.length > 1 && points[0].x === points.at(-1).x && points[0].z === points.at(-1).z) points.pop();
  return points.filter((p, i) => {
    const q = points[(i + 1) % points.length];
    return p.x !== q.x || p.z !== q.z;
  });
}

function cross2(a, b, c) {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function roofRiseForRun(run) {
  const rise = Math.min(ROOF_MAX_RISE, Math.max(ROOF_MIN_RISE, ROOF_PITCH * run));
  return Math.min(rise, run * 0.8);
}

function convexRing(ring) {
  let sign = 0;
  for (let i = 0; i < ring.length; i++) {
    const area = cross2(ring[i], ring[(i + 1) % ring.length], ring[(i + 2) % ring.length]);
    if (Math.abs(area) < 1e-9) continue;
    const next = Math.sign(area);
    if (sign && next !== sign) return false;
    sign = next;
  }
  return sign !== 0;
}

function pointInRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < a.x + (b.x - a.x) * (z - a.z) / (b.z - a.z)) inside = !inside;
  }
  return inside;
}

function segmentsCross(a, b, c, d) {
  const o1 = cross2(a, b, c), o2 = cross2(a, b, d), o3 = cross2(c, d, a), o4 = cross2(c, d, b);
  return ((o1 > 1e-9 && o2 < -1e-9) || (o1 < -1e-9 && o2 > 1e-9))
    && ((o3 > 1e-9 && o4 < -1e-9) || (o3 < -1e-9 && o4 > 1e-9));
}

function starShaped(ring, center) {
  if (!pointInRing(ring, center.x, center.z)) return false;
  for (const vertex of ring) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (a === vertex || b === vertex) continue;
      if (segmentsCross(center, vertex, a, b)) return false;
    }
  }
  return true;
}

function centerOfRing(ring) {
  let area = 0, cx = 0, cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const f = a.x * b.z - b.x * a.z;
    area += f;
    cx += (a.x + b.x) * f;
    cz += (a.z + b.z) * f;
  }
  if (Math.abs(area) < 1e-9) return null;
  return { x: cx / (3 * area), z: cz / (3 * area), area: Math.abs(area) * 0.5 };
}

function pitchedRoof(ring) {
  const points = cleanRing(ring);
  if (points.length < 3) return null;

  if (points.length === 4) {
    const edges = points.map((a, i) => {
      const b = points[(i + 1) % points.length];
      return { x: b.x - a.x, z: b.z - a.z, length: Math.hypot(b.x - a.x, b.z - a.z) };
    });
    const [e0, e1, e2, e3] = edges;
    const l0 = e0.length, l1 = e1.length, l2 = e2.length, l3 = e3.length;
    if (Math.min(l0, l1, l2, l3) > 1e-6) {
      const opposite = (a, b, la, lb) => Math.hypot(a.x + b.x, a.z + b.z) <= 0.15 * Math.max(la, lb);
      const square = Math.abs(e0.x * e1.x + e0.z * e1.z) <= 0.15 * l0 * l1;
      if (opposite(e0, e2, l0, l2) && opposite(e1, e3, l1, l3) && square) {
        const longFirst = l0 >= l1;
        const longEdges = longFirst ? [0, 2] : [1, 3];
        const shortEdges = longFirst ? [1, 3] : [0, 2];
        const longLength = longFirst ? l0 : l1;
        const shortLength = longFirst ? l1 : l0;
        const gable = longLength / shortLength >= GABLE_ASPECT_RATIO;
        const run = shortLength * 0.5;
        const rise = roofRiseForRun(run);
        const cx = points.reduce((sum, p) => sum + p.x, 0) / 4;
        const cz = points.reduce((sum, p) => sum + p.z, 0) / 4;
        const ridge = new Map();
        for (const j of shortEdges) {
          const a = points[j], b = points[(j + 1) % 4];
          const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
          if (gable) {
            ridge.set(j, { x: mx, z: mz, y: rise });
          } else {
            const dx = cx - mx, dz = cz - mz, dl = Math.hypot(dx, dz);
            const k = dl > 1e-9 ? Math.min(run, dl) / dl : 0;
            ridge.set(j, { x: mx + dx * k, z: mz + dz * k, y: rise });
          }
        }
        const triangles = [];
        const addTriangle = (a, b, c, wall = false) => {
          if (wall || Math.abs(cross2(a, b, c)) > 1e-9) triangles.push({ points: [a, b, c], wall });
        };
        const base = (i) => ({ x: points[i].x, z: points[i].z, y: 0 });
        for (const i of longEdges) {
          const a = base(i), b = base((i + 1) % 4);
          const rStart = ridge.get((i + 3) % 4), rEnd = ridge.get((i + 1) % 4);
          addTriangle(a, b, rEnd);
          addTriangle(a, rEnd, rStart);
        }
        for (const j of shortEdges) addTriangle(base(j), base((j + 1) % 4), ridge.get(j), gable);
        if (triangles.length) return { triangles, rise, center: { x: cx, z: cz } };
      }
    }
  }

  const center = centerOfRing(points);
  if (!center) return null;
  if (!convexRing(points) && !starShaped(points, center)) return null;
  let run = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1e-6) continue;
    run = Math.min(run, Math.abs((b.x - a.x) * (center.z - a.z) - (b.z - a.z) * (center.x - a.x)) / length);
  }
  if (!(run > 1e-4)) return null;
  const rise = roofRiseForRun(run);
  const apex = { x: center.x, z: center.z, y: rise };
  const triangles = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (Math.abs(cross2(a, b, apex)) > 1e-9) triangles.push({
      points: [{ x: a.x, z: a.z, y: 0 }, { x: b.x, z: b.z, y: 0 }, apex], wall: false
    });
  }
  return triangles.length ? { triangles, rise, center: { x: center.x, z: center.z } } : null;
}

function pitchedRoofRise(record) {
  if (!isSmallBuilding(record)) return 0;
  let rise = 0;
  for (const polygon of record.polygons) {
    if (polygon.holes?.length) continue;
    const roof = pitchedRoof(polygon.outer);
    if (roof) rise = Math.max(rise, roof.rise);
  }
  return rise;
}

function partyWallHeight(record, a, b, neighbours) {
  const dx = b.x - a.x, dz = b.y - a.y, length = Math.hypot(dx, dz);
  let height = 0;
  // Sample along the wall so a single touching corner does not blank the entire facade.
  for (const t of [0.15, 0.5, 0.85]) {
    const x = a.x + dx * t - dz / length, z = a.y + dz * t + dx / length;
    let roof = 0;
    for (const n of neighbours) {
      if (n.polygons === record.polygons || (n.source && n.source === record.source) || n.height <= 0 ||
        x < n.x0 || x > n.x1 || z < n.z0 || z > n.z1) continue;
      if (n.polygons.some(p => polygonContains(p, x, z))) roof = Math.max(roof, n.height);
    }
    if (!roof) return 0;
    height = Math.max(height, roof);
  }
  return height;
}

const GROUND_EMBED = 0.4;

// Sample the terrain under a wall edge so the lower floor follows the ground instead of hanging from a flat datum.
// Only profile changes are kept: on flat or evenly sloping ground a wall stays one quad, while retaining steps in the
// terrain (river corridors, cut banks) split it into strips that keep the window bays laid out on the whole wall.
function sampleGroundAlongEdge(a, b, terrainAt, datumY) {
  const dx = b.x - a.x, dz = b.y - a.y, width = Math.hypot(dx, dz);
  if (!terrainAt || !(width > 0)) {
    return [{ t: 0, x: a.x, z: a.y, groundY: datumY }, { t: 1, x: b.x, z: b.y, groundY: datumY }];
  }
  // Sample coarse walls at ~2 m, long walls a little wider, so the lower floor tracks the ground without exploding
  // the vertex count on every large footprint.
  const step = Math.min(4, Math.max(1.5, width / 24));
  const n = Math.max(2, Math.min(48, Math.ceil(width / step)));
  const samples = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, x = a.x + dx * t, z = a.y + dz * t;
    const h = terrainAt(x, z);
    samples.push({ t, x, z, groundY: Number.isFinite(h) ? h + 0.22 : datumY });
  }
  // Simplify to the fewest samples that still follow the ground within 5 cm: nearly flat walls keep their single quad.
  const keep = [samples[0]];
  let start = 0;
  while (start < samples.length - 1) {
    let far = start + 1;
    for (let i = start + 2; i < samples.length; i++) {
      const a0 = samples[start], b0 = samples[i];
      let linear = true;
      for (let j = start + 1; j < i; j++) {
        const t = (samples[j].t - a0.t) / (b0.t - a0.t);
        const expected = a0.groundY + (b0.groundY - a0.groundY) * t;
        if (Math.abs(samples[j].groundY - expected) > 0.05) { linear = false; break; }
      }
      if (!linear) break;
      far = i;
    }
    keep.push(samples[far]);
    start = far;
  }
  return keep;
}

// The terrain-cut lower floor is rendered by the facade shader itself (js/tsl-materials.js: createGroundFloor), so the
// wall vertices carry their own ground, datum and first-floor levels. This keeps every upper-floor window row above
// the highest ground for the building while the lower wall follows the terrain column by column. With a
// `storefrontMaterial`, the ground floor of every shop wall goes into one storefront mesh per cell instead, a quad
// per shop, so the facade shaders never run the shop fronts. Records list their `awnings` (building-details.js): the
// shops under them leave their names to the awnings.
function createBuildingFootprints(buckets, storefrontMaterial = null) {
  const group = new THREE.Group();
  group.name = 'SurveyedBuildings';
  const pipelines = new Map();
  const addChunk = (name, material, attributes, indices) => {
    const geometry = new THREE.BufferGeometry();
    for (const [key, [array, size]] of Object.entries(attributes)) {
      geometry.setAttribute(key, new THREE.Float32BufferAttribute(array, size));
    }
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    // Most cells are too small for scene-culling.js to pick them as big casters on its own: opt in to its stand-ins.
    mesh.userData.shadowStandIn = true;
    if (pipelines.has(material)) mesh.userData.sharesPipelineWith = pipelines.get(material);
    else pipelines.set(material, mesh);
    group.add(mesh);
    return mesh;
  };
  const cellKey = record => Math.floor(record.cx / 1000) + ',' + Math.floor(record.cz / 1000);
  const shopCells = new Map();
  const foundationCells = new Map();
  let hasFoundations = false;

  for (const { material, records, getNeighbours, groundFloor = Infinity, terrainAt } of buckets) {
    const cells = new Map();
    records.forEach((record, index) => {
      if (!(record.height > 0)) return;
      const key = cellKey(record);
      let cell = cells.get(key);
      if (!cell) cells.set(key, (cell = { positions: [], normals: [], indices: [], boxes: [], walls: [], roofs: [], grounds: [], weather: [] }));
      // Terrain reference: every building volume (stepped Cadastre part or separate footprint polygon) gets its own
      // base/datum/storey levels from the ground under that volume, so a detached outbuilding on lower terrain does
      // not inherit the high datum of its uphill neighbour.
      const hasTerrain = typeof terrainAt === 'function';
      const volumes = record.volumes?.length ? record.volumes
        : surveyedVolumes(record, record.parts?.length ? record.parts : null,
          hasTerrain ? terrainAt : () => (record.baseY ?? 0));
      const seed = Math.floor(record.seed ?? index * 29) % 1000 + 0.1 + 0.8 * (record.tone ?? 0.5);
      const roofSample = record.roofSample ?? [0, 0, 0, 0, 0];
      const roofData = [roofSample[0] ?? 0, srgbToLinear(roofSample[1]), srgbToLinear(roofSample[2]), srgbToLinear(roofSample[3])];
      const weather = record.weather ?? 0;
      const neighbours = getNeighbours && record.height <= 60 ? getNeighbours(record) : [];
      const awningShops = new Set((record.awnings ?? []).map(a => a.shop));

      for (const volume of volumes) {
        const height = volume.height;
        const baseY = hasTerrain ? volume.groundMax : (record.baseY ?? 0);
        const foundationBottom = hasTerrain ? volume.groundMin - 0.4 : record.foundationBottom;
        const nominalFirst = Number.isFinite(groundFloor) ? groundFloor : 3.5;
        const datumY = hasTerrain ? baseY + 0.22 : (record.datumY ?? (baseY + 0.22));
        const top = height + 0.22;
        const absTop = baseY + top;
        const firstFloorY = Math.min(hasTerrain ? baseY + nominalFirst : (record.firstFloorY ?? baseY + nominalFirst),
          absTop - 0.32);
        const groundStoreyH = Math.max(0.01, firstFloorY - datumY);
        const groundData = (gy) => [Math.min(gy, datumY), datumY, firstFloorY, groundStoreyH];

        for (const polygon of volume.polygons) {
        const rings = [polygon.outer, ...(polygon.holes || [])].map((ring, i) => {
          const points = ring.map(p => new THREE.Vector2(p.x, p.z));
          if (points.length > 1 && points[0].equals(points[points.length - 1])) points.pop();
          // Clockwise outer walls face away from the building; courtyard walls face into their holes.
          if (THREE.ShapeUtils.isClockWise(points) !== (i === 0)) points.reverse();
          return points;
        });
        if (rings[0].length < 3) continue;
        rings.forEach((ring, i) => {
          for (let j = 0; j < ring.length; j++) {
            const a = ring[j], b = ring[(j + 1) % ring.length];
            const dx = b.x - a.x, dz = b.y - a.y, width = Math.hypot(dx, dz);
            if (width === 0) continue;
            const nx = -dz / width, nz = dx / width;
            const adjacentHeight = !i && neighbours.length ? partyWallHeight(record, a, b, neighbours) : 0;
            const kind = i ? WALL_KINDS.rear : adjacentHeight ? WALL_KINDS.lotLine
              : record.storefronts ? WALL_KINDS.shop : WALL_KINDS.front;
            const exposedHeight = adjacentHeight ? Math.max(0, absTop - adjacentHeight) : height;
            // Match the positive-world-axis tangent used by the shared interior-map view ray.
            const reverse = (Math.abs(dz) >= Math.abs(dx) ? dz : dx) < 0;
            const shopFront = storefrontMaterial && kind === WALL_KINDS.shop && top > groundFloor;
            const bottom = shopFront ? groundFloor : 0.22;
            // A flat terrain-free fixture keeps its single wall quad. On real terrain the wall follows the sampled
            // ground down below the surface (hiding the cut) and the shader generates the lower floor up to firstFloorY.
            if (foundationBottom != null && !i && !hasTerrain) {
              hasFoundations = true;
              let found = foundationCells.get(key);
              if (!found) foundationCells.set(key, (found = { positions: [], normals: [], indices: [] }));
              const fo = found.positions.length / 3;
              const foundationTop = baseY + 0.22;
              found.positions.push(a.x, foundationBottom, a.y, b.x, foundationBottom, b.y, a.x, foundationTop, a.y, b.x, foundationTop, b.y);
              for (let k = 0; k < 4; k++) found.normals.push(nx, 0, nz);
              found.indices.push(fo, fo + 1, fo + 2, fo + 2, fo + 1, fo + 3);
            }
            const edgeSamples = shopFront ? [{ t: 0, x: a.x, z: a.y, groundY: datumY }, { t: 1, x: b.x, z: b.y, groundY: datumY }]
              : sampleGroundAlongEdge(a, b, hasTerrain ? terrainAt : null, datumY);
            for (let s = 0; s < edgeSamples.length - 1; s++) {
              const p0 = edgeSamples[s], p1 = edgeSamples[s + 1];
              const stripWidth = width * (p1.t - p0.t);
              if (!(stripWidth > 1e-6)) continue;
              const y0 = shopFront ? firstFloorY : (hasTerrain ? p0.groundY - GROUND_EMBED : datumY);
              const y1 = shopFront ? firstFloorY : (hasTerrain ? p1.groundY - GROUND_EMBED : datumY);
              const stripOffset = cell.positions.length / 3;
              cell.positions.push(p0.x, y0, p0.z, p1.x, y1, p1.z, p0.x, absTop, p0.z, p1.x, absTop, p1.z);
              const uA = reverse ? 1 - p0.t : p0.t;
              const uB = reverse ? 1 - p1.t : p1.t;
              for (let k = 0; k < 4; k++) {
                cell.normals.push(nx, 0, nz);
                // Footprint walls use the box's unused depth for the exposed height above adjoining roofs.
                cell.boxes.push(width, height, exposedHeight, seed);
                cell.walls.push(k % 2 ? uB : uA, k < 2 ? absTop - (k % 2 ? y1 : y0) : 0, kind);
                cell.roofs.push(roofData[0], roofData[1], roofData[2], roofData[3]);
                const gy = k % 2 ? p1.groundY : p0.groundY;
                cell.grounds.push(...groundData(shopFront ? p0.groundY : gy));
                cell.weather.push(weather);
              }
              cell.indices.push(stripOffset, stripOffset + 1, stripOffset + 2, stripOffset + 2, stripOffset + 1, stripOffset + 3);
            }
            if (shopFront) {
              let shop = shopCells.get(key);
              if (!shop) shopCells.set(key, (shop = { positions: [], normals: [], indices: [], walls: [], shops: [] }));
              // One quad per shop, from a to b: left to right seen from the street
              const units = shopsAlong(width), shopWidth = width / units;
              for (let u = 0; u < units; u++) {
                const x0 = a.x + dx * u / units, z0 = a.y + dz * u / units;
                const x1 = a.x + dx * (u + 1) / units, z1 = a.y + dz * (u + 1) / units;
                const { shop: id, seed: shopSeed, namePick, lit } = shopAt((x0 + x1) / 2, (z0 + z1) / 2);
                const o = shop.positions.length / 3;
                shop.positions.push(x0, baseY + 0.22, z0, x1, baseY + 0.22, z1, x0, baseY + bottom, z0, x1, baseY + bottom, z1);
                for (let k = 0; k < 4; k++) {
                  shop.normals.push(nx, 0, nz);
                  // Metres from the shop's left end, its width and the top of its front; who keeps it
                  shop.walls.push(k % 2 ? shopWidth : 0, shopWidth, bottom);
                  shop.shops.push(shopSeed, namePick, lit ? 1 : 0, awningShops.has(id) ? 1 : 0);
                }
                shop.indices.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
              }
            }
          }
        });
        const roof = !(polygon.holes?.length) && wantsPitchedRoof({
          roofClass: roofSample[0] ?? 0, use: record.use, condition: record.condition,
          fromParts: volume.fromParts, height, area: volumeArea(volume.polygons),
          maxHeight: PITCHED_ROOF_MAX_HEIGHT, maxArea: PITCHED_ROOF_MAX_AREA
        }) ? pitchedRoof(polygon.outer) : null;
        if (roof) {
          const roofKind = WALL_KINDS.tileRoof ?? 4;
          for (const triangle of roof.triangles) {
            let a = triangle.points[0], b = triangle.points[1], c = triangle.points[2];
            let ax = a.x, ay = absTop + a.y, az = a.z;
            let bx = b.x, by = absTop + b.y, bz = b.z;
            let cx = c.x, cy = absTop + c.y, cz = c.z;
            let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
            let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
            let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
            const normalLength = Math.hypot(nx, ny, nz);
            if (normalLength < 1e-9) continue;
            const mx = (ax + bx + cx) / 3, mz = (az + bz + cz) / 3;
            const flip = triangle.wall
              ? nx * (mx - roof.center.x) + nz * (mz - roof.center.z) < 0
              : ny < 0;
            if (flip) {
              [b, c] = [c, b];
              [bx, by, bz, cx, cy, cz] = [cx, cy, cz, bx, by, bz];
              nx = -nx; ny = -ny; nz = -nz;
            }
            nx /= normalLength; ny /= normalLength; nz /= normalLength;
            const offset = cell.positions.length / 3;
            cell.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
            if (triangle.wall) {
              const sorted = [a, b, c].slice().sort((p, q) => p.y - q.y);
              const baseA = sorted[0], baseB = sorted[1], apex = sorted[2];
              const edgeLength = Math.hypot(baseB.x - baseA.x, baseB.z - baseA.z) || 1;
              const wallHeight = height + apex.y;
              for (const p of [a, b, c]) {
                const u = p === baseA ? 0 : p === baseB ? 1 : 0.5;
                const fromTop = apex.y - p.y;
                cell.normals.push(nx, ny, nz);
                cell.boxes.push(edgeLength, wallHeight, wallHeight, seed);
                cell.walls.push(u, fromTop, WALL_KINDS.lotLine);
                cell.roofs.push(roofData[0], roofData[1], roofData[2], roofData[3]);
                cell.grounds.push(...groundData(datumY));
                cell.weather.push(weather);
              }
            } else {
              for (let k = 0; k < 3; k++) {
                cell.normals.push(nx, ny, nz);
                cell.boxes.push(1, height, height, seed);
                cell.walls.push(0, 0, roofKind);
                cell.roofs.push(roofData[0], roofData[1], roofData[2], roofData[3]);
                cell.grounds.push(...groundData(datumY));
                cell.weather.push(weather);
              }
            }
            cell.indices.push(offset, offset + 1, offset + 2);
          }
          continue;
        }
        const triangles = THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
        const points = rings.flat(), offset = cell.positions.length / 3;
        for (const p of points) {
          cell.positions.push(p.x, absTop, p.y);
          cell.normals.push(0, 1, 0);
          cell.boxes.push(1, height, height, seed);
          cell.walls.push(0, 0, WALL_KINDS.front);
          cell.roofs.push(roofData[0], roofData[1], roofData[2], roofData[3]);
          cell.grounds.push(...groundData(datumY));
          cell.weather.push(weather);
        }
        for (const [a, b, c] of triangles) cell.indices.push(offset + a, offset + c, offset + b);
      }
      }
    });
    for (const cell of cells.values()) {
      if (!cell.indices.length) continue;
      addChunk('SurveyedBuildingChunk', material, { position: [cell.positions, 3], normal: [cell.normals, 3],
        box: [cell.boxes, 4], facadeWall: [cell.walls, 3], roof: [cell.roofs, 4], facadeGround: [cell.grounds, 4],
        facadeWeather: [cell.weather, 1] }, cell.indices);
    }
  }

  for (const shop of shopCells.values()) {
    const mesh = addChunk('SurveyedStorefrontChunk', storefrontMaterial, { position: [shop.positions, 3],
      normal: [shop.normals, 3], shopWall: [shop.walls, 3], shop: [shop.shops, 4] }, shop.indices);
    // Shop floors line every street at eye level: drawn before the rest, they hide the walls behind them early
    mesh.renderOrder = -1;
  }
  if (hasFoundations) {
    const foundationMaterial = new THREE.MeshStandardNodeMaterial({ color: 0x5a554d, roughness: 0.92 });
    let first = null;
    for (const found of foundationCells.values()) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(found.positions, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(found.normals, 3));
      geometry.setIndex(found.indices);
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, foundationMaterial);
      mesh.name = 'SurveyedBuildingFoundationChunk';
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.shadowStandIn = true;
      if (first) mesh.userData.sharesPipelineWith = first;
      else first = mesh;
      group.add(mesh);
    }
  }
  return group;
}

export { createBuildingFootprints, isSmallBuilding, pitchedRoofRise };
