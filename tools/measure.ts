import { Bot } from "../src/game/ai/bot";
import { Driver } from "../src/game/ai/driver";
import { buildRoutes } from "../src/game/ai/route";
import { seeded } from "../src/game/ai/random";
import { type CarDef, CARS, carOf, SHERSHEN, SKAT } from "../src/game/content/cars";
import { CHANCES, DROP_ROWS } from "../src/game/content/drops";
import { DRIFT_SPOTS, type DriftSpot } from "../src/game/content/driftSpots";
import { ITEM_IDS, ITEMS } from "../src/game/content/items";
import { AUTOPILOT, type BotFight, type BotSkill, LEVELS, RIVALS } from "../src/game/content/rivals";
import { STOCK, tuneCar, tuneFront } from "../src/game/content/upgrades";
import { COMBAT, ROCKET, type RocketDef, SHOTGUN, TRAPS } from "../src/game/content/weapons";
import { Match, STARTER } from "../src/game/match";
import { launchAt, Meter, wallSeconds } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { Fighter } from "../src/game/sim/fighter";
import type { Racer } from "../src/game/sim/racer";
import { Simulation } from "../src/game/sim/sim";
import { trapAt } from "../src/game/sim/traps";
import { createCommands, landed } from "../src/game/sim/types";
import { type Kit, KITS as ALL_KITS, median, num, referenceLap, soloLaps, table } from "./bench";
import { afterStop, countItems, PILOT, PILOT_FIGHT, season } from "./journal";
import { speedway } from "./speedway";
import { stadium } from "./stadium";
import { steer } from "./steering";

// Замеры боевой гонки: npm run measure -- раздел раздел
// Без разделов считает всё подряд, это несколько минут. Ящики и ошибка игрока
// долгие: их можно считать по одной трассе, npm run measure -- crates quarry

const args = process.argv.slice(2);
const chosen = ALL_KITS.filter((kit) => args.includes(kit.id));
const KITS = chosen.length > 0 ? chosen : ALL_KITS;

/** Заезды без ввода: 20 стартов с разных мест решётки на каждом уровне. */
function still(): void {
  console.log("### Без ввода: «Шершень», газ сам, руль и тормоз не трогаем\n");
  const rows = KITS.flatMap((kit) =>
    LEVELS.map((level) => {
      const places: number[] = [];
      let share = 0;
      let wall = 0;
      const RACES = 20;
      for (let seed = 1; seed <= RACES; seed++) {
        const match = new Match(kit.track, seed, STARTER, kit.routes, { level: level.id, slot: seed % 4 });
        const { sim, player } = match;
        const meter = new Meter(sim);
        const idle = createCommands();
        const rivals = sim.racers.slice(1);
        while (player.race.finish === null && rivals.some((r) => r.race.finish === null) && sim.time < 420) {
          match.step(idle);
          meter.watch([idle]);
        }
        places.push(sim.placeOf(player));
        share += (player.distance / (sim.laps * kit.track.main.length)) * (100 / RACES);
        wall += (wallSeconds(meter.report(player.id)) / player.race.time) * (100 / RACES);
        sim.dispose();
      }
      return [kit.name, level.name, places.filter((p) => p === 1).length, places.join(""), `${num(share, 0)} %`, `${num(wall, 0)} %`];
    }),
  );
  table(["Трасса", "Уровень", "Побед из 20", "Места", "Пройдено, когда финишировал последний бот", "У борта"], rows);
}

/** Куда уходит скорость за круг: без ввода и у автопилота. */
function losses(): void {
  console.log("### Куда уходит скорость за три круга, км/ч\n");
  const rows = KITS.flatMap((kit) =>
    (["без ввода", "автопилот"] as const).map((who) => {
      const sim = new Simulation(kit.track, [{ id: "solo", def: SHERSHEN, grid: { at: -14, offset: 0 } }]);
      const meter = new Meter(sim);
      const bot = new Bot(kit.routes, AUTOPILOT, seeded(1));
      const cmd = createCommands();
      const [car] = sim.racers;
      while (car.race.laps.length < 3 && sim.time < 420) {
        if (who === "автопилот") bot.drive(car, sim.racers, cmd);
        sim.step([cmd]);
        meter.watch([cmd]);
      }
      const { lost } = meter.cars[0];
      sim.dispose();
      return [kit.name, who, car.race.laps.map((l) => num(l.time)).join(" / "), ...[lost.wall, lost.brake, lost.corner].map((v) => num(v * 3.6, 0))];
    }),
  );
  table(["Трасса", "Кто", "Круги, с", "Борт", "Тормоз", "Поворот"], rows);
}

