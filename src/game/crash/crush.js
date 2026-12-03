import RAPIER from "@dimforge/rapier3d-compat";
import * as THREE from "three";
import { MINIGAME } from "../../config.js";
import {
  boxOf,
  endOn,
  extent,
  level,
  meeting,
  middleOf,
  OVER,
  overOf,
  overlap,
  penetration,
  postBox,
} from "./boxes.js";
import {
  AHEAD,
  IDENTITY,
  METRE,
  ORIGIN,
  STEP,
  UP,
  giving,
  rotation,
  vector,
  velocityAt,
} from "./physics.js";

/**
 * @typedef {object} Solid what meets in a crash, as the crush sees it: a car, or a post
 * @property {RAPIER.RigidBody} body
 * @property {number[]} half its box's half size
 * @property {THREE.Vector3} shift its box from the body's centre
 * @property {number} [roof] how much higher its box goes rolled over: up to its roof (boxes.js)
 * @property {Faces} [faces] how high its ends stand (a car's, shape.js facesOf)
 * @property {THREE.Vector2[]} [outline] a post's seen from above round its middle (x, z), units:
 *   none, it is round (a palm's trunk)
 * @property {number} stiffness its crumple zone's spring rate, force per unit of crush; Infinity:
 *   a post, it does not give
 *
 * @typedef {object} Faces how high a car's ends stand, from the road: at depths `step` apart in
 *   from its -z end and its +z end, the highest it comes that far in
 * @property {[Float32Array, Float32Array]} ends
 * @property {number} step
 *
 * @typedef {object} Meeting two solids crashing (closing faster than a nudge)
 * @property {THREE.Vector3} normal they met along, from the first to the second
 * @property {import("../../scene/crumple.js").Hit[]} hits one for each, on the road
 * @property {THREE.Vector3} at the middle of where they meet, on the road
 * @property {number} speed they close at, units/s
 * @property {number} energy the crumple zones take up, joules
 *
 * @typedef {import("./boxes.js").Face} Face
 *
 * @typedef {object} Crush two solids crushing into each other
 * @property {THREE.Vector3} facing the normal they met along, in the first one's frame
 * @property {THREE.Vector3} faced the same, in the second one's frame
 * @property {number} e coefficient of restitution of this crash
 * @property {number} capacity how deep the crumple zones go together, units; beyond, solid
 * @property {number} deepest the most they have overlapped, units (past `capacity`: solid)
 * @property {number} back what the crumple zones may still give back as they part: e² of what
 *   they took crushing, and what pressing them back along the line they spring back on put in
 * @property {number} meetings how many times the pair has met (MEETINGS at most)
 * @property {(deepest: number) => void} dent shows how far the dents have gone in
 * @property {boolean} [nudge] they only touched (MINIGAME.crash.nudge): no crumple zones, no dents
 * @property {number} [share] how wide they met, of the narrower one's width
 * @property {[THREE.Vector3, THREE.Vector3]} [dented] where the dents are, in each one's frame:
 *   `reach` either way, `covered` deep
 * @property {number} [reach] half the width dented
 * @property {number} [covered] how deep they overlap where the dents meet
 * @property {number} [follows] how many times the dents followed where they overlap (FOLLOWS)
 * @property {RAPIER.ImpulseJoint} [snag] holds the crushed fronts together, until `free`
 * @property {number} [cut] how much less their boxes overlap since they were done crushing and
 *   pushed each other no more (each gave up its share of the crush, `give`): their own overlap
 *   is measured as it was before
 * @property {number} [free] game time the snag lets go
 */

const PARTING = 1.5 * METRE; // units/s two solids overlapping past their crumple zones part at most
const SETTLE = 0.2; // seconds they take to part, as deep as they overlap (no faster than PARTING)
const FOLLOWS = 3; // the dents follow where two overlap this often at most (a crumple each)
const DEEPER = 0.1 * METRE; // how much deeper than their dents they may overlap
const MEETINGS = 4; // a pair meets again through other faces at most this often (they slid past)
const SLACK = 0.1; // units: how much deeper the old faces must overlap than the new ones
const TOP = 0.7; // a face's normal this far up (or down): a top or a bottom

