import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CAR, WORLD } from "../src/config.js";
import { createCar } from "../src/scene/car.js";
import { createTweens } from "../src/core/tween.js";
import { wheelsOf } from "../src/scene/rig.js";

/**
 * Like wheel.fbx: the axle runs along x through the model origin, the tire is a polygon (so its
 * bounding box is off-axis in y/z) and the middle of its width is off the origin in x.
 */
const WIDTH_OFFSET = 0.06;

/** @param {THREE.BufferGeometry} [shape] the Bolones' body */
function setup(shape = new THREE.BoxGeometry(2, 1, 4)) {
  const bolones = new THREE.Group().add(new THREE.Mesh(shape, new THREE.MeshBasicMaterial()));
  const tire = new THREE.CylinderGeometry(0.55, 0.55, 0.47, 7).rotateZ(Math.PI / 2); // axle on x
  const wheelMesh = new THREE.Mesh(tire, new THREE.MeshBasicMaterial());
  wheelMesh.position.x = WIDTH_OFFSET;
  const wheel = new THREE.Group().add(wheelMesh, new THREE.Group()); // + an empty "camera" branch
  const material = new THREE.MeshBasicMaterial();
  const materials = /** @type {any} */ ({
    solid: { bolones: material },
    wire: { bolones: material },
  });
  const car = createCar({ scene: new THREE.Scene(), models: { bolones, wheel }, materials });
  car.steering = true;
  return car;
}

/**
 * @param {ReturnType<typeof setup>} car
 * @param {number} seconds
 * @param {-1 | 0 | 1} input
 * @param {number} hz
 */
function drive(car, seconds, input, hz) {
  const steps = Math.round(seconds * hz);
  for (let i = 0; i < steps; i++) car.update(1 / hz, 1, input);
}

/** @param {THREE.Object3D} object */
function worldUp(object) {
  object.updateWorldMatrix(true, false);
  return new THREE.Vector3(0, 1, 0).transformDirection(object.matrixWorld);
}