/** Одно и то же место: чисто, лёгкое касание, секунда вдоль борта и поворот на борту вместо тормоза. */
function wall(): void {
  console.log("### Цена борта на «Терміналі 07», «Шершень»\n");
  const { track, routes } = KITS[0];
  /** hold — сколько секунд водитель жмётся к правому борту прямой. lean — шпилька без тормоза, опираясь на борт. */
  const pass = (hold: number, lean: boolean) => {
    const sim = new Simulation(track, [{ id: "solo", def: SHERSHEN, grid: { at: -14, offset: 4 } }]);
    const meter = new Meter(sim);
    const [car] = sim.racers;
    let pressed = 0;
    const steady = new Driver(track, SHERSHEN, { line: () => 4, pace: 0.9 });
    const toWall = new Driver(track, SHERSHEN, { line: () => 9.5, pace: 0.9 });
    const bot = new Bot(routes, { ...AUTOPILOT, pace: 0.9, line: 1 }, seeded(1));
    const cmd = createCommands();
    let from = 0;
    let to = 0;
    const [start, end] = lean ? [100, 215] : [25, 108];
    while (to === 0 && sim.time < 30) {
      // До линии старта машина числится в конце круга.
      const at = () => (car.race.lap === 1 && car.location.s < 400 ? car.location.s : 0);
      const s = at();
      if (lean) {
        bot.drive(car, sim.racers, cmd);
        if (s > 90 && s < 205) Object.assign(cmd, { steer: 0, brake: false });
      } else {
        const press = s > 25 && pressed < hold;
        (press ? toWall : steady).drive(car.car, car.location, cmd);
        cmd.brake = false;
      }
      sim.step([cmd]);
      meter.watch([cmd]);
      if (car.car.touchingWall) pressed += 1 / 60;
      if (from === 0 && at() >= start) from = sim.time;
      if (at() >= end) to = sim.time;
    }
    const { scrapes } = meter.cars[0];
    sim.dispose();
    return { time: to - from, wall: wallSeconds(meter.cars[0]), before: scrapes[0]?.before ?? 0, after: scrapes[scrapes.length - 1]?.after ?? 0 };
  };
  const line = (name: string, r: ReturnType<typeof pass>, clean: number) => [name, num(r.time), num(r.time - clean), num(r.wall), r.wall > 0 ? `${num(r.before * 3.6, 0)} → ${num(r.after * 3.6, 0)}` : "–"];
  const clean = pass(0, false);
  const rows = [line("Прямая, чисто", clean, clean.time), line("Прямая, лёгкое касание", pass(0.05, false), clean.time), line("Прямая, секунда вдоль борта", pass(1, false), clean.time)];
  // Шпилька: аккуратно с тормозом или без тормоза на внешнем борту.
  const bend = soloSection(KITS[0], 100, 215);
  rows.push(["Шпилька с тормозом", num(bend), num(0), num(0), "–"], line("Шпилька на борту без тормоза", pass(0, true), bend));
  table(["Как едем", "Время, с", "Дороже на, с", "У борта, с", "Скорость до и после, км/ч"], rows);
}

/** Сколько секунд хороший автопилот едет от метра до метра на первом круге. */
function soloSection({ track, routes }: Kit, start: number, end: number): number {
  const sim = new Simulation(track, [{ id: "solo", def: SHERSHEN, grid: { at: -14, offset: 4 } }]);
  const [car] = sim.racers;
  const bot = new Bot(routes, { ...AUTOPILOT, pace: 0.9, line: 1 }, seeded(1));
  const cmd = createCommands();
  let from = 0;
  const at = () => (car.race.lap === 1 && car.location.s < 400 ? car.location.s : 0);
  while (at() < end) {
    bot.drive(car, sim.racers, cmd);
    sim.step([cmd]);
    if (from === 0 && at() >= start) from = sim.time;
  }
  const time = sim.time - from;
  sim.dispose();
  return time;
}

/** Чистый круг: чем смелее водитель, тем быстрее. Лучший из них — эталон. */
function reference(): void {
  console.log("### Чистый круг «Шершня» при разной смелости, с\n");
  const paces = [0.6, 0.75, 0.9, 1, 1.1];
  table(["Трасса", ...paces.map((p) => num(p))], KITS.map((kit) => [kit.name, ...paces.map((p) => num(soloLaps(kit, SHERSHEN, p, 1)[1]))]));
}

