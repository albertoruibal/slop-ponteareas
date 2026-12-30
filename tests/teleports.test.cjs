const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
let TELEPORT_LOCATIONS, LANDMARKS, ISLAND_BOUNDS, blockAt;
test.before(async () => {
  ({ TELEPORT_LOCATIONS, LANDMARKS, ISLAND_BOUNDS, blockAt } = await import('../js/city-config.js'));
});

async function sourceSurvey() {
  const { extract, createFrame } = await import('../tools/build-osm.mjs');
  const frame = createFrame({ lat: 42.17426, lon: -8.50506, bearing: 0 });
  const bbox = [42.155, -8.541, 42.193, -8.47];
  const osm = JSON.parse(read('data/osm-ponteareas.json'));
  const { buildings } = extract(osm, { toWorld: frame.toWorld, bbox, defaultYear: 1955, levelHeight: 3.2 });
  const highways = osm.elements
    .filter((e) => e.type === 'way' && e.tags?.highway && e.geometry)
    .map((e) => e.geometry.map((g) => frame.toWorld(g.lon, g.lat)));
  return { buildings, highways };
}

function insideRing(ring, x, z) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = [ring[i][0] * 0.5, ring[i][1] * 0.5];
    const [xj, zj] = [ring[j][0] * 0.5, ring[j][1] * 0.5];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distanceToRoads(highways, x, z) {
  let best = Infinity;
  for (const pts of highways) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
      const dx = bx - ax, dz = bz - az;
      const l2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      best = Math.min(best, Math.hypot(ax + t * dx - x, az + t * dz - z));
    }
  }
  return best;
}

test('every teleport button has a destination on a real Ponteareas OSM street or square', async () => {
  const buttons = [...read('index.html').matchAll(/data-teleport="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(Object.keys(TELEPORT_LOCATIONS).sort(), buttons.sort());
  const { buildings, highways } = await sourceSurvey();
  for (const [name, point] of Object.entries(TELEPORT_LOCATIONS)) {
    assert.ok(Number.isFinite(point.heading), `${name} has a heading`);
    assert.equal(blockAt(point.x, point.z), null, `${name} lands outside building blocks`);
    assert.ok(point.x > ISLAND_BOUNDS.minX && point.x < ISLAND_BOUNDS.maxX);
    assert.ok(point.z > ISLAND_BOUNDS.minZ && point.z < ISLAND_BOUNDS.maxZ);
    const inBuilding = buildings.some((b) => b.polygons.some((rings) =>
      insideRing(rings[0], point.x, point.z) && !rings.slice(1).some((hole) => insideRing(hole, point.x, point.z))));
    assert.equal(inBuilding, false, `${name} stays out of surveyed buildings`);
    assert.ok(distanceToRoads(highways, point.x, point.z) < 4, `${name} lands on an OSM street or pedestrian square`);
  }
});

test('Igrexa de San Miguel and Concello arrivals face their landmarks', () => {
  for (const [key, name] of [['sanmiguel', 'Igrexa de San Miguel'], ['concello', 'Concello de Ponteareas']]) {
    const point = TELEPORT_LOCATIONS[key];
    const landmark = LANDMARKS.find((l) => l.name === name);
    assert.ok(landmark, `${name} is a declared landmark`);
    const dx = landmark.x - point.x, dz = landmark.z - point.z;
    const distance = Math.hypot(dx, dz);
    assert.ok(distance > 20 && distance < 80, `${name} arrival leaves room for the view`);
    const alignment = (dx * Math.sin(point.heading) + dz * Math.cos(point.heading)) / distance;
    assert.ok(alignment > 0.99, 'face the landmark rather than the neighboring buildings');
  }
});

test('preset and map teleports share arrival resets and mark the resolved landing point', () => {
  const source = read('js/interface.js');
  const start = source.indexOf('  function teleportTo(');
  const end = source.indexOf('  const openMapBtn', start);
  const handlers = new Map();
  const calls = [];
  const landed = { x: -80, z: -150 };
  let map;
  const environment = {
    TELEPORT_LOCATIONS,
    controllerManager: {
      teleportActiveTo: (...args) => { calls.push(['teleport', ...args]); return landed; }
    },
    touchControls: { reset: () => calls.push(['touch']) },
    gamepadControls: { reset: () => calls.push(['gamepad']) },
    cameraSystem: { resetForTeleport: () => calls.push(['camera']) },
    selectCamera: (...args) => calls.push(['selectCamera', ...args]),
    getLocationLabel: (x, z) => `${x}, ${z}`,
    allBlocks: [],
    cityBlocks: { allBlocks: [] },
    CityMapSystem: class {
      constructor(options) { this.onTeleport = options.onTeleport; map = this; }
    },
    teleportButtons: Object.keys(TELEPORT_LOCATIONS).map((key) => ({
      getAttribute: () => key,
      addEventListener: (_event, handler) => handlers.set(key, handler)
    })),
    closePopovers: () => {},
    closeMenu: () => {}
  };
  vm.runInNewContext(source.slice(start, end), environment);
  for (const [name, point] of Object.entries(TELEPORT_LOCATIONS)) {
    calls.length = 0;
    handlers.get(name)();
    assert.deepEqual(calls, [
      ['teleport', point.x, point.z, point.heading], ['touch'], ['gamepad'], ['camera'], ['selectCamera', 'chase', true]
    ]);
    assert.equal(map.waypoint.x, landed.x);
    assert.equal(map.waypoint.z, landed.z);
  }
  map.waypoint = { x: 100, z: 200, name: 'inside a building' };
  map.onTeleport(100, 200);
  assert.equal(map.waypoint.x, landed.x, 'map marker follows the safe position returned by the controller');
  assert.equal(map.waypoint.z, landed.z);
  assert.equal(map.waypoint.name, `${landed.x}, ${landed.z}`);
});
