import { polygonContains } from './building-collision.js';

// Terrain range under a set of footprint polygons. Each building volume is sampled along its rings and over its
// interior so its datum is the real high ground under that volume (and the low ground for its foundation).
function footprintGround(polygons, heightAt) {
  let min = Infinity, max = -Infinity;  const sample = (x, z) => {
    const h = heightAt(x, z);
    if (h < min) min = h;
    if (h > max) max = h;
  };
  for (const polygon of polygons) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const ring of [polygon.outer, ...(polygon.holes || [])]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], c = ring[(i + 1) % ring.length];
        if (a.x < minX) minX = a.x;
        if (a.x > maxX) maxX = a.x;
        if (a.z < minZ) minZ = a.z;
        if (a.z > maxZ) maxZ = a.z;
        const length = Math.hypot(c.x - a.x, c.z - a.z);
        const steps = Math.max(1, Math.ceil(length / 2));
        for (let s = 0; s < steps; s++) sample(a.x + (c.x - a.x) * s / steps, a.z + (c.z - a.z) * s / steps);
      }
    }
    // Interior samples catch a knoll that the boundary alone misses, so the datum is the real high ground.
    const cols = Math.min(16, Math.max(1, Math.ceil((maxX - minX) / 4)));
    const rows = Math.min(16, Math.max(1, Math.ceil((maxZ - minZ) / 4)));
    for (let iz = 1; iz < rows; iz++) {
      for (let ix = 1; ix < cols; ix++) {
        const x = minX + (maxX - minX) * ix / cols;
        const z = minZ + (maxZ - minZ) * iz / rows;
        if (polygonContains(polygon, x, z)) sample(x, z);
      }
    }
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    if (polygonContains(polygon, cx, cz)) sample(cx, cz);
  }
  return { min, max };
}

function polygonBounds(polygon) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of polygon.outer) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
}

// Two footprint polygons belong to the same building when they touch or one sits inside the other (courtyard wings).
// Detached polygons on the same Cadastre property are separate buildings and must keep their own terrain datum.
function polygonsTouch(a, b, tolerance = 0.75) {
  const ba = polygonBounds(a), bb = polygonBounds(b);
  if (ba.maxX + tolerance < bb.minX || bb.maxX + tolerance < ba.minX
    || ba.maxZ + tolerance < bb.minZ || bb.maxZ + tolerance < ba.minZ) return false;
  const distSq = (px, pz, ax, az, bx, bz) => {
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
    const qx = ax + dx * t, qz = az + dz * t;
    return (px - qx) ** 2 + (pz - qz) ** 2;
  };
  const tol2 = tolerance * tolerance;
  for (let i = 0; i < a.outer.length; i++) {
    const p = a.outer[i], q = a.outer[(i + 1) % a.outer.length];
    for (let j = 0; j < b.outer.length; j++) {
      const r = b.outer[j], s = b.outer[(j + 1) % b.outer.length];
      if (distSq(p.x, p.z, r.x, r.z, s.x, s.z) <= tol2 || distSq(r.x, r.z, p.x, p.z, q.x, q.z) <= tol2) return true;
    }
  }
  for (const p of a.outer) if (polygonContains(b, p.x, p.z)) return true;
  for (const p of b.outer) if (polygonContains(a, p.x, p.z)) return true;
  return false;
}

// Group polygons that touch (within tolerance) into connected sets so separate buildings stay independent.
function groupPolygons(polygons) {
  const parent = polygons.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < polygons.length; i++) {
    for (let j = i + 1; j < polygons.length; j++) {
      if (polygonsTouch(polygons[i], polygons[j])) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  polygons.forEach((polygon, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(polygon);
  });
  return [...groups.values()];
}

// Resolve a surveyed record into building volumes. Cadastre parts give stepped volumes per homogeneous volume;
// records without parts group touching footprint polygons into one volume. Volumes touching each other form one
// building and share the highest terrain datum under its footprint, while detached buildings of the same property
// each reset the reference to the ground under their own footprint.
function surveyedVolumes(b, parts, heightAt) {
  const maxPartFloors = parts?.length ? Math.max(...parts.map((part) => part.floors || 0)) : 0;
  const volumes = [];
  if (parts && maxPartFloors > 0) {
    for (const part of parts) {
      if (!(part.floors > 0) || !part.polygons?.length) continue;
      volumes.push({
        height: b.height * part.floors / maxPartFloors,
        floors: part.floors, polygons: part.polygons, fromParts: true
      });
    }
  } else {
    const groups = groupPolygons(b.polygons);
    for (const polygons of groups) {
      volumes.push({ height: b.height, floors: maxPartFloors, polygons, fromParts: false });
    }
  }
  const components = groupPolygons(volumes.flatMap((volume) => volume.polygons));
  const componentOf = new Map();
  components.forEach((polygons, i) => { for (const polygon of polygons) componentOf.set(polygon, i); });
  const grounds = components.map((polygons) => footprintGround(polygons, heightAt));
  for (const volume of volumes) {
    const indexes = new Set(volume.polygons.map((polygon) => componentOf.get(polygon)));
    let groundMin = Infinity, groundMax = -Infinity;
    for (const i of indexes) {
      groundMin = Math.min(groundMin, grounds[i].min);
      groundMax = Math.max(groundMax, grounds[i].max);
    }
    volume.groundMin = groundMin;
    volume.groundMax = groundMax;
  }
  return volumes;
}

function volumeGroundAt(volumes, x, z, fallback = 0) {
  if (!volumes?.length) return fallback;
  for (const volume of volumes) {
    if (volume.polygons.some((polygon) => polygonContains(polygon, x, z))) return volume.groundMax ?? fallback;
  }
  return volumes[0].groundMax ?? fallback;
}

// Volume of the building that contains the given footprint polygon: exact match first, then centroid containment.
function volumeForPolygon(volumes, polygon) {
  if (!volumes?.length) return null;
  const exact = volumes.find((volume) => volume.polygons.some((p) => p.outer === polygon.outer));
  if (exact) return exact;
  const bounds = polygonBounds(polygon);
  let match = null;
  for (const volume of volumes) {
    if (volume.polygons.some((p) => polygonContains(p, bounds.cx, bounds.cz))) {
      if (!match || volume.groundMax > match.groundMax) match = volume;
    }
  }
  return match || volumes[0];
}

export { footprintGround, surveyedVolumes, volumeGroundAt, volumeForPolygon };
