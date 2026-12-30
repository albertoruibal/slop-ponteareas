import { polygonBoxOverlaps } from './building-collision.js';
import { volumeForPolygon, volumeGroundAt } from './building-ground.js';

// Shop walls split into equal shops of about 7.5 m: building-footprints.js draws each with the storefront material,
// and the awnings hang on the same shops
const shopsAlong = (wallLength) => Math.max(Math.round(wallLength / 7.5), 1);
// How far an awning reaches out over the sidewalk
const AWNING_PROJECTION = 1.4;

// Who keeps the shop centred at x, z on its wall, so that its storefront (building-footprints.js) and the awning hung
// on it (storefront-details.js) agree. `shop` tells shops apart (their middles on a quarter-metre grid), `namePick`
// (0..1) chooses the name, `seed` (0..999) the rest of the look, and lit shops keep their lights on day and night while
// the others pull their roll-down gates in the evening. `namePick` sits in the middle of one of 4096 bins, so the
// shader's float maths picks the same name as JS.
function shopAt(x, z) {
  const ix = Math.round(x * 4), iz = Math.round(z * 4);
  let h = Math.imul(ix, 0x9e3779b1) ^ Math.imul(iz, 0x85ebca77);
  const next = () => {
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
  return { shop: ix + ',' + iz, namePick: (Math.floor(next() * 4096) + 0.5) / 4096, seed: Math.floor(next() * 1000),
    lit: next() < 0.72 };
}

function boxCorners(x, z, w, d, cs, sn) {
  return [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([u, v]) =>
    ({ x: x + u * cs + v * sn, z: z - u * sn + v * cs }));
}

// `groundFloor`: the height of the building's shop fronts, the top of its storefronts. `heightAt`: terrain sampler
// so street-level details sit on the local ground rather than at the building's uphill datum.
function addBuildingDetails(b, detail, { rand, neighbours, groundFloor, heightAt = null }) {
  const baseY = b.baseY ?? 0;
  const roofY = baseY + b.height + 0.22;
  // Local ground for street-level props; without a terrain sampler a building sits at its own datum.
  const localGround = (x, z) => {
    const h = heightAt ? heightAt(x, z) : NaN;
    return Number.isFinite(h) ? h + 0.22 : volumeGroundAt(b.volumes, x, z, baseY) + 0.22;
  };
  const streetReserves = [];
  const edges = b.polygons.flatMap((polygon) => {
    const polygonBaseY = volumeForPolygon(b.volumes, polygon)?.groundMax ?? baseY;
    return polygon.outer.map((a, i, ring) => {
      const c = ring[(i + 1) % ring.length], dx = c.x - a.x, dz = c.z - a.z;
      const length = Math.hypot(dx, dz);
      return { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2, nx: dz / length, nz: -dx / length, length, polygon, baseY: polygonBaseY };
    });
  }).filter((edge) => edge.length >= 4).sort((a, b) => b.length - a.length);
  if (!edges.length || b.height < 6) return streetReserves;

  function blocked(x, z, w, d, cs, sn) {
    return neighbours.some((r) => r.polygons.some((p) => polygonBoxOverlaps(p, x, z, w / 2, d / 2, cs, sn)));
  }

  let count = 0;
  for (const e of edges) {
    const units = shopsAlong(e.length), unit = e.length / units;
    for (let i = 0; i < units && count < 4; i++) {
      if (rand() > 0.3) continue;
      const u = (i + 0.5) * unit - e.length / 2, d = Math.min(8.5, unit - 0.5);
      const x = e.x - e.nz * u, z = e.z + e.nx * u, cs = e.nx, sn = -e.nz;
      // Keep storefronts out of courtyards and away from neighbouring walls.
      if (blocked(x + e.nx * 2.65, z + e.nz * 2.65, 5.2, d + 0.4, cs, sn)) continue;
      const ry = Math.atan2(sn, cs);
      let item;
      if (!detail.scaffoldSheds.length && rand() < 0.06) {
        item = { x: x + e.nx * 2, y: localGround(x + e.nx * 2, z + e.nz * 2), z: z + e.nz * 2, w: 3.8, d, ry };
        detail.scaffoldSheds.push(item);
      } else {
        if (!b.storefronts) continue;
        // A shed awning hung at the top of the shop front, as wide as the shop; x/z is the centre of its footprint
        const w = AWNING_PROJECTION;
        item = {
          x: x + e.nx * w / 2, y: e.baseY + groundFloor - 0.05, z: z + e.nz * w / 2, w, d, ry,
          groundY: localGround(x, z), ...shopAt(x, z),
          colorIdx: Math.floor(rand() * 8), stripes: rand() < 0.25, backlit: rand() < 0.35,
          // Half of them also hang a projecting blade sign at one end of the shop
          blade: rand() < 0.5 ? (rand() < 0.5 ? -1 : 1) : 0
        };
        detail.awnings.push(item);
      }
      const outer = boxCorners(item.x, item.z, item.w, item.d, cs, sn);
      const xs = outer.map((p) => p.x), zs = outer.map((p) => p.z);
      const reserve = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs),
        height: 0, polygons: [{ outer, holes: [] }] };
      streetReserves.push(reserve);
      neighbours.push(reserve);
      count++;
    }
    if (count === 4) break;
  }

  return streetReserves;
}

export { addBuildingDetails, shopsAlong, shopAt, AWNING_PROJECTION };
