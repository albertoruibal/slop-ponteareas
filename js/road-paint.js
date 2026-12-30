import * as THREE from 'three/webgpu';
import { CROSSWALK } from './road-network.js';
import { TERRAIN, terrainHeightAt, surfaceHeightAt, bridgeSurfaceHeightAt } from './ponteareas-terrain.js';
import { createRoadPaintMaterial } from './tsl-materials.js';

// Road markings generated from the drivable road network (js/road-network.js), so the paint matches where traffic
// actually drives and stops: white dashed lane lines, white double centre lines on two-way roads, stop bars at the
// stop lines, continental crosswalks across every intersection approach and bike lanes along wide one-way avenues.

const WHITE = new THREE.Color(0xe6e2d6);
const MIN_MARKING_HALF_WIDTH = 4.0; // narrow roads (under 8 m curb to curb) carry no markings
// Paint sits just above the asphalt ribbon (city-grid.js lays roads at ASPHALT_Y); below it the markings z-fight
// with the road deck & ground and blink in and out
const ASPHALT_Y = 0.02;
const HEIGHT = ASPHALT_Y + 0.012;
const PAINT_CELL_SIZE = 1200;
const PAINT_CULL_DISTANCE = 1650;
const PAINT_MAX_SEGMENT = 200;
const WIDEN_SPHERE_PAD = 16; // createRoadPaintMaterial widens thin distant strips up to 16x in screen space
const groundHeightAt = typeof surfaceHeightAt === 'function' ? surfaceHeightAt : terrainHeightAt;
const onBridgeAt = typeof bridgeSurfaceHeightAt === 'function'
  ? (x, z) => bridgeSurfaceHeightAt(x, z) != null
  : () => false;

// Spatial chunk builder shared by street markings and perimeter highway markings (js/city-grid.js), so
// off-screen and distant (> 1.65 km) road paint is culled instead of transforming all the vertices every frame.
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

