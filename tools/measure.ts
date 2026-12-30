import { Bot } from "../src/game/ai/bot";
import { Driver } from "../src/game/ai/driver";
import { seeded } from "../src/game/ai/random";
import { type CarDef, CARS, carOf, SHERSHEN, SKAT } from "../src/game/content/cars";
import { ITEMS } from "../src/game/content/items";
import { AUTOPILOT, type BotFight, type BotSkill, LEVELS, RIVALS } from "../src/game/content/rivals";
import { STOCK, tuneCar, tuneFront } from "../src/game/content/upgrades";
import { COMBAT, ROCKET, type RocketDef, SHOTGUN, TRAPS } from "../src/game/content/weapons";
import { Match, STARTER } from "../src/game/match";
import { launchAt, Meter, wallSeconds } from "../src/game/meter";
import { localVelocity } from "../src/game/sim/car";
import { Fighter } from "../src/game/sim/fighter";
import { Simulation } from "../src/game/sim/sim";
import { layTrap } from "../src/game/sim/traps";
import { createCommands, landed } from "../src/game/sim/types";
import { type Kit, KITS, median, num, referenceLap, soloLaps, table } from "./bench";
import { speedway } from "./speedway";
import { steer } from "./steering";

// Замеры боевой гонки: npm run measure -- раздел раздел
// Без разделов считает всё подряд, это пара минут.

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
          if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.arsenal);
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
    if (oiled) sim.arsenal.traps.push(layTrap(track, [], { id: 1, def: patch, owner: "far", x: x + fx * 10, y: y + fy * 10 })!);
    launchAt(racer, kmh / 3.6);
    const gas = createCommands();
    const hold = { ...gas, brake: true };
    const along = () => (car.x - x) * fx + (car.y - y) * fy;
    // Передние колёса касаются пятна раньше середины машины.
    const edge = 10 - patch.length / 2 - SHERSHEN.length * 0.31;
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

/** Третий слот: что меняют предметы в гонке и не стала ли одна ветка всегда выгоднее. */
function items(): void {
  console.log("### Развилка с предметами: второй круг хорошего водителя, с\n");
  const forks = KITS.filter((kit) => kit.track.pickups.length > 0).flatMap((kit) =>
    CARS.map((def) => {
      const { track, routes } = kit;
      const [branch] = track.branches;
      /** from — с какого метра круга включено нитро, null — без него. */
      const lap = (long: boolean, from: number | null) => {
        const sim = new Simulation(track, [{ id: "solo", def, grid: { at: -14, offset: 0 } }]);
        const [car] = sim.racers;
        const bot = new Bot(routes, { pace: 0.9, line: 0.9, reaction: 0.1, mistakes: 0, longWay: long ? 1 : 0 }, seeded(1));
        const cmd = createCommands();
        let used = false;
        while (car.race.laps.length < 2 && sim.time < 150) {
          bot.drive(car, sim.racers, cmd);
          if (from !== null && !used && car.race.lap === 2 && car.location.progress >= from) {
            car.fighter.nitro = ITEMS.nitro.seconds;
            used = true;
          }
          sim.step([cmd]);
        }
        sim.dispose();
        return car.race.laps[1].time;
      };
      // Нитро бережливый игрок включает там, где оно даст больше всего.
      const best = (long: boolean) => {
        const spots = Array.from({ length: 6 }, (_, i) => branch.from + 20 + (i * (track.main.length - branch.from - 40)) / 5);
        return Math.min(...spots.map((at) => lap(long, at)));
      };
      const nitroOn = (path: string) => track.pickups.some((g) => g.spots.some((s) => s.path === path && s.items[0] === "nitro"));
      const [main, side] = [lap(false, null), lap(true, null)];
      return [kit.name, `«${def.name}»`, num(main), nitroOn("main") ? num(best(false)) : "–", num(side), nitroOn(branch.id) ? num(best(true)) : "–"];
    }),
  );
  table(["Трасса", "Машина", "Главный путь", "и нитро с него", "Ветка", "и нитро с неё"], forks);

  console.log("### Гонки с предметами и без: 20 на уровень «Середньо», на машину за гонку\n");
  const rows = KITS.flatMap((kit) =>
    [false, true].map((on) => {
      const RACES = 20;
      const laps: number[] = [];
      const places: number[] = [];
      const n = { picked: 0, used: 0, blocked: 0, hits: 0, breaches: 0, long: 0, all: 0 };
      for (let seed = 1; seed <= RACES; seed++) {
        const match = new Match(kit.track, seed, STARTER, kit.routes, { items: on });
        const { sim, player } = match;
        const pilot = new Bot(kit.routes, PILOT, seeded(seed + 900), PILOT_FIGHT);
        const cmd = createCommands();
        const on2 = new Set<string>();
        while (sim.time < 200 && sim.racers.some((r) => r.race.finish === null)) {
          if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.arsenal);
          match.step(cmd);
          for (const e of sim.events) if (e.type === "use") n.used += 1;
          for (const r of sim.racers) {
            if (r.location.path !== "main") on2.add(`${r.id} ${r.race.lap}`);
            for (const e of r.events) {
              if (e.type === "pickup") n.picked += 1;
              if (e.type === "lap") n.all += 1;
              if (e.type !== "hurt") continue;
              if (e.result === "blocked") n.blocked += 1;
              if (landed(e.result)) n.hits += 1;
              if (e.result === "breach") n.breaches += 1;
            }
          }
        }
        n.long += on2.size;
        for (const r of sim.racers) laps.push(...r.race.laps.map((l) => l.time));
        places.push(sim.placeOf(player));
        sim.dispose();
      }
      const each = (v: number) => num(v / RACES / 4, 1);
      return [kit.name, on ? "есть" : "нет", num(median(laps)), num(places.reduce((a, b) => a + b, 0) / RACES, 1), each(n.picked), each(n.used), each(n.blocked), each(n.hits), each(n.breaches), `${num((100 * n.long) / n.all, 0)} %`];
    }),
  );
  table(["Трасса", "Предметы", "Круг, с", "Среднее место игрока", "Подобрано", "Применено", "Щит погасил", "Попадания", "Пробои", "Круги через ветку"], rows);
}

/** Игрок средней руки в гонках-замерах. */
const PILOT: BotSkill = { pace: 0.72, line: 0.7, reaction: 0.2, mistakes: 0.5, longWay: 0 };
const PILOT_FIGHT: BotFight = { front: "rocket", trap: "oil", aim: 0.25, straightOnly: false, reserve: 0, tail: 0.6, recharge: 0, notice: 0.9 };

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
            if (sim.countdown === 0) pilot.drive(player, sim.racers, cmd, sim.arsenal);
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

const SECTIONS = { steer, still, losses, wall, reference, tempo, levels, oil, rockets, items, wins };
const asked = process.argv.slice(2).filter((a): a is keyof typeof SECTIONS => a in SECTIONS);
for (const name of asked.length > 0 ? asked : (Object.keys(SECTIONS) as (keyof typeof SECTIONS)[])) SECTIONS[name]();
