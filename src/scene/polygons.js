import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  counterClockwise,
  creaseRuns,
  densify,
  fillPoints,
  mirrored,
  pieces,
  rectangle,
  STATION,
} from "./outline.js";
import { triangulate } from "./triangulate.js";

/**
 * Flat-shaded geometry built polygon by polygon (the traffic: scene/sedan.js, scene/van.js,
 * scene/carParts.js, scene/decals.js; the Bolones' fuel cap; the dents' normals): each triangle
 * knows the polygon it belongs to, so lines are drawn along the polygons' outlines
 * (`userData.polygons`, as core/fbx.js), not along every triangle.
 *
 * @typedef {import("./outline.js").Point} Point
 * @typedef {import("./trafficModels.js").Mark} Mark
 * @typedef {{ geometry: THREE.BufferGeometry, polygon: number[], even?: boolean }} Part non-indexed
 *   geometry (position, normal) and the polygon of each triangle, numbered within the part; even:
 *   shaded as if flat, each polygon (evenNormals())
 */

/** Lamps and marks sit this far off the body, so they draw their own outline, metres. */
export const OFFSET = 0.005;

/** How far the glass sits in behind the pillars and frames, metres. */
const RECESS = 0.02;

/**
 * A closed solid over a side profile: the profile's x runs along the car (+z), its y up; the
 * left and right sides sit at x = ∓halfWidth(y), joined by a strip around the outline. Each side
 * is one polygon; the strip is one polygon per run of outline between creases (a turn of
 * WIRE.edgeAngle or more), so lines draw the outline and its sharp corners only. Faces point
 * outwards.
 *
 * @param {Point[]} profile simple polygon, any winding
 * @param {(y: number) => number} halfWidth
 * @returns {Part}
 */
export function prism(profile, halfWidth) {
  const outline = counterClockwise(profile);
  const at =
    (/** @type {number} */ side) =>
    (/** @type {Point} */ [x, y]) =>
      new THREE.Vector3(side * halfWidth(y), y, x);
  const parts = [
    face(outline, at(-1), new THREE.Vector3(-1, 0, 0)),
    face(outline, at(1), new THREE.Vector3(1, 0, 0)),
  ];

  // The strip, counter-clockwise: quad i joins point i to the next, one polygon per run.
  const n = outline.length;
  /** @type {number[]} */
  const positions = [];
  /** @type {number[]} */
  const polygon = [];
  for (const { i, run } of creaseRuns(outline)) {
    const [a, b] = [at(-1)(outline[i]), at(-1)(outline[(i + 1) % n])];
    const [a1, b1] = [at(1)(outline[i]), at(1)(outline[(i + 1) % n])];
    positions.push(...a.toArray(), ...b1.toArray(), ...b.toArray());
    positions.push(...a.toArray(), ...a1.toArray(), ...b1.toArray());
    polygon.push(run, run);
  }
  parts.push({ geometry: flatGeometry(positions), polygon });
  return mergeParts(parts);
}

/**
 * A flat polygon from a 2D outline (and the holes in it) mapped into 3D, its triangles facing
 * `facing`.
 *
 * @param {Point[]} outline
 * @param {(point: Point) => THREE.Vector3} at
 * @param {THREE.Vector3} facing
 * @param {Point[][]} [holes]
 * @returns {Part}
 */
export function face(outline, at, facing, holes = []) {
  const points = [outline, ...holes].flat();
  /** @type {number[]} */
  const positions = [];
  for (const triangle of triangulate(outline, holes)) {
    const corners = triangle.map((i) => at(points[i]));
    positions.push(...facingPositions(corners, facing));
  }
  return { geometry: flatGeometry(positions), polygon: new Array(positions.length / 9).fill(0) };
}

/**
 * A glass set in an opening, RECESS behind it: the glass (its triangles) and the opening's sides
 * round its rim, facing into the opening; one polygon, its line round the rim.
 *
 * @param {Point[]} rim the opening's outline
 * @param {Point[][]} triangles the glass
 * @param {(p: Point) => THREE.Vector3} at
 * @param {THREE.Vector3} out unit, out of the surface the opening is in
 * @returns {Part} the glass with the sides
 */