function createRoadPaintChunkBuilder(name, { cellSize = PAINT_CELL_SIZE, cullDistance = PAINT_CULL_DISTANCE } = {}) {
  const cells = new Map();

  function cellAt(x, z) {
    const key = (Math.floor(x / cellSize) << 16) ^ (Math.floor(z / cellSize) & 0xffff);
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = { position: [], side: [], paint: [], colors: [], index: [] }));
    return cell;
  }

  function pushQuad(ax, ay, az, bx, by, bz, sx, sz, col, period, duty, u0, u1) {
    const cell = cellAt((ax + bx) * 0.5, (az + bz) * 0.5);
    const i = cell.position.length / 3;
    for (const [x, y, z, s, u] of [[ax, ay, az, -1, u0], [ax, ay, az, 1, u0], [bx, by, bz, 1, u1], [bx, by, bz, -1, u1]]) {
      cell.position.push(x + sx * s, y, z + sz * s);
      cell.side.push(sx * s, sz * s);
      cell.paint.push(u, period, duty);
      cell.colors.push(col.r, col.g, col.b);
    }
    cell.index.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  function pushTerrainQuad(p0, p1, latX, latZ, col, period, duty, u0, u1, heightAt) {
    const { minX, minZ, cellX, cellZ } = TERRAIN;
    const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
    const segLen2 = dx * dx + dz * dz || 1e-9;
    const latLen2 = latX * latX + latZ * latZ || 1e-9;
    const quad = [
      [p0[0] - latX, p0[1] - latZ],
      [p0[0] + latX, p0[1] + latZ],
      [p1[0] + latX, p1[1] + latZ],
      [p1[0] - latX, p1[1] - latZ]
    ];
    const minQX = Math.min(quad[0][0], quad[1][0], quad[2][0], quad[3][0]);
    const maxQX = Math.max(quad[0][0], quad[1][0], quad[2][0], quad[3][0]);
    const minQZ = Math.min(quad[0][1], quad[1][1], quad[2][1], quad[3][1]);
    const maxQZ = Math.max(quad[0][1], quad[1][1], quad[2][1], quad[3][1]);
    const col0 = Math.floor((minQX - minX) / cellX);
    const col1 = Math.floor((maxQX - minX) / cellX);
    const row0 = Math.floor((minQZ - minZ) / cellZ);
    const row1 = Math.floor((maxQZ - minZ) / cellZ);
    for (let row = row0; row <= row1; row++) {
      const z0 = minZ + row * cellZ, z1 = z0 + cellZ;
      for (let gridCol = col0; gridCol <= col1; gridCol++) {
        const x0 = minX + gridCol * cellX, x1 = x0 + cellX;
        for (const tri of [
          [[x0, z0], [x0, z1], [x1, z0]],
          [[x1, z0], [x0, z1], [x1, z1]]
        ]) {
          const poly = clipPolygonToTriangle(quad, tri);
          const cleaned = [];
          for (const p of poly) {
            const prev = cleaned[cleaned.length - 1];
            if (!prev || Math.abs(prev[0] - p[0]) > 1e-6 || Math.abs(prev[1] - p[1]) > 1e-6) cleaned.push(p);
          }
          if (cleaned.length > 1) {
            const first = cleaned[0], last = cleaned[cleaned.length - 1];
            if (Math.abs(first[0] - last[0]) <= 1e-6 && Math.abs(first[1] - last[1]) <= 1e-6) cleaned.pop();
          }
          if (cleaned.length < 3) continue;
          let cross = 0;
          for (let i = 0; i < cleaned.length; i++) {
            const a = cleaned[i], b = cleaned[(i + 1) % cleaned.length];
            cross += a[0] * b[1] - b[0] * a[1];
          }
          if (cross >= -1e-12) continue;
          let mx = 0, mz = 0;
          for (const [x, z] of cleaned) { mx += x; mz += z; }
          const cell = cellAt(mx / cleaned.length, mz / cleaned.length);
          const base = cell.position.length / 3;
          for (const [x, z] of cleaned) {
            const t = ((x - p0[0]) * dx + (z - p0[1]) * dz) / segLen2;
            const r = ((x - p0[0]) * latX + (z - p0[1]) * latZ) / latLen2;
            cell.position.push(x, heightAt(x, z), z);
            cell.side.push(latX * r, latZ * r);
            cell.paint.push(u0 + (u1 - u0) * t, period, duty);
            cell.colors.push(col.r, col.g, col.b);
          }
          for (let i = 1; i + 1 < cleaned.length; i++) {
            cell.index.push(base, base + i, base + i + 1);
          }
        }
      }
    }
  }

  function strip3D(ax, ay, az, bx, by, bz, w, col, period = 1, duty = 1, phase = 0, flow = 1, heightAt = null) {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) return;
    const sx = ((az - bz) / len) * w * 0.5;
    const sz = ((bx - ax) / len) * w * 0.5;
    const conform = typeof heightAt === 'function' && TERRAIN && TERRAIN.cellX > 0;
    let parts = Math.max(1, Math.ceil(len / PAINT_MAX_SEGMENT));
    // On a cambered bridge deck, keep the marking strip short enough to follow the curve above the deck.
    if (conform && (onBridgeAt(ax, az) || onBridgeAt(bx, bz) || onBridgeAt((ax + bx) * 0.5, (az + bz) * 0.5))) {
      parts = Math.max(parts, Math.ceil(len / 2));
    }
    for (let k = 0; k < parts; k++) {
      const t0 = k / parts;
      const t1 = (k + 1) / parts;
      const p0 = [ax + (bx - ax) * t0, az + (bz - az) * t0];
      const p1 = [ax + (bx - ax) * t1, az + (bz - az) * t1];
      const u0 = phase + len * t0 * flow;
      const u1 = phase + len * t1 * flow;
      if (conform) {
        pushTerrainQuad(p0, p1, sx, sz, col, period, duty, u0, u1, heightAt);
      } else {
        pushQuad(
          p0[0],
          ay + (by - ay) * t0,
          p0[1],
          p1[0],
          ay + (by - ay) * t1,
          p1[1],
          sx,
          sz,
          col,
          period,
          duty,
          u0,
          u1
        );
      }
    }
  }

  function build() {
    const group = new THREE.Group();
    group.name = name;
    const material = createRoadPaintMaterial();
    let first = null;

    for (const cell of cells.values()) {
      if (!cell.index.length) continue;
      const vertCount = cell.position.length / 3;
      const normal = new Float32Array(cell.position.length);
      for (let i = 1; i < normal.length; i += 3) normal[i] = 1;

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(cell.position, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(cell.colors, 3));
      geometry.setAttribute('side', new THREE.Float32BufferAttribute(cell.side, 2));
      geometry.setAttribute('paint', new THREE.Float32BufferAttribute(cell.paint, 3));
      geometry.setIndex(
        vertCount <= 65535
          ? new THREE.Uint16BufferAttribute(cell.index, 1)
          : new THREE.Uint32BufferAttribute(cell.index, 1)
      );
      geometry.computeBoundingSphere();
      if (geometry.boundingSphere) geometry.boundingSphere.radius += WIDEN_SPHERE_PAD;

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `${name}Chunk`;
      mesh.receiveShadow = true;
      mesh.renderOrder = -1; // under the other see-through ground effects (contact shadows, headlight beams)
      mesh.userData.cullDistance = cullDistance;
      if (first) mesh.userData.sharesPipelineWith = first;
      else first = mesh;
      group.add(mesh);
    }
    // The geometry holds its own copies: drop the cells' arrays (the city grid keeps this builder for the session)
    cells.clear();
    return group;
  }

  return { strip3D, build };
}