describe("car steering", () => {
  it("moves the same at 60 Hz and 144 Hz", () => {
    const a = setup();
    const b = setup();
    drive(a, 1, -1, 60);
    drive(b, 1, -1, 144);
    expect(b.group.position.x).toBeCloseTo(a.group.position.x, 1);
    expect(b.chassis.rotation.z).toBeCloseTo(a.chassis.rotation.z, 2);
    expect(b.group.rotation.y).toBeCloseTo(a.group.rotation.y, 2);
  });

  it("speeds up the longer a key is held (v1 intent)", () => {
    const car = setup();
    drive(car, 0.5, 1, 60);
    const first = car.group.position.x;
    drive(car, 0.5, 1, 60);
    expect(car.group.position.x - first).toBeGreaterThan(first);
  });

  it("rolls the body outward while the wheels stay upright", () => {
    const car = setup();
    drive(car, 0.5, -1, 60); // moving left
    expect(car.chassis.rotation.z).toBeLessThan(0); // right side dips: outward roll
    for (const pivot of car.frontWheels) expect(worldUp(pivot).y).toBeCloseTo(1, 5);
  });

  it("leans out into a lane change, the other way as it straightens out, and settles", () => {
    const car = setup();
    drive(car, 0.3, 1, 60); // a tap to the right
    expect(car.chassis.rotation.z).toBeGreaterThan(0.5 * CAR.handling.roll.max); // left side dips
    car.release();
    let back = 0;
    let rocked = 0; // past level again after leaning back: a spring would do that
    for (let i = 0; i < 120; i++) {
      car.update(1 / 60, 1, 0);
      back = Math.min(back, car.chassis.rotation.z);
      if (back < -0.01) rocked = Math.max(rocked, car.chassis.rotation.z);
    }
    expect(back).toBeLessThan(-0.3 * CAR.handling.roll.max);
    expect(rocked).toBeLessThan(0.001);
    expect(Math.abs(car.chassis.rotation.z)).toBeLessThan(0.005);
  });

  it("is upright on its wheels for a crash, leaning into a lane change no more", () => {
    const car = setup();
    drive(car, 0.3, 1, 60);
    expect(Math.abs(car.chassis.rotation.z)).toBeGreaterThan(0.5 * CAR.handling.roll.max);
    car.upright(); // as the crash measured it: on its roof or its side, not in the road
    expect(car.chassis.quaternion.equals(new THREE.Quaternion())).toBe(true);
  });

  it("tells how fast it goes across the road, for a crash", () => {
    const car = setup();
    drive(car, 0.5, 1, 60);
    const x = car.group.position.x;
    car.update(1 / 60, 1, 1);
    expect(car.sideways).toBeCloseTo((car.group.position.x - x) * 60, 6);
    expect(car.sideways).toBeGreaterThan(0);
  });

  it("points the nose towards where the car goes, part of the way", () => {
    const car = setup();
    drive(car, 0.8, 1, 60);
    const x = car.group.position.x;
    car.update(1 / 60, 1, 1);
    const heading = Math.atan2((car.group.position.x - x) * 60, WORLD.speed);
    expect(-car.group.rotation.y).toBeGreaterThan(0.3 * heading);
    expect(-car.group.rotation.y).toBeLessThan(0.6 * heading);
  });

  it("steers the front wheels and turns the nose towards the lane change", () => {
    const car = setup();
    drive(car, 0.5, -1, 60);
    expect(car.frontWheels).toHaveLength(2);
    const { max } = CAR.handling.wheelSteer;
    for (const pivot of car.frontWheels) expect(pivot.rotation.y).toBeGreaterThan(0.9 * max);
    expect(car.group.rotation.y).toBeGreaterThan(0); // nose to the left
  });

  it("never passes maxOffset and straightens up once it cannot move further", () => {
    const car = setup();
    drive(car, 6, -1, 60);
    expect(car.group.position.x).toBe(-CAR.steer.maxOffset);
    expect(Math.abs(car.group.rotation.y)).toBeLessThan(0.01);
  });

  it("free ride brakes into the edge instead of stopping dead", () => {
    const car = setup();
    car.softEdges = true;
    let last = 0;
    let jolt = 0; // the biggest change of lateral speed within one frame
    for (let i = 0; i < 3 * 60; i++) {
      const x = car.group.position.x;
      car.update(1 / 60, 1, -1);
      const velocity = (car.group.position.x - x) * 60;
      jolt = Math.max(jolt, Math.abs(velocity - last));
      last = velocity;
    }
    expect(car.group.position.x).toBe(-CAR.steer.maxOffset);
    expect(jolt).toBeLessThan(1.5); // the hard edge: about 9 units/s gone in one frame
  });

  it("free ride shows no steering while pushing against the edge", () => {
    const car = setup();
    car.softEdges = true;
    drive(car, 3, -1, 60);
    expect(Math.abs(car.chassis.rotation.z)).toBeLessThan(0.01);
    expect(Math.abs(car.group.rotation.y)).toBeLessThan(0.01);
    for (const pivot of car.frontWheels) expect(Math.abs(pivot.rotation.y)).toBeLessThan(0.01);
  });

  it("free ride turns back from the edge and mid-road through a standstill", () => {
    const car = setup();
    car.softEdges = true;
    drive(car, 3, -1, 60);
    const x = car.group.position.x;
    car.update(1 / 60, 1, 1);
    expect((car.group.position.x - x) * 60).toBeLessThan(1); // no speed built up against the edge

    drive(car, 1, 1, 60);
    let previous = car.group.position.x;
    let lowest = Infinity;
    for (let i = 0; i < 30; i++) {
      car.update(1 / 60, 1, -1);
      const velocity = (car.group.position.x - previous) * 60;
      lowest = Math.min(lowest, Math.abs(velocity));
      previous = car.group.position.x;
    }
    expect(previous).toBeLessThan(x + CAR.steer.maxOffset * 2); // it did turn back
    expect(lowest).toBeLessThan(1);
  });

  it("the minigame keeps the hard edges", () => {
    const car = setup();
    drive(car, 3, -1, 60);
    for (const pivot of car.frontWheels)
      expect(pivot.rotation.y).toBeCloseTo(CAR.handling.wheelSteer.max); // still steering
    const x = car.group.position.x;
    car.update(1 / 60, 1, 1);
    expect((car.group.position.x - x) * 60).toBeGreaterThan(5); // off at the speed built up
  });

  it("keeps sliding after release and settles to neutral", () => {
    const car = setup();
    drive(car, 1, 1, 60);
    const released = car.group.position.x;
    car.release();
    drive(car, 2, 0, 60);
    expect(car.group.position.x).toBeGreaterThan(released);
    expect(Math.abs(car.chassis.rotation.z)).toBeLessThan(0.01);
    expect(Math.abs(car.group.rotation.y)).toBeLessThan(0.01);
    for (const pivot of car.frontWheels) expect(Math.abs(pivot.rotation.y)).toBeLessThan(0.01);
  });

  it("does not steer when steering is off", () => {
    const car = setup();
    car.steering = false;
    drive(car, 1, 1, 60);
    expect(car.group.position.x).toBe(0);
  });

  it("reset eases back to the start pose and ignores input meanwhile", () => {
    const car = setup();
    const tweens = createTweens();
    drive(car, 1, 1, 60);
    const from = car.group.position.x;
    car.reset(tweens);

    for (let i = 0; i < 30; i++) {
      tweens.update(1 / 60);
      car.update(1 / 60, 1, 1); // steering still on, but the tween owns the position
    }
    expect(car.group.position.x).toBeLessThan(from);

    car.steering = false; // as the game does while resetting
    for (let i = 0; i < 60; i++) {
      tweens.update(1 / 60);
      car.update(1 / 60, 1, 1);
    }
    expect(car.group.position.x).toBeCloseTo(0);
    expect(car.chassis.rotation.z).toBeCloseTo(0);
    expect(car.group.rotation.y).toBeCloseTo(0, 2);
  });

  it("reset also brings back a car a crash threw about (the wreck node)", () => {
    const car = setup();
    const tweens = createTweens();
    car.wreck.position.set(1, 0.5, 3);
    car.wreck.rotation.set(0.3, 2.5, -0.2);
    car.reset(tweens);
    car.steering = false;
    for (let i = 0; i < 90; i++) {
      tweens.update(1 / 60);
      car.update(1 / 60, 1, 0);
    }
    expect(car.wreck.position.length()).toBeCloseTo(0);
    expect(car.wreck.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0);
  });

  it("knows its body's box in the wreck node's frame", () => {
    const size = setup().box.getSize(new THREE.Vector3());
    expect([size.x, size.y, size.z]).toEqual([2, 1, 4].map((v) => expect.closeTo(v, 5)));
  });

  it("takes its mirrors off its body, a node each to come off: out of its box, not of its bounds", () => {
    // a body modelled as one mesh (not indexed, as FBXLoader's), mirrors standing out of its sides
    const mirror = (/** @type {number} */ side) =>
      new THREE.BoxGeometry(0.3, 0.2, 0.2).translate(side * 1.1, 0.3, -0.5).toNonIndexed();
    const body = new THREE.BoxGeometry(2, 1, 4).toNonIndexed();
    const car = setup(
      /** @type {THREE.BufferGeometry} */ (mergeGeometries([body, mirror(-1), mirror(1)])),
    );
    /** @type {THREE.Object3D[]} */
    const mirrors = [];
    car.wreck.traverse((node) => node.userData.part === "mirror" && mirrors.push(node));
    expect(mirrors).toHaveLength(2);
    const sides = mirrors.map(
      (node) => new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()).x,
    );
    expect(Math.sign(sides[0]) * Math.sign(sides[1])).toBe(-1); // one each side
    const size = car.box.getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(2, 5); // the crash's box: the body's, they come off
    expect(car.getBounds(new THREE.Box3()).getSize(new THREE.Vector3()).x).toBeCloseTo(2.5, 5);
  });
});