export function recessed(rim, triangles, at, out) {
  const inner = (/** @type {Point} */ p) => at(p).addScaledVector(out, -RECESS);
  return single([surface(triangles, inner, out), ...walls(rim, at, inner, true)]);
}

/**
 * An outline standing `depth` out of a surface: its face, cut into bars and columns, and the walls
 * round it, with corners every STATION.
 *
 * @param {Point[]} rim convex
 * @param {(p: Point) => THREE.Vector3} at on the surface
 * @param {THREE.Vector3} out unit
 * @param {number} depth
 * @param {{ bars?: number, columns?: number }} cuts
 * @returns {Part}
 */
function raised(rim, at, out, depth, cuts) {
  const outline = densify(rim, STATION);
  const top = (/** @type {Point} */ p) => at(p).addScaledVector(out, depth);
  return mergeParts([
    ...pieces(outline, cuts).map((piece) => face(piece, top, out)),
    single(walls(outline, at, top)),
  ]);
}

/**
 * The walls round a rim, from where `from` puts it to where `to` does: two triangles a side,
 * facing out of the rim, or into it (an opening's).
 *
 * @param {Point[]} rim
 * @param {(p: Point) => THREE.Vector3} from
 * @param {(p: Point) => THREE.Vector3} to
 * @param {boolean} [into]
 * @returns {Part[]}
 */
function walls(rim, from, to, into = false) {
  const centre = rim.reduce((sum, p) => sum.add(from(p)), new THREE.Vector3());
  centre.divideScalar(rim.length);
  return rim.flatMap((p, i) => {
    const q = rim[(i + 1) % rim.length];
    const facing = from(p).add(from(q)).multiplyScalar(0.5).sub(centre);
    if (into) facing.negate();
    return [
      triangleFacing([from(p), from(q), to(q)], facing),
      triangleFacing([from(p), to(q), to(p)], facing),
    ];
  });
}

/**
 * Marks (rectangles in a front or rear view, mirrored off the middle) on a surface, facing `out`:
 * cut into bars and columns, each a polygon as fine as fineFace() makes it; a mark with `depth`
 * stands that far out of it (a lamp's housing), walls round it.
 *
 * @param {Mark[]} marks
 * @param {(p: Point) => THREE.Vector3} at on the surface
 * @param {THREE.Vector3} out unit
 * @returns {Part[]}
 */
export function markParts(marks, at, out) {
  return mirrored(marks).flatMap((mark) =>
    mark.depth
      ? [raised(rectangle(mark), at, out, mark.depth, mark)]
      : pieces(rectangle(mark), mark).map((piece) => fineFace(piece, at, out)),
  );
}

/**
 * A lamp, lit: a mark facing forward (+z) at `z`, one geometry with its outline (scene/traffic.js
 * draws it once a crash puts it out).
 *
 * @param {Mark} mark
 * @param {number} z
 */
export const lampGeometry = (mark, z) =>
  withPolygons([
    face(rectangle(mark), ([w, y]) => new THREE.Vector3(w, y, z), new THREE.Vector3(0, 0, 1)),
  ]);

/**
 * @param {THREE.BufferGeometry} geometry a built-in shape
 * @param {(triangle: number) => number} polygonOf
 * @returns {Part}
 */
export function builtIn(geometry, polygonOf) {
  const flat = plain(geometry);
  const count = flat.getAttribute("position").count / 3;
  return { geometry: flat, polygon: Array.from({ length: count }, (_, t) => polygonOf(t)) };
}

/**
 * A built-in shape whose groups are its faces (a box): one polygon a face, however finely cut.
 *
 * @param {THREE.BufferGeometry} geometry
 * @returns {Part}
 */
export function byFaces(geometry) {
  const { groups } = geometry;
  return builtIn(geometry, (t) =>
    groups.findIndex(({ start, count }) => 3 * t >= start && 3 * t < start + count),
  );
}

/**
 * A flat outline as a polygon with corners at most a STATION apart along its sides, and inside
 * every STATION along its first coordinate, every other one along its second, for a crash to bend
 * it with the body under it (a mark, a panel standing off the body).
 *
 * @param {Point[]} outline
 * @param {(point: Point) => THREE.Vector3} at
 * @param {THREE.Vector3} facing
 * @returns {Part}
 */
export function fineFace(outline, at, facing) {
  const fine = densify(outline, STATION);
  return face(fine, at, facing, fillPoints(fine, [], STATION, STATION / 4, 2 * STATION));
}

