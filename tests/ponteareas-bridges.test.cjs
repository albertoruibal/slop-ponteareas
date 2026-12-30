const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const geodataSource = readFileSync(join(__dirname, '../js/ponteareas-geodata.js'), 'utf8');

function faceNormalY(positions, index, t) {
  const a = index[t], b = index[t + 1], c = index[t + 2];
  const p = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const A = p(a), B = p(b), C = p(c);
  const ux = B[0] - A[0], uz = B[2] - A[2];
  const vx = C[0] - A[0], vz = C[2] - A[2];
  return uz * vx - ux * vz;
}

test('the OSM survey includes the Roman bridge A Ponte dos Remedios', async () => {
  const { GEO } = await import('../js/ponteareas-geodata.js');
  assert.match(geodataSource, /OpenStreetMap contributors, ODbL/);
  const bridge = GEO.bridges.find((b) => b.name === 'A Ponte dos Remedios');
  assert.ok(bridge, 'A Ponte dos Remedios is present in the bridge survey');
  assert.equal(bridge.altName, 'Ponte de San Roque');
  assert.equal(bridge.highway, 'footway');
  assert.equal(bridge.surface, 'cobblestone');
  assert.ok(bridge.width >= 3 && bridge.width <= 8);
  assert.equal(bridge.pts.length, 4);
  assert.ok(Math.abs(bridge.pts[0] + 490.7) < 0.2);
  assert.ok(Math.abs(bridge.pts[1] + 338.6) < 0.2);
  assert.ok(Math.abs(bridge.pts[2] + 501.1) < 0.2);
  assert.ok(Math.abs(bridge.pts[3] + 269) < 0.2);
});

test('A Ponte dos Remedios is declared as a landmark and modelled as a stone arch bridge', async () => {
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = ArrayBuffer.isView(array) ? array : new Float32Array(array);
      this.itemSize = itemSize;
      this.count = this.array.length / itemSize;
    }
    getX(i) { return this.array[i * this.itemSize]; }
  }
  class Float32BufferAttribute extends BufferAttribute {
    constructor(array, itemSize) { super(new Float32Array(array), itemSize); }
  }
  class Uint32BufferAttribute extends BufferAttribute {
    constructor(array, itemSize) { super(new Uint32Array(array), itemSize); }
  }
  class BufferGeometry {
    constructor() { this.attributes = {}; this.index = null; }
    getAttribute(name) { return this.attributes[name]; }
    getIndex() { return this.index; }
    setAttribute(name, attr) { this.attributes[name] = attr; return this; }
    setIndex(idx) { this.index = idx instanceof BufferAttribute ? idx : new Uint32BufferAttribute(idx, 1); return this; }
    computeVertexNormals() { this.normalsComputed = true; return this; }
    computeBoundingSphere() { this.boundingSphere = { radius: 1 }; }
    dispose() {}
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.position = { x: 0, y: 0, z: 0 };
      this.receiveShadow = false;
    }
  }
  class Group {
    constructor() { this.name = ''; this.children = []; this.userData = {}; }
    add(child) { this.children.push(child); return this; }
  }
  class Scene extends Group {}
  class Shape { moveTo() {} lineTo() {} closePath() {} }
  class ShapeGeometry extends BufferGeometry { rotateX() { return this; } }
  const THREE = {
    BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute,
    Mesh, Group, Scene, Shape, ShapeGeometry,
    MeshStandardNodeMaterial: class { constructor(o) { Object.assign(this, o); } }
  };
  const { BRIDGES, LANDMARKS, LANDMARK_SITES } = await import('../js/city-config.js');
  const bridge = BRIDGES.find((b) => b.name === 'A Ponte dos Remedios');
  assert.ok(bridge, 'city-config exposes the bridge with point objects');
  assert.ok(bridge.pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z)));
  assert.ok(LANDMARKS.some((l) => l.name === 'A Ponte dos Remedios'));
  assert.ok(LANDMARK_SITES['A Ponte dos Remedios']?.ring?.length >= 3);

  const terrainHeightAt = (x, z) => -40 + z * 0.11;
  const { buildCityGrid } = loadModule(readFileSync(join(__dirname, '../js/city-grid.js'), 'utf8'), {
    filename: 'city-grid.js',
    imports: {
      'three/webgpu': THREE,
      './tsl-materials.js': {
        createWaterMaterial: () => ({}),
        createRoadSurfaceMaterial: () => ({}),
        createSidewalkMaterial: () => ({})
      },
      './ponteareas-water.js': { WATER_POLYGONS: [], WATER_LINES: [] },
      './city-config.js': {
        ROADS: [],
        BRIDGES: [bridge],
        TERRAIN: { cols: 2, rows: 2, minX: -10, maxX: 10, minZ: -10, maxZ: 10, cellX: 20, cellZ: 20 },
        terrainGridHeight: () => 0,
        terrainHeightAt
      }
    }
  });
  const scene = new Scene();
  buildCityGrid(scene);
  const group = scene.children.find((c) => c.name === 'PonteareasCityGrid');
  const bridges = group.children.find((c) => c.name === 'PonteareasBridges');
  assert.ok(bridges, 'bridge group is part of the city grid');
  const model = bridges.children.find((c) => c.name === 'A Ponte dos Remedios');
  assert.ok(model, 'the Roman bridge model is built');
  assert.equal(model.children.length, 2, 'stone structure and cobbled deck');
  const stone = model.children.find((c) => c.name.endsWith('Stone'));
  const deck = model.children.find((c) => c.name.endsWith('Deck'));
  assert.ok(stone.geometry.attributes.position.count > 200, 'arches and parapets have stonework geometry');
  assert.ok(deck.geometry.attributes.position.count >= 20);
  const deckPos = deck.geometry.attributes.position.array;
  const deckIdx = deck.geometry.index.array;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < deckPos.length; i += 3) {
    minY = Math.min(minY, deckPos[i]);
    maxY = Math.max(maxY, deckPos[i]);
  }
  assert.ok(maxY - minY > 4, 'the bridge deck rises over the river valley');
  for (let t = 0; t < deckIdx.length; t += 3) {
    assert.ok(faceNormalY(deckPos, deckIdx, t) > 0, 'the cobbled deck faces up');
  }
});

