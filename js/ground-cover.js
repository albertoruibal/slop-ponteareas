import * as THREE from 'three/webgpu';
import { hashPos, mulberry32 } from './random.js';
import { coverageMips } from './trees.js';
import { createGroundCoverMaterial } from './tsl-materials.js';

// Instanced low vegetation (js/vegetation.js placeGroundCover): crossed alpha-tested cards for grass tufts, tall grass,
// ferns, low bushes, gorse (toxo) and heather (queiruga), grouped into spatial cells so only nearby patches are drawn.

const ATLAS_SIZE = 1536;
const TILE = ATLAS_SIZE / 3;
const GUTTER = 8;
const TILES = 3;
const tileOrigin = (k) => [(k % TILES) * TILE, Math.floor(k / TILES) * TILE];

function createGroundCoverAtlas() {
  const ctx2d = () => {
    const c = document.createElement('canvas');
    c.width = c.height = ATLAS_SIZE;
    return c.getContext('2d', { willReadFrequently: true });
  };
  const col = ctx2d(); // r brightness, g hue jitter, b dry stalk / seed-head mask
  const cov = ctx2d(); // coverage
  col.fillStyle = 'rgb(140, 128, 0)'; // mean leaf value under empty texels for clean mip edges
  col.fillRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
  for (const c of [col, cov]) {
    c.lineCap = 'round';
    c.lineJoin = 'round';
  }
  const rng = mulberry32(20261128);
  const R = (a, b) => a + (b - a) * rng();
  const rgb = (r, g, b = 0) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;

  for (let k = 0; k < 6; k++) {
    const [ox, oy] = tileOrigin(k);
    const room = TILE - 2 * GUTTER;
    const X = (u) => ox + GUTTER + u * room;
    const Y = (v) => oy + TILE - GUTTER - v * room;

    const fill = (path, r, g, b) => {
      for (const [c, style] of [[col, rgb(r, g, b)], [cov, '#fff']]) {
        c.beginPath();
        path(c);
        c.fillStyle = style;
        c.fill();
      }
    };

    const blade = (baseU, baseV, tipU, tipV, bend, widthPx, r, g, b) => {
      const bx = X(baseU), by = Y(baseV), tx = X(tipU), ty = Y(tipV);
      const mx = X((baseU + tipU) * 0.5 + bend), my = Y((baseV + tipV) * 0.5);
      const w = widthPx;
      fill((c) => {
        c.moveTo(bx - w * 0.5, by);
        c.bezierCurveTo(mx - w * 0.35, my, tx - w * 0.05, ty + (by - ty) * 0.15, tx, ty);
        c.bezierCurveTo(tx + w * 0.05, ty + (by - ty) * 0.15, mx + w * 0.35, my, bx + w * 0.5, by);
        c.closePath();
      }, r, g, b);
    };

    const ellipse = (cu, cv, ru, rv, rot, r, g, b) => {
      const cx = X(cu), cy = Y(cv), rx = ru * room, ry = rv * room;
      const cos = Math.cos(rot), sin = Math.sin(rot);
      const pt = (x, y) => [cx + x * cos - y * sin, cy + x * sin + y * cos];
      const kappa = 0.5522848;
      const p0 = pt(rx, 0), p1 = pt(0, ry), p2 = pt(-rx, 0), p3 = pt(0, -ry);
      const a = pt(rx, ry * kappa), b1 = pt(rx * kappa, ry);
      const d = pt(-rx * kappa, ry), e = pt(-rx, ry * kappa);
      const f = pt(-rx, -ry * kappa), h = pt(-rx * kappa, -ry);
      const i = pt(rx * kappa, -ry), j = pt(rx, -ry * kappa);
      fill((c) => {
        c.moveTo(p0[0], p0[1]);
        c.bezierCurveTo(a[0], a[1], b1[0], b1[1], p1[0], p1[1]);
        c.bezierCurveTo(d[0], d[1], e[0], e[1], p2[0], p2[1]);
        c.bezierCurveTo(f[0], f[1], h[0], h[1], p3[0], p3[1]);
        c.bezierCurveTo(i[0], i[1], j[0], j[1], p0[0], p0[1]);
        c.closePath();
      }, r, g, b);
    };

    const stroke = (pts, widthPx, r, g, b) => {
      for (const [c, style] of [[col, rgb(r, g, b)], [cov, '#fff']]) {
        c.beginPath();
        c.moveTo(X(pts[0][0]), Y(pts[0][1]));
        for (let i = 1; i < pts.length; i++) c.lineTo(X(pts[i][0]), Y(pts[i][1]));
        c.lineWidth = widthPx;
        c.strokeStyle = style;
        c.stroke();
      }
    };

    if (k === 0) {
      // Short grass tuft: a fan of curved blades with a few dry ones (denser on 3x3 tiles, so keep blade count by area)
      for (let i = 0; i < 44; i++) {
        const spread = R(-0.44, 0.44);
        blade(0.5 + R(-0.18, 0.18), R(0, 0.03), Math.max(0.05, Math.min(0.95, 0.5 + spread)),
          R(0.45, 0.94), R(-0.12, 0.12), R(6, 14), R(0.58, 0.92) * 255, R(0, 255), rng() < 0.12 ? 255 : 0);
      }
      for (let i = 0; i < 38; i++) {
        const spread = R(-0.46, 0.46);
        blade(0.5 + R(-0.22, 0.22), R(0, 0.02), Math.max(0.04, Math.min(0.96, 0.5 + spread)),
          R(0.28, 0.72), R(-0.1, 0.1), R(5, 12), R(0.64, 0.96) * 255, R(0, 255), rng() < 0.08 ? 255 : 0);
      }
    } else if (k === 1) {
      // Tall grass / reeds with ripe seed heads: the cover the player can wade through
      for (let i = 0; i < 22; i++) {
        const baseU = 0.5 + R(-0.16, 0.16);
        const tipU = Math.max(0.12, Math.min(0.88, 0.5 + R(-0.38, 0.38)));
        const tipV = R(0.76, 0.97);
        stroke([[baseU, 0.01], [baseU + (tipU - baseU) * 0.45 + R(-0.03, 0.03), tipV * 0.5], [tipU, tipV]],
          R(5, 8), R(150, 195), R(0, 255), 0);
        ellipse(tipU, tipV * 0.93, R(0.018, 0.03), R(0.075, 0.115), (tipU - 0.5) * 0.8,
          R(205, 245), R(0, 255), 255);
      }
      for (let i = 0; i < 48; i++) {
        const spread = R(-0.46, 0.46);
        blade(0.5 + R(-0.2, 0.2), R(0, 0.02), Math.max(0.04, Math.min(0.96, 0.5 + spread)),
          R(0.34, 0.82), R(-0.14, 0.14), R(5, 12), R(0.56, 0.92) * 255, R(0, 255), rng() < 0.16 ? 255 : 0);
      }
    } else if (k === 2) {
      // Woodland fern: arching fronds with paired pinnae
      for (let f = 0; f < 13; f++) {
        const angle = -1.18 + (f / 12) * 2.36 + R(-0.08, 0.08);
        const len = R(0.7, 0.94);
        const baseU = 0.5 + R(-0.05, 0.05);
        const baseV = 0.01;
        const pts = [];
        for (let s = 0; s <= 12; s++) {
          const t = s / 12;
          const u = Math.max(0.05, Math.min(0.95, baseU + Math.sin(angle) * 0.66 * t * len
            + Math.sign(angle || 1) * 0.1 * t * t * len));
          const v = Math.max(0.04, Math.min(0.96, baseV + Math.cos(angle) * 0.86 * t * len - 0.1 * t * t));
          pts.push([u, v]);
        }
        stroke(pts, R(4, 6), 150, R(0, 255), 0);
        for (let s = 0; s < 12; s++) {
          const t = 0.14 + (s / 12) * 0.82;
          const fi = t * 12;
          const idx = Math.min(11, Math.floor(fi));
          const frac = fi - idx;
          const u = pts[idx][0] + (pts[idx + 1][0] - pts[idx][0]) * frac;
          const v = pts[idx][1] + (pts[idx + 1][1] - pts[idx][1]) * frac;
          let du = pts[idx + 1][0] - pts[idx][0], dv = pts[idx + 1][1] - pts[idx][1];
          const dl = Math.hypot(du, dv) || 1;
          du /= dl;
          dv /= dl;
          const ru = R(0.042, 0.072) * (1 - t * 0.62);
          for (const side of [-1, 1]) {
            const cu = u - side * dv * ru * 0.85;
            const cv = v + side * du * ru * 0.85;
            const rot = Math.atan2(-side * du, -side * dv);
            ellipse(cu, cv, ru, ru * R(0.28, 0.4), rot, R(0.5, 0.88) * 255, R(0, 255), 0);
          }
        }
      }
    } else if (k === 3) {
      // Low leafy bush: woody stems under a dense rounded leaf mass
      for (let i = 0; i < 9; i++) {
        const midU = 0.5 + R(-0.28, 0.28);
        const topU = Math.max(0.12, Math.min(0.88, 0.5 + R(-0.38, 0.38)));
        stroke([[0.5 + R(-0.05, 0.05), 0.01], [midU, R(0.42, 0.6)], [topU, R(0.56, 0.76)]],
          R(7, 13), 130, R(0, 255), 255);
      }
      let placed = 0;
      for (let guard = 0; guard < 3600 && placed < 340; guard++) {
        const ang = R(0, Math.PI * 2);
        const rad = Math.sqrt(rng());
        const u = 0.5 + Math.cos(ang) * rad * 0.42;
        const v = 0.52 + Math.sin(ang) * rad * 0.44;
        if (u < 0.04 || u > 0.96 || v < 0.04 || v > 0.96) continue;
        const dark = rng() < 0.34;
        const r = R(0.52, 0.92) * 255 * (dark ? 0.78 : 1);
        const ru = R(0.023, 0.045);
        ellipse(u, v, ru, ru * R(0.55, 0.82), R(-Math.PI, Math.PI), r, R(0, 255),
          rng() < 0.04 ? 255 : 0);
        placed++;
      }
    } else if (k === 4) {
      // Gorse / toxo (Ulex europaeus): dense spiny dark-green stems studded with golden pea flowers
      for (let i = 0; i < 16; i++) {
        const angle = -1.05 + (i / 15) * 2.1 + R(-0.1, 0.1);
        const len = R(0.55, 0.9);
        const baseU = 0.5 + R(-0.14, 0.14);
        const pts = [];
        for (let s = 0; s <= 8; s++) {
          const t = s / 8;
          pts.push([
            Math.max(0.05, Math.min(0.95, baseU + Math.sin(angle) * 0.52 * t * len)),
            Math.max(0.04, Math.min(0.96, 0.02 + Math.cos(angle) * 0.92 * t * len - 0.08 * t * t))
          ]);
        }
        stroke(pts, R(4, 7), R(0.5, 0.78) * 255, R(0, 255), 0);
        for (let s = 1; s < 8; s++) {
          const [u, v] = pts[s];
          // short spines bristling off each stem
          for (const side of [-1, 1]) {
            if (rng() < 0.45) continue;
            stroke([[u, v], [u + side * R(0.02, 0.05), v + R(0.02, 0.05)]], R(2, 3), R(0.6, 0.9) * 255, R(0, 255), 0);
          }
          // golden flowers clustered along the stem
          if (rng() < 0.7) {
            const cu = Math.max(0.05, Math.min(0.95, u + R(-0.06, 0.06)));
            const cv = Math.max(0.05, Math.min(0.95, v + R(0.01, 0.08)));
            ellipse(cu, cv, R(0.02, 0.036), R(0.018, 0.03), R(-Math.PI, Math.PI), R(0.9, 1.0) * 255, R(0, 255), 255);
          }
        }
      }
    } else {
      // Heather / queiruga (Erica / Calluna): wiry woody stems with tiny needle leaves and pink-mauve bells
      for (let i = 0; i < 10; i++) {
        const midU = 0.5 + R(-0.26, 0.26);
        const topU = Math.max(0.1, Math.min(0.9, 0.5 + R(-0.36, 0.36)));
        stroke([[0.5 + R(-0.06, 0.06), 0.01], [midU, R(0.38, 0.58)], [topU, R(0.58, 0.84)]],
          R(4, 8), R(0.35, 0.58) * 255, R(0, 255), 255);
      }
      let placed = 0;
      for (let guard = 0; guard < 2600 && placed < 320; guard++) {
        const ang = R(0, Math.PI * 2);
        const rad = Math.sqrt(rng());
        const u = 0.5 + Math.cos(ang) * rad * 0.34;
        const v = 0.56 + Math.sin(ang) * rad * 0.4;
        if (u < 0.05 || u > 0.95 || v < 0.05 || v > 0.95) continue;
        // needle leaf sprigs (green) and small mauve flower bells (masked)
        if (rng() < 0.62) {
          const r = R(0.42, 0.72) * 255;
          const ru = R(0.018, 0.032);
          ellipse(u, v, ru, ru * R(0.28, 0.42), R(-Math.PI, Math.PI), r, R(0, 255), 0);
        } else {
          const r = R(0.78, 0.98) * 255;
          const ru = R(0.016, 0.028);
          ellipse(u, v, ru, ru * R(0.7, 1.0), R(-Math.PI, Math.PI), r, R(0, 255), 255);
        }
        placed++;
      }
    }
  }

  const data = col.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE).data;
  const mask = cov.getImageData(0, 0, ATLAS_SIZE, ATLAS_SIZE).data;
  const level0 = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  for (let i = 0; i < level0.length; i += 4) {
    level0[i] = data[i];
    level0[i + 1] = data[i + 1];
    level0[i + 2] = data[i + 2];
    level0[i + 3] = mask[i + 3];
  }
  const tex = new THREE.DataTexture(level0, ATLAS_SIZE, ATLAS_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.mipmaps = coverageMips(level0, ATLAS_SIZE, TILES);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  tex.name = 'GroundCoverAtlas';
  return tex;
}