/**
 * A window's glass inside its rim (as densify() cut it), with points inside every STATION along
 * its first coordinate and every other one along its second: its triangles, as points.
 *
 * @param {Point[]} rim
 * @returns {Point[][]}
 */
export function glassTriangles(rim) {
  const inside = fillPoints(rim, [], STATION, STATION / 4, 2 * STATION);
  const points = [rim, ...inside].flat();
  return triangulate(rim, inside).map((t) => t.map((i) => points[i]));
}

/**
 * Sets one normal for all the triangles of each polygon marked even (`userData.even`, a flag a
 * triangle): their average, as if flat. A decal's triangles follow the facets under it; shaded
 * each by its own, they would stripe. Called again after anything recomputes the normals (a
 * dent, scene/dents.js).
 *
 * @param {THREE.BufferGeometry} geometry with `userData.polygons`
 */
export function evenNormals(geometry) {
  /** @type {Uint8Array | undefined} */
  const even = geometry.userData.even;
  if (!even) return;
  const { polygon } = geometry.userData.polygons;
  const normal = geometry.getAttribute("normal");
  /** @type {Map<number, THREE.Vector3>} */
  const sums = new Map();
  const n = new THREE.Vector3();
  for (let t = 0; t < even.length; t++) {
    if (!even[t]) continue;
    const sum = sums.get(polygon[t]) ?? new THREE.Vector3();
    for (let k = 0; k < 3; k++) sum.add(n.fromBufferAttribute(normal, 3 * t + k));
    sums.set(polygon[t], sum);
  }
  for (const sum of sums.values()) sum.normalize();
  for (let t = 0; t < even.length; t++) {
    if (!even[t]) continue;
    const sum = /** @type {THREE.Vector3} */ (sums.get(polygon[t]));
    for (let k = 0; k < 3; k++) normal.setXYZ(3 * t + k, sum.x, sum.y, sum.z);
  }
  normal.needsUpdate = true;
}

/**
 * Parts as one, their polygons by `ids` (parts with the same id are one polygon).
 *
 * @param {Part[]} parts
 * @param {number[]} ids
 * @returns {Part}
 */
export function joined(parts, ids) {
  const geometry = /** @type {THREE.BufferGeometry} */ (
    mergeGeometries(parts.map((part) => part.geometry))
  );
  return { geometry, polygon: parts.flatMap((part, k) => part.polygon.map(() => ids[k])) };
}

/**
 * Parts as one polygon.
 *
 * @param {Part[]} parts
 * @returns {Part}
 */
export const single = (parts) =>
  joined(
    parts,
    parts.map(() => 0),
  );

/**
 * Triangles (2D) mapped into 3D, facing `facing`: one polygon.
 *
 * @param {Point[][]} triangles
 * @param {(point: Point) => THREE.Vector3} at
 * @param {THREE.Vector3} facing
 * @returns {Part}
 */
export function surface(triangles, at, facing) {
  return single(triangles.map((triangle) => triangleFacing(triangle.map(at), facing)));
}

/**
 * A triangle turned to face `facing`.
 *
 * @param {THREE.Vector3[]} corners
 * @param {THREE.Vector3} facing
 * @returns {Part}
 */
export function triangleFacing(corners, facing) {
  return { geometry: flatGeometry(facingPositions(corners, facing)), polygon: [0] };
}

/**
 * A triangle's positions (x, y, z of each corner), wound to face `facing`.
 *
 * @param {THREE.Vector3[]} corners
 * @param {THREE.Vector3} facing
 * @returns {number[]}
 */
export function facingPositions([a, b, c], facing) {
  const normal = new THREE.Vector3().subVectors(b, a).cross(c.clone().sub(a));
  const [p, q] = normal.dot(facing) >= 0 ? [b, c] : [c, b];
  return [...a.toArray(), ...p.toArray(), ...q.toArray()];
}

/**
 * One geometry of parts, with `userData.polygons` (as core/fbx.js), so its lines follow them.
 *
 * @param {Part[]} parts
 * @param {number[]} [polygon] each triangle's, if not as the parts number theirs (mergeParts)
 */
