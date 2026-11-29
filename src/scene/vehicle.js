import * as THREE from "three";
import { CAR } from "../config.js";
import { partOf, wheelsOf } from "./rig.js";
import { createTrafficModels } from "./traffic.js";
import { TRAFFIC_MODELS } from "./trafficModels.js";
import { solidMeshes } from "./wire.js";

const UP = new THREE.Vector3(0, 1, 0);

/**
 * A traffic car named in the address, as garage.html names it (`?car=Honeker`) or on its own
 * (`?honeker`), in any case, the first so named in the address: its TRAFFIC_MODELS label, or
 * undefined (the game: the Bolones).
 *
 * @param {string} search location.search
 */
export function vehicleFrom(search) {
  const asked = [...new URLSearchParams(search)].map(([key, value]) =>
    key === "car" ? value : key,
  );
  for (const name of asked) {
    const model = TRAFFIC_MODELS.find(({ label }) => label.toLowerCase() === name.toLowerCase());
    if (model) return model.label;
  }
  return undefined;
}

/**
 * A traffic car as the player's, built as buildBolones() builds the Bolones (scene/bolones.js),
 * in the Bolones' colours: turned round to face -z as it does, its body under the chassis (rolling
 * about the axles), its wheels on their mounts in the wreck. The mounts stay as they are, the
 * wheels turned in them: the crash's physics takes where they are for what the car is
 * (game/crash/vehicle.js), the front ones those that steer. Its own geometry, not the traffic's
 * templates' (game/crash/shape.js measures a car once a geometry, the way it faces).
 *
 * @param {string} label
 * @param {import("./materials.js").Materials} materials
 */
export function buildTrafficCar(label, materials) {
  const [model] = createTrafficModels(materials, label);
  if (!model) throw new Error(`no traffic car is called ${label}`);
  const { radius } = wheelsOf(model)[0];

  const body = new THREE.Group();
  body.rotation.y = Math.PI;
  body.position.y = -radius; // the axles' line
  const chassis = new THREE.Group().add(body);
  chassis.position.y = radius;

  /** @type {THREE.Object3D[]} */
  const mounts = [];
  for (const child of [...model.children]) {
    if (child.userData.far) continue; // drawn whole, always: it is the one in view
    if (child.userData.part !== "wheel") {
      body.add(child);
      continue;
    }
    child.position.applyAxisAngle(UP, Math.PI);
    wheelsOf(child)[0].spin.children[0].rotation.y = Math.PI; // its outside out
    mounts.push(child);
  }
  const wheels = mounts.map((mount) => wheelsOf(mount)[0]);

  // the Bolones' colours (not by dress(): it would throw the traffic's shared materials away)
  for (const root of [body, ...mounts]) {
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.name === "lamp") return;
      object.material = object.userData.isWire ? materials.wire.bolones : materials.solid.bolones;
    });
  }

  const wreck = new THREE.Group().add(chassis, ...mounts);
  const group = new THREE.Group().add(wreck);
  group.position.y = CAR.lift;
  group.updateMatrixWorld(true);
  // the crash's box: the body's, bumpers too, not its mirrors' (they come off)
  const box = new THREE.Box3();
  for (const mesh of solidMeshes(body)) {
    if (partOf(mesh, body)?.userData.part !== "mirror") box.expandByObject(mesh);
  }
  box.translate(group.position.clone().negate());

  return {
    group,
    wreck,
    chassis,
    body,
    box,
    spins: wheels.map(({ spin }) => spin),
    frontWheels: wheels.filter(({ mount }) => mount.userData.steers).map(({ steer }) => steer),
    radius,
    mass: /** @type {number} */ (model.userData.mass),
    label,
  };
}
