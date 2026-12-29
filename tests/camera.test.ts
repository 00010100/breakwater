import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { CAMERA_MODES, type CameraMode, CameraRig, nextCamera } from "../src/game/render/camera";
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
describe.each(CAMERA_MODES)("камера %s", (mode) => {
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

/** Как движется картинка за круг: поворот, скорость и её рывки. */
function motion(mode: CameraMode, route: string, seconds: (frame: number) => number = () => 1 / 60) {
  const rig = new CameraRig(mode);
  const view = new THREE.Vector3();
  const at = new THREE.Vector3();
  let prev: { angle: number; x: number; z: number } | null = null;
  let speed: { x: number; z: number } | null = null;
  const out = { turn: 0, jerk: 0 };
  let frame = 0;
  driveLaps(2, { route }, undefined, (sim) => {
    const subject = cameraSubject(track, sim);
    const dt = seconds(frame);
    if (frame++ === 0) rig.snap(subject);
    rig.update(subject, dt);
    rig.camera.getWorldDirection(view);
    // Точка земли в центре кадра.
    at.copy(rig.camera.position).addScaledVector(view, -rig.camera.position.y / view.y);
    const now = { angle: Math.atan2(view.x, -view.z), x: at.x, z: at.z };
    if (prev) {
      const turn = Math.atan2(Math.sin(now.angle - prev.angle), Math.cos(now.angle - prev.angle));
      out.turn = Math.max(out.turn, THREE.MathUtils.radToDeg(Math.abs(turn)) / dt);
      const v = { x: (now.x - prev.x) / dt, z: (now.z - prev.z) / dt };
      if (speed) out.jerk = Math.max(out.jerk, Math.hypot(v.x - speed.x, v.z - speed.z));
      speed = v;
    }
    prev = now;
  });
  return out;
}

describe("камера не укачивает", () => {
  it.each(["calm", "far", "top"] as const)("%s не вращает мир", (mode) => {
    expect(motion(mode, "long").turn).toBeLessThan(0.001);
  });

  it("плавный поворот заметно медленнее быстрого", () => {
    for (const route of [MAIN, "long"]) {
      const slow = motion("slow", route).turn;
      expect(slow).toBeLessThan(32);
      expect(slow).toBeLessThan(motion("turn", route).turn * 0.7);
    }
  });

  it.each(["calm", "slow"] as const)("%s: на развилке и в заносе кадр не дёргается", (mode) => {
    // Скачок скорости картинки за один кадр, м/с.
    for (const route of [MAIN, "long"]) expect(motion(mode, route).jerk).toBeLessThan(1.5);
  });

  it("удар в борт двигает машину по экрану, а не мир", () => {
    const racer = driveLaps(1);
    const rig = new CameraRig("calm");
    rig.snap(cameraSubject(track, racer));
    const before = rig.camera.position.clone();
    const { car } = racer;
    const pushed = { x: car.x, y: car.y, vx: car.vx, vy: car.vy };
    // Машину снесло на 3 м вбок за один кадр.
    const side = { x: car.vy, y: -car.vx };
    const k = 3 / Math.hypot(side.x, side.y);
    pushed.x += side.x * k;
    pushed.y += side.y * k;
    rig.update(cameraSubject(track, racer, pushed), 0);
    expect(rig.camera.position.distanceTo(before)).toBeLessThan(0.2);
  });

  it("C перебирает все виды по кругу, первый самый спокойный", () => {
    const seen: CameraMode[] = [];
    let mode: CameraMode = CAMERA_MODES[0];
    do {
      seen.push(mode);
      mode = nextCamera(mode);
    } while (mode !== CAMERA_MODES[0]);
    expect(seen).toEqual(["calm", "far", "top", "slow", "turn"]);
  });
});