/** Whether a solid is a post (a palm's trunk, a rock): it does not give. @param {Solid} solid */
const isPost = ({ stiffness }) => stiffness === Infinity;

/**
 * How high a solid meets another, in the world: on its wheels, an end with its face as far in as
 * the crush goes (a car's bonnet, a van's flat front: shape.js facesOf); else all of it, up to its
 * roof (a side, a car rolled over, a post).
 *
 * @param {Solid} solid
 * @param {THREE.Vector3} towards level, unit: where the other one is
 * @param {number} deep how far the crush goes in
 */
function meetsWith(solid, towards, deep) {
  const whole = boxOf(solid, undefined, 1);
  const low = whole.centre.y - extent(whole, UP);
  const high = whole.centre.y + extent(whole, UP);
  const turn = rotation(solid.body.rotation());
  const { faces } = solid;
  if (!faces || UP.clone().applyQuaternion(turn).y < OVER[1] || !endOn(solid.body, towards)) {
    return { low, high };
  }
  const end = faces.ends[AHEAD.clone().applyQuaternion(turn).dot(towards) > 0 ? 1 : 0];
  const face = end[Math.min(end.length - 1, Math.floor(deep / faces.step))];
  // as much of its height as it stands now (leaning a little, its box stands taller)
  const height = 2 * solid.half[1] + (solid.roof ?? 0);
  return { low, high: low + (high - low) * Math.min(1, face / height) };
}

/**
 * Where a crush dents each of two solids (scene/crumple.js Hit): from the middle of where they
 * meet, each its share of the crush (the stiffer gives less), from its face, half the overlap away
 * from the middle; as wide as `reach`, as high as the other one meets it (as far in as the whole
 * crush goes, that far its own uncrushed parts may reach): no part of either left standing where
 * the other comes.
 *
 * @param {Solid} a
 * @param {Solid} b
 * @param {THREE.Vector3} at the middle of where they meet
 * @param {THREE.Vector3} ahead level, unit: from a to b
 * @param {number} deep how deep the crush goes, all told
 * @param {number} depth how deep they overlap now
 * @param {number} k their crumple zones' stiffness together
 * @param {number} reach half the width crushed
 * @returns {import("../../scene/crumple.js").Hit[]}
 */
function hitsOf(a, b, at, ahead, deep, depth, k, reach) {
  const meets = [meetsWith(b, ahead.clone().negate(), deep), meetsWith(a, ahead, deep)];
  return [a, b].map((solid, i) => {
    const { low, high } = meets[i];
    return {
      point: at.clone().setY((low + high) / 2),
      into: ahead.clone().multiplyScalar(i ? 1 : -1),
      plane: (deep * k) / solid.stiffness - depth / 2,
      reach,
      tall: Math.max(0, high - low) / 2,
    };
  });
}

/**
 * A world point in a solid's frame.
 *
 * @param {Solid} solid
 * @param {THREE.Vector3} point
 */
const frameOf = ({ body }, point) =>
  point.clone().sub(vector(body.translation())).applyQuaternion(rotation(body.rotation()).invert());

/**
 * Whether where two solids overlap now has gone on past their dents across the way they met, in
 * either one's frame (a corner sliding along the other one; not a crush going deeper): beyond
 * `reach` and the dents' run-out.
 *
 * @param {Crush} crush they crashed, dented
 * @param {THREE.Vector3} middle of where they overlap now
 * @param {THREE.Vector3} normal they met along, level
 * @param {Solid} a
 * @param {Solid} b
 */
function slid({ dented, reach = 0 }, middle, normal, a, b) {
  const past = reach + MINIGAME.crash.dents.fade;
  return [a, b].some((solid, i) => {
    const back = rotation(solid.body.rotation()).invert();
    const along = normal.clone().applyQuaternion(back);
    const off = frameOf(solid, middle).sub(/** @type {THREE.Vector3[]} */ (dented)[i]);
    const { x, z } = off.addScaledVector(along, -off.dot(along));
    return Math.hypot(x, z) > past;
  });
}

/**
 * How far from its body's middle a solid's box reaches at most (rolled over, up to its roof).
 *
 * @param {Solid} solid
 */
