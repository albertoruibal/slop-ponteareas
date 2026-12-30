import * as THREE from 'three/webgpu';
import { LANDMARK_SITES, terrainHeightAt } from './city-config.js';
import { createParkWallMaterial } from './tsl-materials.js';
import { batchStaticGroupMeshes } from './batching.js';

let bryantParkLawn;

// Hand-modelled Ponteareas landmarks on their real OpenStreetMap footprints (js/city-config.js LANDMARK_SITES).
// Each model is authored in the site's local frame (x along the footprint's long axis, z across it) and fitted to the
// site centre, long-axis angle and terrain datum; the site ring is also the collision polygon and map outline.

const FOUNDATION_DEPTH = 4;

function createMaterials() {
  return {
    stone: createParkWallMaterial(),
    trim: new THREE.MeshStandardNodeMaterial({ color: 0xc9c1b0, roughness: 0.78, metalness: 0.04 }),
    darkTrim: new THREE.MeshStandardNodeMaterial({ color: 0x8f8778, roughness: 0.82, metalness: 0.04 }),
    slate: new THREE.MeshStandardNodeMaterial({ color: 0x4c535e, roughness: 0.72, metalness: 0.12 }),
    tile: new THREE.MeshStandardNodeMaterial({ color: 0x9a583a, roughness: 0.84, metalness: 0.02 }),
    glass: new THREE.MeshStandardNodeMaterial({ color: 0x172532, roughness: 0.22, metalness: 0.45 }),
    wood: new THREE.MeshStandardNodeMaterial({ color: 0x4a3425, roughness: 0.82, metalness: 0.02 }),
    metal: new THREE.MeshStandardNodeMaterial({ color: 0x8a9097, roughness: 0.48, metalness: 0.55 }),
    roofMetal: new THREE.MeshStandardNodeMaterial({ color: 0x5b6873, roughness: 0.52, metalness: 0.45 }),
    concrete: new THREE.MeshStandardNodeMaterial({ color: 0xb9b4a8, roughness: 0.84, metalness: 0.02 }),
    dark: new THREE.MeshStandardNodeMaterial({ color: 0x12171c, roughness: 0.5, metalness: 0.2 }),
    bronze: new THREE.MeshStandardNodeMaterial({ color: 0x9a7b3e, roughness: 0.36, metalness: 0.78 }),
    clockFace: new THREE.MeshStandardNodeMaterial({ color: 0xf1ecdf, roughness: 0.6, metalness: 0.05 })
  };
}

function addBox(group, material, x, y, z, w, h, d, ry = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y + h * 0.5, z);
  if (ry) mesh.rotation.y = ry;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function addCylinder(group, material, x, y, z, radius, h, segments = 12, rx = 0, ry = 0, rz = 0) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, h, segments), material);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