describe("car reset", () => {
  it("blinks back to the start after a crash, and shows at the end; at rest, it does not", () => {
    const car = setup();
    const tweens = createTweens();
    car.wreck.position.set(1, 0, 3); // where a crash threw it
    car.reset(tweens);
    /** @type {boolean[]} */
    const shown = [];
    for (let t = 0; t < CAR.resetDuration; t += 1 / 60) {
      tweens.update(1 / 60);
      shown.push(car.wreck.visible);
    }
    tweens.update(1 / 60);
    expect(shown.filter((visible) => !visible).length).toBeGreaterThan(10); // off half the time
    expect(shown.filter((visible) => visible).length).toBeGreaterThan(10);
    expect(car.wreck.visible).toBe(true);
    car.reset(tweens); // already at the start
    for (let t = 0; t < CAR.resetDuration; t += 1 / 60) {
      tweens.update(1 / 60);
      expect(car.wreck.visible).toBe(true);
    }
  });
});

describe("car wheels", () => {
  /** The wheel model inside mount -> steer -> spin -> mirror. @param {THREE.Object3D} mount */
  const modelOf = (mount) => mount.children[0].children[0].children[0].children[0];

  /** World position of the modelled axle (the wheel model's origin). @param {THREE.Object3D} pivot */
  const axleOf = (pivot) => {
    pivot.updateWorldMatrix(true, true);
    return modelOf(pivot).getWorldPosition(new THREE.Vector3());
  };

  it("keep the v1 placement (lifted by CAR.lift): axle at the v1 model origin, pivot mid-width", () => {
    const car = setup();
    const [backLeft, , backRight] = car.wreck.children.slice(1);
    const [lx, ly, lz] = CAR.wheels[0];
    const [rx, ry, rz] = CAR.wheels[2];

    const lift = CAR.lift;
    expect(axleOf(backLeft).distanceTo(new THREE.Vector3(lx, ly + lift, lz))).toBeLessThan(1e-6);
    expect(axleOf(backRight).distanceTo(new THREE.Vector3(rx, ry + lift, rz))).toBeLessThan(1e-6);
    expect(backLeft.position.x).toBeCloseTo(lx + WIDTH_OFFSET);
    expect(backRight.position.x).toBeCloseTo(rx - WIDTH_OFFSET); // mirrored
    expect(backLeft.position.y).toBeCloseTo(ly);
    expect(backLeft.position.z).toBeCloseTo(lz);
  });

  it("spin around the modelled axle, not the off-axis bounding box (no wobble)", () => {
    const car = setup();
    const back = car.wreck.children[1];
    const before = axleOf(back);
    for (let i = 0; i < 37; i++) car.update(1 / 60, 1, 0); // wheels spin, the car stays put
    expect(axleOf(back).distanceTo(before)).toBeLessThan(1e-6);
  });

  it("roll as far as the road goes by under them, however fast", () => {
    const car = setup();
    const [{ spin, radius }] = wheelsOf(car.wreck);
    car.update(0.5, 2, 0); // half a second at twice the speed
    expect(-spin.rotation.x * radius).toBeCloseTo(WORLD.speed * 2 * 0.5, 6);
  });

  it("steer around the middle of the wheel", () => {
    const car = setup();
    const front = car.frontWheels[0];
    const pivotBefore = front.getWorldPosition(new THREE.Vector3());
    drive(car, 0.7, -1, 60);
    car.group.position.x = 0;
    car.group.rotation.set(0, 0, 0);
    expect(front.rotation.y).toBeGreaterThan(0);
    expect(front.getWorldPosition(new THREE.Vector3()).distanceTo(pivotBefore)).toBeLessThan(1e-6);
    const mount = /** @type {THREE.Object3D} */ (front.parent);
    expect(axleOf(mount).distanceTo(pivotBefore)).toBeCloseTo(WIDTH_OFFSET);
  });

  it("drops empty helper branches from the wheel model", () => {
    const car = setup();
    let groupsWithoutMesh = 0;
    car.group.traverse((object) => {
      if (object.type !== "Group") return;
      let hasMesh = false;
      object.traverse((o) => (hasMesh ||= o instanceof THREE.Mesh));
      if (!hasMesh) groupsWithoutMesh++;
    });
    expect(groupsWithoutMesh).toBe(0);
  });
});

