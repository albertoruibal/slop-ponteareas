const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

// Minimal Three.js geometry/object stub for city-grid.js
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
class PlaneGeometry extends BufferGeometry {
  constructor() { super(); }
  rotateX() { return this; }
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
  constructor() { this.name = ''; this.children = []; }
  add(child) { this.children.push(child); return this; }
}
class Scene extends Group {}
class Shape {
  moveTo() {}
  lineTo() {}
  closePath() {}
}
class ShapeGeometry extends BufferGeometry {
  rotateX() { return this; }
}
const materialStub = () => ({ name: 'Mat' });
const THREE = {
  BufferGeometry,
  Float32BufferAttribute,
  Uint32BufferAttribute,
  PlaneGeometry,
  Mesh,
  Group,
  Scene,
  Shape,
  ShapeGeometry,
  MeshStandardNodeMaterial: class { constructor(o) { Object.assign(this, o); } }
};

// One east-west road, 8 m wide, 100 m long at z = 0
const ROADS = [{
  name: 'Rúa de Proba', w: 8, dir: 1, lanes: 1, highway: false,
  pts: [{ x: 0, z: 0 }, { x: 100, z: 0 }]
}];

const { buildCityGrid } = loadModule(readFileSync(join(__dirname, '../js/city-grid.js'), 'utf8'), {
  filename: 'city-grid.js',
  imports: {
    'three/webgpu': THREE,
    './tsl-materials.js': {
      createWaterMaterial: materialStub,
      createRoadSurfaceMaterial: materialStub,
      createSidewalkMaterial: materialStub
    },
    './ponteareas-water.js': { WATER_POLYGONS: [], WATER_LINES: [] },
    './city-config.js': {
      ROADS,
      TERRAIN: { cols: 2, rows: 2, minX: -10, maxX: 10, minZ: -10, maxZ: 10, cellX: 20, cellZ: 20 },
      terrainGridHeight: () => 0,
      terrainHeightAt: () => 0
    }
  }
});

