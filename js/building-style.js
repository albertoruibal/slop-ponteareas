// Pure style inference from the Cadastre attributes (currentUse, conditionOfConstruction, official floor area,
// dwellings/units and part floor counts) and the sampled PNOA roof class. Kept free of three.js so it is unit-testable.

// Bucket indices match the masonry facade materials array in buildings.js (no glass curtain walls here).
const FACADE_STYLES = {
  limestone: 0,   // warm granite / whitewashed townhouses
  brick: 1,       // terracotta and ochre render
  granite: 2,     // Galician granite and whitewashed plaster (rural houses, chapels and civic stone)
  utilitarian: 3  // industrial / retail concrete with wide glazing
};

// `year` is the Cadastre construction decade, `use` and `condition` the mapped Cadastre codes, `dwellings`/`units`
// the Cadastre counts, `floors` the tallest part's storey count and `tone` a per-building random 0..1.
export function facadeStyleFor({
  year = 0, use = 'unknown', condition = 'unknown',
  dwellings = 0, units = 0, floors = 0, tone = 0.5
} = {}) {
  const style = FACADE_STYLES;
  const preWar = year > 0 && year < 1945;
  const midCentury = year >= 1945 && year < 1980;
  const modern = year >= 1980;
  const dense = dwellings >= 4 || units >= 4 || floors >= 4;
  const singleFamily = dwellings <= 1 && units <= 1 && floors <= 3;

  // Declined and ruined buildings fall back to weathered masonry.
  if (condition === 'ruin' || condition === 'declined') {
    if (use === 'agriculture' || singleFamily) return style.granite;
    return tone < 0.5 ? style.brick : style.limestone;
  }
  if (use === 'agriculture') {
    return modern && floors >= 2 ? style.utilitarian : style.granite;
  }
  if (use === 'industrial') {
    return modern && dense && tone > 0.6 ? style.limestone : style.utilitarian;
  }
  if (use === 'retail' || use === 'office') {
    if (modern && dense) return tone < 0.5 ? style.utilitarian : style.limestone;
    return tone < 0.5 ? style.limestone : style.brick;
  }
  if (use === 'publicServices') {
    if (modern && dense) return tone < 0.5 ? style.utilitarian : style.limestone;
    return tone < 0.5 ? style.limestone : style.granite;
  }

  // Residential (or unknown use, still classified from the Cadastre dwellings/units/floors counts).
  if (modern) {
    if (dense || floors >= 8) return tone < 0.55 ? style.utilitarian : style.limestone;
    return tone < 0.55 ? style.granite : style.utilitarian;
  }
  if (preWar) {
    if (singleFamily) return tone < 0.55 ? style.granite : (tone < 0.85 ? style.brick : style.limestone);
    if (dense) return tone < 0.6 ? style.brick : style.limestone;
    return tone < 0.5 ? style.limestone : style.brick;
  }
  if (midCentury) {
    if (dense) return tone < 0.5 ? style.brick : style.limestone;
    return tone < 0.4 ? style.utilitarian : (tone < 0.75 ? style.brick : style.granite);
  }
  return dense ? style.brick : (tone < 0.5 ? style.limestone : style.granite);
}

// Weathering amount (0..1) fed to the facade shader from the Cadastre condition of construction.
export function weatherFor(condition = 'unknown') {
  if (condition === 'ruin') return 1;
  if (condition === 'declined') return 0.55;
  return 0;
}

// Whether a building (or one of its Cadastre volumes) gets a pitched tile/slate roof. The PNOA roof class
// (`ROOF_CLASSES`: unknown, tile, slate, flat, green) is the main signal; stepped part volumes only pitch when
// the orthophoto explicitly shows tile or slate. Ruins and industrial sheds stay flat, while Galician rural houses
// and outbuildings (`agriculture`) keep their tile roofs when the orthophoto shows them.
export function wantsPitchedRoof({
  roofClass = 0, use = 'unknown', condition = 'unknown', fromParts = false,
  height = 0, area = 0, maxHeight = 24, maxArea = 1200
} = {}) {
  if (condition === 'ruin') return false;
  if (roofClass === 3 || roofClass === 4) return false; // sampled flat or green roof
  if (fromParts && roofClass !== 1 && roofClass !== 2) return false;
  if (use === 'industrial') return false;
  if (!(height > 0) || height > maxHeight) return false;
  if (!(area > 0) || area > maxArea) return false;
  return true;
}

export { FACADE_STYLES };