export function reachOf({ half, shift, roof = 0 }) {
  return Math.hypot(half[0], half[1] + roof / 2, half[2]) + shift.length() + roof / 2;
}

/**
 * Moves a car's box face in where it was crushed: the face towards a level direction (world),
 * one of its ends or sides (a roof crushes as it lands, game/crash.js), by `by` times how much of
 * the face's width `reach` either way covers (a corner crushed takes the face in less), half the
 * box at most.
 *
 * @param {Solid} solid
 * @param {THREE.Vector3} towards
 * @param {number} by
 * @param {number} reach
 * @returns {number} how far that takes the face in along `towards`
 */
function cut(solid, towards, by, reach) {
  const local = towards.clone().applyQuaternion(rotation(solid.body.rotation()).invert());
  const axis = Math.abs(local.x) > Math.abs(local.z) ? 0 : 2;
  const along = local.getComponent(axis);
  if (Math.abs(local.y) > Math.abs(along)) return 0; // its roof or its floor towards it
  const covered = Math.min(1, reach / solid.half[2 - axis]);
  const inward = Math.min(by * covered, solid.half[axis]);
  solid.half[axis] -= inward / 2;
  solid.shift.setComponent(axis, solid.shift.getComponent(axis) - (Math.sign(along) * inward) / 2);
  return inward * Math.abs(along);
}

/**
 * Cars meet through their crumple zones, not as rigid boxes: a front is a spring as stiff as the
 * car is heavy (MINIGAME.crash.stiffness), loading until the closing speed is used up (some
 * 0.1 s), unloading only a little (MINIGAME.crash.restitution). Momentum is kept, the energy goes
 * into the crush, the lighter car takes the deeper dent, and both grow with the speed. Ends
 * crushed into each other are caught for a while (MINIGAME.crash.interlock); a post takes
 * nothing, the car all of the crush. A car rolling over meets the other one up to its roof, and
 * one on top of another lies on it, held up.
 *
 * @template {Solid} T
 * @param {RAPIER.World} world
 * @param {(a: T, b: T, crash?: Meeting) => ((progress: number) => void) | undefined} met two met
 *   for the first time (or again, through other faces), crashing or only touching, or one lying
 *   on the other (each step it does); for a crash, what shows the crush going in (0..1)
 */
