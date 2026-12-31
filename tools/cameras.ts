import * as THREE from "three";
import { Bot } from "../src/game/ai/bot";
import { seeded } from "../src/game/ai/random";
import { DRIFT_SPOTS } from "../src/game/content/driftSpots";
import type { BotFight } from "../src/game/content/rivals";
import { Match, STARTER } from "../src/game/match";
import { CAMERA_MODES, type CameraMode, CameraRig, USUAL_DISTANCE } from "../src/game/render/camera";
import { cameraSubject } from "../src/game/render/subject";
import { createCommands } from "../src/game/sim/types";
import { MAIN, pathOf } from "../src/game/sim/track";
import { type Kit, KITS, num, table } from "./bench";

// Держится ли камера за машину: npm run cameras [-- трассы через запятую]
// Игрока заменяет бот: он едет настоящую гонку с заносами, толчками и бортами.

const DT = 1 / 60;
/** Машина поворачивает, когда её ход разворачивается быстрее этого, рад/с. */
const TURNING = 0.35;
const fight: BotFight = { front: "rocket", trap: "oil", aim: 0.4, straightOnly: false, reserve: 0, tail: 1, recharge: 0, notice: 0.9 };
/** Столько кадров в обе стороны берём, когда ищем дрожь. */
const SHAKE = 7;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Frame {
  /** Место машины на экране, доли высоты кадра от его середины. */
  x: number;
  y: number;
  /** Куда повёрнут кадр. */
  yaw: number;
  pitch: number;
  /** Где стоит камера, метры. */
  at: THREE.Vector3;
  /** На сколько секунд вперёд видно дорогу. */
  sight: number;
}
interface Ride {
  /** Направление хода машины и его скорость поворота. */
  course: number[];
  rate: number[];
  /** Такты, на которых машину ударило, толкнуло или она приземлилась, и ещё полсекунды после. */
  rough: boolean[];
  frames: Record<CameraMode, Frame[]>;
}

function ride(kit: Kit, seed: number): Ride {
  const match = new Match(kit.track, seed, STARTER, kit.routes, { level: "normal", drift: true });
  const { sim, player } = match;
  const bot = new Bot(kit.routes, { pace: 0.88, line: 0.9, reaction: 0.12, mistakes: 0.3, longWay: 0.3, drift: DRIFT_SPOTS[kit.track.def.id] }, seeded(seed + 40), fight);
  const cmd = createCommands();
  const rigs = CAMERA_MODES.map((m) => Object.assign(new CameraRig(m), { reach: USUAL_DISTANCE }));
  for (const rig of rigs) rig.setAspect(16 / 9);
  const out: Ride = { course: [], rate: [], rough: [], frames: Object.fromEntries(CAMERA_MODES.map((m) => [m, []])) as unknown as Ride["frames"] };
  const [p, view] = [new THREE.Vector3(), new THREE.Vector3()];
  let started = false;
  let rough = 0;
  while (player.race.finish === null && sim.time < 200) {
    if (sim.countdown === 0) bot.drive(player, sim.racers, cmd, sim.field);
    match.step(cmd);
    if (sim.countdown > 0) continue;
    const { car } = player;
    const subject = cameraSubject(kit.track, player);
    const jump = !started || player.events.some((e) => e.type === "return");
    started = true;
    if (player.events.some((e) => e.type === "touch" || e.type === "bump" || e.type === "land" || e.type === "scored" || e.type === "hurt")) rough = 30;
    const speed = Math.hypot(car.vx, car.vy);
    const course = speed > 4 ? Math.atan2(car.vx, car.vy) : (out.course.at(-1) ?? 0);
    out.rate.push(out.course.length > 0 ? wrap(course - out.course.at(-1)!) / DT : 0);
    out.course.push(course);
    out.rough.push(rough-- > 0);
    const branch = kit.track.branches.find((b) => b.id === player.location.path);
    /** Дальше двух секунд не ищем: это уже не о камере. */
    const sightOf = (camera: THREE.Camera): number => {
      for (let t = 0.5; t < 2; t += 0.05) {
        let [path, s] = [player.location.path, player.location.s + speed * t];
        if (branch && s > branch.path.length) [path, s] = [MAIN, s + branch.to - branch.path.length];
        const goal = pathOf(kit.track, path).spot(s, 0);
        p.set(goal.x, goal.z, -goal.y).project(camera);
        if (Math.max(Math.abs(p.x), Math.abs(p.y)) > 1) return t - 0.05;
      }
      return 2;
    };
    for (const rig of rigs) {
      rig.tied = TIED;
      if (jump) rig.snap(subject);
      else rig.update(subject, DT);
      const { camera } = rig;
      p.set(car.x, car.z + 0.6, -car.y).project(camera);
      camera.getWorldDirection(view);
      out.frames[rig.mode].push({ x: (p.x * 16) / 9 / 2, y: p.y / 2, yaw: Math.atan2(view.x, -view.z), pitch: Math.asin(view.y), at: camera.position.clone(), sight: sightOf(camera) });
    }
  }
  sim.dispose();
  return out;
}

const share = (list: number[], at: number): number => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * at))] ?? 0;

/** Сглаженная скорость поворота: по ней ищем, на сколько кадр опаздывает. */
const smooth = (list: number[], half: number): number[] => list.map((_, i) => { let [sum, n] = [0, 0]; for (let k = Math.max(0, i - half); k <= Math.min(list.length - 1, i + half); k++) { sum += list[k]; n++; } return sum / n; });

