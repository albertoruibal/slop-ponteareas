const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const random = loadModule(readFileSync(join(__dirname, '../js/random.js'), 'utf8'));
const polygon = loadModule(readFileSync(join(__dirname, '../js/polygon.js'), 'utf8'));
const source = readFileSync(join(__dirname, '../js/vegetation.js'), 'utf8');
const { placeVegetationTrees, placeGroundCover, GROUND_COVER } = loadModule(source, {
  imports: { './random.js': random, './polygon.js': polygon }
});

const square = (x, z, w, d) => ({
  kind: 'forest',
  ring: [x, z, x + w, z, x + w, z + d, x, z + d]
});

test('vegetation scatters deterministic trees inside the area on the terrain', () => {
  const area = square(0, 0, 110, 110);
  const sites = placeVegetationTrees([area], [], () => true, { heightAt: () => 7 });
  assert.ok(sites.length > 40, `expected a wooded area, got ${sites.length}`);
  assert.deepEqual(placeVegetationTrees([area], [], () => true, { heightAt: () => 7 }), sites);
  for (const site of sites) {
    assert.ok(site.x >= 0 && site.x <= 110 && site.z >= 0 && site.z <= 110);
    assert.equal(site.y, 7.05);
    assert.ok(site.species >= 0 && site.species <= 5);
    assert.ok(site.scale > 0.5);
  }
});

test('MFE25 species pairs drive tree species and holes stay clear', () => {
  const area = {
    kind: 'forest', species: 3, species2: 4,
    ring: [0, 0, 120, 0, 120, 120, 0, 120],
    holes: [[40, 40, 80, 40, 80, 80, 40, 80]]
  };
  const sites = placeVegetationTrees([area], [], () => true);
  assert.ok(sites.length > 20);
  assert.ok(sites.every((s) => s.species === 3 || s.species === 4));
  assert.ok(sites.some((s) => s.species === 3) && sites.some((s) => s.species === 4));
  assert.ok(sites.every((s) => !(s.x > 40 && s.x < 80 && s.z > 40 && s.z < 80)), 'holes have no trees');
});

test('MFE25 sparse woodland kinds scatter less densely than closed forest', () => {
  const area = square(0, 0, 110, 110);
  const forest = placeVegetationTrees([{ ...area, kind: 'forest', species: 4 }], [], () => true).length;
  const woodland = placeVegetationTrees([{ ...area, kind: 'woodland', species: 4 }], [], () => true).length;
  const scattered = placeVegetationTrees([{ ...area, kind: 'scattered', species: 4 }], [], () => true).length;
  assert.ok(forest > woodland && woodland > scattered);
});

test('woodland is denser than parkland and meadows', () => {
  const count = (kind) => placeVegetationTrees([{ ...square(0, 0, 110, 110), kind }], [], () => true).length;
  const forest = count('forest');
  const park = count('park');
  const meadow = count('meadow');
  assert.ok(forest > park && park > meadow && meadow > 0, `${forest} > ${park} > ${meadow}`);
});

test('OpenStreetMap green areas fall back to Galician broadleaves', () => {
  const speciesIn = (kind) => new Set(placeVegetationTrees([{ ...square(0, 0, 120, 120), kind }], [], () => true).map((s) => s.species));
  for (const kind of ['park', 'meadow']) {
    const species = speciesIn(kind);
    assert.ok(species.has(5), `${kind} has carballos`);
    assert.ok(species.has(0), `${kind} has castiñeiros`);
    assert.ok([...species].every((s) => [0, 1, 2, 5].includes(s)), `${kind} keeps to Galician broadleaves`);
  }
});

test('ground cover scatters deterministic low vegetation on the terrain', () => {
  const area = square(0, 0, 140, 140);
  const sites = placeGroundCover([area], () => true, { heightAt: () => 7 });
  assert.ok(sites.length > 200, `expected dense ground cover, got ${sites.length}`);
  assert.deepEqual(placeGroundCover([area], () => true, { heightAt: () => 7 }), sites);
  const kinds = new Set(sites.map((s) => s.kind));
  assert.ok(kinds.has(GROUND_COVER.grass));
  assert.ok(kinds.has(GROUND_COVER.fern));
  assert.ok(kinds.has(GROUND_COVER.bush));
  assert.ok(kinds.has(GROUND_COVER.gorse));
  assert.ok(kinds.has(GROUND_COVER.heather));
  for (const site of sites) {
    assert.ok(site.x >= 0 && site.x <= 140 && site.z >= 0 && site.z <= 140);
    assert.equal(site.y, 7.03);
    assert.ok(site.kind >= GROUND_COVER.grass && site.kind <= GROUND_COVER.heather);
    assert.ok(site.scale > 0.5 && site.sx > 0 && site.sz > 0);
    assert.ok(site.yaw >= 0 && site.yaw <= Math.PI * 2);
  }
});

test('ground cover mixes tall grass, gorse and heather in meadows and respects blocked ground', () => {
  const meadow = placeGroundCover([{ ...square(0, 0, 140, 140), kind: 'meadow' }], () => true);
  assert.ok(meadow.some((s) => s.kind === GROUND_COVER.tallGrass));
  assert.ok(meadow.some((s) => s.kind === GROUND_COVER.grass));
  assert.ok(meadow.some((s) => s.kind === GROUND_COVER.gorse));
  assert.ok(meadow.some((s) => s.kind === GROUND_COVER.heather));
  const sites = placeGroundCover([square(0, 0, 140, 140)], (x, z) => z >= 70, {
    blocked: (x, z) => x < 70
  });
  assert.ok(sites.length > 0);
  for (const site of sites) assert.ok(site.x >= 70 && site.z >= 70);
});

test('vegetation respects blocked ground, clearance and existing trees', () => {
  const area = square(0, 0, 110, 110);
  const existing = [{ x: 55, z: 55 }];
  const sites = placeVegetationTrees([area], existing, (x, z) => z >= 55, {
    blocked: (x, z) => x < 55
  });
  assert.ok(sites.length > 0);
  for (const site of sites) {
    assert.ok(site.x >= 55 && site.z >= 55, `site ${site.x},${site.z} respects filters`);
    assert.ok((site.x - 55) ** 2 + (site.z - 55) ** 2 >= 9, 'keeps clear of existing trees');
  }
});