/** Насколько соперник быстрее или медленнее середины своего уровня, доля ширины вилки. */
const TEMPER: Record<string, number> = { krab: -0.2, yakir: 0, baklan: 0.2 };

/** Темп уровней: какой запас в поворотах даёт нужное время чистого круга. Числа идут в content/rivals.ts. */
function tempo(): void {
  console.log("### Чистый круг: опытный игрок и три уровня ботов, с\n");
  const rows = KITS.flatMap((kit) =>
    RIVALS.map((rival) => {
      const def = carOf(rival.car);
      const ideal = referenceLap(kit, def);
      const found = LEVELS.map(({ slower: [from, to], skill }) => {
        const goal = ideal * (1 + (from + to) / 2 + TEMPER[rival.id] * (to - from));
        let [slow, fast] = [0.2, 1.1];
        for (let i = 0; i < 9; i++) {
          const pace = (slow + fast) / 2;
          if (soloLaps(kit, def, pace, skill.line)[1] > goal) slow = pace;
          else fast = pace;
        }
        const pace = Math.round(fast * 100) / 100;
        const lap = soloLaps(kit, def, pace, skill.line)[1];
        return { pace, lap, share: (lap / ideal - 1) * 100 };
      });
      return [kit.name, `${rival.name}, «${def.name}»`, num(ideal), ...found.map((f) => `${num(f.lap)} (+${num(f.share, 1)} %)`), found.map((f) => f.pace).join(", ")];
    }),
  );
  table(["Трасса", "Кто", "Опытный игрок", ...LEVELS.map((l) => l.name), "pace"], rows);
}

/** Двадцать гонок на каждом уровне и трассе: за игрока едет бот средней руки. */
function levels(): void {
  console.log("### 20 гонок на уровень: игрок — бот средней руки, на бота за гонку\n");
  const rows = KITS.flatMap((kit) =>
    LEVELS.map((level) => {
      const places: number[] = [];
      const laps: number[] = [];
      let done = 0;
      let shots = 0;
      let drops = 0;
      let hits = 0;
      let breaches = 0;
      const RACES = 20;
      for (let seed = 1; seed <= RACES; seed++) {
        const match = new Match(kit.track, seed, STARTER, kit.routes, { level: level.id });
        const { sim, player } = match;
        const pilot = new Bot(kit.routes, PILOT, seeded(seed + 900), PILOT_FIGHT);
        const cmd = createCommands();
        const rivals = sim.racers.slice(1);
        while (sim.time < 260 && sim.racers.some((r) => r.race.finish === null)) {
          if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.field);
          match.step(cmd);
          for (const e of sim.events) {
            if ((e.type === "launch" || e.type === "shot") && e.by !== player.id) shots += 1;
            if (e.type === "drop" && e.by !== player.id) drops += 1;
          }
          for (const r of rivals) for (const e of r.events) {
            if (e.type !== "scored" || !landed(e.result)) continue;
            hits += 1;
            if (e.result === "breach") breaches += 1;
          }
        }
        // Все доехали, и ни одни ворота никто не пропустил.
        if (sim.racers.every((r) => r.race.finish !== null && r.race.splits.length === 1 + sim.laps * kit.track.gates.length)) done += 1;
        for (const r of rivals) laps.push(...r.race.laps.map((l) => l.time));
        places.push(sim.placeOf(player));
        sim.dispose();
      }
      const each = (n: number) => num(n / RACES / 3, 1);
      const mean = places.reduce((a, b) => a + b, 0) / RACES;
      return [kit.name, level.name, `${done}/${RACES}`, num(median(laps)), num(mean, 1), places.filter((p) => p === 1).length, each(shots), each(drops), each(hits), each(breaches)];
    }),
  );
  table(["Трасса", "Уровень", "Все доехали", "Круг ботов в бою, с", "Среднее место игрока", "Побед", "Выстрелы", "Ловушки", "Попадания", "Пробои"], rows);
}