export function createCrushes(world, met) {
  const { restitution, scrape, nudge, interlock } = MINIGAME.crash;
  /** @type {WeakMap<T, WeakMap<T, Crush>>} */
  const crushes = new WeakMap();
  /** @type {Set<Crush>} */
  const snagged = new Set();

  /**
   * How hard two solids push apart along a unit normal at a point, solid: a step stops them and
   * parts them, as fast as `past` goes in SETTLE (a touch hardly at all), not throwing them apart
   * (PARTING); as heavy as they are there (a corner turns away easily).
   *
   * @param {T} a
   * @param {T} b
   * @param {THREE.Vector3} point
   * @param {THREE.Vector3} normal from a to b
   * @param {number} past how much deeper they overlap than they may, units
   * @param {number} closing units/s
   */
  function solid(a, b, point, normal, past, closing) {
    const mass = 1 / (giving(a.body, point, normal) + giving(b.body, point, normal));
    return (mass * (Math.min(PARTING, past / SETTLE) + closing)) / STEP;
  }

  /**
   * Pushes two solids apart along a unit normal at a point, rubbing along their faces (`scrape`).
   *
   * @param {T} a
   * @param {T} b
   * @param {THREE.Vector3} point
   * @param {THREE.Vector3} normal from a to b
   * @param {number} force
   * @param {THREE.Vector3} moving b's velocity there from a's
   * @param {number} closing units/s
   */
  function push(a, b, point, normal, force, moving, closing) {
    const slip = moving.addScaledVector(normal, closing); // along the faces
    const along = normal.clone().multiplyScalar(force);
    const speed = slip.length();
    // Coulomb friction, eased in below 1 m/s of slip so it does not jitter
    if (speed > 0) along.addScaledVector(slip, -(scrape * force) / Math.max(speed, METRE));
    b.body.addForceAtPoint(along, point, true);
    a.body.addForceAtPoint(along.negate(), point, true);
  }

  /**
   * Two solids crushing for the first time (or again).
   *
   * @param {T} a
   * @param {T} b
   * @param {import("./boxes.js").Box[]} boxes theirs, now
   * @param {Face} face they met through
   * @param {number} closing units/s
   * @param {number} k the fronts' stiffness together
   * @param {number} meetings how many times they met before
   * @param {boolean} again they crashed before: a crash however slowly they close, not a nudge
   * @returns {Crush}
   */
  function meet(a, b, [boxA, boxB], { depth, normal }, closing, k, meetings, again) {
    const speed = Math.max(0, closing);
    const e = restitution.atRest * Math.exp(-speed / METRE / restitution.falloff);
    const [facing, faced] = [a, b].map((solid) =>
      normal.clone().applyQuaternion(rotation(solid.body.rotation()).invert()),
    );
    const crush = {
      facing,
      faced,
      e,
      capacity: depth,
      deepest: depth,
      back: 0,
      meetings: meetings + 1,
    };
    if (speed / METRE < nudge && !again) {
      // a nudge has no crumple zones but what they overlap already (no kick from the solid)
      met(a, b);
      return { ...crush, nudge: true, dent() {} };
    }
    const mass = 1 / (a.body.invMass() + b.body.invMass());
    const full = Math.sqrt(depth ** 2 + (mass * speed ** 2) / k); // all the closing energy
    const ahead = new THREE.Vector3(normal.x, 0, normal.z).normalize(); // from a to b, level
    const across = new THREE.Vector3(-ahead.z, 0, ahead.x);
    // as wide as they overlap halfway through the crush (where the dent is half as deep), there
    const stretch = meeting(boxA, boxB, ahead, (full - depth) / 2);
    const reach = stretch?.half ?? penetration(boxA, boxB, across) / 2;
    // of the narrower one's width
    const share = reach / Math.min(extent(boxA, across), extent(boxB, across));
    // a corner takes up its share of the closing energy only, then glances off
    const taken = Math.min(1, share / interlock.overlap);
    const expected = Math.sqrt(depth ** 2 + (taken * mass * speed ** 2) / k);
    const at = middleOf(boxA, boxB, ahead);
    if (stretch) at.addScaledVector(across, stretch.middle - at.dot(across));
    const hits = hitsOf(a, b, at, ahead, expected, depth, k, reach);
    const energy = (0.5 * taken * mass * speed ** 2 * (1 - e ** 2)) / METRE ** 2;
    const show = met(a, b, { normal, hits, at, speed, energy });
    return {
      ...crush,
      share,
      reach,
      dented: /** @type {[THREE.Vector3, THREE.Vector3]} */ (
        [a, b].map((solid) => frameOf(solid, at))
      ),
      covered: expected,
      follows: 0,
      capacity: expected,
      dent: (deepest) => show?.(Math.min(1, deepest / expected)),
    };
  }

  /**
   * The dents of a crush follow where two solids overlap now: dented there too, as deep as they
   * overlap (each its share, their faces meeting in the middle), at once. The crash goes on as it
   * was: only the dents follow.
   *
   * @param {T} a
   * @param {T} b
   * @param {Crush} crush theirs
   * @param {import("./boxes.js").Box[]} boxes theirs, now
   * @param {THREE.Vector3} normal they met along, level, from a to b
   * @param {THREE.Vector3} middle of where they overlap
   * @param {number} depth how deep they overlap along `normal`
   * @param {number} k the fronts' stiffness together
   */
  function follow(a, b, crush, [boxA, boxB], normal, middle, depth, k) {
    const across = new THREE.Vector3(-normal.z, 0, normal.x);
    const stretch = meeting(boxA, boxB, normal, 0);
    const reach = stretch?.half ?? penetration(boxA, boxB, across) / 2;
    const at = middle.clone();
    if (stretch) at.addScaledVector(across, stretch.middle - at.dot(across));
    const hits = hitsOf(a, b, at, normal, depth, depth, k, reach);
    met(a, b, { normal, hits, at, speed: 0, energy: 0 })?.(1);
    crush.dented = [frameOf(a, at), frameOf(b, at)];
    crush.reach = reach;
    crush.covered = depth;
    crush.follows = (crush.follows ?? 0) + 1;
  }

  /**
   * A car on top of another (rolled up onto it, come down on it: they overlap less than half as
   * high as either is): it holds it up, solid; the crush goes along the road.
   *
   * @param {T} a
   * @param {T} b
   * @param {import("./boxes.js").Box[]} boxes theirs, now
   * @param {Face} top the face they overlap least through
   * @returns {boolean} whether one is on top of the other
   */
  function onTop(a, b, [boxA, boxB], top) {
    const half = Math.min(extent(boxA, UP), extent(boxB, UP));
    if (!isPost(b) && Math.abs(top.normal.y) >= TOP && top.depth < half) {
      met(a, b); // they touch: in the wreck together
      const middle = middleOf(boxA, boxB, top.normal);
      const moving = velocityAt(b.body, middle).sub(velocityAt(a.body, middle));
      const closing = -moving.dot(top.normal);
      const force = solid(a, b, middle, top.normal, top.depth, closing);
      if (force > 0) push(a, b, middle, top.normal, force, moving, closing);
      return true;
    }
    return false;
  }

  /**
   * The crush two solids that overlap go on with, or a new one: they met for the first time, or
   * again through other faces.
   *
   * @param {T} a
   * @param {T} b
   * @param {import("./boxes.js").Box[]} boxes theirs, now
   * @param {THREE.Vector3} point the middle of where they overlap
   * @param {Face[]} sides the faces along the road they overlap through
   * @param {Face} least of them, the one they overlap least across
   * @param {THREE.Quaternion} turn the first one's
   * @param {number} k the fronts' stiffness together
   * @returns {Crush}
   */
  function crushOf(a, b, boxes, point, sides, least, turn, k) {
    const [boxA, boxB] = boxes;
    const pairs = crushes.get(a) ?? new WeakMap();
    crushes.set(a, pairs);
    const last = pairs.get(b);
    let crush = last;
    const relative = velocityAt(b.body, point).sub(velocityAt(a.body, point));
    if (last && !last.snag && last.meetings < MEETINGS) {
      // Done with (crushed and let go, or solid) and slid past each other, a corner into a
      // side: the faces they met through no longer keep them apart, they meet again through
      // the faces they overlap least across. Met wide, what their crumple zones took up is no
      // overlap (a fast crush goes deeper than the fronts are wide): they stay in each other,
      // corners glance off. Turned on each other since (one rolled over, spun round), they meet
      // anew: through other faces, which the crush before knows nothing of (it would let them in
      // as deep as it went). Only touched, they crash when they close fast enough.
      const facing = level(last.facing.clone().applyQuaternion(turn));
      const stale = penetration(boxA, boxB, facing) + (last.cut ?? 0);
      const done = last.free !== undefined || stale > last.capacity;
      const wide = (last.share ?? 0) >= interlock.overlap;
      const beyond = stale - (wide ? last.deepest : 0);
      const turned =
        !isPost(b) &&
        last.facing
          .clone()
          .applyQuaternion(turn)
          .dot(last.faced.clone().applyQuaternion(rotation(b.body.rotation()))) < Math.SQRT1_2;
      const slidPast = least.normal.dot(facing) < Math.SQRT1_2 && beyond > least.depth + SLACK;
      if (done && (turned || slidPast)) {
        crush = undefined;
      } else if (last.nudge && -relative.dot(facing) >= nudge * METRE) {
        crush = undefined;
      }
    }
    if (!crush) {
      // The faces they first met through: crossed the most recently at the speed they close
      // at (the least overlap would be wrong for fast cars, caught a frame deep).
      const since = (/** @type {Face} */ face) =>
        face.depth / Math.max(-relative.dot(face.normal), 1e-6);
      const face = last ? least : sides.reduce((best, f) => (since(f) < since(best) ? f : best));
      // met again after a crash, what they overlap is crushed however slowly they close
      const again = Boolean(last && !last.nudge);
      const closing = -relative.dot(face.normal);
      crush = meet(a, b, boxes, face, closing, k, last?.meetings ?? 0, again);
      pairs.set(b, crush);
    }
    return crush;
  }

  /**
   * The crumple zones' force on two solids, as deep as the crash goes (past them they are solid):
   * crushing on, they take up the crush; else they spring back from as deep as it went.
   *
   * @param {Crush} crush theirs
   * @param {number} depth how deep they overlap
   * @param {number} closing units/s
   * @param {number} k the fronts' stiffness together
   */
  function spring(crush, depth, closing, k) {
    let force = 0;
    if (depth >= crush.deepest && closing > 0) {
      // crushing on: e² of it can come back (none of what goes past them)
      const [was, now] = [crush.deepest, depth].map((d) => Math.min(d, crush.capacity));
      crush.back += 0.5 * k * (now ** 2 - was ** 2) * crush.e ** 2;
      crush.deepest = depth;
      force = k * now;
    } else {
      // springs back from as deep as it went along a steeper line: parting, it gives back what
      // it may, no more (the boxes of a car turning about the hit swing on into each other while
      // they part: no pushing on for it); pressed back along it, it may give that back too
      const peak = Math.min(crush.deepest, crush.capacity);
      const kept = crush.deepest - peak * crush.e ** 2;
      const crushed = Math.min(depth, crush.deepest);
      force = crushed > kept ? (k * peak * (crushed - kept)) / (crush.deepest - kept) : 0;
      const { back } = crush;
      if (closing < 0 && force * -closing * STEP > back) force = back / (-closing * STEP);
      crush.back = Math.max(0, back + force * closing * STEP);
    }
    return force;
  }

  /**
   * Two solids fully crushed (they no longer close: not a box turned a hair, overlapping a hair
   * less deep while they still do): fronts (or a front and a rear) are caught in each other, the
   * wreck turns as one for a while; sides swiped, a front in a side, a palm, a touch: they slide
   * on.
   *
   * @param {T} a
   * @param {T} b
   * @param {Crush} crush theirs
   * @param {THREE.Vector3} normal they met along, level, from a to b
   * @param {THREE.Quaternion} turn the first one's
   * @param {number} time game seconds
   */
  function lock(a, b, crush, normal, turn, time) {
    const caught =
      !crush.nudge &&
      !isPost(b) &&
      endOn(a.body, normal) &&
      endOn(b.body, normal) &&
      crush.share !== undefined &&
      crush.share >= interlock.overlap;
    if (caught) {
      // held as they are now: the first one's middle where it is from the second
      const back = rotation(b.body.rotation()).invert();
      const anchor = vector(a.body.translation())
        .sub(vector(b.body.translation()))
        .applyQuaternion(back);
      const joint = RAPIER.JointData.fixed(ORIGIN, IDENTITY, anchor, back.multiply(turn));
      crush.snag = world.createImpulseJoint(joint, a.body, b.body, true);
      snagged.add(crush);
    }
    crush.free = time + (caught ? interlock.time : 0);
  }

  /**
   * Two solids done crushing (lock) that push each other no more (the crumple zones gave back what
   * they may, or they parted): their boxes give up the crush (`give`), once.
   *
   * @param {T} a
   * @param {T} b
   * @param {Crush} crush theirs
   * @param {THREE.Vector3} normal they met along, level, from a to b
   */
  function settle(a, b, crush, normal) {
    if (crush.free === undefined || crush.cut !== undefined || crush.nudge) return;
    crush.cut = give(a, b, crush, normal);
  }

  /**
   * Two solids done crushing (settle): each car's box gives up its share of the crush on the face
   * it was hit on (the stiffer the less; a post none), so what comes at it next meets its crushed
   * face, not the face it had.
   *
   * @param {T} a
   * @param {T} b
   * @param {Crush} crush theirs
   * @param {THREE.Vector3} normal they met along, level, from a to b
   * @returns {number} how much less their boxes overlap along the normal
   */
  function give(a, b, { deepest, reach = 0 }, normal) {
    const k = 1 / (1 / a.stiffness + 1 / b.stiffness);
    let less = 0;
    for (const [solid, towards] of /** @type {const} */ ([
      [a, normal],
      [b, normal.clone().negate()],
    ])) {
      if (!isPost(solid)) less += cut(solid, towards, (deepest * k) / solid.stiffness, reach);
    }
    return less;
  }

  return {
    /**
     * Two solids (a car, then a car or a post) that overlap: an elastic-plastic spring between
     * their crumple zones, pushing along the overlap's normal at its middle, with `scrape`
     * friction along the faces.
     *
     * @param {T} a
     * @param {T} b
     * @param {number} time game seconds
     */
    collide(a, b, time) {
      const turn = rotation(a.body.rotation());
      const other = isPost(b) ? undefined : rotation(b.body.rotation());
      // one rolling over meets the other's roof too: both up to their roofs as far as either is
      // over
      const over = other ? Math.max(overOf(turn), overOf(other)) : overOf(turn);
      const boxes = [boxOf(a, turn, over), other ? boxOf(b, other, over) : postBox(b, turn)];
      const [boxA, boxB] = boxes;
      const contact = overlap(boxA, boxB);
      if (!contact) {
        const last = crushes.get(a)?.get(b); // parted
        if (last) settle(a, b, last, level(last.facing.clone().applyQuaternion(turn)));
        return;
      }
      if (onTop(a, b, boxes, contact.least)) return;
      const k = 1 / (1 / a.stiffness + 1 / b.stiffness); // the fronts in series
      const sides = contact.faces.filter((f) => Math.abs(f.normal.y) < TOP);
      const least = sides.reduce((best, f) => (f.depth < best.depth ? f : best));
      const crush = crushOf(a, b, boxes, contact.point, sides, least, turn, k);
      const normal = level(crush.facing.clone().applyQuaternion(turn));
      const depth = penetration(boxA, boxB, normal) + (crush.cut ?? 0);
      if (depth <= 0) {
        settle(a, b, crush, normal);
        return;
      }
      // they push in the middle of where they overlap (not low on a tall palm: it would trip the
      // car)
      const middle = middleOf(boxA, boxB, normal);
      const moving = velocityAt(b.body, middle).sub(velocityAt(a.body, middle));
      const closing = -moving.dot(normal);
      // the dents go where they overlap: a corner sliding on along the other one, or a crush going
      // deeper than they do (a car behind pushing, fronts caught in each other) the way they met
      // (not one turning about the hit, its box swinging on into the other's through another face):
      // dented there too, as deep as they overlap now
      const { dented, covered = 0, follows = 0 } = crush;
      const fresh = least.normal.dot(normal) >= Math.SQRT1_2;
      const deeper = fresh && depth > covered + DEEPER;
      if (dented && follows < FOLLOWS && (deeper || slid(crush, middle, normal, a, b))) {
        follow(a, b, crush, boxes, normal, middle, depth, k);
      }
      if (crush.snag) {
        // caught: no spring, nothing to kick back; what goes deeper meanwhile stays crushed (not
        // squeezed into the solid, to fly apart when they let go)
        crush.capacity = Math.max(crush.capacity, depth);
        crush.deepest = Math.max(crush.deepest, depth);
        crush.back = 0;
        return;
      }

      // the crumple zones, as deep as the crash goes; past them the cars are solid
      let force = spring(crush, depth, closing, k);
      if (crush.free === undefined && closing <= 0) lock(a, b, crush, normal, turn, time);
      crush.dent(crush.deepest);
      // beyond them (or a nudge): solid, so the cars do not pass into each other (not even swung
      // into each other by a turn)
      if (depth > crush.capacity) {
        force = Math.max(force, solid(a, b, middle, normal, depth - crush.capacity, closing));
      }
      if (force > 0) push(a, b, middle, normal, force, moving, closing);
      else settle(a, b, crush, normal);
    },

    /**
     * Lets go of the ends caught long enough.
     *
     * @param {number} time game seconds
     */
    release(time) {
      for (const crush of snagged) {
        if (time < /** @type {number} */ (crush.free)) continue;
        world.removeImpulseJoint(/** @type {RAPIER.ImpulseJoint} */ (crush.snag), true);
        delete crush.snag;
        snagged.delete(crush);
      }
    },
  };
}