// Three.js front faces are counter-clockwise in NDC; in world XZ with Y up, an up-facing triangle has a positive
// (uz * vx - ux * vz) cross product.
function faceNormalY(positions, index, t) {
  const a = index[t], b = index[t + 1], c = index[t + 2];
  const p = (i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const A = p(a), B = p(b), C = p(c);
  const ux = B[0] - A[0], uz = B[2] - A[2];
  const vx = C[0] - A[0], vz = C[2] - A[2];
  return uz * vx - ux * vz;
}

test('Ponteareas road and sidewalk ribbons face up and the sidewalks sit beside the carriageway', () => {
  const scene = new Scene();
  buildCityGrid(scene);
  const group = scene.children.find((c) => c.name === 'PonteareasCityGrid');
  assert.ok(group, 'city grid group added to scene');

  const [ground, sidewalk, road] = group.children;
  assert.ok(ground && sidewalk && road, 'ground, sidewalk and road meshes exist');
  assert.notEqual(ground.material.depthWrite, false, 'ground keeps depth so the sky cannot cover empty land');
  assert.ok(ground.renderOrder < 0, 'ground draws before the ribbons laid over it');
  assert.equal(ground.material.polygonOffset, true, 'ground is also depth-biased away from the camera');
  assert.ok(ground.material.polygonOffsetUnits > 0, 'positive offset keeps the ground behind the ribbons');

  for (const [name, mesh] of [['sidewalk', sidewalk], ['road', road]]) {
    const pos = mesh.geometry.attributes.position.array;
    const idx = mesh.geometry.index.array;
    for (let t = 0; t < idx.length; t += 3) {
      assert.ok(faceNormalY(pos, idx, t) > 0, `${name} triangle faces up (visible from above)`);
    }
  }

  // The road deck spans curb to curb and sits just above the ground; the sidewalks are raised bands outside it
  const roadPos = road.geometry.attributes.position.array;
  let roadY = 0, roadHalfWidth = 0;
  for (let i = 0; i < roadPos.length; i += 3) {
    roadY = Math.max(roadY, roadPos[i + 1]);
    roadHalfWidth = Math.max(roadHalfWidth, Math.abs(roadPos[i + 2]));
  }
  assert.ok(roadY > 0 && roadY < 0.1, `road deck sits just above the ground (y=${roadY})`);
  assert.ok(Math.abs(roadHalfWidth - 4) < 1e-6, `road deck is curb to curb (half width ${roadHalfWidth})`);

  const walkPos = sidewalk.geometry.attributes.position.array;
  let walkY = 0, walkInner = Infinity, walkOuter = 0;
  for (let i = 0; i < walkPos.length; i += 3) {
    const z = Math.abs(walkPos[i + 2]);
    walkY = Math.max(walkY, walkPos[i + 1]);
    walkInner = Math.min(walkInner, z);
    walkOuter = Math.max(walkOuter, z);
  }
  assert.ok(Math.abs(walkY - 0.22) < 1e-6, 'sidewalks are raised 0.22 m');
  assert.ok(walkInner >= 4 - 1e-6, `sidewalks do not cover the road deck (inner edge at |z|=${walkInner})`);
  assert.ok(walkOuter > 4, 'sidewalk bands extend out from the curb');
});

test('road and sidewalk ribbons follow the terrain height', () => {
  const terrainHeightAt = (x, z) => x * 0.1 + z * 0.05;
  const { buildCityGrid: buildRamp } = loadModule(readFileSync(join(__dirname, '../js/city-grid.js'), 'utf8'), {
    filename: 'city-grid.js',
    imports: {
      'three/webgpu': THREE,
      './tsl-materials.js': {
        createWaterMaterial: materialStub,
        createRoadSurfaceMaterial: materialStub,
        createSidewalkMaterial: materialStub
      },
      './ponteareas-water.js': { WATER_POLYGONS: [], WATER_LINES: [] },
      './city-config.js': {
        ROADS,
        TERRAIN: { cols: 2, rows: 2, minX: -10, maxX: 120, minZ: -10, maxZ: 10, cellX: 130, cellZ: 20 },
        terrainGridHeight: () => 0,
        terrainHeightAt
      }
    }
  });
  const scene = new Scene();
  buildRamp(scene);
  const group = scene.children.find((c) => c.name === 'PonteareasCityGrid');
  const [, sidewalk, road] = group.children;
  for (const [name, mesh, offset] of [['sidewalk', sidewalk, 0.22], ['road', road, 0.02]]) {
    const pos = mesh.geometry.attributes.position.array;
    for (let i = 0; i < pos.length; i += 3) {
      const expected = terrainHeightAt(pos[i], pos[i + 2]) + offset;
      assert.ok(Math.abs(pos[i + 1] - expected) < 1e-4, `${name} vertex tracks terrain`);
    }
  }
});

test('roundabouts keep their central island in the middle without a sidewalk ring', () => {
  const radius = 20;
  const pts = [];
  for (let i = 0; i <= 96; i++) {
    const t = (i / 96) * Math.PI * 2;
    pts.push({ x: radius * Math.sin(t), z: radius * Math.cos(t) });
  }
  const roundabouts = [{ name: 'Rotonda de Proba', w: 8, dir: 1, lanes: 1, highway: false, roundabout: true, pts }];
  const { buildCityGrid: buildRoundabout } = loadModule(readFileSync(join(__dirname, '../js/city-grid.js'), 'utf8'), {
    filename: 'city-grid.js',
    imports: {
      'three/webgpu': THREE,
      './tsl-materials.js': {
        createWaterMaterial: materialStub,
        createRoadSurfaceMaterial: materialStub,
        createSidewalkMaterial: materialStub
      },
      './ponteareas-water.js': { WATER_POLYGONS: [], WATER_LINES: [] },
      './city-config.js': {
        ROADS: roundabouts,
        TERRAIN: { cols: 2, rows: 2, minX: -50, maxX: 50, minZ: -50, maxZ: 50, cellX: 100, cellZ: 100 },
        terrainGridHeight: () => 0,
        terrainHeightAt: () => 0
      }
    }
  });
  const scene = new Scene();
  buildRoundabout(scene);
  const group = scene.children.find((c) => c.name === 'PonteareasCityGrid');
  const [, sidewalk, road] = group.children;
  assert.ok(sidewalk && road, 'roundabout road and sidewalk meshes exist');
  const roadPos = road.geometry.attributes.position.array;
  for (let i = 0; i < roadPos.length; i += 3) {
    const r = Math.hypot(roadPos[i], roadPos[i + 2]);
    assert.ok(Math.abs(r - radius) <= 4 + 0.05, `road deck rings the circle (radius ${r})`);
  }
  const walkPos = sidewalk.geometry.attributes.position.array;
  for (let i = 0; i < walkPos.length; i += 3) {
    const r = Math.hypot(walkPos[i], walkPos[i + 2]);
    assert.ok(r >= radius + 4 - 0.05, `no sidewalk on the central island (radius ${r})`);
    assert.ok(r <= radius + 4 + 2.5 + 0.05, `outer sidewalk hugs the carriageway (radius ${r})`);
  }
});

test('roundabout rings are seamless and approach sidewalks stop at the ring', () => {
  const radius = 20;
  const pts = [];
  for (let i = 0; i <= 12; i++) {
    const t = (i / 12) * Math.PI * 2;
    pts.push({ x: radius * Math.sin(t), z: radius * Math.cos(t) });
  }
  const approach = { name: 'Approach', w: 8, dir: 0, lanes: 2, highway: false, pts: [{ x: 0, z: 60 }, { x: 0, z: radius }] };
  const crossing = { name: 'Crossing', w: 5, dir: 0, lanes: 2, highway: false, pts: [{ x: -25, z: 40 }, { x: 25, z: 40 }] };
  const roundabouts = [
    { name: 'Rotonda', w: 8, dir: 1, lanes: 1, highway: false, roundabout: true, pts },
    approach,
    crossing
  ];
  const { buildCityGrid: buildJunction } = loadModule(readFileSync(join(__dirname, '../js/city-grid.js'), 'utf8'), {
    filename: 'city-grid.js',
    imports: {
      'three/webgpu': THREE,
      './tsl-materials.js': {
        createWaterMaterial: materialStub,
        createRoadSurfaceMaterial: materialStub,
        createSidewalkMaterial: materialStub
      },
      './ponteareas-water.js': { WATER_POLYGONS: [], WATER_LINES: [] },
      './city-config.js': {
        ROADS: roundabouts,
        TERRAIN: { cols: 2, rows: 2, minX: -50, maxX: 50, minZ: -50, maxZ: 80, cellX: 100, cellZ: 130 },
        terrainGridHeight: () => 0,
        terrainHeightAt: () => 0
      }
    }
  });
  const scene = new Scene();
  buildJunction(scene);
  const group = scene.children.find((c) => c.name === 'PonteareasCityGrid');
  const [, sidewalk, road] = group.children;
  assert.ok(sidewalk && road, 'junction meshes exist');
  const covered = (mesh, x, z) => {
    const pos = mesh.geometry.attributes.position.array;
    const idx = mesh.geometry.index.array;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const ax = pos[a * 3], az = pos[a * 3 + 2];
      const bx = pos[b * 3], bz = pos[b * 3 + 2];
      const cx = pos[c * 3], cz = pos[c * 3 + 2];
      if (Math.min(ax, bx, cx) > x || Math.max(ax, bx, cx) < x ||
          Math.min(az, bz, cz) > z || Math.max(az, bz, cz) < z) continue;
      const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
      const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
      const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
      const neg = d1 < 0 || d2 < 0 || d3 < 0;
      const posv = d1 > 0 || d2 > 0 || d3 > 0;
      if (!(neg && posv)) return true;
    }
    return false;
  };
  for (let a = 0; a < 360; a += 2) {
    const t = a * Math.PI / 180;
    const x = Math.sin(t) * radius, z = Math.cos(t) * radius;
    assert.ok(covered(road, x, z), `roundabout ring is continuous at angle ${a}`);
  }
  const walkPos = sidewalk.geometry.attributes.position.array;
  let offRing = 0;
  for (let i = 0; i < walkPos.length; i += 3) {
    const x = walkPos[i], z = walkPos[i + 2];
    const r = Math.hypot(x, z);
    assert.ok(r >= radius + 4 - 0.8, `no sidewalk inside the roundabout ring (radius ${r})`);
    if (z > radius - 1) {
      assert.ok(Math.abs(x) >= 4 - 0.1, `no sidewalk across the approach carriageway (x=${x})`);
      offRing++;
    }
  }
  assert.ok(offRing > 0, 'sidewalks exist beside the approach road');
  assert.ok(!covered(sidewalk, 0, radius + 4 + 1.25), 'the outer sidewalk opens at the approach mouth');
  assert.ok(!covered(sidewalk, 0, 40 - (5 * 0.5 + 1.25)), 'a crossing street sidewalk stops at the approach carriageway');
});
