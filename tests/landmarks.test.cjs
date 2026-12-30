const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

class Geometry {
  constructor(...args) { this.args = args; this.attributes = {}; this.position = null; }
  rotateY() { return this; }
  setAttribute(name, value) { this.attributes[name] = value; }
  computeVertexNormals() {}
}
class Attribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; }
}
class Node {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; this.rotation = { set: (rx, ry, rz) => { this.rotation.rx = rx; this.rotation.ry = ry; this.rotation.rz = rz; } }; this.scale = { set: (sx, sy, sz) => { this.scale.sx = sx; this.scale.sy = sy; this.scale.sz = sz; } }; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class Group {
  constructor() {
    this.children = []; this.position = new Node(); this.scale = new Node();
    this.rotation = { y: 0, set: (rx, ry, rz) => { this.rotation.rx = rx; this.rotation.ry = ry; this.rotation.rz = rz; } };
    this.name = '';
  }
  add(child) { this.children.push(child); }
}
class Mesh extends Group {
  constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
}
const THREE = {
  Group, Mesh,
  BoxGeometry: class extends Geometry {},
  CylinderGeometry: class extends Geometry {},
  ConeGeometry: class extends Geometry {},
  BufferGeometry: Geometry,
  Float32BufferAttribute: Attribute,
  MeshStandardNodeMaterial: class { constructor(options = {}) { Object.assign(this, options); } }
};

const frame = { lat: 42.17426, lon: -8.50506 };
const toWorld = (lon, lat) => [(lon + 8.50506) * 81100, -(lat - 42.17426) * 111200];
const siteConfig = loadModule(readFileSync(join(__dirname, '../js/city-config.js'), 'utf8'), {
  imports: {
    './ponteareas-geodata.js': { GEO: { roads: [], bridges: [], roadGraph: { nodes: [], links: [], names: [] } } },
    './ponteareas-terrain.js': {
      TERRAIN: {}, terrainGridHeight: () => 0, rawHeightAt: () => 0, waterCorridorHeightAt: () => 0,
      corridorAffectsRect: () => false, corridorCoreMarginAt: () => 0, terrainMeshHeightAt: () => 0,
      terrainTiltAt: () => 0, surfaceHeightAt: () => 0, createRoadBridgeProfile: () => null
    }
  }
});
const landmarks = loadModule(readFileSync(join(__dirname, '../js/landmarks.js'), 'utf8'), {
  imports: {
    'three/webgpu': THREE,
    './city-config.js': { LANDMARK_SITES: siteConfig.LANDMARK_SITES, terrainHeightAt: () => 2.5 },
    './tsl-materials.js': { createParkWallMaterial: () => ({}) },
    './batching.js': { batchStaticGroupMeshes: () => {} }
  }
});

test('hand-modelled landmarks cover every non-bridge landmark site with real geometry and colliders', () => {
  const scene = new THREE.Group();
  const { group, colliders } = landmarks.buildLandmarks(scene);
  assert.equal(group.name, 'PonteareasLandmarks');
  assert.equal(scene.children[0], group);
  const sites = Object.entries(siteConfig.LANDMARK_SITES).filter(([, site]) => site.type !== 'bridge');
  assert.equal(group.children.length, sites.length);
  assert.equal(colliders.length, sites.length);
  for (const [name, site] of sites) {
    const model = group.children.find((child) => child.name === name);
    assert.ok(model, `${name} is modelled`);
    assert.ok(model.children.length >= 5, `${name} has real massing`);
    assert.ok(Math.abs(model.position.x - site.x) < 1e-6 && Math.abs(model.position.z - site.z) < 1e-6);
    const collider = colliders.find((c) => c.landmark === name);
    assert.ok(collider && collider.polygon.outer === site.ring);
    assert.ok(collider.maxY > collider.minY);
    assert.ok(collider.maxY >= 2.5 + 6, `${name} rises above the ground`);
    assert.ok(Number.isFinite(collider.minX + collider.maxX + collider.minZ + collider.maxZ));
  }
});

test('the Roman bridge site is left to city-grid bridge modelling', () => {
  const scene = new THREE.Group();
  const { group, colliders } = landmarks.buildLandmarks(scene);
  assert.equal(group.children.some((child) => child.name === 'A Ponte dos Remedios'), false);
  assert.equal(colliders.some((c) => c.landmark === 'A Ponte dos Remedios'), false);
});

test('modelled roofs face outward from their walls', () => {
  const scene = new THREE.Group();
  const { group } = landmarks.buildLandmarks(scene);
  for (const model of group.children) {
    for (const child of model.children) {
      const geo = child.geometry;
      if (geo.constructor.name === 'ConeGeometry') {
        // Hip roofs stay open underneath so their base does not z-fight the wall top.
        assert.equal(geo.args[4], true, `${model.name} hip roof is open underneath`);
        continue;
      }
      const pos = geo.attributes.position?.array;
      if (!pos) continue;
      for (let i = 0; i < pos.length; i += 9) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = pos.subarray(i, i + 9);
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        if (Math.hypot(nx, ny, nz) < 1e-9) continue;
        // An upward-facing triangle flat at eave level would be a duplicate of the wall top.
        assert.ok(!(ny > 1e-6 && ay === 0 && by === 0 && cy === 0), `${model.name} roof has an up-facing eave base`);
        // Gable roof triangles face away from the roof's own eave centre (the underside faces down).
        const mx = (ax + bx + cx) / 3, mz = (az + bz + cz) / 3;
        if (ny > -1e-6) assert.ok(nx * mx + nz * mz > 0, `${model.name} roof triangle faces inward`);
      }
    }
  }
});

test('modelled buildings fit within their surveyed lots', () => {
  const scene = new THREE.Group();
  const { group } = landmarks.buildLandmarks(scene);
  for (const model of group.children) {
    const site = siteConfig.LANDMARK_SITES[model.name];
    const halfW = site.w / 2 + 1.5, halfD = site.d / 2 + 1.5;
    // Walk the authored local geometry: boxes, cylinders and roofs must stay around the lot.
    for (const child of model.children) {
      const args = child.geometry.args;
      let halfX = 0, halfZ = 0;
      if (child.geometry.constructor.name === 'BoxGeometry') { halfX = args[0] / 2; halfZ = args[2] / 2; }
      else if (child.geometry.constructor.name === 'CylinderGeometry') { halfX = halfZ = args[0]; }
      else if (child.geometry.constructor.name === 'ConeGeometry') { halfX = halfZ = args[0] * (child.scale?.sx || 1); }
      const x = child.position.x, z = child.position.z;
      assert.ok(Math.abs(x) + halfX <= halfW + 6, `${model.name} part stays near its lot in x`);
      assert.ok(Math.abs(z) + halfZ <= halfD + 6, `${model.name} part stays near its lot in z`);
      assert.ok(Number.isFinite(x + child.position.y + z));
    }
  }
});
