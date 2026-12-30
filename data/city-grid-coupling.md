# city-grid / city-config coupling memo (phase 3)

Read before writing the Ponteareas street generator.

## What `road-network.js` actually consumes

`buildRoadNetwork(sidewalks, obstacles, signalIntersections)` has two producers:

1. The grid layer: `ALL_AVENUES`, `ALL_STREETS`, `BLOCKS`, and `ISLAND_BOUNDS` / `getIslandBoundsAtZ`
   produce avenue corridors and cross-street gaps between `cityGrid.sidewalks` rectangles.
2. The centreline graph: `ROAD_GRAPH` (`GEO.roadGraph` in `js/ponteareas-geodata.js`). Shape:
   - `nodes`: flat `[x0, z0, x1, z1, ...]` in world metres.
   - `names`: street name strings.
   - `links`: `[nodeA, nodeB, nameIndex, curbToCurbWidth, travelLanes, direction, innerShapePointsFlat]`
     where `direction` is `1` for A->B traffic, `-1` for B->A, `0` for two-way, and `innerShapePointsFlat`
     contains only intermediate `[x, z]` points (link ends are the two nodes).
   - Every link becomes a directed (or paired directed) `general: true` edge. Nodes with two roads less than
     35 degrees apart are shape nodes; all other nodes are junctions with arms, stop lines, signal grouping,
     turn movements (left/straight/right), lane-to-lane Bézier connectors, and largest-strongly-connected
     component filtering.
   - The graph must therefore have **shared node ids at intersections**, not just touching polylines.

`road-network.js` only needs the graph when the grid arrays are empty; with `ALL_AVENUES = ALL_STREETS = []`,
`BLOCKS = []`, and a populated `ROAD_GRAPH`, it builds a complete drivable network from OSM centrelines.

## What `city-grid.js` must return

`main.js` consumes `buildCityGrid(scene)` as:
`{ group, sidewalks, footprints, highwayLanes, colliders, roadPaint }`.
- `sidewalks`: rectangles used to bound grid corridors and pedestrian walkability. For centreline-only
  Ponteareas, `[]` is valid; the graph ignores sidewalk rectangles for `general` edges.
- `footprints`: ground obstacles (plazas/medians) for traffic; can be `[]` unless plazas are modelled.
- `highwayLanes`: lanes for `createHighwayTraffic`; `[]` is valid.
- `roadPaint`: shared `createRoadPaintChunkBuilder`, or `null` (then `buildRoadPaint` creates its own).
- `group`: visible road surfaces, ground, water, sidewalks. The original `city-grid.js` built grid-specific
  blocks/parks/piers from `GEO`; the Ponteareas version renders OSM road ribbons, ground and water directly
  from generated geodata.

`buildings.js` also imports `pavedPlazaRects`, `parkTreeSites`, `sidewalkBlocks` from `city-grid.js`;
all may stay empty arrays.

## What traffic / pedestrians / road paint / map consume

- `traffic.js` builds vehicles from `network.edges` / `network.nodes` and `signalIntersections` from
  `street-details.js`; unsignalised junctions work via right-of-way groups.
- `pedestrian-routes.js` lays two sidewalk lines at `half + 1.7 m` and `half + 2.8 m` from every graph edge,
  but only if `blockAt(a) === blockAt(b)` and `walkable()` is clear along the sidewalk. It also reads
  `block.poly` in `cornerClear()`. With OSM blocks absent, `city-config.js` must provide a synthetic
  sidewalk-band block (all road-edge bands share one open block) so tracks exist and corners connect; the
  synthetic block is marked `open` so `cornerClear()` does not enforce the 4 m edge distance from the old
  block polygons.
- `road-paint.js` reads `network.paintEdges` and emits lane lines, centre lines, stop bars and crosswalks.
- `city-map.js` reads `ROADS`, `BLOCKS`, `LANDMARKS`, `ISLAND_BOUNDS`, `getIslandBoundsAtZ` and
  `WORLD_OUTLINE` (the Ponteareas world outline) plus `allBlocks` building footprints.

## Decision

Use option 6a: all selected OSM highways become a single `ROAD_GRAPH` with merged intersection nodes and
widths from `width`/`lanes` tags or class defaults. `ALL_AVENUES`/`ALL_STREETS` remain empty until/unless a
grid layer is needed. No grid assumptions are carried into the Ponteareas generator.
