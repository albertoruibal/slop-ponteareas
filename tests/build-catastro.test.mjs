import assert from 'node:assert/strict';
import test from 'node:test';
import {
  utm29ToLatLon, readZip, parseBuildingParts, parseBuildingsGml, parseBuildingPartGeometry,
  buildBuildingParts, transferOsmHeights, parseArgs, buildingPartsModule
} from '../tools/build-catastro.mjs';
import { createFrame } from '../tools/build-osm.mjs';

const LAT = 42.17426, LON = -8.50506;
const BBOX = [42.155, -8.541, 42.193, -8.47];

test('UTM 29N converts to the Ponteareas geographic frame', () => {
  const { lat, lon } = utm29ToLatLon(540877.78, 4669242.95);
  assert.ok(Math.abs(lat - LAT) < 1e-6, `lat ${lat}`);
  assert.ok(Math.abs(lon - LON) < 1e-6, `lon ${lon}`);
});

const ring = (e0, n0, size, close = true) => {
  const pts = [[e0, n0], [e0 + size, n0], [e0 + size, n0 + size], [e0, n0 + size]];
  if (close) pts.push(pts[0]);
  return pts.map(([e, n]) => `${e} ${n}`).join(' ');
};
const building = (ref, { e = 540867, n = 4669233, size = 20, beginning = '1940-01-01T00:00:00', ended = false, condition = 'functional' } = {}) => `
  <gml:featureMember>
    <bu-ext2d:Building gml:id="ES.SDGC.BU.${ref}">
      <bu-core2d:beginLifespanVersion>2009-04-20T00:00:00</bu-core2d:beginLifespanVersion>
      <bu-core2d:conditionOfConstruction>${condition}</bu-core2d:conditionOfConstruction>
      <bu-core2d:dateOfConstruction><bu-core2d:DateOfEvent><bu-core2d:beginning>${beginning}</bu-core2d:beginning></bu-core2d:DateOfEvent></bu-core2d:dateOfConstruction>
      <bu-core2d:endLifespanVersion${ended ? '' : ' xsi:nil="true" nilReason="other:unpopulated"'}>${ended ? '2020-01-01T00:00:00' : ''}</bu-core2d:endLifespanVersion>
      <bu-ext2d:geometry><bu-core2d:BuildingGeometry><bu-core2d:geometry><gml:Surface><gml:patches><gml:PolygonPatch>
        <gml:exterior><gml:LinearRing><gml:posList srsDimension="2" count="5">${ring(e, n, size)}</gml:posList></gml:LinearRing></gml:exterior>
      </gml:PolygonPatch></gml:patches></gml:Surface></bu-core2d:geometry></bu-core2d:BuildingGeometry></bu-ext2d:geometry>
      <bu-ext2d:currentUse>1_residential</bu-ext2d:currentUse>
    </bu-ext2d:Building>
  </gml:featureMember>`;
const partSquare = (e, n, size) => [
  [e, n], [e + size, n], [e + size, n + size], [e, n + size], [e, n]
];
const part = (ref, floors, ring = partSquare(540867, 4669233, 20), suffix = '1') => `
  <gml:featureMember>
    <bu-ext2d:BuildingPart gml:id="ES.SDGC.BU.${ref}_part${suffix}">
      <bu-ext2d:geometry><bu-core2d:BuildingGeometry><bu-core2d:geometry><gml:Surface><gml:patches><gml:PolygonPatch>
        <gml:exterior><gml:LinearRing><gml:posList srsDimension="2" count="5">${ring.map(([e0, n0]) => `${e0} ${n0}`).join(' ')}</gml:posList></gml:LinearRing></gml:exterior>
      </gml:PolygonPatch></gml:patches></gml:Surface></bu-core2d:geometry></bu-core2d:BuildingGeometry></bu-ext2d:geometry>
      <bu-ext2d:numberOfFloorsAboveGround>${floors}</bu-ext2d:numberOfFloorsAboveGround>
    </bu-ext2d:BuildingPart>
  </gml:featureMember>`;

