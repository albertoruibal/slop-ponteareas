const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const source = readFileSync(join(__dirname, '../js/ponteareas-map.js'), 'utf8');
let layers;

test.before(async () => {
  layers = await import('../js/ponteareas-map.js');
});

test('Ponteareas map land cover is populated, clipped to the bbox and credited to OSM', () => {
  assert.match(source, /OpenStreetMap contributors, ODbL/);
  for (const [name, rings] of Object.entries({
    PARK_POLYGONS: layers.PARK_POLYGONS,
    BUILT_POLYGONS: layers.BUILT_POLYGONS,
    FARM_POLYGONS: layers.FARM_POLYGONS
  })) {
    assert.ok(Array.isArray(rings) && rings.length > 0, `${name} has polygons`);
    for (const ring of rings) {
      assert.equal(ring.length % 2, 0);
      assert.ok(ring.length >= 6, `${name} ring has at least 3 points`);
      for (let i = 0; i < ring.length; i += 2) {
        assert.ok(ring[i] >= -3000 && ring[i] <= 2950, `${name} x ${ring[i]} inside the map bounds`);
        assert.ok(ring[i + 1] >= -2150 && ring[i + 1] <= 2200, `${name} z ${ring[i + 1]} inside the map bounds`);
      }
    }
  }
});

test('vegetation areas classify forest, parkland and meadows inside the map bounds', () => {
  const areas = layers.TREE_AREAS;
  assert.ok(Array.isArray(areas) && areas.length > 0);
  const counts = { forest: 0, park: 0, meadow: 0 };
  for (const area of areas) {
    assert.ok(Object.hasOwn(counts, area.kind), `known vegetation kind: ${area.kind}`);
    counts[area.kind]++;
    assert.ok(Array.isArray(area.ring) && area.ring.length >= 6);
    for (let i = 0; i < area.ring.length; i += 2) {
      assert.ok(area.ring[i] >= -3000 && area.ring[i] <= 2950);
      assert.ok(area.ring[i + 1] >= -2150 && area.ring[i + 1] <= 2200);
    }
  }
  assert.ok(counts.forest > 0, 'woodland areas exist');
  assert.ok(counts.park > 0, 'parkland areas exist');
  assert.ok(counts.meadow > 0, 'meadow areas exist');
});