/** Масло на прямой: сколько секунд теряет машина к точке через 60 м после пятна. */
function oil(): void {
  console.log("### Масло на прямой, «Шершень», руль прямо\n");
  const { track } = KITS[0];
  const patch = TRAPS.oil;
  const pass = (kmh: number, oiled: boolean) => {
    const sim = new Simulation(track, [{ id: "solo", def: SHERSHEN, grid: { at: 20, offset: 0 } }, { id: "far", def: SHERSHEN, grid: { at: 300, offset: 0 } }]);
    const [racer] = sim.racers;
    const { car } = racer;
    const [fx, fy, x, y] = [Math.sin(car.heading), Math.cos(car.heading), car.x, car.y];
    if (oiled) sim.arsenal.traps.push(trapAt(track, { id: 1, def: patch, owner: "far", x: x + fx * 10, y: y + fy * 10 }));
    launchAt(racer, kmh / 3.6);
    const gas = createCommands();
    const hold = { ...gas, brake: true };
    const along = () => (car.x - x) * fx + (car.y - y) * fy;
    // Передний бампер касается пятна раньше середины машины.
    const edge = 10 - patch.length / 2 - SHERSHEN.length / 2;
    const at = [0, 0];
    let drop = "–";
    while (at[1] === 0) {
      const from = along();
      const was = localVelocity(car).forward;
      sim.step([gas, hold]);
      const to = along();
      [edge, edge + 60].forEach((d, i) => {
        if (from < d && to >= d) at[i] = sim.time - (to - d) / (to - from) / 60;
      });
      if (racer.events.some((e) => e.type === "hurt")) drop = `${num(was * 3.6, 0)} → ${num(localVelocity(car).forward * 3.6, 0)}`;
    }
    const speed = localVelocity(car).forward * 3.6;
    sim.dispose();
    return { time: at[1] - at[0], drop, speed };
  };
  const rows = [60, 80, 100, 124].map((kmh) => {
    const [clean, wet] = [pass(kmh, false), pass(kmh, true)];
    return [kmh, wet.drop, num(clean.time), num(wet.time), num(wet.time - clean.time), `${num(clean.speed, 0)} / ${num(wet.speed, 0)}`];
  });
  table(["Скорость, км/ч", "На пятне", "Чисто, с", "По маслу, с", "Потеря, с", "Скорость через 60 м, чисто / масло"], rows);
}

/** Ракеты: сколько попаданий до пробоя и какой отрыв они ещё догоняют. */
function rockets(): void {
  console.log("### Прямых попаданий до пробоя\n");
  const toBreach = (armour: number, blows: readonly number[], repair = 0): number => {
    const fighter = new Fighter({ front: ROCKET, rear: TRAPS.oil }, armour);
    for (let n = 1; ; n++) {
      if (fighter.hit(blows[(n - 1) % blows.length]).result === "breach") return n;
      if (n === 1) fighter.repair(repair);
    }
  };
  const [rocket, mine, shot] = [ROCKET.damage, TRAPS.mine.damage, SHOTGUN.damage * SHOTGUN.pellets];
  table(["Броня", "Ракета 40, как было", `Ракета ${rocket}`, `Ракета ${rocket} и ремонт +20 после первой`], [80, 100, 108, 116, 130, 146].map((a) => [a, toBreach(a, [40]), toBreach(a, [rocket]), toBreach(a, [rocket], 20)]));

  console.log("### Что даёт кузов I / II / III\n");
  const hull = (def: CarDef, blows: readonly number[], repair = 0) => ([1, 2, 3] as const).map((level) => toBreach(tuneCar(def, { ...STOCK, hull: level }).armour, blows, repair)).join(" / ");
  table(
    ["Машина", "Броня", "Ракеты", "Мины", "Дробь впритык", "Ракета, потом мина", "Дробь, потом ракета", "Ракеты и ремонт +20"],
    CARS.map((def) => [`«${def.name}»`, ([1, 2, 3] as const).map((level) => tuneCar(def, { ...STOCK, hull: level }).armour).join(" / "), hull(def, [rocket]), hull(def, [mine]), hull(def, [shot]), hull(def, [rocket, mine]), hull(def, [shot, rocket]), hull(def, [rocket], 20)]),
  );

  console.log("### Какой отрыв ракета догоняет на прямой, два «Ската»\n");
  const far = tuneFront("rocket", { level: 3, alt: true }) as RocketDef;
  /** Самый большой просвет между бамперами, при котором ракета ещё попадает. */
  const reach = (from: number, to: number, front: RocketDef) => {
    const lands = (gap: number) => {
      const sim = new Simulation(speedway, [{ id: "a", def: SKAT, grid: { at: 310, offset: 0 } }, { id: "b", def: SKAT, grid: { at: 310 + SKAT.length + gap, offset: 0 } }]);
      const hold = { ...createCommands(), brake: true };
      while (sim.time < COMBAT.lockSeconds + 0.1) sim.step([hold, hold]);
      sim.racers[0].fighter.loadout = { front, rear: TRAPS.oil };
      launchAt(sim.racers[0], from / 3.6);
      launchAt(sim.racers[1], to / 3.6);
      const gas = createCommands();
      let hit = false;
      for (let i = 0; i < front.life * 60 + 2 && !hit; i++) {
        sim.step([{ ...gas, fire: i === 0 }, gas]);
        hit = sim.racers[1].events.some((e) => e.type === "hurt");
      }
      sim.dispose();
      return hit;
    };
    let [near, miss] = [0, 280];
    while (miss - near > 1) {
      const gap = Math.floor((near + miss) / 2);
      if (lands(gap)) near = gap;
      else miss = gap;
    }
    return near;
  };
  table(
    ["Стрелок → цель, км/ч", `Гаражная: ${ROCKET.speed} м/с, ${ROCKET.range} м`, `Дальняя: ${far.speed} м/с, ${far.range} м`],
    ([[80, 0], [80, 80], [100, 100], [112, 112], [124, 124], [124, 146]] as const).map(([a, b]) => [`${a} → ${b}`, `${reach(a, b, ROCKET)} м`, `${reach(a, b, far)} м`]),
  );
}

