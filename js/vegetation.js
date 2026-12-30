import { hashPos } from './random.js';
import { pointInPolygon, polygonBounds } from './polygon.js';

// Deterministic vegetation scatter for MFE25 forest polygons and OpenStreetMap green areas: dense woodland in
// forests, sparser stands in MFE25 ralo/disperso woodland, scattered trees in parks and a few field-edge trees in
// meadows. OpenStreetMap areas fall back to Galician broadleaves (carballo, castiñeiro, bidueiro, ameneiro) and
// MFE25 polygons carry their surveyed species. Uses a jittered world-aligned grid so every reload matches.
const SPACING = { forest: 10.5, woodland: 18, scattered: 28, park: 16, meadow: 24 };
const KEEP = { forest: 0.85, woodland: 0.68, scattered: 0.48, park: 0.72, meadow: 0.58 };
const SCALE = {
  forest: [0.82, 1.18],
  woodland: [0.78, 1.12],
  scattered: [0.66, 0.98],
  park: [0.72, 1.04],
  meadow: [0.62, 0.92]
};

const ringPoints = (ring) => {
  if (Array.isArray(ring) && ring.length && typeof ring[0] === 'object') return ring;
  const pts = [];
  for (let i = 0; i + 1 < ring.length; i += 2) pts.push({ x: ring[i], z: ring[i + 1] });
  return pts;
};

/**
 * Scatter trees inside `areas` ({ kind, ring, holes?, species?, species2? }) around `existingSites`. MFE25 areas
 * carry their dominant species pair (game species indices: 0 castiñeiro, 1 bidueiro, 2 ameneiro, 3 eucalipto,
 * 4 piñeiro, 5 carballo).
 * `isClear(x, z)` rejects spots occupied by street furniture/plazas, `options.blocked(x, z)` rejects roads, water
 * and other non-plantable ground, and `options.heightAt(x, z)` sets the tree base on the terrain.
 */
function placeVegetationTrees(areas, existingSites, isClear, options = {}) {
  const heightAt = options.heightAt || (() => 0);
  const blocked = options.blocked || (() => false);
  const CELL = 8;
  const cells = new Map();
  const cellKey = (x, z) => Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
  const insert = (site) => {
    const key = cellKey(site.x, site.z);
    let list = cells.get(key);
    if (!list) cells.set(key, (list = []));
    list.push(site);
  };
  for (const site of existingSites) insert(site);
  const near = (x, z, distance) => {
    const d2 = distance * distance;
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    const span = Math.max(1, Math.ceil(distance / CELL));
    for (let ix = cx - span; ix <= cx + span; ix++) {
      for (let iz = cz - span; iz <= cz + span; iz++) {
        for (const s of cells.get(ix + ',' + iz) || []) {
          if ((s.x - x) ** 2 + (s.z - z) ** 2 < d2) return true;
        }
      }
    }
    return false;
  };

  const sites = [];
  for (const area of areas || []) {
    const spacing = SPACING[area.kind] || SPACING.meadow;
    const keep = KEEP[area.kind] ?? KEEP.meadow;
    const [minScale, maxScale] = SCALE[area.kind] || SCALE.meadow;
    const pts = ringPoints(area.ring);
    if (pts.length < 3) continue;
    const holes = (area.holes || []).map(ringPoints).filter((h) => h.length >= 3);
    const bounds = polygonBounds(pts);
    const x0 = Math.floor(bounds.minX / spacing) * spacing;
    const z0 = Math.floor(bounds.minZ / spacing) * spacing;
    for (let gz = z0; gz <= bounds.maxZ + spacing; gz += spacing) {
      for (let gx = x0; gx <= bounds.maxX + spacing; gx += spacing) {
        const x = gx + (hashPos(gx, 1.7, gz) - 0.5) * spacing * 0.9;
        const z = gz + (hashPos(gz, 5.3, gx) - 0.5) * spacing * 0.9;
        if (!pointInPolygon(pts, x, z) || holes.some((h) => pointInPolygon(h, x, z))) continue;
        if (hashPos(x, 9.2, z) > keep) continue;
        if (near(x, z, spacing * 0.45) || near(x, z, 3)) continue;
        if (blocked(x, z) || !isClear(x, z)) continue;
        const r = hashPos(x, 6.1, z);
        const sp = hashPos(x, 4.4, z);
        const hasMfeSpecies = Number.isInteger(area.species);
        const species = hasMfeSpecies
          ? (Number.isInteger(area.species2) && sp > 0.78 ? area.species2 : area.species)
          : area.kind === 'park' || area.kind === 'meadow'
            ? (sp < 0.4 ? 5 : sp < 0.7 ? 0 : sp < 0.88 ? 1 : 2)
            : (sp < 0.46 ? 5 : sp < 0.72 ? 0 : sp < 0.88 ? 1 : 2);
        const yaw = hashPos(z, 2.7, x) * Math.PI * 2;
        const site = {
          x,
          y: heightAt(x, z) + 0.05,
          z,
          scale: minScale + r * (maxScale - minScale),
          species,
          yaw,
          sx: 0.86 + hashPos(x, 8.3, z) * 0.28,
          sz: 0.86 + hashPos(z, 3.9, x) * 0.28,
          tier: area.kind === 'meadow' || area.kind === 'scattered' ? 1 : 0
        };
        sites.push(site);
        insert(site);
      }
    }
  }
  return sites;
}