test('Cadastre GML keeps footprints, decades and part-based heights while skipping ended/outside records', () => {
  const xml = `<gml:FeatureCollection>${building('TEST0001')}${building('TEST0002', { e: 999999, n: 999999 })}${building('TEST0003', { ended: true })}</gml:FeatureCollection>`;
  const parts = `<gml:FeatureCollection>${part('TEST0001', 3)}${part('TEST0002', 2)}</gml:FeatureCollection>`;
  const frame = createFrame({ lat: LAT, lon: LON });
  const skipped = { ended: 0, outside: 0, empty: 0, invalid: 0 };
  const buildings = parseBuildingsGml(xml, {
    frame, bbox: BBOX, defaultYear: 1955, levelHeight: 3.2,
    floorsByRef: parseBuildingParts(parts), skipped
  });
  assert.equal(buildings.length, 1);
  assert.equal(buildings[0].height, 10, '3 floors x 3.2 m');
  assert.equal(buildings[0].year, 1940);
  assert.equal(buildings[0].polygons[0].length, 1);
  assert.deepEqual(skipped, { ended: 1, outside: 1, empty: 0, invalid: 0 });
});

test('OSM roof heights enrich matching Cadastre footprints without changing unmatched ones', () => {
  const square = [[0, 0], [0, 40], [40, 40], [40, 0]];
  const cadastre = [
    { height: 3, year: 1940, polygons: [[square]] },
    { height: 6, year: 1960, polygons: [[square.map(([x, z]) => [x + 200, z])]] }
  ];
  const osm = [
    { height: 12, year: 1950, polygons: [[square]] }
  ];
  assert.equal(transferOsmHeights(cadastre, osm), 1);
  assert.equal(cadastre[0].height, 12);
  assert.equal(cadastre[1].height, 6);
});

test('the minimal ZIP reader extracts stored GML entries', () => {
  const content = Buffer.from('<xml>hello</xml>');
  const name = Buffer.from('A.ES.SDGC.BU.36042.building.gml');
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(0, 8); // stored
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  name.copy(central, 46);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length + content.length, 16);
  const zip = Buffer.concat([local, content, central, eocd]);
  const files = readZip(zip);
  assert.equal(files.get(name.toString()).toString(), '<xml>hello</xml>');
});

test('buildings default to Cadastre-only heights and OSM enrichment is opt-in', () => {
  assert.equal(parseArgs([]).osm, null);
  assert.equal(parseArgs(['--osm', 'data/osm-ponteareas.json']).osm.endsWith('data/osm-ponteareas.json'), true);
  assert.equal(parseArgs(['--no-osm']).osm, null);
});

test('building parts module carries the Cadastre transformation and license notice', () => {
  const header = buildingPartsModule(1, 'building-parts-geodata.bin.gz', 'municipality 36042');
  assert.match(header, /Dirección General del Catastro/);
  assert.match(header, /Transformed \(world frame, 0\.5 m grid\)/);
  assert.match(header, /creativecommons\.org\/licenses\/by\/4\.0/);
});

test('the CLI validates Cadastre options', () => {
  const opts = parseArgs([]);
  assert.equal(opts.municipality, '36042');
  assert.equal(parseArgs(['--no-osm']).osm, null);
  assert.equal(parseArgs(['--no-parts']).parts, false);
  assert.throws(() => parseArgs(['--municipality', '42']), /5-digit/);
  assert.throws(() => parseArgs(['--bbox', '1,2,3']), /south,west,north,east/);
  assert.throws(() => parseArgs(['--level-height', '0']), /metres/);
});

test('building part geometry becomes stepped volumes with filtered slivers and scaled heights', () => {
  const frame = createFrame({ lat: LAT, lon: LON });
  const xml = `<gml:FeatureCollection>${part('TEST0001', 1, partSquare(540867, 4669233, 20), '1')}${part('TEST0001', 4, partSquare(540877, 4669233, 20), '2')}${part('TEST0001', 0, partSquare(540857, 4669233, 20), '3')}${part('TEST0001', 2, partSquare(540867, 4669233, 1), '4')}</gml:FeatureCollection>`;
  const partsByRef = parseBuildingPartGeometry(xml, { frame, refs: new Set(['TEST0001']) });
  assert.equal(partsByRef.get('TEST0001').length, 3, 'zero-floor parts are skipped');
  const buildings = [
    { cadastralRef: 'TEST0001', height: 12, polygons: [partSquare(540867, 4669233, 20)] },
    { cadastralRef: 'TEST0002', height: 6, polygons: [partSquare(540867, 4669233, 20)] }
  ];
  const stepped = buildBuildingParts(buildings, partsByRef);
  assert.equal(stepped.length, 2);
  assert.equal(stepped[0].length, 2, 'the tiny sliver is dropped and the two roomy volumes remain');
  assert.deepEqual(stepped[0].map((p) => p.floors).sort(), [1, 4]);
  assert.equal(stepped[0][0].polygons[0][0].length, 4, 'rings are canonicalised on the 0.5 m grid');
  assert.deepEqual(stepped[1], [], 'buildings without multiple parts fall back to footprint extrusion');
});