/** Ловушка в преследователя, который сел на бампер: через сколько тактов после сброса он в ней. */
function traps(): void {
  console.log("### Ловушка у бампера: на каком такте после сброса преследователь задет\n");
  const all = CARS.flatMap((a) => CARS.map((b) => [a, b] as const));
  const run = (kind: "oil" | "mine", gap: number, kmh: number, closing: number, aside: number): number[] =>
    all.map(([front, rear]) => {
      const sim = new Simulation(speedway, [
        { id: "front", def: front, grid: { at: 300, offset: 0 }, loadout: { front: ROCKET, rear: TRAPS[kind] } },
        { id: "rear", def: rear, grid: { at: 300 - (front.length + rear.length) / 2 - gap, offset: aside } },
      ]);
      const hold = { ...createCommands(), brake: true };
      while (sim.time < COMBAT.lockSeconds + 0.1) sim.step([hold, hold]);
      launchAt(sim.racers[0], kmh / 3.6);
      launchAt(sim.racers[1], (kmh + closing) / 3.6);
      const gas = createCommands();
      let at = 0;
      for (let i = 1; i <= 30 && at === 0; i++) {
        sim.step([{ ...gas, trap: i === 1 }, gas]);
        if (sim.racers[1].events.some((e) => e.type === "hurt")) at = i;
      }
      sim.dispose();
      return at;
    });
  const span = (ticks: readonly number[]) => (ticks.every((t) => t === 0) ? "не задет" : ticks.some((t) => t === 0) ? `${ticks.filter((t) => t > 0).length} из ${ticks.length}` : Math.min(...ticks) === Math.max(...ticks) ? String(ticks[0]) : `${Math.min(...ticks)}–${Math.max(...ticks)}`);
  table(
    ["Ловушка", "Просвет, м", "40 км/ч", "90 км/ч", "124 км/ч", "90, догоняет на 8", "90, отстаёт на 8", "Соседняя полоса, 90"],
    (["mine", "oil"] as const).flatMap((kind) => [0, 0.25, 0.5, 1, 2].map((gap) => [kind === "mine" ? "Мина" : "Масло", num(gap), span(run(kind, gap, 40, 0, 0)), span(run(kind, gap, 90, 0, 0)), span(run(kind, gap, 124, 0, 0)), span(run(kind, gap, 90, 8, 0)), span(run(kind, gap, 90, -8, 0)), span(run(kind, gap, 90, 0, 4.4))])),
  );
}