// Low ground cover: grass tufts, tall grass, ferns, low bushes and the Galician scrub understory of gorse (toxo) and
// heather (queiruga) for woodland, parks and meadows. Separate, denser grid from the trees so fields read as
// vegetation rather than bare turf and the player has long grass to move through.
const GROUND_COVER = { grass: 0, tallGrass: 1, fern: 2, bush: 3, gorse: 4, heather: 5 };
const COVER_SPACING = { forest: 5.0, woodland: 5.6, scattered: 7.2, park: 3.2, meadow: 2.8 };
const COVER_KEEP = { forest: 0.58, woodland: 0.55, scattered: 0.5, park: 0.72, meadow: 0.82 };
const COVER_SCALE = [
  [0.7, 1.25], // grass
  [0.85, 1.35], // tall grass
  [0.75, 1.25], // fern
  [0.72, 1.18], // bush
  [0.8, 1.3], // gorse / toxo
  [0.72, 1.12] // heather / queiruga
];

function pickCoverKind(areaKind, r, patch) {
  if (areaKind === 'meadow' || areaKind === 'park') {
    const tallEdge = 0.18 + patch * 0.46;
    if (r < tallEdge) return GROUND_COVER.tallGrass;
    if (r < 0.7) return GROUND_COVER.grass;
    if (r < 0.8) return GROUND_COVER.gorse;
    if (r < 0.88) return GROUND_COVER.heather;
    if (r < 0.94) return GROUND_COVER.fern;
    return GROUND_COVER.bush;
  }
  if (areaKind === 'forest' || areaKind === 'woodland') {
    const fernEdge = 0.34 + (1 - patch) * 0.14;
    if (r < fernEdge) return GROUND_COVER.fern;
    if (r < fernEdge + 0.18) return GROUND_COVER.grass;
    if (r < 0.72) return GROUND_COVER.bush;
    if (r < 0.86) return GROUND_COVER.gorse;
    if (r < 0.94) return GROUND_COVER.heather;
    return GROUND_COVER.tallGrass;
  }
  if (r < 0.36) return GROUND_COVER.grass;
  if (r < 0.58) return GROUND_COVER.tallGrass;
  if (r < 0.72) return GROUND_COVER.gorse;
  if (r < 0.84) return GROUND_COVER.heather;
  if (r < 0.93) return GROUND_COVER.fern;
  return GROUND_COVER.bush;
}

/**
 * Scatter low vegetation inside `areas` ({ kind, ring, holes? }). `isClear(x, z)` rejects hardscape such as plazas,
 * `options.blocked(x, z)` rejects roads, water and other non-plantable ground, and `options.heightAt(x, z)` sets the
 * base on the terrain. Each site is { x, y, z, kind, scale, yaw, sx, sz } with `kind` from GROUND_COVER.
 */
function placeGroundCover(areas, isClear, options = {}) {
  const heightAt = options.heightAt || (() => 0);
  const blocked = options.blocked || (() => false);
  const sites = [];
  for (const area of areas || []) {
    const spacing = COVER_SPACING[area.kind] || COVER_SPACING.meadow;
    const keep = COVER_KEEP[area.kind] ?? COVER_KEEP.meadow;
    const pts = ringPoints(area.ring);
    if (pts.length < 3) continue;
    const holes = (area.holes || []).map(ringPoints).filter((h) => h.length >= 3);
    const bounds = polygonBounds(pts);
    const x0 = Math.floor(bounds.minX / spacing) * spacing;
    const z0 = Math.floor(bounds.minZ / spacing) * spacing;
    for (let gz = z0; gz <= bounds.maxZ + spacing; gz += spacing) {
      for (let gx = x0; gx <= bounds.maxX + spacing; gx += spacing) {
        const x = gx + (hashPos(gx, 11.1, gz) - 0.5) * spacing * 0.95;
        const z = gz + (hashPos(gz, 3.7, gx) - 0.5) * spacing * 0.95;
        if (!pointInPolygon(pts, x, z) || holes.some((h) => pointInPolygon(h, x, z))) continue;
        // Broad drifts: clumps of taller grass in the open, clumps of ferns under trees.
        const patch = 0.5 + 0.5 * Math.sin(x * 0.043 + z * 0.021 + 1.3) * Math.sin(z * 0.037 - x * 0.017 + 0.4);
        const keepHere = Math.min(1, keep * (0.62 + 0.72 * patch));
        if (hashPos(x, 13.7, z) > keepHere) continue;
        if (blocked(x, z) || !isClear(x, z)) continue;
        const kind = pickCoverKind(area.kind, hashPos(x, 7.9, z), patch);
        const [minScale, maxScale] = COVER_SCALE[kind];
        const scale = minScale + hashPos(z, 4.8, x) * (maxScale - minScale);
        sites.push({
          x,
          y: heightAt(x, z) + 0.03,
          z,
          kind,
          scale,
          yaw: hashPos(x, 2.3, z) * Math.PI * 2,
          sx: 0.86 + hashPos(z, 9.1, x) * 0.28,
          sz: 0.86 + hashPos(x, 5.5, z) * 0.28
        });
      }
    }
  }
  return sites;
}

export { placeVegetationTrees, placeGroundCover, GROUND_COVER };