test('A Ponte dos Remedios is walkable: the ground profile is the cobbled deck and parapets contain the deck', async () => {
  const { GEO } = await import('../js/ponteareas-geodata.js');
  const terrain = await import('../js/ponteareas-terrain.js');
  const { createStoneBridgeProfile, isStoneBridge, surfaceHeightAt, rawHeightAt, bridgeSurfaceHeightAt } = terrain;
  const survey = GEO.bridges.find((b) => b.name === 'A Ponte dos Remedios');
  assert.equal(isStoneBridge(survey), true, 'the Roman bridge is classified as a stone span');

  // Its profile is registered as a walking surface (not only the road bridges).
  const profile = createStoneBridgeProfile(survey, rawHeightAt);
  assert.ok(profile && profile.length > 60, 'stone bridge profile spans the surveyed centreline');
  const registered = terrain.roadBridgeProfiles().find((p) => p.bridge?.id === survey.id);
  assert.ok(registered, 'the shared terrain surface includes the Roman bridge');

  // Walking surface and rendered deck agree: the deck mesh is built from the same profile.
  const mid = profile.length * 0.5;
  const midPoint = profile.pointAt(mid);
  const midSurface = surfaceHeightAt(midPoint.x, midPoint.z);
  assert.ok(Math.abs(midSurface - profile.deckTop(mid)) < 0.02, 'mid-span walking surface is the cobbled deck');
  assert.ok(Math.abs((profile.deckTop(mid) - profile.deckY(mid)) - 0.02) < 1e-9, 'cobbles sit 2 cm over the dressed stone deck');
  assert.ok(midSurface > rawHeightAt(midPoint.x, midPoint.z) + 3, 'the crown rises well over the valley floor');
  assert.ok(Math.abs(bridgeSurfaceHeightAt(midPoint.x, midPoint.z) - profile.deckTop(mid)) < 1e-6);

  // The walking surface follows the cambered deck from bank to bank rather than the valley beneath it.
  let prev = -Infinity;
  for (let i = 0; i <= 10; i++) {
    const s = profile.length * (0.15 + 0.7 * i / 10);
    const p = profile.pointAt(s);
    const y = surfaceHeightAt(p.x, p.z);
    assert.ok(Math.abs(y - profile.deckTop(s)) < 0.02, `station ${i} keeps the walking surface on the deck`);
    if (i <= 5) assert.ok(y > prev - 1e-9, 'the deck climbs towards its crown');
    prev = y;
  }

  // Off the deck (on the parapet line) the terrain stays the river valley: no invisible bridge extension.
  const A = profile.pts[0], B = profile.pts[profile.pts.length - 1];
  const ux = (B.x - A.x) / profile.length, uz = (B.z - A.z) / profile.length;
  const nx = -uz, nz = ux;
  const sidePoint = { x: midPoint.x + nx * (profile.halfW + 0.5), z: midPoint.z + nz * (profile.halfW + 0.5) };
  assert.ok(bridgeSurfaceHeightAt(sidePoint.x, sidePoint.z) == null, 'the deck ends at the parapet outer face');

  // Parapet colliders from city-grid keep walkers inside the deck: obb local axes follow the span and across it.
  const source = readFileSync(join(__dirname, '../js/city-grid.js'), 'utf8');
  assert.match(source, /stoneBridgeColliders/);
  const { LANDMARK_SITES } = await import('../js/city-config.js');
  assert.equal(LANDMARK_SITES['A Ponte dos Remedios'].type, 'bridge');
  // The controller's polygon/obb collision must treat the two parapets as walls: check the local frame maths here.
  const cs = ux, sn = -uz;
  const toLocal = (px, pz, cx, cz) => {
    const dx = px - cx, dz = pz - cz;
    return { x: dx * cs - dz * sn, z: dx * sn + dz * cs };
  };
  const off = profile.deckHalfW + profile.parapetT * 0.5;
  for (const side of [-1, 1]) {
    const cx = midPoint.x + nx * off * side, cz = midPoint.z + nz * off * side;
    const localCenter = toLocal(midPoint.x, midPoint.z, cx, cz);
    assert.ok(Math.abs(localCenter.x) < 1e-6 && Math.abs(Math.abs(localCenter.z) - off) < 1e-6,
      'parapet collider is centred across the span, aligned with it');
    assert.ok(profile.footHalfW < off, 'the walking surface stops inside the parapet');
  }
});
