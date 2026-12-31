// Контрольная сцена высоты, раздел 08 плана 0.5: годится ли Rapier 3D на место
// Rapier 2D. Одни и те же команды идут в нынешнюю модель и в новую: силы считает
// та же функция drive(), меняется только физика под ней.
//
//   npm install --no-save --prefix <папка> @dimforge/rapier3d-compat@0.21.0
//   RAPIER3D=<папка>/node_modules/@dimforge/rapier3d-compat/dist/rapier.mjs node tools/run.mjs tools/scene3d.mjs
//
// Пороги назначены до первого запуска:
//   плоскость  — разгон 0–80, тормозной путь, радиус поворота, круг и выход из дрифта отличаются не больше чем на 5 %;
//   прыжок     — время, дальность и высота не дальше 5 % от расчёта по 9,81 м/с²;
//   мост       — две машины на разных уровнях проходят одну точку и не касаются;
//   борт       — вдоль прямого борта машина теряет столько же хода, сколько сейчас, ±5 %;
//   шаг        — заезд из четырёх машин считается не дольше чем в 2 раза против нынешнего:
//                телефон в сетевой гонке повторяет около 340 тактов в секунду;
//   загрузка   — модуль физики в сжатом виде больше нынешнего не более чем на 300 КБ;
//   повтор     — одни команды дважды дают одно и то же до бита, а 12 тактов от снимка расходятся меньше чем на 1 см.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import R2 from "@dimforge/rapier2d-compat";
import { Driver } from "../src/game/ai/driver.ts";
import { SHERSHEN } from "../src/game/content/cars.ts";
import { TRACKS } from "../src/game/content/tracks.ts";
import { drive, HEALTHY, localVelocity } from "../src/game/sim/car.ts";
import { Drift } from "../src/game/sim/drift.ts";
import { buildTrack, locate } from "../src/game/sim/track.ts";

const file3d = process.env.RAPIER3D;
const R3 = (await import(/* @vite-ignore */ pathToFileURL(file3d).href)).default;
await R2.init();
await R3.init();

const DT = 1 / 60;
const G = 9.81;
const def = SHERSHEN;
const ROUND = 0.3;
const CALM = { curvature: 0, onward: true };
const cmd = (steer = 0, brake = false) => ({ steer, brake, fire: false, trap: false, boost: false, dump: false, reset: false });
const conditionOf = (drift, car) => ({ ...HEALTHY, air: drift.push.thrust / drift.push.top ** 2, thrust: drift.push.thrust, loose: drift.loose(car, def.grip) });

/** Нынешняя модель: плоский кузов, силы прямо из drive(). */
class Flat {
  constructor(track) {
    this.world = new R2.World({ x: 0, y: 0 });
    this.world.timestep = DT;
    this.cars = [];
    for (const w of track?.walls ?? []) {
      const pts = [...w.points, w.points[0]];
      this.world.createCollider(R2.ColliderDesc.polyline(new Float32Array(pts.flatMap((p) => [p.x, p.y])), null, R2.PolylineFlags.ORIENTED).setFriction(0.05).setRestitution(0));
    }
  }
  add(x, y, heading) {
    const inertia = (def.mass * (def.length ** 2 + def.width ** 2)) / 12;
    const body = this.world.createRigidBody(R2.RigidBodyDesc.dynamic().setAdditionalMassProperties(def.mass, { x: 0, y: 0 }, inertia).setCcdEnabled(true).setCanSleep(false).setTranslation(x, y).setRotation(-heading));
    this.world.createCollider(R2.ColliderDesc.roundCuboid(def.width / 2 - ROUND, def.length / 2 - ROUND, ROUND).setDensity(0).setFriction(0.05).setRestitution(0), body);
    const car = { x, y, z: 0, heading, vx: 0, vy: 0, yawRate: 0, steer: 0, throttle: 1, touchingWall: false, scrape: 0 };
    this.cars.push({ body, inertia, car, drift: new Drift(true) });
    return this.cars.at(-1);
  }
  step(commands, bend = CALM) {
    this.cars.forEach(({ body, inertia, car, drift }, i) => {
      if (drift.step(car, commands[i], bend, false, DT)) car.throttle = 1;
      const f = drive(def, car, commands[i], DT, conditionOf(drift, car));
      body.applyImpulse({ x: f.dvx * def.mass, y: f.dvy * def.mass }, true);
      body.applyTorqueImpulse(-f.dYaw * inertia, true);
      car.steer = f.steer;
      car.throttle = f.throttle;
    });
    this.world.step();
    for (const { body, car } of this.cars) this.read(body, car);
  }
  read(body, car) {
    const p = body.translation();
    const v = body.linvel();
    const turn = Math.atan2(Math.sin(-body.rotation() - car.heading), Math.cos(-body.rotation() - car.heading));
    Object.assign(car, { x: p.x, y: p.y, vx: v.x, vy: v.y, yawRate: -body.angvel(), heading: car.heading + turn });
  }
}