function report(rides: readonly Ride[]) {
  return CAMERA_MODES.map((mode) => {
    const [away, sweep, angle, back] = [[], [], [], []] as number[][];
    const shake = { move: [] as number[], turn: [] as number[] };
    let lag = NaN;
    const scores = new Map<number, number>();
    for (const r of rides) {
      const f = r.frames[mode];
      const rate = smooth(r.rate, 6);
      const calm = f.filter((_, i) => Math.abs(rate[i]) < 0.1);
      // Обычное место машины: у видов, которые не вращаются, оно зависит от направления, поэтому берём середину кадра.
      const spins = mode === "chase" || mode === "turn";
      const home = spins ? { x: share(calm.map((q) => q.x), 0.5), y: share(calm.map((q) => q.y), 0.5) } : { x: 0, y: 0 };
      // Вид turn стоит правее машины нарочно: постоянный угол отставанием не считаем.
      const turned = share(f.map((q, i) => wrap(q.yaw - r.course[i])).filter((_, i) => Math.abs(rate[i]) < 0.1), 0.5);
      f.forEach((q, i) => {
        if (Math.abs(rate[i]) < TURNING) return;
        away.push(Math.hypot(q.x - home.x, q.y - home.y));
        if (spins) angle.push(Math.abs(wrap(q.yaw - r.course[i] - turned)));
      });
      // Каждый поворот отдельно: сколько машина прошла по экрану и за сколько после него встала на место.
      for (let i = 1; i < f.length; i++) {
        if (Math.abs(rate[i]) < TURNING || Math.abs(rate[i - 1]) >= TURNING) continue;
        let end = i;
        while (end < f.length && Math.abs(rate[end]) > 0.15) end++;
        if (Math.abs(wrap(r.course[Math.min(end, f.length - 1)] - r.course[i])) < 0.5 || end + 120 >= f.length) continue;
        let far = 0;
        for (let a = i; a <= end; a += 3) for (let b = a; b <= end; b += 3) far = Math.max(far, Math.hypot(f[a].x - f[b].x, f[a].y - f[b].y));
        sweep.push(far);
        // Встала — дальше за секунду не сдвигается больше чем на 4 % высоты кадра.
        let k = end;
        while (k < end + 120 && [10, 20, 30, 45, 60].some((d) => f[k + d] && Math.hypot(f[k].x - f[k + d].x, f[k].y - f[k + d].y) > 0.04)) k++;
        back.push((k - end) * DT);
      }
      const turn = smooth(f.map((q, i) => (i > 0 ? wrap(q.yaw - f[i - 1].yaw) / DT : 0)), 6);
      if (spins || mode === "slow") for (let d = -40; d <= 90; d++) { let s = 0; for (let i = 100; i < f.length - 100; i++) s += rate[i] * turn[i + d]; scores.set(d, (scores.get(d) ?? 0) + s); }
      // Дрожь: всё, что быстрее четверти секунды. Плавный ход и поворот сюда не попадают.
      for (let i = SHAKE; i < f.length - SHAKE; i++) {
        if (!r.rough[i]) continue;
        const near = f.slice(i - SHAKE, i + SHAKE + 1);
        const mean = near.reduce((sum, q) => sum.add(q.at), new THREE.Vector3()).divideScalar(near.length);
        // Вторая производная обычного разгона в среднем тоже есть, но она на порядок меньше.
        shake.move.push(mean.distanceTo(f[i].at) * 100);
        shake.turn.push((Math.abs(near.reduce((sum, q) => sum + wrap(q.yaw - f[i].yaw), 0) / near.length) / Math.PI) * 180);
      }
    }
    if (scores.size > 0) lag = [...scores].reduce((a, b) => (b[1] > a[1] ? b : a))[0] * DT;
    const pc = (v: number) => `${num(v * 100, 0)} %`;
    return [mode, pc(share(away, 0.5)), pc(share(away, 0.95)), pc(share(sweep, 0.5)), pc(share(sweep, 0.9)), num(share(back, 0.5), 2), num(share(back, 0.9), 2), Number.isNaN(lag) ? "–" : num(lag), angle.length ? `${num((share(angle, 0.95) * 180) / Math.PI, 0)}°` : "–", num(share(shake.move, 0.99), 1), num(share(shake.turn, 0.99), 2), num(share(rides.flatMap((r) => r.frames[mode].map((q) => q.sight)), 0.01))];
  });
}

const ids = process.argv[2]?.split(",").filter((id) => KITS.some((k) => k.id === id));
const TIED = !process.argv.includes("soft");
const kits = KITS.filter((k) => !ids?.length || ids.includes(k.id));
const rides = kits.flatMap((k) => [ride(k, 3), ride(k, 8)]);
table(["Вид", "Машина от своего места в повороте, 50 %", "95 %", "Ход машины по экрану за поворот, 50 %", "90 %", "Встаёт на место после поворота, с, 50 %", "90 %", "Кадр поворачивается позже машины, с", "Угол между кадром и ходом, 95 %", "Дрожь камеры при ударах, см, 99 %", "Дрожь поворота, °, 99 %", "Дорогу видно вперёд, с, худший 1 %"], report(rides));
