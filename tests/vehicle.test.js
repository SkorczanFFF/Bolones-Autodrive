import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { TRAFFIC } from "../src/config.js";
import { buildTrafficCar, vehicleFrom } from "../src/scene/vehicle.js";
import { TRAFFIC_MODELS } from "../src/scene/trafficModels.js";
import { testMaterials as materials } from "./helpers.js";

describe("a traffic car driven in place of the Bolones", () => {
  it("is named in the address, in any case; nothing else is one", () => {
    expect(vehicleFrom("?honeker")).toBe("Honeker");
    expect(vehicleFrom("?stats&RAMSES")).toBe("Ramses");
    expect(vehicleFrom("?car=kredens&view=side")).toBe("Kredens"); // as garage.html has it
    expect(vehicleFrom("?car=none")).toBeUndefined();
    expect(vehicleFrom("?car=Honeker&ramses")).toBe("Honeker"); // the first named
    expect(vehicleFrom("?ramses&car=Honeker")).toBe("Ramses");
    expect(vehicleFrom("?stats")).toBeUndefined();
    expect(vehicleFrom("")).toBeUndefined();
  });

  it("faces -z as the Bolones, its front wheels steering, in the Bolones' colours", () => {
    const dressed = materials();
    for (const { label, length } of TRAFFIC_MODELS) {
      const car = buildTrafficCar(label, dressed);
      expect(car.label).toBe(label);
      expect(car.mass).toBeGreaterThan(0);
      expect(car.frontWheels).toHaveLength(2);
      expect(car.spins).toHaveLength(4);
      for (const steer of car.frontWheels) {
        const mount = /** @type {THREE.Object3D} */ (steer.parent);
        expect(mount.position.z, label).toBeLessThan(0); // the nose towards -z
        expect(mount.parent).toBe(car.wreck);
        expect(mount.quaternion.equals(new THREE.Quaternion())).toBe(true); // mounts unturned
      }
      // as long as traced, bumper to bumper, standing on the axles' line
      const size = car.box.getSize(new THREE.Vector3());
      expect(size.z, label).toBeCloseTo(length * TRAFFIC.scale, 1);
      expect(car.chassis.position.y).toBeCloseTo(car.radius, 6);
      car.group.traverse((object) => {
        expect(object.userData.far, label).toBeFalsy(); // drawn whole
        if (!(object instanceof THREE.Mesh) || object.name === "lamp") return;
        const { solid, wire } = { solid: dressed.solid.bolones, wire: dressed.wire.bolones };
        expect(object.material).toBe(object.userData.isWire ? wire : solid);
      });
    }
    expect(() => buildTrafficCar("Trabant", dressed)).toThrow(/Trabant/);
  });
});
