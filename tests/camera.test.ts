import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { CAMERA_MODES, type CameraMode, CameraRig, type CameraSubject, DISTANCES, freeDistance, type Guard, nextCamera, snapDistance } from "../src/game/render/camera";
import { CarHold } from "../src/game/render/carHold";
import { cameraSubject } from "../src/game/render/subject";
import { CARS } from "../src/game/content/cars";
import { loadoutOf } from "../src/game/content/upgrades";
import { Match } from "../src/game/match";
import { loadPhysics } from "../src/game/sim/sim";
import { firstWall, locate, MAIN, pathOf } from "../src/game/sim/track";
import { drive, driveLaps, track, TRACK_KITS } from "./helpers";

beforeAll(loadPhysics);

const screens: [number, number][] = [
  [667, 375],
  [844, 390],
  [1366, 768],
];
/** За сколько секунд видно дорогу. Самый крупный вид держит машину почти посередине и видит меньше. */
const sightOf = (mode: CameraMode, tied: boolean) => (mode === "iso" && tied ? 0.95 : 1.2);
describe.each(CAMERA_MODES.flatMap((mode) => [[mode, true], [mode, false]] as const))("камера %s, привязана: %s", (mode, tied) => {
  it.each(screens)("на %i×%i видно дорогу вперёд по всему кругу", (w, h) => {
    for (const route of [MAIN, "long"]) {
      const branch = track.branches.find((b) => b.id === route);
      const rig = Object.assign(new CameraRig(mode), { tied });
      rig.setAspect(w / h);
      const p = new THREE.Vector3();
      let worst = { edge: 0, at: 0 };
      let started = false;
      driveLaps(2, { route }, undefined, (sim) => {
        const subject = cameraSubject(track, sim);
        if (!started) rig.snap(subject);
        started = true;
        rig.update(subject, 1 / 60);

        // Точка дороги, где машина скоро будет.
        let { path, s } = sim.location;
        s += Math.hypot(sim.car.vx, sim.car.vy) * sightOf(mode, tied);
        const on = track.branches.find((b) => b.id === path);
        if (on && s > on.path.length) {
          s = on.to + s - on.path.length;
          path = MAIN;
        } else if (branch && path === MAIN && sim.location.s <= branch.from && s > branch.from) {
          s -= branch.from;
          path = branch.id;
        }
        const goal = pathOf(track, path).spot(s, 0);
        p.set(goal.x, goal.z, -goal.y).project(rig.camera);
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
function motion(mode: CameraMode, route: string, distance = 1, tied = true) {
  const rig = Object.assign(new CameraRig(mode), { tied });
  rig.reach = distance;
  const view = new THREE.Vector3();
  const at = new THREE.Vector3();
  let prev: { angle: number; x: number; z: number } | null = null;
  let speed: { x: number; z: number } | null = null;
  const out = { turn: 0, jerk: 0 };
  let frame = 0;
  driveLaps(2, { route }, undefined, (sim) => {
    const subject = cameraSubject(track, sim);
    const dt = 1 / 60;
    if (frame++ === 0) rig.snap(subject);
    rig.update(subject, dt);
    rig.camera.getWorldDirection(view);
    // Точка земли в центре кадра. В виде сзади она далеко, поэтому смотрим за самой камерой.
    const reach = mode === "chase" ? 0 : -rig.camera.position.y / view.y;
    at.copy(rig.camera.position).addScaledVector(view, reach);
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
  it.each(["iso", "calm", "far", "top"] as const)("%s не вращает мир", (mode) => {
    for (const tied of [true, false]) expect(motion(mode, "long", 1, tied).turn).toBeLessThan(0.001);
  });

  it("плавный поворот заметно медленнее быстрого", () => {
    for (const route of [MAIN, "long"]) {
      const slow = motion("slow", route).turn;
      expect(slow).toBeLessThan(32);
      expect(slow).toBeLessThan(motion("turn", route).turn * 0.7);
    }
  });

  it.each(["iso", "chase", "calm", "slow"] as const)("%s: на развилке и в заносе кадр не дёргается", (mode) => {
    // Скачок скорости картинки за один кадр, м/с.
    for (const route of [MAIN, "long"]) for (const tied of [true, false]) expect(motion(mode, route, 1, tied).jerk).toBeLessThan(1.5);
  });

  it.each(DISTANCES.map((d) => [d.name, d.value] as const))("вид сзади на дистанции «%s» едет так же ровно", (_, distance) => {
    for (const route of [MAIN, "long"]) for (const tied of [true, false]) expect(motion("chase", route, distance, tied).jerk).toBeLessThan(1.6);
  });

  it.each(["iso", "chase", "calm"] as const)("%s: удар в борт двигает машину по экрану, а не мир", (mode) => {
    const racer = driveLaps(1);
    const rig = new CameraRig(mode);
    rig.snap(cameraSubject(track, racer));
    const before = rig.camera.position.clone();
    const { car } = racer;
    const pushed = { x: car.x, y: car.y, z: car.z, vx: car.vx, vy: car.vy, heading: car.heading };
    // Машину снесло на 3 м вбок за один кадр.
    const side = { x: car.vy, y: -car.vx };
    const k = 3 / Math.hypot(side.x, side.y);
    pushed.x += side.x * k;
    pushed.y += side.y * k;
    rig.update(cameraSubject(track, racer, pushed), 0);
    expect(rig.camera.position.distanceTo(before)).toBeLessThan(0.2);
  });

  it("C перебирает все виды по кругу, первые два крупные", () => {
    const seen: CameraMode[] = [];
    let mode: CameraMode = CAMERA_MODES[0];
    do {
      seen.push(mode);
      mode = nextCamera(mode);
    } while (mode !== CAMERA_MODES[0]);
    expect(seen).toEqual(["iso", "chase", "calm", "far", "top", "slow", "turn"]);
  });
});

describe("привязка к машине", () => {
  interface Ball { x: number; y: number; vx: number; vy: number }
  /** Точка едет за машиной seconds секунд. push меняет скорость или место машины, step — длина кадра. */
  const follow = (push: (t: number, car: Ball, frame: number) => void, seconds = 2, step = 1 / 60) => {
    const car: Ball = { x: 0, y: 0, vx: 0, vy: 30 };
    const hold = new CarHold();
    hold.snap(car as CameraSubject);
    return Array.from({ length: Math.round(seconds / step) }, (_, i) => {
      push(i * step, car, i);
      car.x += car.vx * step;
      car.y += car.vy * step;
      hold.update(car as CameraSubject, step);
      return { x: hold.x, y: hold.y, off: { x: hold.x - car.x, y: hold.y - car.y } };
    });
  };
  const far = (path: ReturnType<typeof follow>) => Math.max(...path.map((q) => Math.hypot(q.off.x, q.off.y)));

  it("на прямой отставания нет, на торможении и в шпильке оно меньше полуметра", () => {
    expect(far(follow(() => undefined))).toBeLessThan(1e-6);
    expect(far(follow((t, car) => (car.vy = Math.max(16, 30 - 14 * t))))).toBeLessThan(0.25);
    // Радиус 14 м на 58 км/ч.
    expect(far(follow((t, car) => Object.assign(car, { vx: 16 * Math.sin((16 / 14) * t), vy: 16 * Math.cos((16 / 14) * t) }), 4).slice(60))).toBeLessThan(0.32);
  });

  it("удар о борт проходит мягко, один раз и без качания обратно", () => {
    const path = follow((_, car, i) => i === 30 && Object.assign(car, { vx: -8, vy: 22 }));
    expect(far(path)).toBeLessThan(0.6);
    // Отстаёт всё время в одну сторону и через полсекунды снова на машине.
    expect(Math.min(...path.slice(31).map((q) => q.off.x))).toBeGreaterThan(-0.001);
    expect(Math.hypot(path[62].off.x, path[62].off.y)).toBeLessThan(0.1);
    // Скорость картинки за кадр меняется меньше чем на четверть того, на сколько изменилась скорость машины.
    const speed = path.slice(1).map((q, i) => ({ x: (q.x - path[i].x) * 60, y: (q.y - path[i].y) * 60 }));
    expect(Math.max(...speed.slice(1).map((v, i) => Math.hypot(v.x - speed[i].x, v.y - speed[i].y)))).toBeLessThan(0.28 * Math.hypot(8, 8));
  });

  it("машину переставили на три метра: точка доезжает плавно и не проскакивает", () => {
    const path = follow((_, car, i) => i === 30 && (car.x += 3)).slice(30);
    expect(path[0].off.x).toBeLessThan(-2.6);
    expect(Math.max(...path.map((q) => q.off.x))).toBeLessThan(0.001);
    expect(Math.abs(path[45].off.x)).toBeLessThan(0.1);
  });

  it("дрожание машины у борта до кадра почти не доходит", () => {
    const path = follow((_, car, i) => (car.x += i % 2 ? 0.06 : -0.06));
    const xs = path.slice(30).map((q) => q.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.02);
  });

  it("на 30, 60 и 120 кадрах едет одинаково, а на паузе стоит", () => {
    const turn = (t: number, car: Ball) => Object.assign(car, { vx: 20 * Math.sin(t), vy: 20 * Math.cos(t) });
    const [a, b, c] = [30, 60, 120].map((fps) => follow(turn, 2, 1 / fps).at(-1)!.off);
    for (const q of [a, c]) expect(Math.hypot(q.x - b.x, q.y - b.y)).toBeLessThan(0.05);
    const hold = new CarHold();
    const car = { x: 5, y: 5, vx: 20, vy: 0 } as CameraSubject;
    hold.snap(car);
    for (let i = 0; i < 60; i++) hold.update(car, 1 / 60);
    expect([hold.x, hold.y]).toEqual([5, 5]);
  });

  it.each(["iso", "chase", "calm", "far", "top", "slow", "turn"] as const)("%s: занос и полёт с трамплина кадр не поворачивают и не качают", (mode) => {
    const racer = driveLaps(1);
    const look = (heading: number, z: number) => {
      const rig = new CameraRig(mode);
      rig.snap(cameraSubject(track, racer));
      for (let i = 1; i <= 20; i++) rig.update(cameraSubject(track, racer, { ...racer.car, x: racer.car.x + (racer.car.vx * i) / 60, y: racer.car.y + (racer.car.vy * i) / 60, heading: racer.car.heading + heading, z }), 1 / 60);
      return rig.camera.matrixWorld.toArray();
    };
    expect(look(0.6, 1.2)).toEqual(look(0, 0));
  });
});

describe("дистанция вида сзади", () => {
  let subject: ReturnType<typeof cameraSubject>;
  let car: { x: number; y: number; heading: number };
  beforeAll(() => {
    const solo = driveLaps(1);
    car = solo.car;
    // Машина стоит: видно только переезд самой камеры.
    subject = { ...cameraSubject(track, solo), along: 0 };
  });
  /** Ширина машины на экране, доля. Самое широкое место — задние колёса: 2,57 м, 1,75 м за серединой. */
  const width = (rig: CameraRig) => {
    const [sn, cs] = [Math.sin(car.heading), Math.cos(car.heading)];
    const x = [-1.285, 1.285].map((side) => new THREE.Vector3(car.x - sn * 1.75 + cs * side, 0.5, -(car.y - cs * 1.75 - sn * side)).project(rig.camera).x);
    return Math.abs(x[1] - x[0]) / 2;
  };
  const at = (reach: number, aspect = 16 / 9) => {
    const rig = new CameraRig("chase");
    rig.setAspect(aspect);
    rig.reach = reach;
    rig.snap(subject);
    return rig;
  };

  it("близко, стандарт и далеко: машина занимает столько экрана, сколько задумано", () => {
    const [near, usual, far] = DISTANCES.map((d) => width(at(d.value)));
    expect(near).toBeGreaterThan(0.22);
    expect(near).toBeLessThan(0.28);
    expect(usual).toBeGreaterThan(0.16);
    expect(usual).toBeLessThan(0.2);
    expect(far).toBeGreaterThan(0.11);
    expect(far).toBeLessThan(0.15);
  });

  it("обычная дистанция — прежняя камера: 9,5 м назад и 4,4 м вверх", () => {
    const { position } = at(1).camera;
    expect(position.y).toBeCloseTo(4.4, 6);
    expect(Math.hypot(position.x - car.x, -position.z - car.y)).toBeCloseTo(9.5, 0);
  });

  it("новая дистанция встаёт за 0,15–0,25 с и без скачка", () => {
    const rig = at(1);
    rig.reach = 1.4;
    const from = rig.camera.position.clone();
    const goal = at(1.4).camera.position;
    const steps = Array.from({ length: 24 }, () => {
      const before = rig.camera.position.clone();
      rig.update(subject, 1 / 60);
      return { step: rig.camera.position.distanceTo(before), left: rig.camera.position.distanceTo(goal) / from.distanceTo(goal) };
    });
    expect(steps[8].left).toBeGreaterThan(0.1);
    expect(steps[14].left).toBeLessThan(0.1);
    expect(Math.max(...steps.map((q) => q.step))).toBeLessThan(1);
  });

  it("остальные виды дистанцию не замечают", () => {
    for (const mode of CAMERA_MODES.filter((m) => m !== "chase")) {
      const [a, b] = [1, 0.75].map((reach) => {
        const rig = new CameraRig(mode);
        rig.reach = reach;
        rig.snap(subject);
        return rig.camera.matrixWorld.toArray();
      });
      expect(a).toEqual(b);
    }
  });

  it("за стеной камера подходит ближе, пока машину снова не видно", () => {
    expect(freeDistance(1.4, () => false)).toBe(1.4);
    expect(freeDistance(1.4, (k) => k > 1.01)).toBeCloseTo(1, 6);
    expect(freeDistance(1, () => true)).toBe(0.55);
  });

  it("запись приводится к шагу 0,05 и границам", () => {
    expect([1.02, 1.03, 0.2, 9, NaN, "1.2", undefined].map(snapDistance)).toEqual([1, 1.05, 0.75, 1.4, 1, 1, 1]);
  });

  it("динамический кадр: до +4° на скорости, до +7° с нитро, без настройки не меняется", () => {
    const rig = at(1);
    const settle = (speed: number | null, nitro: boolean) => {
      for (let i = 0; i < 300; i++) rig.rush(speed, nitro, 1 / 60);
      return rig.widening;
    };
    const eye = rig.camera.position.clone();
    expect(settle(null, true)).toBe(0);
    expect(settle(0.5, false)).toBe(0);
    expect(settle(1, false)).toBeCloseTo(4, 2);
    expect(settle(1.18, true)).toBeCloseTo(7, 2);
    expect((rig.camera as THREE.PerspectiveCamera).fov).toBeCloseTo(59, 2);
    expect(rig.camera.position.distanceTo(eye)).toBe(0);
    expect(settle(null, false)).toBe(0);
  });
});

/** Крупные виды в гонке с соперниками на самой быстрой машине. */
describe.each(TRACK_KITS.map((k) => [k.name, k] as const))("крупные виды: %s", (_, { track, routes }) => {
  it.each([["привязана", true], ["едет сама", false]] as const)("камера %s: машина в кадре, поворот видно заранее, вид сзади не выходит за дорогу", (_, tied) => {
    const fastest = CARS.reduce((a, b) => (b.maxSpeed > a.maxSpeed ? b : a));
    const match = new Match(track, 5, { car: fastest, loadout: loadoutOf("rocket", "mine") }, routes);
    const { sim, player } = match;
    const rigs = [Object.assign(new CameraRig("iso"), { tied }), ...DISTANCES.map((d) => Object.assign(new CameraRig("chase"), { reach: d.value, tied }))];
    const p = new THREE.Vector3();
    const tilt = new Set<string>();
    /** Куда смотрела каждая камера сзади в прошлом кадре и самый резкий поворот вверх-вниз за кадр. */
    const pitch: number[] = [];
    let nod = 0;
    /** Как далеко машина уходила со своего места, доли кадра. */
    const worst = { iso: 0, chase: 0 };
    let started = false;
    drive(match, 5, true, () => {
      if (sim.countdown > 0) return false;
      const subject = cameraSubject(track, player);
      const jump = !started || player.events.some((e) => e.type === "return");
      started = true;
      const { car, location } = player;
      const branch = track.branches.find((b) => b.id === location.path);
      /** Дорога через столько секунд хода. */
      const later = (seconds: number) => {
        let { path, s } = location;
        s += Math.hypot(car.vx, car.vy) * seconds;
        if (branch && s > branch.path.length) [path, s] = [MAIN, s + branch.to - branch.path.length];
        return pathOf(track, path).spot(s, 0);
      };
      const where = `${location.path} ${location.s.toFixed(0)}`;
      for (const rig of rigs) {
        rig.setAspect(16 / 9);
        if (jump) rig.snap(subject);
        else rig.update(subject, 1 / 60);
        p.set(car.x, car.z, -car.y).project(rig.camera);
        expect(Math.max(Math.abs(p.x), Math.abs(p.y)), `${rig.mode}: машина, ${where}`).toBeLessThan(0.85);
        if (tied) worst[rig.mode === "iso" ? "iso" : "chase"] = Math.max(worst[rig.mode === "iso" ? "iso" : "chase"], rig.mode === "iso" ? Math.hypot((p.x * 16) / 9, p.y) / 2 : Math.abs(p.x) / 2);
        const goal = later(tied && rig.mode === "iso" ? 0.85 : 1.1);
        p.set(goal.x, goal.z, -goal.y).project(rig.camera);
        expect(Math.max(Math.abs(p.x), Math.abs(p.y)), `${rig.mode}: дорога, ${where}`).toBeLessThan(1);
      }
      rigs.slice(1).forEach(({ camera }, i) => {
        const under = locate(track, camera.position.x, -camera.position.z, camera.position.y - 4);
        const { halfWidth } = pathOf(track, under.path).at(under.s);
        expect(halfWidth - Math.abs(under.offset), `камера не над дорогой, ${where}`).toBeGreaterThan(0);
        expect(firstWall(track, car, { x: camera.position.x, y: -camera.position.z, z: camera.position.y - 4 }), `стена перед машиной, ${where}`).toBeNull();
        camera.getWorldDirection(p);
        tilt.add(p.y.toFixed(4));
        if (!jump) nod = Math.max(nod, Math.abs(p.y - pitch[i]));
        pitch[i] = p.y;
      });
      return player.race.laps.length >= 2;
    });
    expect(player.race.laps.length).toBeGreaterThanOrEqual(2);
    // Привязанная машина не ходит по экрану. Сзади её сдвигает только борт, за который камере нельзя.
    if (tied) {
      expect(worst.iso).toBeLessThan(0.2);
      expect(worst.chase).toBeLessThan(0.26);
    }
    // Горизонт не качается. На подъёмах взгляд идёт за дорогой, но не быстрее 6° в секунду.
    if (!track.relief) expect(tilt.size).toBe(1);
    expect(nod).toBeLessThan(0.1 / 60);
    sim.dispose();
  });
});

describe("машина и кнопки на экране", () => {
  // Блоки кнопок из вёрстки, доли экрана: руль слева, оружие и тормоз справа.
  const phone = (w: number, h: number): Guard => ({ left: { edge: 210 / w, top: 1 - 118 / h }, right: { edge: 1 - 166 / w, top: 1 - 226 / h } });
  const desktop = (w: number, h: number): Guard => ({ left: { edge: 0, top: 2 }, right: { edge: 1 - 298 / w, top: 1 - 114 / h } });

  /** Доля кадров круга, где больше двух процентов кузова под кнопками. */
  const under = (mode: CameraMode, w: number, h: number, guard: Guard, reach = 1.15, guarded = true, tied = true) => {
    const rig = Object.assign(new CameraRig(mode), { tied });
    rig.setAspect(w / h);
    rig.reach = reach;
    if (guarded) rig.guard = guard;
    const p = new THREE.Vector3();
    let [frames, bad, started] = [0, 0, false];
    driveLaps(1, {}, undefined, (solo) => {
      const subject = cameraSubject(track, solo);
      if (!started) rig.snap(subject);
      started = true;
      rig.update(subject, 1 / 60);
      const [s, c] = [Math.sin(solo.car.heading), Math.cos(solo.car.heading)];
      const [xs, ys]: [number[], number[]] = [[], []];
      for (const across of [-1, 1]) {
        for (const along of [-1, 1]) {
          for (const y of [0, 1.5]) {
            const [a, l] = [(across * solo.def.width) / 2, (along * solo.def.length) / 2];
            p.set(solo.car.x + c * a + s * l, y, s * a - solo.car.y - c * l).project(rig.camera);
            xs.push((p.x + 1) / 2);
            ys.push((1 - p.y) / 2);
          }
        }
      }
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const low = (top: number) => Math.max(0, y1 - Math.max(y0, top));
      const lost = Math.max(0, x1 - guard.right.edge) * low(guard.right.top) + Math.max(0, guard.left.edge - x0) * low(guard.left.top);
      frames += 1;
      if (lost / ((x1 - x0) * (y1 - y0)) > 0.02) bad += 1;
    });
    return bad / frames;
  };

  it.each([
    [667, 375, phone],
    [844, 390, phone],
    [1280, 720, desktop],
  ] as const)("%i×%i: кузов из-под кнопок выходит", (w, h, pads) => {
    const guard = pads(w, h);
    for (const mode of ["iso", "chase"] as const) expect(under(mode, w, h, guard), mode).toBeLessThan(0.03);
  });

  it("привязанная машина под кнопки почти не заходит, а без привязки кадр её оттуда уводит", () => {
    const lost = (guarded: boolean, tied: boolean) => under("iso", 667, 375, phone(667, 375), 1.15, guarded, tied);
    expect(lost(false, true)).toBeLessThan(0.01);
    expect(lost(false, false)).toBeGreaterThan(0.1);
    expect(lost(true, false)).toBeLessThan(0.03);
  });

  it("сдвиг кадра не растягивает картинку: метр вбок и метр вверх остаются равны", () => {
    const solo = driveLaps(1);
    const size = (covered: number) => {
      const rig = new CameraRig("chase");
      rig.setAspect(2);
      rig.covered = covered;
      rig.snap(cameraSubject(track, solo));
      // Две точки поперёк взгляда и две по высоте, на одном расстоянии.
      const e = rig.camera.matrixWorld.elements;
      const at = new THREE.Vector3(solo.car.x, 1, -solo.car.y);
      const right = new THREE.Vector3(e[0], e[1], e[2]);
      const up = new THREE.Vector3(e[4], e[5], e[6]);
      const span = (d: THREE.Vector3) => at.clone().add(d).project(rig.camera).sub(at.clone().sub(d).project(rig.camera));
      return (span(right).x * 2) / span(up).y;
    };
    expect(size(0)).toBeCloseTo(1, 1);
    expect(size(0.4)).toBeCloseTo(size(0), 2);
  });
});