function buildRoadPaint(scene, network, sharedBuilder = null) {
  const builder = sharedBuilder || createRoadPaintChunkBuilder('RoadMarkings');
  const lines = [];
  const bends = new Map();

  // Strip w wide from a to b, following the terrain, with a dash pattern (period, duty cycle) running along it
  function strip(ax, az, bx, bz, w, col, period = 1, duty = 1, phase = 0, flow = 1) {
    builder.strip3D(ax, groundHeightAt(ax, az) + HEIGHT, az, bx, groundHeightAt(bx, bz) + HEIGHT, bz,
      w, col, period, duty, phase, flow, (x, z) => groundHeightAt(x, z) + HEIGHT);
  }

  // Edges run between stop lines; s is measured from the start one and o to the right of the centre line
  const at = (e, s, o) => [e.sx + e.dx * s + e.rx * o, e.sz + e.dz * s + e.rz * o];
  const along = (e, o, w, col, period = 1, duty = 1) => {
    const start = (e.sx - e.x0) * e.dx + (e.sz - e.z0) * e.dz;
    const ends = [
      at(e, e.from.shape && !e.from.roundabout ? -start : 0.9, o),
      at(e, e.to.shape && !e.to.roundabout ? e.span - start : e.len - 0.9, o)
    ];
    lines.push({ e, o, w, col, period, duty, ends, joins: [] });
  };
  const across = (e, s, o0, o1, w, col, period, duty) => strip(...at(e, s, o0), ...at(e, s, o1), w, col, period, duty);
  const roadFrameAt = typeof network.roadFrameAt === 'function' ? network.roadFrameAt : null;
  const cityAt = typeof network.isInCity === 'function' ? network.isInCity : null;
  // Crosswalks follow the surveyed street under them, not the straight graph edge, so they stay on the carriageway
  const crosswalk = (e, s) => {
    const w = CROSSWALK - 0.3;
    if (!roadFrameAt) {
      across(e, s, -e.half, e.half, w, WHITE, 1.2, 0.5);
      return;
    }
    const frame = roadFrameAt(e.sx + e.dx * s, e.sz + e.dz * s);
    if (!frame) {
      across(e, s, -e.half, e.half, w, WHITE, 1.2, 0.5);
      return;
    }
    const half = Math.max(0.5, Math.min(e.half, frame.half) - 0.25);
    const nx = -frame.tz, nz = frame.tx;
    const ax = frame.x - nx * half, az = frame.z - nz * half;
    const bx = frame.x + nx * half, bz = frame.z + nz * half;
    if (cityAt) {
      const hd = w * 0.5;
      if (!cityAt(ax + frame.tx * hd, az + frame.tz * hd) || !cityAt(ax - frame.tx * hd, az - frame.tz * hd) ||
        !cityAt(bx + frame.tx * hd, bz + frame.tz * hd) || !cityAt(bx - frame.tx * hd, bz - frame.tz * hd)) return;
    }
    strip(ax, az, bx, bz, w, WHITE, 1.2, 0.5);
  };
  const clearCentre = (e, o) => {
    if (!network.isRoadClear) return false;
    const steps = Math.max(1, Math.ceil((e.len - 1.8) / 2.5));
    for (let i = 0; i <= steps; i++) {
      const s = 0.9 + (e.len - 1.8) * i / steps;
      for (const offset of [o - 0.12, o + 0.12]) if (!network.isRoadClear(...at(e, s, offset), 0.15)) return false;
    }
    return true;
  };

  // The one or two directed edges of each road between a pair of intersections
  const roads = new Map();
  for (const e of network.paintEdges || network.edges) {
    const key = Math.min(e.from.id, e.to.id) * 65536 + Math.max(e.from.id, e.to.id);
    if (roads.has(key)) roads.get(key).push(e);
    else roads.set(key, [e]);
  }

  for (const [e, back] of roads.values()) {
    if (e.half < MIN_MARKING_HALF_WIDTH || e.roundabout) continue;
    const firstLine = lines.length;
    // Lanes of both directions, measured to the right of e, left to right
    const lanes = e.lanes.map((o) => ({ o, dir: 1 }));
    if (back) for (const o of back.lanes) lanes.push({ o: -o, dir: -1 });
    lanes.sort((p, q) => p.o - q.o);

    // Dashed white between lanes going the same way, double white between opposing ones
    // (nothing across a median or a lane closed off by an obstacle)
    for (let k = 0; k + 1 < lanes.length; k++) {
      const p = lanes[k];
      const q = lanes[k + 1];
      const mid = (p.o + q.o) / 2;
      if (q.o - p.o > 4.5 && (p.dir === q.dir || !clearCentre(e, mid))) continue;
      if (p.dir === q.dir) {
        along(e, mid, 0.13, WHITE, 12, 0.25);
      } else {
        along(e, mid - 0.12, 0.11, WHITE);
        along(e, mid + 0.12, 0.11, WHITE);
      }
    }

    // Wide one-way avenues: edge line, then a buffer and a bike lane along the curb on the side left free
    if (!back && e.axis === 'ave' && lanes.length >= 4) {
      for (const [edge, sign] of [[lanes[lanes.length - 1].o + 1.8, 1], [lanes[0].o - 1.8, -1]]) {
        const curb = sign * e.half;
        if ((curb - edge) * sign < 3.5) continue;
        along(e, edge + sign * 0.2, 0.13, WHITE);
        along(e, curb - sign * 2.4, 0.13, WHITE);
        along(e, curb - sign * 1.3, 2.0, WHITE);
      }
    }

    // Stop bars across the lanes arriving at each stop line, from the centre line (or median) to the curb (none where a
    // street merely bends: a shape node of the centreline streets)
    for (const f of back ? [e, back] : [e]) {
      if (f.to.shape) continue;
      const left = back ? Math.max(0, f.lanes[0] - 1.8) : -f.half;
      across(f, f.len - 0.35, left + 0.1, f.half - 0.1, 0.45, WHITE);
    }

    // Continental crosswalks curb to curb, between the stop lines and the intersections at both ends (only at
    // city junctions, never on a bend, dead end, roundabout junction or circulating carriageway)
    const wantsCrosswalk = (node) => node && !node.shape && !node.roundabout && !e.roundabout &&
      node.junction !== false && node.inCity !== false;
    if (wantsCrosswalk(e.from)) crosswalk(e, -CROSSWALK / 2);
    if (wantsCrosswalk(e.to)) crosswalk(e, e.len + CROSSWALK / 2);

    for (const [end, node] of [[0, e.from], [1, e.to]]) {
      if (!node.shape || node.roundabout) continue;
      if (!bends.has(node.id)) bends.set(node.id, []);
      bends.get(node.id).push({ e, end, lines: lines.slice(firstLine) });
    }
  }

  // At a simple bend, corresponding offset lines meet at a bounded miter, without an intersection-sized gap.
  for (const roadsAtBend of bends.values()) {
    if (roadsAtBend.length !== 2) continue;
    const [a, b] = roadsAtBend;
    const sign = a.end === b.end ? -1 : 1;
    if ((a.e.dx * b.e.dx + a.e.dz * b.e.dz) * sign < 0.5) continue;
    for (const p of a.lines) {
      let q = null;
      let distance = 0.5;
      for (const line of b.lines) {
        const d = Math.abs(p.o - line.o * sign);
        if (!line.joins[b.end] && line.col === p.col && line.w === p.w && line.period === p.period &&
          line.duty === p.duty && d < distance) {
          q = line;
          distance = d;
        }
      }
      if (!q) continue;
      const A = p.ends[a.end];
      const B = q.ends[b.end];
      const dx = B[0] - A[0];
      const dz = B[1] - A[1];
      const cross = a.e.dx * b.e.dz - a.e.dz * b.e.dx;
      let join;
      if (Math.abs(cross) < 0.001) {
        if (Math.hypot(dx, dz) > 0.5) continue;
        join = [(A[0] + B[0]) * 0.5, (A[1] + B[1]) * 0.5];
      } else {
        const t = (dx * b.e.dz - dz * b.e.dx) / cross;
        const u = (dx * a.e.dz - dz * a.e.dx) / cross;
        const limit = Math.min(6, a.e.span * 0.25, b.e.span * 0.25);
        if (Math.abs(t) > limit || Math.abs(u) > limit) continue;
        join = [A[0] + a.e.dx * t, A[1] + a.e.dz * t];
      }
      p.ends[a.end] = q.ends[b.end] = join;
      p.joins[a.end] = [q, b.end];
      q.joins[b.end] = [p, a.end];
    }
  }

  // Continue the same dash phase around bends, even when adjacent road edges point in opposite directions.
  for (const line of lines) {
    // An unmatched marking keeps its original gap instead of extending towards a curb at a sharp bend.
    for (const end of [0, 1]) {
      if (!line.joins[end]) line.ends[end] = at(line.e, end ? line.e.len - 0.9 : 0.9, line.o);
    }
    line.len = Math.hypot(line.ends[1][0] - line.ends[0][0], line.ends[1][1] - line.ends[0][1]);
  }
  for (const root of lines) {
    if (root.phase !== undefined) continue;
    root.phase = 0;
    root.flow = 1;
    const stack = [root];
    while (stack.length) {
      const line = stack.pop();
      for (let end = 0; end < 2; end++) {
        if (!line.joins[end]) continue;
        const [next, nextEnd] = line.joins[end];
        if (next.phase !== undefined) continue;
        next.flow = line.flow * (end === nextEnd ? -1 : 1);
        next.phase = line.phase + end * line.len * line.flow - nextEnd * next.len * next.flow;
        next.phase = ((next.phase % next.period) + next.period) % next.period;
        stack.push(next);
      }
      strip(...line.ends[0], ...line.ends[1], line.w, line.col, line.period, line.duty, line.phase, line.flow);
    }
  }

  const group = builder.build();
  scene.add(group);
  return group;
}

export { buildRoadPaint, createRoadPaintChunkBuilder };