/** Сила эффектов: скорость сразу после удара, через секунду и путь за четыре секунды, на прямой при 100 км/ч. */
function effects(): void {
  console.log("### Что делает каждый эффект при 100 км/ч на прямой, «Шершень»\n");
  const after = (hit: (me: Racer, other: Racer) => void) => {
    const sim = new Simulation(speedway, [{ id: "a", def: SHERSHEN, grid: { at: 300, offset: 0 } }, { id: "b", def: SHERSHEN, grid: { at: 60, offset: 0 } }]);
    const gas = createCommands();
    const hold = { ...gas, brake: true };
    while (sim.time < COMBAT.lockSeconds + 0.1) sim.step([hold, hold]);
    const [me, other] = sim.racers;
    launchAt(me, 100 / 3.6);
    const from = me.location.s;
    hit(me, other);
    const speeds = [0, 60, 120, 240].map((ticks, i, list) => {
      for (let t = i === 0 ? 0 : list[i - 1]; t < ticks; t++) sim.step([gas, hold]);
      return localVelocity(me.car).forward * 3.6;
    });
    const way = me.location.s - from;
    sim.dispose();
    return { speeds, way };
  };
  const { mine, oil } = TRAPS;
  const plain = after(() => undefined);
  table(
    ["Эффект", "Сразу, км/ч", "Через 1 с", "Через 2 с", "Через 4 с", "Путь за 4 с, м"],
    ([
      ["Ничего", () => undefined],
      ["Масло", (me) => void me.slip(oil, 0.5, 0.5)],
      ["Мина", (me) => void me.takeHit(mine.damage, mine.drag)],
      ["Мина с пробоем", (me) => { me.fighter.armour = 20; me.takeHit(mine.damage, mine.drag); }],
      ["ЭМИ", (me) => void me.shock()],
      ["Волна в центре", (me) => void me.gust({ x: me.car.x - Math.sin(me.car.heading) * 2, y: me.car.y - Math.cos(me.car.heading) * 2 }, 1)],
      ["Нитро", (me) => { me.fighter.nitro = ITEMS.nitro.seconds; }],
      ["«Шаленство»", (me) => { me.spur(); me.fighter.frenzy = ITEMS.frenzy.seconds; }],
    ] as [string, (me: Racer, other: Racer) => void][]).map(([name, hit]) => {
      const { speeds, way } = after(hit);
      return [name, ...speeds.map((v) => num(v, 0)), `${num(way, 0)} (${way >= plain.way ? "+" : "−"}${num(Math.abs(way - plain.way), 0)})`];
    }),
  );
}

/** Дрифт на одной дуге и шпильке: лучший вход бота против чистого круга, и круги с дрифтом на трассах. */
function drift(): void {
  const lap = (kit: Kit, def: CarDef, skill: BotSkill, spots: readonly DriftSpot[]) => {
    const sim = new Simulation(kit.track, [{ id: "solo", def, grid: { at: -14, offset: 0 } }], { laps: 2, drift: spots.length > 0 });
    const [me] = sim.racers;
    const bot = new Bot(kit.routes, { ...skill, drift: spots }, seeded(3));
    const cmd = createCommands();
    let touches = 0;
    let boosts = 0;
    let was = 0;
    while (me.race.finish === null && sim.time < 150) {
      bot.drive(me, sim.racers, cmd);
      sim.step([cmd]);
      touches += me.events.filter((e) => e.type === "touch").length;
      if (me.drift.boost > was) boosts += 1;
      was = me.drift.boost;
    }
    const time = me.race.laps[1]?.time ?? Infinity;
    sim.dispose();
    return { time, touches, boosts };
  };
  console.log("### Дрифт на стадионе: два одинаковых поворота за круг, «Шершень»\n");
  const clean: BotSkill = { pace: 0.95, line: 0.95, reaction: 0.1, mistakes: 0, longWay: 0 };
  const usual: BotSkill = { ...clean, pace: 0.8, line: 0.7 };
  table(
    ["Радиус, м", "Почти идеальный круг, с", "С дрифтом", "Обычный круг, с", "С дрифтом"],
    [14, 22, 30, 45, 60].map((r) => {
      const road = stadium(r);
      const kit = { ...ALL_KITS[0], track: road, routes: buildRoutes(road) };
      const arc = Math.PI * r;
      const best = (skill: BotSkill) => {
        const without = lap(kit, SHERSHEN, skill, []).time;
        let found = Infinity;
        for (const rush of [1, 1.1]) for (const early of [0.05, 0.15, 0.25, 0.4]) for (const late of [0.7, 0.85]) {
          const spots = [160, 320 + arc].map((s): DriftSpot => ({ at: s + early * arc, to: s + late * arc, way: -1, rush, plain: true }));
          const run = lap(kit, SHERSHEN, skill, spots);
          if (run.touches === 0 && run.boosts > 1) found = Math.min(found, run.time);
        }
        return [num(without), found === Infinity ? "не выходит" : `${found < without ? "−" : "+"}${num(Math.abs(found - without))}`];
      };
      return [r, ...best(clean), ...best(usual)];
    }),
  );
  console.log("### Дрифт на трассах: круг бота без него и с ним в выбранных местах, с\n");
  table(
    ["Трасса", ...CARS.map((c) => `«${c.name}»`)],
    KITS.map((kit) => [kit.name, ...CARS.map((def) => {
      const [off, on] = [[], DRIFT_SPOTS[kit.id]].map((spots) => lap(kit, def, usual, spots).time);
      return `${num(off)} → ${num(on)}`;
    })]),
  );
}