describe("fuel cap", () => {
  it("sits on the right rear wing, facing out, outlined, a part of the body's mesh", () => {
    // as big as the Bolones' body, where it is in the car
    const shape = new THREE.BoxGeometry(3.1, 2.07, 7.64).translate(0.013, 1.485 - 0.56, -0.09);
    const car = setup(shape);
    const meshes = /** @type {THREE.Mesh[]} */ (car.wreck.getObjectsByProperty("isMesh", true));
    const body = /** @type {THREE.Mesh} */ (meshes.find(({ geometry }) => geometry === shape));
    const cap = /** @type {THREE.Mesh} */ (body.children.find((child) => !child.userData.isWire));
    expect(cap).toBeDefined();
    const at = cap.getWorldPosition(new THREE.Vector3()).sub(car.group.position);
    const [z, y] = CAR.fuelCap.at;
    expect(at.x).toBeGreaterThan(1.5); // the right side, on its face
    expect(at.y).toBeCloseTo(y, 5);
    expect(at.z).toBeCloseTo(z, 5);
    const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(
      cap.getWorldQuaternion(new THREE.Quaternion()),
    );
    expect(facing.x).toBeCloseTo(1, 5); // out to the right
    expect(cap.children.some(({ userData }) => userData.isWire)).toBe(true);
  });
});
