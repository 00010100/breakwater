import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { type CameraMode, CameraRig } from "../src/game/render/camera";
import { cameraSubject } from "../src/game/render/subject";
import { loadPhysics } from "../src/game/sim/sim";
import { MAIN, pathOf } from "../src/game/sim/track";
import { driveLaps, track } from "./helpers";

beforeAll(loadPhysics);

const screens: [number, number][] = [
  [667, 375],
  [844, 390],
  [1366, 768],
];
const modes: CameraMode[] = ["track", "fixed"];

describe.each(modes)("камера %s", (mode) => {
  it.each(screens)("на %i×%i видно дорогу на 1,2 с вперёд по всему кругу", (w, h) => {
    for (const route of [MAIN, "long"]) {
      const branch = track.branches.find((b) => b.id === route);
      const rig = new CameraRig(mode);
      rig.setAspect(w / h);
      const p = new THREE.Vector3();
      let worst = { edge: 0, at: 0 };
      let started = false;
      driveLaps(2, { route }, undefined, (sim) => {
        const subject = cameraSubject(track, sim);
        if (!started) rig.snap(subject);
        started = true;
        rig.update(subject, 1 / 60);

        // Точка дороги, где машина будет через 1,2 с.
        let { path, s } = sim.location;
        s += Math.hypot(sim.car.vx, sim.car.vy) * 1.2;
        const on = track.branches.find((b) => b.id === path);
        if (on && s > on.path.length) {
          s = on.to + s - on.path.length;
          path = MAIN;
        } else if (branch && path === MAIN && sim.location.s <= branch.from && s > branch.from) {
          s -= branch.from;
          path = branch.id;
        }
        const goal = pathOf(track, path).at(s);
        p.set(goal.x, 0, -goal.y).project(rig.camera);
        const edge = Math.max(Math.abs(p.x), Math.abs(p.y));
        if (edge > worst.edge) worst = { edge, at: sim.location.progress };

        // Сама машина не уходит к краю.
        p.set(sim.car.x, 0, -sim.car.y).project(rig.camera);
        expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(0.75);
      });
      expect(worst.edge, `метр ${worst.at.toFixed(0)}, ветка ${route}`).toBeLessThan(0.95);
    }
  });
});
