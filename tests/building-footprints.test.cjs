const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

class Attribute {
  constructor(array, itemSize) { this.array = Float32Array.from(array); this.itemSize = itemSize; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; }
  setIndex(value) { this.index = value; }
  computeBoundingSphere() { this.bounded = true; }
}
class Mesh {
  constructor(geometry, material) { Object.assign(this, { geometry, material, userData: {} }); }
}
const signedArea = points => points.reduce((sum, p, i) => {
  const next = points[(i + 1) % points.length];
  return sum + p.x * next.y - next.x * p.y;
}, 0) / 2;
let triangulations;
const THREE = {
  Vector2: class {
    constructor(x, y) { Object.assign(this, { x, y }); }
    equals(p) { return this.x === p.x && this.y === p.y; }
  },
  Group: class { constructor() { this.children = []; } add(child) { this.children.push(child); } },
  BufferGeometry: Geometry, Float32BufferAttribute: Attribute, Mesh,
  MeshStandardNodeMaterial: class { constructor(options) { Object.assign(this, options); } },
  ShapeUtils: {
    isClockWise: points => signedArea(points) < 0,
    triangulateShape(outer, holes) {
      triangulations.push({ outer, holes });
      // Fixtures are convex; Three's triangulator returns counterclockwise indices, including for clockwise input.
      return holes.length ? [] : Array.from({ length: outer.length - 2 }, (_, i) => [0, i + 2, i + 1]);
    }
  }
};
const collision = loadModule(readFileSync(join(__dirname, '../js/building-collision.js'), 'utf8'));
const ground = loadModule(readFileSync(join(__dirname, '../js/building-ground.js'), 'utf8'), {
  imports: { './building-collision.js': collision }
});
const details = loadModule(readFileSync(join(__dirname, '../js/building-details.js'), 'utf8'), {
  imports: { './building-collision.js': collision, './building-ground.js': ground }
});
const { createBuildingFootprints } = loadModule(readFileSync(join(__dirname, '../js/building-footprints.js'), 'utf8'), {
  imports: { 'three/webgpu': THREE, './tsl-materials.js': { WALL_KINDS: { shop: 0, front: 1, rear: 2, lotLine: 3 } },
    './building-collision.js': collision, './building-details.js': details, './building-ground.js': ground,
    './building-style.js': {
      // Preserve the pre-Cadastre heuristic for the fixtures: single small volumes pitch.
      wantsPitchedRoof: ({ height, area, fromParts }) => !fromParts && height > 0 && height <= 24 && area > 0 && area <= 1200
    } }
});
const p = (x, z) => ({ x, z });
const square = (x = 0) => [p(x, 0), p(x + 10, 0), p(x + 10, 10), p(x, 10)];
const record = (outer, extra = {}) => {
  const b = { polygons: [{ outer, holes: [] }], height: 60, seed: 123, tone: 0.75, storefronts: true, ...extra };
  const points = b.polygons.flatMap(p => p.outer);
  b.cx = (Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2;
  b.cz = (Math.min(...points.map(p => p.z)) + Math.max(...points.map(p => p.z))) / 2;
  return b;
};
const build = (records, getNeighbours, terrainAt) => {
  triangulations = [];
  return createBuildingFootprints([{ material: {}, records, getNeighbours, terrainAt }]);
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, `${actual} != ${expected}`);

test('arbitrary wall angles preserve dimensions, outward normals and facade attributes', () => {
  const angle = 0.43, c = Math.cos(angle), s = Math.sin(angle);
  const outer = square().map(({ x, z }) => p(x * c - z * s, x * s + z * c));
  const source = record(outer), saved = JSON.stringify(source);
  const mesh = build([source]).children[0], attrs = mesh.geometry.attributes;
  assert.equal(JSON.stringify(source), saved, 'winding normalization must not mutate map geometry');
  const cx = 5 * c - 5 * s, cz = 5 * s + 5 * c;
  for (let i = 0; i < 16; i += 4) {
    const a = attrs.position.array.slice(i * 3, i * 3 + 3);
    const b = attrs.position.array.slice((i + 1) * 3, (i + 1) * 3 + 3);
    const n = attrs.normal.array.slice(i * 3, i * 3 + 3);
    close(Math.hypot(b[0] - a[0], b[2] - a[2]), 10);
    close(a[1], 0.22);
    close(attrs.position.array[(i + 2) * 3 + 1], 60.22);
    assert.ok(n[0] * (a[0] - cx) + n[2] * (a[2] - cz) > 0, 'wall normal faces outside');
    const axis = Math.abs(n[0]) >= Math.abs(n[2]) ? 2 : 0;
    const u0 = attrs.facadeWall.array[i * 3], u1 = attrs.facadeWall.array[(i + 1) * 3];
    assert.ok((b[axis] - a[axis]) * (u1 - u0) > 0, 'window U follows the interior-map tangent');
    for (let j = i; j < i + 4; j++) {
      [10, 60, 60, 123.7].forEach((v, k) => close(attrs.box.array[j * 4 + k], v));
      close(attrs.facadeWall.array[j * 3 + 1], j < i + 2 ? 60 : 0);
    }
  }
  assert.equal(mesh.geometry.index.length, 30, 'eight wall triangles and two roof triangles share one mesh');
  assert.equal(mesh.castShadow, true);
  assert.equal(mesh.receiveShadow, true);
});

test('courtyard walls face the hole and pass the hole to roof triangulation', () => {
  const hole = [p(3, 3), p(7, 3), p(7, 7), p(3, 7)];
  const group = build([record([], { polygons: [{ outer: square().reverse(), holes: [hole.reverse()] }] })]);
  const attrs = group.children[0].geometry.attributes;
  for (let i = 16; i < 32; i++) {
    const x = attrs.position.array[i * 3], z = attrs.position.array[i * 3 + 2];
    const nx = attrs.normal.array[i * 3], nz = attrs.normal.array[i * 3 + 2];
    assert.ok(nx * (5 - x) + nz * (5 - z) > 0, 'courtyard wall normal faces the void');
    assert.equal(attrs.facadeWall.array[i * 3 + 2], 2);
  }
  assert.ok(signedArea(triangulations[0].outer) < 0);
  assert.ok(signedArea(triangulations[0].holes[0]) > 0);
});

test('roof and wall triangle winding matches their normals, including closed rings', () => {
  const outer = square();
  outer.push(outer[0]);
  const mesh = build([record(outer)]).children[0], geometry = mesh.geometry;
  const positions = geometry.attributes.position.array, normals = geometry.attributes.normal.array;
  const indices = geometry.index;
  assert.equal(positions.length / 3, 20, 'four wall quads and four roof corners');
  let roofArea = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const u = [0, 1, 2].map(k => positions[b + k] - positions[a + k]);
    const v = [0, 1, 2].map(k => positions[c + k] - positions[a + k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(n.reduce((sum, value, k) => sum + value * normals[a + k], 0) > 0);
    if (normals[a + 1] === 1) { roofArea += n[1] / 2; close(positions[a + 1], 60.22); }
  }
  close(roofArea, 100);
});

const reserve = b => {
  const points = b.polygons.flatMap(p => p.outer);
  return { polygons: b.polygons, height: b.height + 0.22,
    x0: Math.min(...points.map(p => p.x)), x1: Math.max(...points.map(p => p.x)),
    z0: Math.min(...points.map(p => p.z)), z1: Math.max(...points.map(p => p.z)) };
};
const wallKinds = mesh => Array.from({ length: 4 }, (_, i) => mesh.geometry.attributes.facadeWall.array[i * 12 + 2]);

test('non-retail fronts keep their own treatment without changing courtyards or party walls', () => {
  const b = record(square(), { polygons: [{ outer: square(), holes: [[p(3, 3), p(7, 3), p(7, 7), p(3, 7)]] }] });
  const neighbours = () => [reserve(record(square(10), { height: 12 }))];
  const retail = build([b], neighbours).children[0].geometry;
  const residential = build([{ ...b, storefronts: false }], neighbours).children[0].geometry;
  for (let i = 0; i < 32; i++) {
    const kind = retail.attributes.facadeWall.array[i * 3 + 2];
    assert.equal(residential.attributes.facadeWall.array[i * 3 + 2], kind === 0 ? 1 : kind);
  }
  assert.deepEqual(residential.attributes.position.array, retail.attributes.position.array);
  assert.deepEqual(residential.index, retail.index);
});

test('adjoining masonry walls are blank above lower roofs without adding triangles', () => {
  for (const angle of [0, 0.4]) for (const reversed of [false, true]) {
    const rotate = points => points.map(({ x, z }) => p(x * Math.cos(angle) - z * Math.sin(angle), x * Math.sin(angle) + z * Math.cos(angle)));
    const outer = rotate(square());
    if (reversed) outer.reverse();
    const b = record(outer), neighbour = record(rotate(square(10)), { height: 12 });
    const mesh = build([b], () => [reserve(b), reserve(neighbour)]).children[0];
    assert.equal(wallKinds(mesh).filter(k => k === 3).length, 1);
    assert.equal(wallKinds(mesh).filter(k => k === 0).length, 3);
    const attrs = mesh.geometry.attributes;
    for (let i = 0; i < 16; i++) if (attrs.facadeWall.array[i * 3 + 2] === 3) close(attrs.box.array[i * 4 + 2], 48);
    assert.equal(mesh.geometry.index.length, 30);
  }
});

test('partial contacts and architectural props do not remove street-facing windows', () => {
  const b = record(square());
  const corner = record([p(10, 0), p(20, 0), p(20, 2), p(10, 2)]);
  const prop = { ...reserve(record(square(10))), height: 0 };
  const mesh = build([b], () => [reserve(b), reserve(corner), prop]).children[0];
  assert.deepEqual(wallKinds(mesh), [0, 0, 0, 0]);
  assert.deepEqual(wallKinds(build([b]).children[0]), [0, 0, 0, 0], 'materials without party-wall classification keep their facade');
  const tower = record(square(), { height: 120 });
  assert.deepEqual(wallKinds(build([tower], () => [reserve(record(square(10)))]).children[0]), [0, 0, 0, 0]);
});

test('party-wall sign clearance uses the tallest neighbor and leaves courtyard windows', () => {
  const b = record(square(), { polygons: [{ outer: square(), holes: [[p(3, 3), p(7, 3), p(7, 7), p(3, 7)]] }] });
  const low = record([p(10, 0), p(20, 0), p(20, 5), p(10, 5)], { height: 12 });
  const high = record([p(10, 5), p(20, 5), p(20, 10), p(10, 10)], { height: 24 });
  const court = record([p(3, 3), p(7, 3), p(7, 7), p(3, 7)], { height: 10 });
  const attrs = build([b], () => [reserve(low), reserve(high), reserve(court)]).children[0].geometry.attributes;
  let blankVertices = 0;
  for (let i = 0; i < 16; i++) if (attrs.facadeWall.array[i * 3 + 2] === 3) {
    close(attrs.box.array[i * 4 + 2], 36);
    blankVertices++;
  }
  assert.equal(blankVertices, 4);
  for (let i = 16; i < 32; i++) assert.equal(attrs.facadeWall.array[i * 3 + 2], 2);
});

test('shop walls draw their ground floor with the storefront material, read left to right from the street', () => {
  const shopMaterial = {}, facadeMaterial = {}, brickMaterial = {};
  const b = record(square(), { polygons: [{ outer: square(), holes: [[p(3, 3), p(7, 3), p(7, 7), p(3, 7)]] }] });
  const neighbour = record([p(10, 0), p(20, 0), p(20, 10), p(10, 10)], { height: 12 });
  const across = record(square(30));
  triangulations = [];
  const group = createBuildingFootprints([
    { material: facadeMaterial, records: [b], getNeighbours: () => [reserve(neighbour)], groundFloor: 3.8 },
    { material: brickMaterial, records: [across], groundFloor: 3.5 }
  ], shopMaterial);
  const shops = group.children.filter(mesh => mesh.material === shopMaterial);
  const facade = group.children.find(mesh => mesh.material === facadeMaterial).geometry.attributes;
  assert.equal(group.children.length, 3, 'one facade mesh per material and cell, one storefront mesh per cell');
  assert.equal(shops.length, 1);
  assert.equal(shops[0].renderOrder, -1, 'shop floors draw first and hide the walls behind them');
  assert.equal(shops[0].castShadow, true);
  const shop = shops[0].geometry.attributes;
  // Three of b's walls are shops (its party wall and courtyard keep their whole facade), then the brick building's
  // four, which end at its own storey height
  assert.equal(shop.position.array.length / 3, 28);
  close(shop.position.array[14 * 3 + 1], 3.5);
  for (let w = 0; w < 4; w++) {
    const kind = facade.facadeWall.array[w * 12 + 2], bottom = facade.position.array[w * 12 + 1];
    close(bottom, kind === 0 ? 3.8 : 0.22);
    close(facade.facadeWall.array[w * 12 + 1], 60.22 - bottom);
  }
  for (let q = 0; q < 3; q++) {
    const v = (k) => shop.position.array.slice((q * 4 + k) * 3, (q * 4 + k) * 3 + 3);
    close(v(0)[1], 0.22);
    close(v(2)[1], 3.8);
    const width = Math.hypot(v(1)[0] - v(0)[0], v(1)[2] - v(0)[2]);
    close(shop.shopWall.array[q * 12 + 1], width / details.shopsAlong(width));
    close(shop.shopWall.array[q * 12], 0);
    close(shop.shopWall.array[q * 12 + 3], width);
    close(shop.shopWall.array[q * 12 + 2], 3.8);
    // Seen from outside (looking against the normal), the wall's metres run to the right
    const n = shop.normal.array.slice(q * 12, q * 12 + 3), dx = v(1)[0] - v(0)[0], dz = v(1)[2] - v(0)[2];
    assert.ok(dx * n[2] - dz * n[0] > 0);
  }
});

test('each shop is one quad that knows who keeps it, as the awning hung on it does', () => {
  const angle = 0.6, rotate = ({ x, z }) => p(x * Math.cos(angle) - z * Math.sin(angle), x * Math.sin(angle) + z * Math.cos(angle));
  const b = record([p(0, 0), p(37, 0), p(37, 23), p(0, 23)].map(rotate));
  const shopMaterial = {};
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    let state = seed * 7919;
    const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
    b.awnings = [];
    details.addBuildingDetails(b, { awnings: b.awnings, scaffoldSheds: [] },
      { masonry: true, rand, neighbours: [b], groundFloor: 3.7 });
    triangulations = [];
    const group = createBuildingFootprints([{ material: {}, records: [b], groundFloor: 3.7 }], shopMaterial);
    const shop = group.children.find(mesh => mesh.material === shopMaterial).geometry.attributes;
    // 37 m walls hold five shops and 23 m walls three
    assert.equal(shop.position.array.length / 12, 16);
    const quads = Array.from({ length: 16 }, (_, q) => {
      const v = k => shop.position.array.slice((q * 4 + k) * 3, (q * 4 + k) * 3 + 3);
      const width = Math.hypot(v(1)[0] - v(0)[0], v(1)[2] - v(0)[2]);
      close(shop.shopWall.array[q * 12 + 3], width);
      close(shop.shopWall.array[q * 12 + 4], width);
      return { x: (v(0)[0] + v(1)[0]) / 2, z: (v(0)[2] + v(1)[2]) / 2, shop: Array.from(shop.shop.array.slice(q * 16, q * 16 + 4)) };
    });
    for (const a of b.awnings) {
      const wx = a.x - Math.cos(a.ry) * a.w / 2, wz = a.z + Math.sin(a.ry) * a.w / 2;
      const quad = quads.find(q => Math.hypot(q.x - wx, q.z - wz) < 1e-3);
      assert.ok(quad, 'the awning hangs over the middle of a shop front');
      assert.deepEqual(quad.shop, Array.from(new Float32Array([a.seed, a.namePick, a.lit ? 1 : 0, 1])));
      checked++;
    }
    assert.equal(quads.filter(q => q.shop[3] === 1).length, b.awnings.length, 'the other shops letter their sign bands');
  }
  assert.ok(checked > 20, 'exercise actual awnings');
});

test('terrain elevation offsets building walls and adds a foundation below the downhill side', () => {
  const b = record(square(), { baseY: 12, foundationBottom: 9.5 });
  const mesh = build([b]).children[0];
  const pos = mesh.geometry.attributes.position.array;
  for (let i = 0; i < 16; i++) {
    const bottom = i % 4 < 2;
    close(pos[i * 3 + 1], (bottom ? 0.22 : 60.22) + 12);
  }
  const roof = mesh.geometry.attributes.position.array.slice(16 * 3);
  for (let i = 1; i < roof.length; i += 3) close(roof[i], 72.22);
  const group = build([b]);
  const foundation = group.children.find((child) => child.name === 'SurveyedBuildingFoundationChunk');
  assert.ok(foundation, 'sloped buildings get a stone foundation skirt');
  const fpos = foundation.geometry.attributes.position.array;
  const fys = Array.from({ length: fpos.length / 3 }, (_, i) => fpos[i * 3 + 1]);
  assert.ok(Math.abs(Math.min(...fys) - 9.5) < 1e-5);
  assert.ok(Math.abs(Math.max(...fys) - 12.22) < 1e-5, 'foundation stops at the sidewalk, not at the first-floor top');
  // Storefront walls start at the sidewalk while the facade wall starts at the first floor; the foundation
  // must still stop at the sidewalk so it never z-fights the shop fronts.
  const shopGroup = createBuildingFootprints([{ material: {}, records: [b], groundFloor: 3.7 }], {});
  const shopFoundation = shopGroup.children.find((child) => child.name === 'SurveyedBuildingFoundationChunk');
  const shopYs = Array.from({ length: shopFoundation.geometry.attributes.position.array.length / 3 },
    (_, i) => shopFoundation.geometry.attributes.position.array[i * 3 + 1]);
  assert.ok(Math.abs(Math.max(...shopYs) - 12.22) < 1e-5);
});

test('small low-rise buildings get pitched roofs while larger footprints stay flat', () => {
  const pitched = build([record(square(), { height: 6 })]).children[0].geometry;
  const pitchedPositions = pitched.attributes.position.array;
  const pitchedNormals = pitched.attributes.normal.array;
  let ridge = -Infinity;
  for (let i = 0; i < pitchedPositions.length; i += 3) ridge = Math.max(ridge, pitchedPositions[i + 1]);
  assert.ok(ridge > 6.22 + 1, 'the roof rises to a ridge above the eaves');
  for (let i = 0; i < pitchedNormals.length; i += 3) {
    const y = pitchedNormals[i + 1];
    if (y > 0) assert.ok(y >= 0.75, 'sloped roof faces stay in the roof shader branch');
  }
  assert.ok(pitched.index.length > 30, 'the roof adds sloped faces');

  const rotated = square().map(({ x, z }) => p(x * Math.cos(0.43) - z * Math.sin(0.43), x * Math.sin(0.43) + z * Math.cos(0.43)));
  const rotatedNormals = build([record(rotated, { height: 6 })]).children[0].geometry.attributes.normal.array;
  for (let i = 0; i < rotatedNormals.length; i += 3) {
    if (rotatedNormals[i + 1] > 0) close(Math.hypot(rotatedNormals[i], rotatedNormals[i + 1], rotatedNormals[i + 2]), 1);
  }

  const wide = build([record([p(0, 0), p(40, 0), p(40, 32), p(0, 32)], { height: 6 })]).children[0].geometry;
  let wideTop = -Infinity;
  for (let i = 1; i < wide.attributes.position.array.length; i += 3) wideTop = Math.max(wideTop, wide.attributes.position.array[i]);
  close(wideTop, 6.22);
  assert.equal(wide.index.length, 30, 'a large low footprint keeps the flat roof');
});

test('footprint aspect ratio infers two-sided gable and four-sided hip roofs', () => {
  const roofNormals = mesh => {
    const attrs = mesh.geometry.attributes, unique = new Set();
    for (let i = 0; i < attrs.normal.array.length / 3; i++) {
      if (attrs.facadeWall.array[i * 3 + 2] !== 4) continue;
      unique.add([0, 1, 2].map(k => attrs.normal.array[i * 3 + k].toFixed(4)).join(','));
    }
    return unique;
  };
  const rectangle = (w, d) => [p(0, 0), p(w, 0), p(w, d), p(0, d)];
  const elongated = build([record(rectangle(20, 10), { height: 6 })]).children[0];
  const squareRoof = build([record(rectangle(10, 10), { height: 6 })]).children[0];
  assert.equal(roofNormals(elongated).size, 2, 'a long rectangle gets two roof slopes');
  assert.equal(roofNormals(squareRoof).size, 4, 'a square footprint gets four roof slopes');
  const gableEnds = Array.from(elongated.geometry.attributes.facadeWall.array).filter((v, i) => i % 3 === 2 && v === 3);
  assert.ok(gableEnds.length >= 6, 'the gable ends close the roof as solid walls');
});

test('sampled roof class and colour travel with every footprint vertex', () => {
  const sample = [1, 255, 0, 128, 12];
  const flat = build([record(square(), { height: 6, roofSample: sample })]).children[0].geometry.attributes;
  const pitched = build([record([p(0, 0), p(20, 0), p(20, 10), p(0, 10)], { height: 6, roofSample: sample })]).children[0].geometry.attributes;
  for (const attrs of [flat, pitched]) {
    const vertices = attrs.position.array.length / 3;
    assert.equal(attrs.roof.array.length, vertices * 4);
    for (let i = 0; i < vertices; i++) {
      assert.equal(attrs.roof.array[i * 4], 1);
      close(attrs.roof.array[i * 4 + 1], 1);
      close(attrs.roof.array[i * 4 + 2], 0);
      close(attrs.roof.array[i * 4 + 3], 0.2158605);
    }
  }
  const unknown = build([record(square(), { height: 6 })]).children[0].geometry.attributes;
  for (let i = 0; i < unknown.roof.array.length; i += 4) {
    assert.equal(unknown.roof.array[i], 0);
    close(unknown.roof.array[i + 1], 0);
  }
});

test('detached buildings on one Cadastre property reset their terrain reference by building', () => {
  const low = square(0), high = square(100);
  const source = record(low, {
    height: 10,
    polygons: [{ outer: low, holes: [] }, { outer: high, holes: [] }]
  });
  const terrainAt = (x) => (x >= 100 ? 30 : 5);
  const mesh = build([source], undefined, terrainAt).children[0];
  const pos = mesh.geometry.attributes.position.array;
  const ysByBuilding = { low: new Set(), high: new Set() };
  for (let i = 0; i < pos.length; i += 3) {
    const bucket = pos[i] < 50 ? ysByBuilding.low : ysByBuilding.high;
    bucket.add(Number(pos[i + 1].toFixed(2)));
  }
  // Low building sits on its own datum (5 m ground) and reaches 10.22 above it, not the uphill building's 30 m datum.
  assert.ok(ysByBuilding.low.has(4.82) && ysByBuilding.low.has(15.22),
    `low building stays on its own ground: ${[...ysByBuilding.low]}`);
  assert.ok(ysByBuilding.high.has(29.82) && ysByBuilding.high.has(40.22),
    `high building keeps the higher reference: ${[...ysByBuilding.high]}`);
});

test('connected Cadastre parts share one terrain datum so stepped volumes stay attached', () => {
  const low = square(0), tall = square(10);
  const source = record(low, {
    height: 20,
    polygons: [{ outer: [p(0, 0), p(20, 0), p(20, 10), p(0, 10)], holes: [] }],
    parts: [
      { floors: 1, polygons: [{ outer: low, holes: [] }] },
      { floors: 4, polygons: [{ outer: tall, holes: [] }] }
    ]
  });
  const terrainAt = (x) => (x >= 10 ? 30 : 5);
  const mesh = build([source], undefined, terrainAt).children[0];
  const pos = mesh.geometry.attributes.position.array;
  const tops = new Set();
  for (let i = 1; i < pos.length; i += 3) tops.add(Number(pos[i].toFixed(2)));
  // Touching parts belong to one building: their datum is the highest ground under the whole footprint (30 m),
  // so the low part tops out at 30 + 5.22 and the tall part at 30 + 20.22.
  assert.ok(tops.has(35.22) && tops.has(50.22), `connected parts share the building datum: ${[...tops]}`);
});

test('Cadastre building parts extrude as stepped volumes with proportional heights', () => {
  const low = { outer: square(0), holes: [] };
  const tall = { outer: square(10), holes: [] };
  const record = (outer, extra = {}) => {
    const b = { polygons: [{ outer, holes: [] }], height: 20, seed: 123, tone: 0.75, storefronts: false, ...extra };
    const points = b.polygons.flatMap(p => p.outer);
    b.cx = (Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2;
    b.cz = (Math.min(...points.map(p => p.z)) + Math.max(...points.map(p => p.z))) / 2;
    return b;
  };
  const source = record(square(), {
    polygons: [{ outer: [p(0, 0), p(20, 0), p(20, 10), p(0, 10)], holes: [] }],
    parts: [
      { floors: 1, polygons: [low] },
      { floors: 4, polygons: [tall] }
    ]
  });
  const mesh = build([source]).children[0], attrs = mesh.geometry.attributes;
  const tops = new Set();
  for (let i = 1; i < attrs.position.array.length; i += 3) tops.add(Number(attrs.position.array[i].toFixed(2)));
  assert.ok(tops.has(5.22), 'the 1-storey volume tops out at a quarter of the building height');
  assert.ok(tops.has(20.22), 'the 4-storey volume reaches the full roof height');
  // Each volume has its own four walls and flat roof, one 10x10 footprint each: 4 wall quads + 2 roof triangles per volume.
  assert.equal(mesh.geometry.index.length / 3, 20, 'two quads per wall strip plus roof triangles for two volumes');
});