export function withPolygons(parts, polygon) {
  const merged = mergeParts(parts);
  const ids = polygon ?? merged.polygon;
  merged.geometry.userData.polygons = {
    inner: innerEdges(merged.geometry, ids),
    polygon: Uint32Array.from(ids),
  };
  return merged.geometry;
}

/**
 * Draws a geometry without the triangles marked inside: put after the rest, past its draw range
 * (its lines' too: scene/lines.js), so neither filled nor lined, its points still there for what
 * measures the car (game/crash/shape.js) and for a crash to bend. Its per-triangle data
 * (`userData.polygons`, `userData.even`) follows; the edges they shared with the rest stay inner.
 *
 * @param {THREE.BufferGeometry} geometry non-indexed
 * @param {boolean[]} inside per triangle
 */
export function drawnOutside(geometry, inside) {
  // the rest first, then what is inside, each in its order (sort() keeps it)
  const order = [...inside.keys()].sort((a, b) => Number(inside[a]) - Number(inside[b]));
  for (const attribute of Object.values(geometry.attributes)) {
    const array = /** @type {Float32Array} */ (attribute.array);
    const size = 3 * attribute.itemSize; // a triangle's
    const copy = array.slice();
    order.forEach((t, k) => array.set(copy.subarray(t * size, (t + 1) * size), k * size));
  }
  const take = (/** @type {ArrayLike<number>} */ data) => order.map((t) => data[t]);
  const { userData } = geometry;
  if (userData.polygons) {
    userData.polygons.inner = Uint8Array.from(take(userData.polygons.inner));
    userData.polygons.polygon = Uint32Array.from(take(userData.polygons.polygon));
  }
  if (userData.even) userData.even = Uint8Array.from(take(userData.even));
  geometry.setDrawRange(0, 3 * inside.filter((marked) => !marked).length);
  return geometry;
}

/**
 * One part of many; each part's polygons keep numbers of their own.
 *
 * @param {Part[]} parts
 * @returns {Part}
 */
export function mergeParts(parts) {
  const geometry = /** @type {THREE.BufferGeometry} */ (
    mergeGeometries(parts.map((part) => part.geometry))
  );
  /** @type {number[]} */
  const polygon = [];
  let next = 0; // the first number free
  for (const part of parts) {
    const offset = next;
    for (const id of part.polygon) {
      polygon.push(id + offset);
      next = Math.max(next, id + offset + 1);
    }
  }
  return { geometry, polygon };
}

/**
 * Per triangle, the edges it shares with a triangle of its own polygon (bit k: the edge opposite
 * vertex k, as core/fbx.js): lines are drawn along the others.
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {number[]} polygon
 */
function innerEdges(geometry, polygon) {
  const position = geometry.getAttribute("position");
  const points = Array.from({ length: position.count }, (_, i) =>
    [position.getX(i), position.getY(i), position.getZ(i)].map((v) => Math.round(v * 1e5)).join(),
  );
  // each triangle's edges, the one opposite vertex k at 3 * t + k, by their ends
  const edges = Array.from({ length: 3 * polygon.length }, (_, e) => {
    const t = Math.floor(e / 3);
    const [a, b] = [points[3 * t + ((e + 1) % 3)], points[3 * t + ((e + 2) % 3)]];
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  });
  const edgeKey = (/** @type {number} */ t, /** @type {number} */ k) => edges[3 * t + k];
  /** @type {Map<string, number[]>} */
  const owners = new Map();
  for (let t = 0; t < polygon.length; t++) {
    for (let k = 0; k < 3; k++) {
      const key = edgeKey(t, k);
      let triangles = owners.get(key);
      if (!triangles) owners.set(key, (triangles = []));
      triangles.push(t);
    }
  }
  return Uint8Array.from(polygon, (id, t) => {
    let mask = 0;
    for (let k = 0; k < 3; k++) {
      const shared = /** @type {number[]} */ (owners.get(edgeKey(t, k)));
      if (shared.some((u) => u !== t && polygon[u] === id)) mask |= 1 << k;
    }
    return mask;
  });
}

/** @param {number[]} positions non-indexed triangles */
export function flatGeometry(positions) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Non-indexed, position + normal only, so built-in shapes merge with the rest.
 *
 * @param {THREE.BufferGeometry} geometry
 */
function plain(geometry) {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  flat.deleteAttribute("uv");
  return flat;
}