// tile, card height (m), card width (m), crossed cards
const KIND_DEFS = [
  { tile: 0, height: 0.72, width: 0.96, cards: 3 }, // grass
  { tile: 1, height: 1.42, width: 1.0, cards: 3 }, // tall grass
  { tile: 2, height: 0.78, width: 1.18, cards: 3 }, // fern
  { tile: 3, height: 1.24, width: 1.36, cards: 3 }, // bush
  { tile: 4, height: 1.35, width: 1.42, cards: 3 }, // gorse / toxo
  { tile: 5, height: 0.95, width: 1.2, cards: 3 } // heather / queiruga
];
const KIND_NAMES = ['grass', 'tallGrass', 'fern', 'bush', 'gorse', 'heather'];
const KIND_TINTS = [
  [0x5a7f30, 0x6b9038, 0x4d7029],
  [0x6f8a3a, 0x7f9a45, 0x5f7a32],
  [0x3f6a2a, 0x4b7a31, 0x355c25],
  [0x3c6028, 0x476e2e, 0x315123],
  [0x3a5f26, 0x456b2c, 0x2f5220],
  [0x4d6a35, 0x5a783d, 0x415a2d]
];

function buildCoverGeometry(kind) {
  const { tile, height, width, cards } = KIND_DEFS[kind];
  const [ox, oy] = tileOrigin(tile);
  const u0 = (ox + GUTTER) / ATLAS_SIZE;
  const u1 = (ox + TILE - GUTTER) / ATLAS_SIZE;
  const vTop = (oy + GUTTER) / ATLAS_SIZE;
  const vBot = (oy + TILE - GUTTER) / ATLAS_SIZE;
  const pos = [], nrm = [], uv = [], cover = [], idx = [];
  const addVertex = (px, py, pz, nx, ny, nz, u, v, sway, cardRnd) => {
    pos.push(px, py, pz);
    nrm.push(nx, ny, nz);
    uv.push(u, v);
    cover.push(sway, cardRnd, 0, 0);
    return pos.length / 3 - 1;
  };
  for (let c = 0; c < cards; c++) {
    const ang = (c / cards) * Math.PI;
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const nx = -sn * 0.35, ny = 0.94, nz = cs * 0.35;
    const nl = Math.hypot(nx, ny, nz);
    const mirror = c % 2 === 1;
    const a = mirror ? u1 : u0, b = mirror ? u0 : u1;
    const hx = cs * width * 0.5, hz = sn * width * 0.5;
    const cardRnd = (c * 0.37 + 0.11) % 1;
    const base = pos.length / 3;
    addVertex(-hx, 0, -hz, nx / nl, ny / nl, nz / nl, a, vBot, 0, cardRnd);
    addVertex(hx, 0, hz, nx / nl, ny / nl, nz / nl, b, vBot, 0, cardRnd);
    addVertex(hx, height, hz, nx / nl, ny / nl, nz / nl, b, vTop, 1, cardRnd);
    addVertex(-hx, height, -hz, nx / nl, ny / nl, nz / nl, a, vTop, 1, cardRnd);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aCover', new THREE.Float32BufferAttribute(cover, 4));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

const COVER_CELL_SIZE = 160;
const COVER_DRAW_DIST = 190;

/**
 * Build the instanced low-vegetation field for `sites` from placeGroundCover(). Call `update(cameraPosition)` each
 * frame so only cells near the camera are drawn. Returns { group, material, atlas, update, stats }.
 */
function createGroundCoverField(_scene, sites) {
  const group = new THREE.Group();
  group.name = 'GroundCover';
  const atlas = createGroundCoverAtlas();
  const material = createGroundCoverMaterial(atlas);
  const baseGeos = KIND_DEFS.map((_, k) => buildCoverGeometry(k));
  const cells = new Map();
  const counts = KIND_DEFS.map(() => 0);

  for (const s of sites || []) {
    const kind = s.kind | 0;
    if (kind < 0 || kind >= KIND_DEFS.length) continue;
    const cx = Math.floor(s.x / COVER_CELL_SIZE);
    const cz = Math.floor(s.z / COVER_CELL_SIZE);
    const key = `${cx},${cz}`;
    let cell = cells.get(key);
    if (!cell) {
      cell = { cx, cz, byKind: KIND_DEFS.map(() => []) };
      cells.set(key, cell);
    }
    cell.byKind[kind].push(s);
    counts[kind]++;
  }

  const dummy = new THREE.Object3D();
  const tint = new THREE.Color();
  const cellList = [];
  for (const cell of cells.values()) {
    const cellGroup = new THREE.Group();
    cellGroup.name = `GroundCoverCell_${cell.cx},${cell.cz}`;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    for (let kind = 0; kind < KIND_DEFS.length; kind++) {
      const list = cell.byKind[kind];
      if (!list.length) continue;
      const base = baseGeos[kind];
      const geo = new THREE.BufferGeometry();
      for (const name of Object.keys(base.attributes)) geo.setAttribute(name, base.attributes[name]);
      geo.setIndex(base.index);
      geo.boundingSphere = base.boundingSphere;
      geo.boundingBox = base.boundingBox;
      const dataBuf = new Float32Array(list.length * 4);
      geo.setAttribute('aCoverData', new THREE.InstancedBufferAttribute(dataBuf, 4));
      const mesh = new THREE.InstancedMesh(geo, material, list.length);
      mesh.name = `GroundCover_${KIND_NAMES[kind]}_${cell.cx},${cell.cz}`;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      const palette = KIND_TINTS[kind];
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const scale = s.scale ?? 1;
        dummy.position.set(s.x, s.y || 0, s.z);
        dummy.rotation.set(0, s.yaw || 0, 0);
        dummy.scale.set(scale * (s.sx || 1), scale, scale * (s.sz || 1));
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        const r1 = hashPos(s.x, 1.7 + kind * 2.1, s.z);
        const r2 = hashPos(s.z, 4.4 + kind, s.x);
        tint.setHex(palette[Math.floor(r1 * 2.999)]).multiplyScalar(0.82 + r2 * 0.36);
        dataBuf[i * 4] = tint.r;
        dataBuf[i * 4 + 1] = tint.g;
        dataBuf[i * 4 + 2] = tint.b;
        dataBuf[i * 4 + 3] = hashPos(s.x + s.z, 6.3, 0.9);
        if (s.x < minX) minX = s.x;
        if (s.x > maxX) maxX = s.x;
        if (s.z < minZ) minZ = s.z;
        if (s.z > maxZ) maxZ = s.z;
        if (s.y < minY) minY = s.y;
        if (s.y > maxY) maxY = s.y;
      }
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.instanceMatrix.needsUpdate = true;
      geo.attributes.aCoverData.needsUpdate = true;
      mesh.computeBoundingSphere();
      if (mesh.boundingSphere) mesh.boundingSphere.radius += 1.4;
      cellGroup.add(mesh);
    }
    group.add(cellGroup);
    const centerX = (minX + maxX) * 0.5;
    const centerY = (minY + maxY) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;
    const radius = Math.hypot(centerX - minX, centerZ - minZ) + 1;
    cellList.push({ group: cellGroup, cx: centerX, cy: centerY, cz: centerZ, radius, visible: true });
  }

  const last = new THREE.Vector3(Infinity, Infinity, Infinity);
  const cam = new THREE.Vector3();
  function update(position) {
    cam.copy(position);
    if (cam.distanceToSquared(last) < 25) return false;
    last.copy(cam);
    let changed = false;
    const cutoff = COVER_DRAW_DIST;
    for (const cell of cellList) {
      const dx = cell.cx - cam.x, dy = cell.cy - cam.y, dz = cell.cz - cam.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) - cell.radius;
      const visible = dist <= cutoff;
      if (visible !== cell.visible) {
        cell.visible = visible;
        cell.group.visible = visible;
        changed = true;
      }
    }
    return changed;
  }

  return {
    group,
    material,
    atlas,
    update,
    stats: { sites: counts.reduce((a, b) => a + b, 0), cells: cellList.length, kinds: counts.slice() }
  };
}

export { createGroundCoverField };
