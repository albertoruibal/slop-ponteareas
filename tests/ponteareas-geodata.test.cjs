const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const geodata = readFileSync(join(__dirname, '../js/ponteareas-geodata.js'), 'utf8');
let GEO;
test.before(async () => {
  ({ GEO } = await import('../js/ponteareas-geodata.js'));
});

test('Ponteareas road graph links reference real nodes and positive roadway widths', () => {
  assert.ok(GEO.roadGraph.nodes.length >= 2);
  assert.ok(GEO.roadGraph.links.length > 0);
  const nodeCount = GEO.roadGraph.nodes.length / 2;
  for (const [a, b, nameIndex, width, lanes, dir, inner] of GEO.roadGraph.links) {
    assert.ok(Number.isInteger(a) && a >= 0 && a < nodeCount);
    assert.ok(Number.isInteger(b) && b >= 0 && b < nodeCount);
    assert.ok(a !== b || inner.length > 0, 'loop links carry inner shape points');
    assert.ok(nameIndex >= 0 && nameIndex < GEO.roadGraph.names.length);
    assert.ok(width >= 2 && width <= 40, `width ${width}`);
    assert.ok(lanes >= 1 && lanes <= 8);
    assert.ok(dir === -1 || dir === 0 || dir === 1);
    assert.equal(inner.length % 2, 0);
  }
  assert.ok(GEO.roads.length > 0);
  let roundabouts = 0;
  for (const [name, width, dir, lanes, highway, flat, roundabout] of GEO.roads) {
    assert.equal(typeof name, 'string');
    assert.ok(width > 0);
    assert.ok(flat.length >= 4 && flat.length % 2 === 0);
    assert.ok(roundabout === 0 || roundabout === 1, `roundabout flag ${roundabout}`);
    if (roundabout) roundabouts++;
  }
  const osm = JSON.parse(readFileSync(join(__dirname, '../data/osm-ponteareas.json'), 'utf8'));
  const sourced = osm.elements.filter((e) => e.type === 'way' && e.tags?.junction === 'roundabout' && e.geometry).length;
  assert.equal(roundabouts, sourced, 'all surveyed OSM roundabout ways are marked');
});

test('Ponteareas road graph splits at shared OSM intersections', () => {
  const { nodes, links } = GEO.roadGraph;
  const degree = new Map();
  for (const [a, b] of links) {
    degree.set(a, (degree.get(a) || 0) + 1);
    degree.set(b, (degree.get(b) || 0) + 1);
  }
  const junctions = [...degree.values()].filter((d) => d >= 3).length;
  assert.ok(junctions > 20, `expected OSM junction nodes, got ${junctions}`);
  // Every node is used and lies inside the Ponteareas bbox frame.
  assert.equal(degree.size, nodes.length / 2);
  for (let i = 0; i < nodes.length; i += 2) {
    assert.ok(nodes[i] > -3000 && nodes[i] < 2950);
    assert.ok(nodes[i + 1] > -2150 && nodes[i + 1] < 2200);
  }
  assert.match(geodata, /OpenStreetMap contributors, ODbL/);
});
