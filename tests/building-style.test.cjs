const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { loadModule } = require('./helpers/module.cjs');

const { facadeStyleFor, wantsPitchedRoof, weatherFor, FACADE_STYLES } = loadModule(
  readFileSync(join(__dirname, '../js/building-style.js'), 'utf8'));

// Ponteareas buildings only use the four masonry facade buckets (limestone, brick, granite, utilitarian):
// there are no glass curtain-wall facades in this town.
test('Cadastre land use picks a masonry facade family', () => {
  assert.equal(facadeStyleFor({ year: 1920, use: 'agriculture', dwellings: 1, units: 1, floors: 1, tone: 0.2 }), FACADE_STYLES.granite);
  assert.equal(facadeStyleFor({ year: 1960, use: 'industrial', floors: 1, tone: 0.2 }), FACADE_STYLES.utilitarian);
  assert.equal(facadeStyleFor({ year: 2010, use: 'industrial', floors: 4, tone: 0.8, dwellings: 0, units: 1 }), FACADE_STYLES.limestone);
  assert.equal(facadeStyleFor({ year: 2005, use: 'office', floors: 5, tone: 0.2 }), FACADE_STYLES.utilitarian);
  assert.equal(facadeStyleFor({ year: 2005, use: 'retail', floors: 2, tone: 0.2 }), FACADE_STYLES.limestone);
  assert.equal(facadeStyleFor({ year: 2005, use: 'publicServices', floors: 2, tone: 0.2 }), FACADE_STYLES.limestone);
  assert.equal(facadeStyleFor({ year: 1930, use: 'publicServices', floors: 2, tone: 0.1 }), FACADE_STYLES.limestone);
});

test('Cadastre dwelling/unit counts and floors differentiate residential blocks', () => {
  // A 9-storey, 34-dwelling 2001 block gets the utilitarian concrete family; a 1920 single-family house gets granite.
  assert.equal(facadeStyleFor({ year: 2000, use: 'residential', dwellings: 34, units: 40, floors: 9, tone: 0.2 }), FACADE_STYLES.utilitarian);
  assert.equal(facadeStyleFor({ year: 2000, use: 'residential', dwellings: 6, units: 8, floors: 5, tone: 0.2 }), FACADE_STYLES.utilitarian);
  assert.equal(facadeStyleFor({ year: 1920, use: 'residential', dwellings: 1, units: 1, floors: 2, tone: 0.2 }), FACADE_STYLES.granite);
  assert.equal(facadeStyleFor({ year: 1920, use: 'residential', dwellings: 8, units: 9, floors: 5, tone: 0.2 }), FACADE_STYLES.brick);
  assert.equal(facadeStyleFor({ year: 1955, use: 'residential', dwellings: 2, units: 2, floors: 2, tone: 0.2 }), FACADE_STYLES.utilitarian);
});

test('declined and ruined buildings fall back to weathered masonry', () => {
  assert.equal(facadeStyleFor({ year: 2005, use: 'office', condition: 'declined', floors: 6, tone: 0.2 }), FACADE_STYLES.brick);
  assert.equal(facadeStyleFor({ year: 2005, use: 'agriculture', condition: 'ruin', floors: 1, tone: 0.2 }), FACADE_STYLES.granite);
  assert.equal(weatherFor('functional'), 0);
  assert.equal(weatherFor('declined'), 0.55);
  assert.equal(weatherFor('ruin'), 1);
  assert.equal(weatherFor('unknown'), 0);
});

test('every facade style is a masonry bucket', () => {
  for (let tone = 0.05; tone < 1; tone += 0.1) {
    for (const use of ['residential', 'agriculture', 'industrial', 'publicServices', 'retail', 'office', 'unknown']) {
      for (const year of [1900, 1955, 2005]) {
        const style = facadeStyleFor({ year, use, dwellings: 6, units: 7, floors: 6, tone });
        assert.ok(Object.values(FACADE_STYLES).includes(style), `${use}/${year}/${tone} -> ${style}`);
      }
    }
  }
  assert.equal(Object.keys(FACADE_STYLES).length, 4);
  assert.equal(setSize(FACADE_STYLES), 4);
});

function setSize(obj) { return new Set(Object.values(obj)).size; }

test('PNOA roof class and use decide pitched roofs', () => {
  const base = { height: 7, area: 120 };
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 1 }), true, 'tile roof');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 2 }), true, 'slate roof');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 3 }), false, 'sampled flat roof stays flat');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 4 }), false, 'green roof stays flat');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 0 }), true, 'unknown class keeps the old heuristic');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 1, fromParts: true }), true);
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 0, fromParts: true }), false, 'part volumes need explicit tile/slate');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 1, use: 'industrial' }), false);
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 1, use: 'agriculture' }), true, 'rural houses keep tile roofs');
  assert.equal(wantsPitchedRoof({ ...base, roofClass: 1, condition: 'ruin' }), false);
  assert.equal(wantsPitchedRoof({ height: 25, area: 120, roofClass: 1 }), false, 'too tall');
  assert.equal(wantsPitchedRoof({ height: 7, area: 1201, roofClass: 1 }), false, 'too large');
  assert.equal(wantsPitchedRoof({ height: 20, area: 600, roofClass: 1 }), true, 'townhouses keep their tile roofs');
});