/** Ящики: журнал 20 гонок на уровень и трассу, одни и те же зёрна. */
function crates(): void {
  const RACES = 20;
  console.log(`### Ящики: ${RACES} гонок на уровень и трассу, игрок средней руки\n`);
  const seasons = KITS.flatMap((kit) => LEVELS.map((level) => ({ name: [kit.name, level.name], s: season(kit, level.id, RACES) })));
  const share = (part: number, all: number) => `${num((100 * part) / Math.max(1, all), 0)} %`;
  table(
    ["Трасса", "Уровень", "Подборов на машину", "Применено", "Выброшено", "Берёт 1-й", "2-й", "3-й", "4-й", "Смен лидера", "Место игрока", "4-й позади 1-го, с", "Игрок один, доля времени"],
    seasons.map(({ name, s }) => {
      const at = (place: number) => {
        const own = s.passes.filter((p) => p.place === place);
        return share(own.filter((p) => p.got !== null).length, own.length);
      };
      const mine = s.finishes.filter((f) => f.id === "player");
      return [
        ...name,
        num(s.passes.filter((p) => p.got !== null).length / RACES / 4, 1),
        num(s.uses.length / RACES / 4, 1),
        num(s.dumped / RACES / 4, 1),
        ...[1, 2, 3, 4].map(at),
        num(s.leads / RACES, 1),
        num(mine.reduce((sum, f) => sum + f.place, 0) / RACES, 1),
        num(median(s.finishes.filter((f) => f.place === 4).map((f) => f.gap)), 1),
        share(s.alone, s.seconds),
      ];
    }),
  );

  console.log("### «Шаленство» в тех же гонках\n");
  table(
    ["Трасса", "Уровень", "Гонок, где его взял последний", "Гонок, где выиграл его обладатель", "Замен лидеру за гонку", "Последний после первого круга выиграл"],
    seasons.map(({ name, s }) => [...name, share(s.lastFrenzy, RACES), share(s.frenzyWins, RACES), num(s.swapped / RACES, 2), share(s.comebacks, RACES)]),
  );

  console.log("### Что выпало по местам, все гонки вместе\n");
  const passes = seasons.flatMap(({ s }) => s.passes).filter((p) => p.got !== null);
  table(
    ["Место за 30 м до ряда", "Подборов", ...ITEM_IDS],
    [1, 2, 3, 4].map((place) => {
      const own = passes.filter((p) => p.place === place);
      const count = countItems(own.map((p) => p.got));
      return [String(place), String(own.length), ...ITEM_IDS.map((id) => share(count[id], own.length))];
    }),
  );

  console.log("### Догнал за 10 с после подбора: был дальше 2 с, стал ближе\n");
  const chases = seasons.flatMap(({ s }) => s.chases);
  table(
    ["Место", "Подборов", "Догнал", "С ускорением", "Из них догнал"],
    [2, 3, 4].map((place) => {
      const own = chases.filter((c) => c.place === place);
      const fast = own.filter((c) => c.item === "nitro" || c.item === "frenzy");
      return [place, own.length, share(own.filter((c) => c.caught).length, own.length), fast.length, share(fast.filter((c) => c.caught).length, fast.length)];
    }),
  );

  console.log("### Таблица шансов и настоящая выдача, %: по файлу / выпало / досталось после замен\n");
  const drops = seasons.flatMap(({ s }) => s.drops);
  table(
    ["Строка", "Подборов", "Ракетой", ...ITEM_IDS],
    DROP_ROWS.map((row) => {
      const own = drops.filter((d) => d.chances === row);
      const of = (n: number) => num((100 * n) / Math.max(1, own.length), 0);
      const cells = ITEM_IDS.map((id) => `${CHANCES[row][id] ?? 0} / ${of(own.filter((d) => d.rolled === id).length)} / ${of(own.filter((d) => d.item === id).length)}`);
      return [row, own.length, share(own.filter((d) => d.how === "rocket").length, own.length), ...cells];
    }),
  );

  console.log("### Отставание от машины впереди: до предмета и через 5 с, медиана, с\n");
  const uses = seasons.flatMap(({ s }) => s.uses).filter((u) => u.before !== null && u.after !== null);
  table(
    ["Предмет", "Применений", "До", "Через 5 с", "Обогнали за 5 с"],
    ITEM_IDS.map((id) => {
      const own = uses.filter((u) => u.item === id);
      return [id, String(own.length), num(median(own.map((u) => u.before!))), num(median(own.map((u) => u.after!))), share(own.filter((u) => u.after === 0).length, own.length)];
    }),
  );
}

