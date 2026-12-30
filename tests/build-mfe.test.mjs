import assert from 'node:assert/strict';
import test from 'node:test';
import { speciesIndex, kindForClass, buildVegetation, parseArgs } from '../tools/build-mfe.mjs';
import { createFrame } from '../tools/build-osm.mjs';

test('MFE25 species names map to the six Galician game tree species', () => {
  assert.equal(speciesIndex('Castanea sativa'), 0);
  assert.equal(speciesIndex('Betula alba'), 1);
  assert.equal(speciesIndex('Alnus glutinosa'), 2);
  assert.equal(speciesIndex('Salix sp.'), 2);
  assert.equal(speciesIndex('Eucalyptus globulus'), 3);
  assert.equal(speciesIndex('Pinus pinaster'), 4);
  assert.equal(speciesIndex('Pinus radiata'), 4);
  assert.equal(speciesIndex('Quercus robur'), 5);
  assert.equal(speciesIndex('Robinia pseudoacacia'), 5);
  assert.equal(speciesIndex('Arbutus unedo'), null, 'understory shrubs do not override the pine formation');
  assert.equal(speciesIndex('Sin especie arbórea'), null);
});

test('MFE25 cover classes become forest/woodland/scattered tree areas and others are dropped', () => {
  assert.equal(kindForClass('Arbolado', 'Arbolada'), 'forest');
  assert.equal(kindForClass('Arbolado ralo', 'Arbolada'), 'woodland');
  assert.equal(kindForClass('Arbolado disperso', 'Desarbolada'), 'scattered');
  assert.equal(kindForClass('Desarbolado', 'Desarbolada'), null);
  assert.equal(kindForClass('Agrícola/cultivos', 'Cultivos'), null);
  assert.equal(kindForClass('Artificial', 'Artificial'), null);
});

test('MFE25 GeoJSON becomes clipped world-space vegetation polygons with species pairs', () => {
  const frame = createFrame({ lat: 42.17426, lon: -8.50506 });
  // A 1 km square around the frame origin, plus a smaller polygon outside the bbox that must be clipped out.
  const ringAround = (lat, lon, d) => [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]];
  const features = [
    { type: 'Feature', properties: {
      descr_clamfe: 'Arbolado', descr_uso_pda: 'Arbolada (Fracción de cabida cubierta >= 10%)',
      nom_sp1: 'Eucalyptus globulus', nom_sp2: 'Pinus pinaster', nm_fccarb: 85, descr_forarb: 'Eucaliptal'
    }, geometry: { type: 'Polygon', coordinates: [ringAround(42.17426, -8.50506, 0.004)] } },
    { type: 'Feature', properties: {
      descr_clamfe: 'Arbolado disperso', descr_uso_pda: 'Desarbolada',
      nom_sp1: 'Sin especie arbórea', nom_sp2: 'Sin especie arbórea', nm_fccarb: 12, descr_forarb: 'Pinar disperso'
    }, geometry: { type: 'Polygon', coordinates: [ringAround(42.17426, -8.50506, 0.01)] } },
    { type: 'Feature', properties: {
      descr_clamfe: 'Artificial', descr_uso_pda: 'Artificial', nm_fccarb: 0
    }, geometry: { type: 'Polygon', coordinates: [ringAround(42.17426, -8.50506, 0.01)] } }
  ];
  const opts = { origin: [42.17426, -8.50506], bearing: 0, bbox: [42.155, -8.541, 42.193, -8.47] };
  const areas = buildVegetation({ type: 'FeatureCollection', features }, opts);
  assert.equal(areas.length, 2);
  assert.deepEqual(areas.map((a) => a.kind), ['forest', 'scattered']);
  assert.equal(areas[0].species, 3);
  assert.equal(areas[0].species2, 4);
  assert.equal(areas[0].cover, 85);
  assert.equal(areas[1].species, 4, 'falls back to the pine formation when species columns are empty');
  const xs = areas[0].ring.filter((_, i) => i % 2 === 0);
  const zs = areas[0].ring.filter((_, i) => i % 2 === 1);
  assert.ok(Math.min(...xs) > -500 && Math.max(...xs) < 500);
  assert.ok(Math.min(...zs) > -500 && Math.max(...zs) < 500);
  assert.ok(Math.abs(frame.toWorld(-8.50506, 42.17426)[0]) < 1e-9);
});

test('the CLI validates MFE25 options', () => {
  const opts = parseArgs([]);
  assert.equal(opts.bbox.length, 4);
  assert.throws(() => parseArgs(['--bbox', '1,2,3']), /south,west,north,east/);
  assert.throws(() => parseArgs(['--origin', 'nope']), /lat,lon/);
});
