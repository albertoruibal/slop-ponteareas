import * as THREE from 'three/webgpu';

// Ponteareas has no surrounding landforms, islands or river bridges; the ground shell lives in city-grid.js.
function buildBoroughs(scene) {
  const group = new THREE.Group();
  group.name = 'Boroughs';
  scene.add(group);
  return { group, ridgeHeightAt: () => 0, landAt: () => false, colliders: [], update() {} };
}

function ridgeHeightAt() {
  return 0;
}
function boroughLandAt() {
  return false;
}

export { buildBoroughs, ridgeHeightAt, boroughLandAt };