/** Одна ошибка игрока: стоит столько-то секунд на первом круге. Возвращается ли он к группе. */
function mistake(): void {
  const RACES = 12;
  console.log(`### Игрок средней руки один раз остановился на первом круге: ${RACES} гонок\n`);
  const rows = KITS.flatMap((kit) =>
    LEVELS.map(({ id: level, name }) => {
      const gaps = ([0, 2.5] as const).map((stop) => Array.from({ length: RACES }, (_, i) => afterStop(kit, level, i + 1, stop)));
      const line = (runs: readonly ReturnType<typeof afterStop>[]) => [
        num(median(runs.map((r) => r.lap1)), 1),
        num(median(runs.map((r) => r.end)), 1),
        num(runs.reduce((sum, r) => sum + r.place, 0) / RACES, 1),
      ];
      return [kit.name, name, ...line(gaps[0]), ...line(gaps[1]), `${gaps[1].filter((r) => r.lost).length} из ${RACES}`];
    }),
  );
  table(["Трасса", "Уровень", "Без ошибки: до ближайшего после 1-го круга, с", "на финише", "место", "С остановкой 2,5 с: после 1-го круга", "на финише", "место", "Отстал и не догнал"], rows);
}

/** Чистый круг короткой и длинной дорогой, один и тот же водитель. */
function ways(): void {
  console.log("### Короткая и длинная дорога, чистый круг, с\n");
  // Водитель без оружия сворачивает на ветку всегда или никогда.
  const lap = (kit: Kit, def: CarDef, branch: boolean): number => soloLaps(kit, def, 0.9, 0.95, 2, branch ? 1 : 0)[1];
  const rows = KITS.flatMap((kit) =>
    [SHERSHEN, SKAT].map((def) => {
      const [main, branch] = [lap(kit, def, false), lap(kit, def, true)];
      return [kit.name, def.name, num(main), num(branch), `${branch < main ? "−" : "+"}${num(Math.abs(branch - main))}`];
    }),
  );
  table(["Трасса", "Машина", "Основная", "Ветка", "Разница"], rows);
}

/** Кто выигрывает: три игрока разного умения на «Середньо» и «Складно», с предметами. */
function wins(): void {
  const RACES = 12;
  console.log(`### Сколько из ${RACES} гонок выигрывает игрок на «Шершне» без улучшений\n`);
  const players: readonly (readonly [string, BotSkill])[] = [
    ["средний", PILOT],
    ["хороший", { pace: 0.82, line: 0.85, reaction: 0.15, mistakes: 0.25, longWay: 0 }],
    ["опытный", { pace: 0.95, line: 1, reaction: 0.1, mistakes: 0, longWay: 0 }],
  ];
  const fight: BotFight = { ...PILOT_FIGHT, aim: 0.3, notice: 0.92, plan: "full" };
  const rows = KITS.flatMap((kit) =>
    (["normal", "hard"] as const).map((level) => [
      kit.name,
      level === "normal" ? "Середньо" : "Складно",
      ...players.map(([, skill]) => {
        const places = Array.from({ length: RACES }, (_, i) => {
          const match = new Match(kit.track, i + 1, STARTER, kit.routes, { level });
          const { sim, player } = match;
          const pilot = new Bot(kit.routes, skill, seeded(i + 901), fight);
          const cmd = createCommands();
          while (sim.time < 260 && player.race.finish === null) {
            if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.field);
            match.step(cmd);
          }
          const place = sim.placeOf(player);
          sim.dispose();
          return place;
        });
        return `${places.filter((p) => p === 1).length}, среднее место ${num(places.reduce((a, b) => a + b, 0) / RACES, 1)}`;
      }),
    ]),
  );
  table(["Трасса", "Уровень", ...players.map(([name]) => name)], rows);
}

const SECTIONS = { steer, still, losses, wall, reference, tempo, levels, oil, traps, effects, drift, rockets, crates, mistake, wins, ways };
const asked = args.filter((a): a is keyof typeof SECTIONS => a in SECTIONS);
for (const name of asked.length > 0 ? asked : (Object.keys(SECTIONS) as (keyof typeof SECTIONS)[])) SECTIONS[name]();