// Подвеска: четыре луча вниз, пружина и амортизатор. Ход подобран так, чтобы машина стояла ровно и не раскачивалась.
const HULL = { half: 0.35, lift: 0.85 };
const WHEELS = [-1, 1].flatMap((x) => [-1, 1].map((y) => ({ x: x * def.width * 0.42, y: (y * def.wheelBase) / 2 })));
const SUSPENSION = { top: 0.6, rest: 0.75, k: 60, c: 9 };
const AIR_STEER = 0.08;

const rotate = (q, v) => {
  const [tx, ty, tz] = [2 * (q.y * v.z - q.z * v.y), 2 * (q.z * v.x - q.x * v.z), 2 * (q.x * v.y - q.y * v.x)];
  return { x: v.x + q.w * tx + q.y * tz - q.z * ty, y: v.y + q.w * ty + q.z * tx - q.x * tz, z: v.z + q.w * tz + q.x * ty - q.y * tx };
};
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const scale = (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const plus = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const unit = (a) => scale(a, 1 / Math.hypot(a.x, a.y, a.z));

/** Новая модель: кузов в пространстве, тяга и сцепление направлены по плоскости дороги. */
class Solid {
  constructor(track, road) {
    this.world = new R3.World({ x: 0, y: 0, z: -G });
    this.world.timestep = DT;
    this.cars = [];
    if (road) this.mesh(road.vertices, road.indices);
    else this.world.createCollider(R3.ColliderDesc.cuboid(2000, 2000, 1).setTranslation(0, 0, -1).setFriction(0));
    for (const w of track?.walls ?? []) {
      const n = w.points.length;
      const vertices = w.points.flatMap((p) => [p.x, p.y, -1, p.x, p.y, 2]);
      const indices = w.points.flatMap((_, i) => {
        const [a, b, c, d] = [2 * i, 2 * i + 1, 2 * ((i + 1) % n), 2 * ((i + 1) % n) + 1];
        return [a, c, b, c, d, b];
      });
      this.mesh(vertices, indices, 0.05);
    }
  }
  mesh(vertices, indices, friction = 0) {
    this.world.createCollider(R3.ColliderDesc.trimesh(new Float32Array(vertices), new Uint32Array(indices), R3.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(friction).setRestitution(0));
  }
  add(x, y, heading, z = 0) {
    const m = def.mass;
    const h = 1.2;
    const inertia = { x: (m * (def.length ** 2 + h * h)) / 12, y: (m * (def.width ** 2 + h * h)) / 12, z: (m * (def.length ** 2 + def.width ** 2)) / 12 };
    const half = -heading / 2;
    const body = this.world.createRigidBody(
      R3.RigidBodyDesc.dynamic().setAdditionalMassProperties(m, { x: 0, y: 0, z: 0.35 }, inertia, { x: 0, y: 0, z: 0, w: 1 })
        .setCcdEnabled(true).setCanSleep(false).setTranslation(x, y, z).setRotation({ x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) }),
    );
    const hull = this.world.createCollider(R3.ColliderDesc.roundCuboid(def.width / 2 - ROUND, def.length / 2 - ROUND, HULL.half - ROUND, ROUND).setTranslation(0, 0, HULL.lift).setDensity(0).setFriction(0.05).setRestitution(0), body);
    const car = { x, y, z, heading, vx: 0, vy: 0, yawRate: 0, steer: 0, throttle: 1, touchingWall: false, scrape: 0 };
    this.cars.push({ body, hull, inertia, car, drift: new Drift(true), ground: 4, vz: 0 });
    return this.cars.at(-1);
  }
  step(commands, bend = CALM) {
    this.world.updateSceneQueries?.();
    this.cars.forEach((one, i) => this.push(one, commands[i], bend));
    this.world.step();
    for (const one of this.cars) this.read(one);
  }
  push(one, command, bend) {
    const { body, car, drift, inertia } = one;
    const q = body.rotation();
    const at = body.translation();
    const v = body.linvel();
    const w = body.angvel();
    const up = rotate(q, { x: 0, y: 0, z: 1 });
    const mass = def.mass;
    let ground = 0;
    let normal = { x: 0, y: 0, z: 0 };
    for (const wheel of WHEELS) {
      const arm = rotate(q, { x: wheel.x, y: wheel.y, z: SUSPENSION.top });
      const from = plus(at, arm);
      const hit = this.world.castRayAndGetNormal(new R3.Ray(from, scale(up, -1)), SUSPENSION.rest, true, undefined, undefined, undefined, body);
      if (!hit) continue;
      ground += 1;
      normal = plus(normal, hit.normal);
      const speed = dot(plus(v, cross(w, plus(arm, scale(up, -0.35)))), up);
      const force = Math.max(0, SUSPENSION.k * (SUSPENSION.rest - hit.timeOfImpact) - SUSPENSION.c * speed);
      body.applyImpulseAtPoint(scale(up, (force * mass * DT) / 4), from, true);
    }
    one.ground = ground;
    const n = ground > 0 ? unit(normal) : { x: 0, y: 0, z: 1 };
    const nose = rotate(q, { x: 0, y: 1, z: 0 });
    const ahead = unit(plus(nose, scale(n, -dot(nose, n))));
    const right = cross(ahead, n);
    // Скорость вдоль плоскости дороги: той же функции всё равно, наклонена она или нет.
    const flat = { ...car, vx: Math.sin(car.heading) * dot(v, ahead) + Math.cos(car.heading) * dot(v, right), vy: Math.cos(car.heading) * dot(v, ahead) - Math.sin(car.heading) * dot(v, right), yawRate: -dot(w, n) };
    if (drift.step(flat, command, bend, ground === 0, DT)) car.throttle = 1;
    const f = drive(def, flat, command, DT, conditionOf(drift, flat));
    car.steer = f.steer;
    car.throttle = f.throttle;
    const share = ground > 1 ? 1 : 0;
    const df = f.dvx * Math.sin(car.heading) + f.dvy * Math.cos(car.heading);
    const dl = f.dvx * Math.cos(car.heading) - f.dvy * Math.sin(car.heading);
    body.applyImpulse(scale(plus(scale(ahead, df), scale(right, dl)), mass * share), true);
    body.applyTorqueImpulse(scale(n, -f.dYaw * inertia.z * (share || AIR_STEER)), true);
    // Кузов не опрокидывается: крен и тангаж гаснут, на дороге нос тянется к её плоскости.
    const tilt = cross(up, n);
    const damp = plus(w, scale(n, -dot(w, n)));
    body.applyTorqueImpulse({ x: (tilt.x * (share ? 90 : 0) - damp.x * 6) * inertia.x * DT, y: (tilt.y * (share ? 90 : 0) - damp.y * 6) * inertia.x * DT, z: (tilt.z * (share ? 90 : 0) - damp.z * 6) * inertia.x * DT }, true);
  }
  read(one) {
    const { body, car } = one;
    const p = body.translation();
    const v = body.linvel();
    const nose = rotate(body.rotation(), { x: 0, y: 1, z: 0 });
    const heading = Math.atan2(nose.x, nose.y);
    Object.assign(car, { x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, yawRate: -body.angvel().z, heading: car.heading + Math.atan2(Math.sin(heading - car.heading), Math.cos(heading - car.heading)) });
    one.vz = v.z;
  }
}

const speedOf = (car) => Math.hypot(car.vx, car.vy);
const num = (x, d = 2) => x.toFixed(d).replace(".", ",");
const rows = [];
const check = (what, now, next, limit = 5, unitName = "") => {
  const off = ((next - now) / now) * 100;
  rows.push([what, `${num(now)}${unitName}`, `${num(next)}${unitName}`, `${num(off, 1)} %`, Math.abs(off) <= limit ? "да" : "НЕТ"]);
};
const verdict = (what, now, next, ok) => rows.push([what, now, next, "", ok ? "да" : "НЕТ"]);

// Плоскость.
const settle = (sim) => { for (let i = 0; i < 60; i++) sim.world.step(); };
const launch = (Model) => {
  const sim = new Model();
  const one = sim.add(0, 0, 0);
  let t = 0;
  while (speedOf(one.car) < 80 / 3.6 && t < 20) { sim.step([cmd()]); t += DT; }
  const from = one.car.y;
  while (speedOf(one.car) > 0.1 && t < 40) { sim.step([cmd(0, true)]); t += DT; }
  return { t: 0, one, stop: one.car.y - from };
};
const zeroTo80 = (Model) => {
  const sim = new Model();
  const one = sim.add(0, 0, 0);
  let n = 0;
  while (speedOf(one.car) < 80 / 3.6 && n < 1200) { sim.step([cmd()]); n++; }
  return n * DT;
};
check("Разгон 0–80 км/ч", zeroTo80(Flat), zeroTo80(Solid), 5, " с");
check("Тормозной путь с 80 км/ч", launch(Flat).stop, launch(Solid).stop, 5, " м");
const circle = (Model) => {
  const sim = new Model();
  const one = sim.add(0, 0, 0);
  for (let i = 0; i < 60 * 8; i++) sim.step([cmd(i < 150 ? 0 : 1)]);
  let [minX, maxX] = [Infinity, -Infinity];
  for (let i = 0; i < 60 * 8; i++) { sim.step([cmd(1)]); minX = Math.min(minX, one.car.x); maxX = Math.max(maxX, one.car.x); }
  return (maxX - minX) / 2;
};
check("Радиус поворота, руль до упора", circle(Flat), circle(Solid), 5, " м");
const slide = (Model) => {
  const sim = new Model();
  const one = sim.add(0, 0, 0);
  const bend = { curvature: 1 / 25, onward: true };
  for (let i = 0; i < 200; i++) sim.step([cmd()]);
  for (let i = 0; i < 12; i++) sim.step([cmd(0.7)], bend);
  for (let i = 0; i < 9; i++) sim.step([cmd(0.7, true)], bend);
  let time = 0;
  for (let i = 0; i < 66; i++) { sim.step([cmd(0.7)], bend); time = Math.max(time, one.drift.time); }
  const start = one.car.heading;
  let n = 0;
  while (one.drift.boost === 0 && n < 120) { sim.step([cmd(0)], bend); n++; }
  return { time, won: one.drift.running, speed: speedOf(one.car), n, start };
};
const [d2, d3] = [slide(Flat), slide(Solid)];
check("Дрифт: накоплено", d2.time, d3.time, 5, " с");
check("Дрифт: скорость на выходе", d2.speed * 3.6, d3.speed * 3.6, 5, " км/ч");
verdict("Дрифт: уровень ускорения", String(d2.won), String(d3.won), d2.won === d3.won);

const track = buildTrack(await TRACKS.find((t) => t.id === "terminal-07").load());
const lap = (Model, count = 1) => {
  const sim = new Model(track);
  const slots = [[-14, 0], [-20, 3], [-26, -3], [-32, 0]].slice(0, count);
  const cars = slots.map(([at, off]) => {
    const p = track.main.at(at);
    const q = track.main.offsetPoint(at, off);
    return sim.add(q.x, q.y, Math.atan2(p.tx, p.ty));
  });
  const drivers = cars.map((_, i) => new Driver(track, def, { pace: 0.85, line: () => slots[i][1] * 0.6 }));
  const out = cars.map(() => cmd());
  const lines = [];
  let was = locate(track, cars[0].car.x, cars[0].car.y).progress;
  let cost = 0;
  let n = 0;
  while (lines.length < 3 && n < 60 * 150) {
    const at = cars.map(({ car }) => locate(track, car.x, car.y));
    cars.forEach(({ car }, i) => drivers[i].drive(car, at[i], out[i]));
    const start = performance.now();
    sim.step(out);
    cost += performance.now() - start;
    n++;
    const { progress } = locate(track, cars[0].car.x, cars[0].car.y);
    if (was > track.main.length * 0.9 && progress < track.main.length * 0.1) lines.push(n * DT);
    was = progress;
  }
  return { lap: lines[2] - lines[1], cost: (cost / n) * 1000, sim, cars };
};
lap(Flat); lap(Solid);
check("Круг «Термінал 07» одним водителем", lap(Flat).lap, lap(Solid).lap, 5, " с");

// Борт: четыре секунды газа вдоль прямой стены из кусков по 2 м с рулём в неё.
const wall = { walls: [{ points: [...Array.from({ length: 121 }, (_, i) => ({ x: 1.2, y: i * 2 - 20 })), { x: 30, y: 220 }, { x: 30, y: -20 }] }] };
const rub = (Model, flip) => {
  const track1 = flip ? { walls: [{ points: [...wall.walls[0].points].reverse() }] } : wall;
  const sim = new Model(track1);
  const one = sim.add(0, 0, 0);
  for (let i = 0; i < 240; i++) sim.step([cmd(0.15)]);
  return speedOf(one.car) * 3.6;
};
const rubs = [false, true].map((flip) => [rub(Flat, flip), rub(Solid, flip)]).sort((a, b) => a[0] - b[0])[0];
check("Скорость после 4 с вдоль борта", rubs[0], rubs[1], 5, " км/ч");

// Высота: полоса дороги шириной 14 м по профилю z(y).
const strip = (profile, from, to, { x0 = -7, x1 = 7, step = 1 } = {}) => {
  const vertices = [];
  const indices = [];
  const n = Math.round((to - from) / step);
  for (let i = 0; i <= n; i++) { const y = from + i * step; const z = profile(y); vertices.push(x0, y, z, x1, y, z); }
  for (let i = 0; i < n; i++) { const a = 2 * i; indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  return { vertices, indices };
};
const join = (...list) => {
  const out = { vertices: [], indices: [] };
  for (const s of list) { const base = out.vertices.length / 3; out.vertices.push(...s.vertices); out.indices.push(...s.indices.map((i) => i + base)); }
  return out;
};
const angle = (8 * Math.PI) / 180;
const rise = 14 * Math.tan(angle);
const jump = (kmh) => {
  // Рампа 14 м с плавным началом, за ней обрыв и площадка на той же высоте.
  const ramp = (y) => (y < 100 ? 0 : (y - 100) * Math.tan(angle));
  const sim = new Solid(null, join(strip(ramp, -20, 114, { step: 0.5 }), strip(() => rise, 118, 320)));
  const one = sim.add(0, 60, 0);
  one.body.setLinvel({ x: 0, y: kmh / 3.6, z: 0 }, true);
  sim.read(one);
  let off = null; let land = null; let top = 0;
  for (let i = 0; i < 600 && !land; i++) {
    const want = kmh / 3.6;
    const v = one.body.linvel();
    if (one.ground > 0 && !off) one.body.setLinvel(scale(unit(v), want), true);
    sim.step([cmd()]);
    if (!off && one.car.y > 110 && one.ground === 0) off = { t: i, y: one.car.y, z: one.car.z, v: Math.hypot(one.car.vx, one.car.vy, one.vz), a: Math.atan2(one.vz, one.car.vy) };
    if (off) { top = Math.max(top, one.car.z - off.z); if (one.ground > 0) land = { t: i, y: one.car.y }; }
  }
  return off && land ? { time: (land.t - off.t) * DT, run: land.y - off.y, top, angle: (off.a * 180) / Math.PI, v: off.v * 3.6 } : { time: 0, run: 0, top: 0, angle: 0, v: 0 };
};
const j = jump(90);
check("Прыжок 90 км/ч, 8°: время", 0.71, j.time, 5, " с");
check("Прыжок: дальность", 17.6, j.run, 5, " м");
check("Прыжок: высота", 0.62, j.top, 5, " м");

// Мост 7 м: одна машина едет по нему, вторая в ту же секунду под ним.
{
  const climb = (y) => { const t = Math.min(1, Math.max(0, (y - 20) / 80)); return 7 * t * t * (3 - 2 * t); };
  const deck = strip(climb, -20, 240);
  const below = (() => { const s = strip(() => 0, -60, 260, { x0: 153, x1: 167 }); return { vertices: s.vertices.map((_, i, v) => (i % 3 === 0 ? v[i + 1] - 0 : i % 3 === 1 ? v[i - 1] : 0)), indices: s.indices.map((_, i, a) => a[i - (i % 3) + [0, 2, 1][i % 3]]) }; })();
  const sim = new Solid(null, join(deck, below));
  const over = sim.add(0, 0, 0);
  const under = sim.add(-40, 160, Math.PI / 2);
  let nearest = Infinity; let bump = 0; let climbSpeed = 0;
  for (let i = 0; i < 60 * 9; i++) {
    const hold = over.car.y < 72;
    sim.step([cmd(), cmd(0, hold)]);
    if (over.car.y > 58 && !climbSpeed) climbSpeed = speedOf(over.car) * 3.6;
    const gap = Math.hypot(over.car.x - under.car.x, over.car.y - under.car.y);
    if (gap < nearest) { nearest = gap; bump = over.car.z - under.car.z; }
    if (over.car.y > 225) break;
  }
  verdict("Мост: две машины в одной точке плана", "", `${num(nearest)} м в плане, ${num(bump)} м по высоте`, nearest < 8 && bump > 6.5);
  verdict("Подъём на 7 м за 80 м: ход в середине", "", `${num(climbSpeed, 0)} км/ч`, climbSpeed > 60);
}

// Масло и мина — проверка места, а не физики. Возврат: машина ставится в точку и сразу стоит.
{
  const sim = new Solid(null, strip((y) => 0.1 * y, -20, 200));
  const one = sim.add(0, 50, 0, 5);
  let drop = 0;
  for (let i = 0; i < 60; i++) { sim.step([cmd(0, true)]); drop = Math.max(drop, Math.abs(one.car.z - 0.1 * one.car.y)); }
  verdict("Возврат на уклон 10 %: просадка за секунду", "", `${num(drop)} м`, drop < 0.15);
}

// Повтор и откат.
{
  const run = () => { const { cars } = lap(Solid); return JSON.stringify(cars.map((c) => c.car)); };
  verdict("Повтор до бита", "", "", run() === run());
  const sim = new Solid(track);
  const twin = new Solid(track);
  const p = track.main.at(20);
  const a = sim.add(p.x, p.y, Math.atan2(p.tx, p.ty));
  const b = twin.add(p.x, p.y, Math.atan2(p.tx, p.ty));
  const driver = new Driver(track, def, { pace: 1.3, line: () => 5 });
  const out = cmd();
  let worst = 0;
  const f32 = Math.fround;
  for (let k = 0; k < 120; k++) {
    for (let i = 0; i < 12; i++) { driver.drive(a.car, locate(track, a.car.x, a.car.y), out); sim.step([{ ...out }]); }
    const [t, q, v, w] = [a.body.translation(), a.body.rotation(), a.body.linvel(), a.body.angvel()];
    b.body.setTranslation({ x: f32(t.x), y: f32(t.y), z: f32(t.z) }, true); b.body.setRotation({ x: f32(q.x), y: f32(q.y), z: f32(q.z), w: f32(q.w) }, true);
    b.body.setLinvel(v, true); b.body.setAngvel(w, true); Object.assign(b.car, a.car);
    const list = [];
    for (let i = 0; i < 12; i++) { driver.drive(a.car, locate(track, a.car.x, a.car.y), out); list.push({ ...out }); sim.step([list.at(-1)]); }
    for (const c of list) twin.step([c]);
    worst = Math.max(worst, Math.hypot(a.car.x - b.car.x, a.car.y - b.car.y));
  }
  verdict("12 тактов от снимка, худшее расхождение", "", `${num(worst * 100)} см`, worst < 0.01);
}

// Цена шага: четыре машины, по три круга. Берём лучший из пяти прогонов: он меньше всего зависит от соседей.
const best = (Model) => Math.min(...Array.from({ length: 5 }, () => lap(Model, 4).cost));
const [c2, c3] = [best(Flat), best(Solid)];
verdict("Шаг с четырьмя машинами", `${num(c2, 0)} мкс`, `${num(c3, 0)} мкс, ×${num(c3 / c2, 1)}`, c3 <= 2 * c2);
const require = createRequire(import.meta.url);
const packed = (file) => gzipSync(readFileSync(file), { level: 9 }).length / 1024;
const file2d = require.resolve("@dimforge/rapier2d-compat").replace(/rapier\.[a-z.]+$/, "rapier.mjs");
const [s2, s3] = [packed(file2d), packed(file3d)];
verdict("Модуль физики в сжатом виде", `${num(s2, 0)} КБ`, `${num(s3, 0)} КБ`, s3 - s2 <= 300);

console.log("| Проверка | Сейчас или расчёт | Rapier 3D | Разница | Прошла |");
console.log("|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