// Rectangular gable roof: ridge along local x (or z when alongZ is set), eaves at y, rise at the ridge.
function gableGeometry(length, width, rise, alongZ = false) {
  const l = length * 0.5, w = width * 0.5;
  const p = alongZ
    ? [
        [-w, 0, -l], [w, 0, -l], [w, 0, l], [-w, 0, l], [0, rise, -l], [0, rise, l]
      ]
    : [
        [-l, 0, -w], [l, 0, -w], [l, 0, w], [-l, 0, w], [-l, rise, 0], [l, rise, 0]
      ];
  const [b0, b1, b2, b3, r0, r1] = p;
  // Outward-facing counter-clockwise triangles: both slopes and gable ends face away from the walls, and the
  // downward-facing underside sits on the wall top rather than as an up-facing, coplanar duplicate of it.
  const tris = alongZ
    ? [
        [b0, b3, r1], [b0, r1, r0], [b1, r1, b2], [b1, r0, r1], [b0, r0, b1], [b2, r1, b3],
        [b0, b2, b3], [b0, b1, b2]
      ]
    : [
        [b0, r1, b1], [b0, r0, r1], [b2, r0, b3], [b2, r1, r0], [b0, b3, r0], [b1, r1, b2],
        [b0, b2, b3], [b0, b1, b2]
      ];
  const positions = new Float32Array(tris.length * 9);
  const uvs = new Float32Array(tris.length * 6);
  tris.forEach((tri, i) => {
    tri.forEach((q, k) => {
      positions[i * 9 + k * 3] = q[0];
      positions[i * 9 + k * 3 + 1] = q[1];
      positions[i * 9 + k * 3 + 2] = q[2];
      uvs[i * 6 + k * 2] = (q[0] + q[2]) * 0.25;
      uvs[i * 6 + k * 2 + 1] = q[1] * 0.25;
    });
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

function addGableRoof(group, material, x, y, z, length, width, rise, alongZ = false) {
  const mesh = new THREE.Mesh(gableGeometry(length, width, rise, alongZ), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

// Hipped roof (square pyramid stretched to the footprint), eaves at y. Open underside: the closed cone's base would be
// coplanar with the wall top it sits on.
function addHipRoof(group, material, x, y, z, width, depth, rise) {
  const geometry = new THREE.ConeGeometry(1, 1, 4, 1, true);
  geometry.rotateY(Math.PI / 4);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.scale.set(width * Math.SQRT1_2, rise, depth * Math.SQRT1_2);
  mesh.position.set(x, y + rise * 0.5, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function addFoundation(group, materials, x, z, w, d) {
  addBox(group, materials.stone, x, -FOUNDATION_DEPTH, z, w, FOUNDATION_DEPTH + 0.3, d);
}

function addWindow(group, materials, x, y, z, w, h, facing = 'z') {
  // Dark glazing slightly proud of the wall with a stone surround behind it.
  const alongX = facing === 'x';
  const sw = alongX ? 0.12 : w, sd = alongX ? w : 0.12;
  addBox(group, materials.trim, x, y, z, sw + (alongX ? 0.02 : 0.24), h + 0.36, sd + (alongX ? 0.24 : 0.02));
  addBox(group, materials.glass, x, y + 0.16, z, sw, h, sd, 0);
  // Cross mullion
  addBox(group, materials.darkTrim, x, y + h * 0.62, z, alongX ? 0.14 : 0.06, 0.08, alongX ? 0.06 : 0.14);
}

function addButtress(group, materials, x, z, ry, h = 8, d = 1.1) {
  const mesh = addBox(group, materials.trim, x, 0, z, 0.8, h, d);
  mesh.rotation.y = ry;
  return mesh;
}

function addCross(group, materials, x, y, z) {
  addBox(group, materials.trim, x, y, z, 0.16, 2.4, 0.16);
  addBox(group, materials.trim, x, y + 1.15, z, 1.15, 0.16, 0.16);
}

function addBellGable(group, materials, x, y, z, width, height, facing = 'x') {
  const alongX = facing === 'x';
  addBox(group, materials.stone, x, y, z, alongX ? 0.8 : width, height, alongX ? width : 0.8);
  // Bell opening and bell
  addBox(group, materials.dark, x, y + height - 2.2, z, alongX ? 0.86 : 1.15, 1.7, alongX ? 1.15 : 0.86);
  addCylinder(group, materials.bronze, x, y + height - 1.45, z, 0.42, 0.85, 8);
  addBox(group, materials.trim, x, y + height + 0.15, z, alongX ? 1.1 : width + 0.4, 0.3, alongX ? width + 0.4 : 1.1);
  addCross(group, materials, x, y + height + 0.5, z);
}

// --- Igrexa de San Miguel de Ponteareas ------------------------------------------------------------
function buildSanMiguel(group, m) {
  // Main nave (west end to crossing), crossing/transept and east apse, with a tall bell tower at the east end.
  addFoundation(group, m, -7.6, 1.45, 18.4, 12.7);
  addBox(group, m.stone, -7.6, 0, 1.45, 18.2, 10.2, 12.5);
  addGableRoof(group, m.slate, -7.6, 10.2, 1.45, 18.6, 13.1, 4.3);
  addBox(group, m.darkTrim, -7.6, 9.8, 1.45, 18.35, 0.35, 12.65);
  addBox(group, m.stone, -7.6, 0, 1.45, 18.4, 1.1, 12.9);

  // Crossing / transept
  addFoundation(group, m, 7.95, 1.3, 13.3, 19.8);
  addBox(group, m.stone, 7.95, 0, 1.3, 13.1, 12.6, 19.6);
  addGableRoof(group, m.slate, 7.95, 12.6, 1.3, 13.5, 20.2, 4.8, true);
  addBox(group, m.darkTrim, 7.95, 12.2, 1.3, 13.35, 0.35, 19.85);

  // East apse
  addFoundation(group, m, 15.4, 3.0, 3.6, 7.4);
  addBox(group, m.stone, 15.4, 0, 3.0, 3.4, 10.4, 7.2);
  addHipRoof(group, m.slate, 15.4, 10.4, 3.0, 4.0, 7.8, 2.7);

  // West front: portal, rose window and gable
  addBox(group, m.darkTrim, -16.68, 0, 1.45, 0.5, 5.3, 4.4);
  addBox(group, m.wood, -16.78, 0, 1.45, 0.42, 4.5, 3.1);
  addCylinder(group, m.trim, -16.86, 4.9, 1.45, 1.2, 0.4, 16, 0, 0, Math.PI / 2);
  addCylinder(group, m.wood, -16.9, 4.9, 1.45, 0.98, 0.44, 16, 0, 0, Math.PI / 2);
  addCylinder(group, m.trim, -16.83, 8.1, 1.45, 2.35, 0.4, 20, 0, 0, Math.PI / 2);
  addCylinder(group, m.glass, -16.9, 8.1, 1.45, 1.95, 0.44, 20, 0, 0, Math.PI / 2);
  addBox(group, m.trim, -16.95, 7.6, 1.45, 0.16, 0.16, 3.7);
  addBox(group, m.trim, -16.95, 8.1, 1.45, 0.16, 3.7, 0.16);

  // Nave side windows and buttresses
  for (const side of [-1, 1]) {
    const zWall = 1.45 + side * 6.32;
    for (const x of [-13.5, -9.6, -5.7, -1.8]) {
      addWindow(group, m, x, 4.9, zWall, 1.25, 4.6, 'z');
      addBox(group, m.darkTrim, x, 0, zWall + side * 0.12, 1.5, 0.35, 0.3);
    }
    for (let x = -15.5; x <= -0.5; x += 3.1) {
      addButtress(group, m, x, 1.45 + side * 6.55, 0, 8.4, 1.15);
    }
  }
  // Clerestory windows above the nave
  for (const side of [-1, 1]) {
    const zWall = 1.45 + side * 6.32;
    for (const x of [-11.5, -7.6, -3.7]) {
      addWindow(group, m, x, 7.9, zWall, 0.95, 1.5, 'z');
    }
  }
  // Transept windows (facing ±z) and gable rose
  for (const side of [-1, 1]) {
    addWindow(group, m, 8.4, 6.5, 1.3 + side * 9.85, 2.0, 5.2, 'z');
  }
  // Bell tower: shaft, belt courses, belfry openings, pyramid roof, cross
  const towerX = 14.2, towerZ = -2.4, towerW = 5.4, towerH = 23.2;
  addFoundation(group, m, towerX, towerZ, towerW + 0.4, towerW + 0.4);
  addBox(group, m.stone, towerX, 0, towerZ, towerW, towerH, towerW);
  for (const beltY of [12.6, 17.4, 22.6]) {
    addBox(group, m.darkTrim, towerX, beltY, towerZ, towerW + 0.36, 0.38, towerW + 0.36);
  }
  for (const [dx, dz, ry] of [[towerW / 2 + 0.03, 0, Math.PI / 2], [-towerW / 2 - 0.03, 0, Math.PI / 2], [0, towerW / 2 + 0.03, 0], [0, -towerW / 2 - 0.03, 0]]) {
    addWindow(group, m, towerX + dx, 18.6, towerZ + dz, 1.7, 3.6, Math.abs(dx) > 0.1 ? 'x' : 'z');
    addCylinder(group, m.bronze, towerX + dx * 0.7, 19.6, towerZ + dz * 0.7, 0.45, 0.9, 8);
  }
  addHipRoof(group, m.slate, towerX, towerH, towerZ, towerW + 0.8, towerW + 0.8, 3.4);
  addCross(group, m, towerX, towerH + 3.5, towerZ);
}

// --- Concello de Ponteareas -----------------------------------------------------------------------
function buildConcello(group, m) {
  const bodyW = 28.0, bodyD = 17.0, bodyH = 10.2;
  addFoundation(group, m, 0, 0.4, bodyW + 0.6, bodyD + 0.6);
  addBox(group, m.stone, 0, 0, 0.4, bodyW, bodyH, bodyD);
  addBox(group, m.trim, 0, 0, 0.4, bodyW + 0.5, 1.25, bodyD + 0.5);
  addGableRoof(group, m.slate, 0, bodyH, 0.4, bodyW + 0.8, bodyD + 0.9, 3.0);
  addBox(group, m.darkTrim, 0, bodyH - 0.36, 0.4, bodyW + 0.3, 0.34, bodyD + 0.3);

  // Front arcade on the -z long facade: columns, recessed wall, entablature and balcony
  addBox(group, m.dark, 0, 0.35, -bodyD / 2 + 0.85, bodyW - 4.0, 4.1, 0.35);
  for (let x = -12.4; x <= 12.4; x += 3.54) {
    addBox(group, m.trim, x, 0, -bodyD / 2 - 0.35, 0.72, 4.3, 0.72);
  }
  addBox(group, m.trim, 0, 4.25, -bodyD / 2 - 0.35, bodyW - 1.6, 0.55, 1.15);
  addBox(group, m.trim, 0, 5.25, -bodyD / 2 - 0.3, bodyW - 1.6, 0.18, 0.95);
  for (let x = -13.2; x <= 13.2; x += 1.32) {
    addBox(group, m.trim, x, 4.8, -bodyD / 2 - 0.82, 0.16, 0.65, 0.16);
  }
  // Upper-floor windows around the building
  for (const x of [-11.5, -8.3, -5.1, 5.1, 8.3, 11.5]) {
    addWindow(group, m, x, 6.7, -bodyD / 2 - 0.02, 1.5, 2.5, 'z');
  }
  for (const x of [-11.5, -8.3, -5.1, -1.7, 1.7, 5.1, 8.3, 11.5]) {
    addWindow(group, m, x, 6.7, bodyD / 2 + 0.66, 1.5, 2.5, 'z');
  }
  for (const z of [-4.4, 0.4, 5.2]) {
    addWindow(group, m, -bodyW / 2 - 0.02, 6.7, z, 1.5, 2.5, 'x');
    addWindow(group, m, bodyW / 2 + 0.02, 6.7, z, 1.5, 2.5, 'x');
  }
  // West end entrance
  addBox(group, m.darkTrim, -bodyW / 2 - 0.04, 0, 0.4, 0.4, 4.4, 3.4);
  addBox(group, m.wood, -bodyW / 2 - 0.16, 0, 0.4, 0.38, 3.5, 2.2);

  // Central clock tower on the front facade
  const towerX = 0, towerZ = -bodyD / 2 + 1.6, towerW = 6.4, towerH = 18.2;
  addBox(group, m.stone, towerX, 0, towerZ, towerW, towerH, 5.4);
  addBox(group, m.trim, towerX, 4.9, towerZ - 0.14, towerW + 0.3, 0.5, 5.7);
  addBox(group, m.trim, towerX, towerH - 0.45, towerZ, towerW + 0.36, 0.45, 5.76);
  addHipRoof(group, m.slate, towerX, towerH, towerZ, towerW + 0.9, 5.9, 2.9);
  addCross(group, m, towerX, towerH + 3.0, towerZ);
  addCylinder(group, m.trim, towerX, 14.0, towerZ - 2.76, 2.15, 0.34, 20, Math.PI / 2);
  addCylinder(group, m.clockFace, towerX, 14.0, towerZ - 2.92, 1.82, 0.34, 20, Math.PI / 2);
  addBox(group, m.dark, towerX, 14.9, towerZ - 3.14, 0.16, 1.15, 0.08);
  addBox(group, m.dark, towerX + 0.45, 14.0, towerZ - 3.14, 0.95, 0.16, 0.08);
  addBox(group, m.dark, towerX, 0, towerZ - 2.72, 1.5, 3.2, 0.12);
  addCylinder(group, m.bronze, towerX, 17.0, towerZ, 0.52, 1.0, 8);
}

// --- Pazo dos Sarmiento ---------------------------------------------------------------------------
function buildPazo(group, m) {
  // West/central block
  addFoundation(group, m, -2.0, 7.0, 18.4, 10.4);
  addBox(group, m.stone, -2.0, 0, 7.0, 18.0, 9.2, 10.0);
  addHipRoof(group, m.tile, -2.0, 9.2, 7.0, 19.2, 11.2, 3.0);
  // East block and south wing
  addFoundation(group, m, 9.5, 4.0, 10.4, 16.4);
  addBox(group, m.stone, 9.5, 0, 4.0, 10.0, 9.2, 16.0);
  addHipRoof(group, m.tile, 9.5, 9.2, 4.0, 11.0, 17.2, 3.0);
  addFoundation(group, m, 11.5, -6.5, 5.4, 9.4);
  addBox(group, m.stone, 11.5, 0, -6.5, 5.0, 8.4, 9.0);
  addHipRoof(group, m.tile, 11.5, 8.4, -6.5, 5.8, 9.8, 2.3);

  // Corner towers with crenellated parapets and tile caps
  const towers = [
    [-8.5, 8.4, 6.0, 15.6], [11.4, 9.2, 6.0, 14.4], [11.5, -8.6, 4.2, 17.0]
  ];
  for (const [tx, tz, tw, th] of towers) {
    addBox(group, m.stone, tx, 0, tz, tw, th, tw);
    addBox(group, m.trim, tx, th - 0.35, tz, tw + 0.42, 0.42, tw + 0.42);
    addHipRoof(group, m.tile, tx, th, tz, tw, tw, 2.7);
    // Crenellation merlons around the tower top
    const half = tw / 2 - 0.2;
    for (let k = -half; k <= half + 0.01; k += 1.4) {
      for (const [cx, cz] of [[k, half], [k, -half], [half, k], [-half, k]]) {
        addBox(group, m.stone, tx + cx, th - 0.95, tz + cz, 0.62, 0.7, 0.62);
      }
    }
    for (const [dx, dz, facing] of [[0, tw / 2 + 0.03, 'z'], [0, -tw / 2 - 0.03, 'z']]) {
      addWindow(group, m, tx + dx, th - 6.4, tz + dz, 1.05, 2.2, facing);
    }
  }
  // Main gate on the front (-z) of the west/central block and a second gate in the east block
  addBox(group, m.darkTrim, -2.0, 0, 2.12, 5.2, 5.3, 0.5);
  addCylinder(group, m.darkTrim, -2.0, 5.0, 2.12, 1.0, 0.5, 14, 0, 0, Math.PI / 2);
  addBox(group, m.wood, -2.0, 0, 1.98, 3.4, 4.4, 0.42);
  addCylinder(group, m.wood, -2.0, 4.2, 1.98, 1.7, 0.42, 14, 0, 0, Math.PI / 2);
  addBox(group, m.darkTrim, 9.5, 0, -4.12, 3.4, 4.2, 0.45);
  addBox(group, m.wood, 9.5, 0, -4.24, 2.2, 3.5, 0.42);
  // Windows on the blocks
  for (const x of [-8.5, -5.5, 1.5, 4.5]) {
    addWindow(group, m, x, 3.2, 12.02, 1.35, 2.5, 'z');
    addWindow(group, m, x, 6.2, 12.02, 1.35, 2.2, 'z');
  }
  for (const z of [-1.5, 2.0, 6.0, 10.0]) {
    addWindow(group, m, 14.52, 3.2, z, 1.3, 2.4, 'x');
    addWindow(group, m, 14.52, 6.2, z, 1.3, 2.1, 'x');
  }
  for (const x of [9.8, 13.0]) {
    addWindow(group, m, x, 3.0, -11.02, 1.2, 2.3, 'z');
  }
  // Low garden wall wing remnants
  addBox(group, m.stone, -12.5, 0, 4.0, 1.6, 3.0, 4.0);
  addBox(group, m.tile, -12.5, 3.0, 4.0, 1.9, 0.3, 4.4);
}

// --- Chapels --------------------------------------------------------------------------------------
function buildChapel(group, m, { width, depth, wallH, roofRise, towerH }) {
  addFoundation(group, m, 0, 0, width + 0.4, depth + 0.4);
  addBox(group, m.stone, 0, 0, 0, width, wallH, depth);
  addBox(group, m.darkTrim, 0, wallH - 0.28, 0, width + 0.2, 0.3, depth + 0.2);
  addGableRoof(group, m.tile, 0, wallH, 0, width + 0.5, depth + 0.7, roofRise);
  // West end portal and small rose
  addBox(group, m.darkTrim, -width / 2 - 0.03, 0, 0, 0.36, 3.3, 2.4);
  addBox(group, m.wood, -width / 2 - 0.15, 0, 0, 0.32, 2.65, 1.55);
  addCylinder(group, m.trim, -width / 2 - 0.12, wallH - 1.8, 0, 0.8, 0.3, 14, 0, 0, Math.PI / 2);
  addCylinder(group, m.glass, -width / 2 - 0.22, wallH - 1.8, 0, 0.58, 0.32, 14, 0, 0, Math.PI / 2);
  // Side windows
  for (const side of [-1, 1]) {
    const zWall = side * (depth / 2 + 0.02);
    for (const x of [-width * 0.24, width * 0.22]) {
      addWindow(group, m, x, wallH * 0.42, zWall, 0.85, Math.max(1.6, wallH * 0.42), 'z');
    }
  }
  addBellGable(group, m, -width / 2 + 0.35, wallH, 0, Math.min(3.2, depth * 0.38), towerH - wallH);
}

function buildRemedios(group, m) {
  buildChapel(group, m, { width: 13.2, depth: 8.0, wallH: 6.4, roofRise: 3.1, towerH: 11.6 });
}

function buildSanRoque(group, m) {
  buildChapel(group, m, { width: 5.8, depth: 5.4, wallH: 4.6, roofRise: 2.4, towerH: 9.0 });
}

// --- Auditorio Reveriano Soutullo ----------------------------------------------------------------
function buildAuditorio(group, m) {
  addFoundation(group, m, -23.0, 0, 11.6, 20.4);
  addFoundation(group, m, -2.5, 0, 29.4, 22.4);
  addFoundation(group, m, 20.0, 0, 15.4, 17.4);
  // Stage tower
  addBox(group, m.concrete, -23.0, 0, 0, 11.2, 16.0, 20.0);
  addBox(group, m.darkTrim, -23.0, 16.0, 0, 11.8, 0.5, 20.6);
  addBox(group, m.glass, -23.0, 6.0, 10.02, 3.2, 6.0, 0.12);
  addBox(group, m.glass, -17.36, 6.0, 0, 0.12, 6.0, 4.0);
  // Main hall with a shallow stepped roof and clerestory
  addBox(group, m.concrete, -2.5, 0, 0, 29.0, 9.8, 22.0);
  addBox(group, m.glass, -2.5, 8.4, 11.02, 26.0, 1.0, 0.14);
  addBox(group, m.glass, -2.5, 8.4, -11.02, 26.0, 1.0, 0.14);
  addBox(group, m.roofMetal, -2.5, 9.8, 0, 29.6, 0.5, 22.6);
  addBox(group, m.roofMetal, -3.6, 10.3, 0, 25.6, 0.45, 18.8);
  // Glass foyer, canopy and entrance
  addBox(group, m.concrete, 20.0, 0, 0, 15.0, 8.2, 17.0);
  addBox(group, m.glass, 27.56, 0.8, 0, 0.16, 6.4, 14.6);
  addBox(group, m.glass, 20.0, 0.8, -8.56, 12.6, 6.4, 0.16);
  addBox(group, m.darkTrim, 27.66, 0, 0, 0.22, 3.6, 5.2);
  addBox(group, m.metal, 24.0, 8.2, 0, 9.0, 0.35, 19.4);
  for (const z of [-6.0, 6.0]) {
    addBox(group, m.metal, 28.6, 0, z, 0.35, 8.2, 0.35);
  }
  // Vertical concrete fins on the stage tower
  for (let x = -27.6; x <= -18.4; x += 2.3) {
    addBox(group, m.darkTrim, x, 0, 10.12, 0.45, 14.0, 0.35);
  }
}

// --- MercaTea -------------------------------------------------------------------------------------
function buildMercaTea(group, m) {
  addFoundation(group, m, 0, 0.5, 50.4, 26.4);
  addBox(group, m.trim, 0, 0, 0.5, 50.0, 1.1, 26.0);
  addBox(group, m.metal, 0, 1.1, 0.5, 50.0, 7.3, 26.0);
  addGableRoof(group, m.roofMetal, 0, 8.4, 0.5, 50.6, 27.2, 2.6);
  addBox(group, m.glass, 0, 7.2, 13.56, 48.0, 0.9, 0.14);
  addBox(group, m.glass, 0, 7.2, -12.56, 48.0, 0.9, 0.14);
  // East wing and glazed market entrance
  addFoundation(group, m, 24.0, -8.0, 5.4, 7.4);
  addBox(group, m.metal, 24.0, 0, -8.0, 5.0, 7.0, 7.0);
  addHipRoof(group, m.roofMetal, 24.0, 7.0, -8.0, 5.5, 7.5, 1.4);
  addBox(group, m.glass, 24.0, 0.8, -11.56, 4.2, 5.6, 0.16);
  addBox(group, m.darkTrim, 24.0, 0, -11.66, 0.22, 3.2, 3.8);
  // Canopy and entrance columns on the west/central front
  addBox(group, m.roofMetal, -6.0, 7.3, -13.6, 16.0, 0.32, 2.8);
  for (const x of [-13.0, -6.0, 1.0]) {
    addBox(group, m.metal, x, 0, -14.6, 0.32, 7.2, 0.32);
  }
  addBox(group, m.glass, -6.0, 0.8, -12.56, 12.0, 5.4, 0.16);
  addBox(group, m.darkTrim, -6.0, 0, -12.66, 4.0, 3.3, 0.2);
}

// --- Biblioteca Municipal de Ponteareas ----------------------------------------------------------
function buildBiblioteca(group, m) {
  addFoundation(group, m, 0, 0, 17.8, 11.2);
  addBox(group, m.stone, 0, 0, 0, 17.5, 9.5, 11.0);
  addGableRoof(group, m.slate, 0, 9.5, 0, 18.0, 11.6, 1.9);
  addBox(group, m.darkTrim, 0, 9.15, 0, 17.7, 0.3, 11.2);
  // Glazed reading-room band and entrance on the front
  addBox(group, m.trim, 0, 4.35, -5.54, 15.8, 0.36, 0.6);
  addBox(group, m.glass, 0, 4.7, -5.52, 14.6, 2.7, 0.16);
  for (const x of [-7.2, -3.6, 0, 3.6, 7.2]) {
    addBox(group, m.trim, x, 4.7, -5.62, 0.35, 2.9, 0.55);
  }
  addBox(group, m.darkTrim, 0, 0, -5.55, 3.0, 3.2, 0.24);
  addBox(group, m.wood, 0, 0, -5.66, 2.1, 2.7, 0.2);
  addBox(group, m.trim, 0, 3.42, -6.15, 7.6, 0.24, 1.5);
  // Upper windows on the front and rear
  for (const x of [-6.0, -2.0, 2.0, 6.0]) {
    addWindow(group, m, x, 6.1, -5.52, 1.6, 1.9, 'z');
    addWindow(group, m, x, 6.1, 5.52, 1.6, 1.9, 'z');
  }
  for (const z of [-2.6, 2.6]) {
    addWindow(group, m, -8.77, 6.1, z, 1.4, 1.9, 'x');
    addWindow(group, m, 8.77, 6.1, z, 1.4, 1.9, 'x');
  }
}

const BUILDERS = {
  'Igrexa de San Miguel de Ponteareas': buildSanMiguel,
  'Concello de Ponteareas': buildConcello,
  'Pazo dos Sarmiento': buildPazo,
  'Capela dos Remedios': buildRemedios,
  'Capela de San Roque': buildSanRoque,
  'Auditorio Reveriano Soutullo': buildAuditorio,
  'MercaTea': buildMercaTea,
  'Biblioteca Municipal de Ponteareas': buildBiblioteca
};

function ringBounds(ring) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minZ, maxZ };
}

function siteGround(site) {
  let ground = terrainHeightAt(site.x, site.z);
  const points = [...site.ring, { x: site.x, z: site.z }];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    for (const t of [0, 0.5]) {
      const h = terrainHeightAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
      if (Number.isFinite(h)) ground = Math.max(ground, h);
    }
  }
  return Number.isFinite(ground) ? ground : 0;
}

function buildLandmarks(scene) {
  const group = new THREE.Group();
  group.name = 'PonteareasLandmarks';
  const colliders = [];
  const materials = createMaterials();

  for (const [name, site] of Object.entries(LANDMARK_SITES)) {
    if (site.type === 'bridge') continue;
    const build = BUILDERS[name];
    if (!build || !site.ring?.length) continue;
    const baseY = siteGround(site);
    const landmark = new THREE.Group();
    landmark.name = name;
    landmark.position.set(site.x, baseY, site.z);
    landmark.rotation.y = -(site.angle ?? 0);
    build(landmark, materials);
    group.add(landmark);

    const bounds = ringBounds(site.ring);
    colliders.push({
      ...bounds,
      minY: baseY - FOUNDATION_DEPTH,
      maxY: baseY + (site.height ?? 15),
      polygon: { outer: site.ring, holes: [] },
      landmark: name
    });
  }

  // One merged mesh per shared material keeps the whole landmark set to a handful of draw calls.
  batchStaticGroupMeshes(group);
  if (scene) scene.add(group);
  return { group, colliders };
}

export { buildLandmarks, bryantParkLawn };
