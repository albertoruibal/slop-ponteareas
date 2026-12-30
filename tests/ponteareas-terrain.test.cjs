const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const dataSource = readFileSync(join(__dirname, '../js/ponteareas-terrain-data.js'), 'utf8');

test('Ponteareas terrain grid is populated, relative to the map origin and credited to SRTM', async () => {
  const { TERRAIN, terrainHeightAt, terrainGridHeight } = await import('../js/ponteareas-terrain.js');
  assert.match(dataSource, /SRTM/);
  assert.ok(TERRAIN.cols >= 128 && TERRAIN.rows >= 128);
  assert.ok(TERRAIN.maxX > TERRAIN.minX && TERRAIN.maxZ > TERRAIN.minZ);
  assert.ok(Math.abs(terrainHeightAt(0, 0)) < 1, 'the reference point sits near y = 0');
  let min = Infinity, max = -Infinity;
  for (let r = 0; r < TERRAIN.rows; r++) {
    for (let c = 0; c < TERRAIN.cols; c++) {
      const h = terrainGridHeight(r, c);
      assert.ok(Number.isFinite(h));
      min = Math.min(min, h);
      max = Math.max(max, h);
    }
  }
  assert.ok(min < -10 && max > 100, `Ponteareas has real relief (${min}..${max} m)`);
  // Bilinear/triangle interpolation is continuous across a grid cell and clamps safely outside the map.
  for (const [x, z] of [[-85.8, -148.8], [18.25, 37.25], [-620, -900], [1500, -1200]]) {
    const h = terrainHeightAt(x, z);
    assert.ok(Number.isFinite(h));
    assert.ok(Math.abs(terrainHeightAt(x + 0.01, z) - h) < 0.5);
  }
  assert.equal(terrainHeightAt(TERRAIN.maxX + 5000, TERRAIN.maxZ + 5000), terrainHeightAt(TERRAIN.maxX, TERRAIN.maxZ));
  assert.equal(terrainHeightAt(TERRAIN.minX - 5000, TERRAIN.minZ - 5000), terrainHeightAt(TERRAIN.minX, TERRAIN.minZ));

  const { terrainTiltAt } = await import('../js/ponteareas-terrain.js');
  for (const [x, z, heading, halfBase, halfTrack] of [[1500, -1200, 0.7, 1.4, 0.85], [-200, -300, 2.1, 3.6, 1.12]]) {
    const tilt = terrainTiltAt(x, z, heading, halfBase, halfTrack);
    const fx = Math.sin(heading), fz = Math.cos(heading), rx = -fz, rz = fx;
    const pitch = -Math.atan2(terrainHeightAt(x + fx * halfBase, z + fz * halfBase) -
      terrainHeightAt(x - fx * halfBase, z - fz * halfBase), 2 * halfBase);
    const roll = -Math.atan2(terrainHeightAt(x + rx * halfTrack, z + rz * halfTrack) -
      terrainHeightAt(x - rx * halfTrack, z - rz * halfTrack), 2 * halfTrack);
    assert.ok(Math.abs(tilt.pitch - pitch) < 1e-9);
    assert.ok(Math.abs(tilt.roll - roll) < 1e-9);
    assert.ok(Math.abs(tilt.pitch) < 0.8 && Math.abs(tilt.roll) < 0.8);
  }
});

test('the terrain mesh keeps river channels level across their banks', async () => {
  const { TERRAIN, terrainHeightAt } = await import('../js/ponteareas-terrain.js');
  const { WATER_LINES } = await import('../js/ponteareas-water.js');
  const inside = (x, z) => x >= TERRAIN.minX && x <= TERRAIN.maxX && z >= TERRAIN.minZ && z <= TERRAIN.maxZ;

  // The Río Tea and Río Uma channel cross-sections are re-graded to one water level, so the surface does not tip
  // from bank to bank as the 32 m SRTM cells would otherwise make it.
  let worstRiverCross = 0;
  for (const line of WATER_LINES) {
    if (line.kind !== 'river' || !line.pts || line.pts.length < 10) continue;
    const pts = line.pts;
    for (let i = 0; i < pts.length; i++) {
      const [x, z] = pts[i];
      if (!inside(x, z)) continue;
      const a = i + 1 < pts.length ? pts[i + 1] : pts[i - 1];
      const dx = a[0] - x, dz = a[1] - z;
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len, nz = dx / len;
      const hLeft = terrainHeightAt(x + nx * 8, z + nz * 8);
      const hRight = terrainHeightAt(x - nx * 8, z - nz * 8);
      worstRiverCross = Math.max(worstRiverCross, Math.abs(hLeft - hRight));
    }
  }
  assert.ok(worstRiverCross < 1.0, `river surface is level across its channel (max ${worstRiverCross.toFixed(2)} m)`);
});
