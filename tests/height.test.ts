import { beforeAll, describe, expect, it } from "vitest";
import { SHERSHEN } from "../src/game/content/cars";
import { CLOUD_PASS } from "../src/game/content/cloudPass";
import { NEON_CITY } from "../src/game/content/neonCity";
import { RED_DUNES } from "../src/game/content/redDunes";
import { validateTrack } from "../src/game/content/validate";
import { loadoutOf } from "../src/game/content/upgrades";
import { Racer } from "../src/game/sim/racer";
import { GRAVITY, Profile } from "../src/game/sim/relief";
import { loadPhysics, Simulation } from "../src/game/sim/sim";
import { buildTrack, firstDeck, groundAt, locate, sees, type Track } from "../src/game/sim/track";
import { trapAt } from "../src/game/sim/traps";
import { type Commands, createCommands, type SimEvent } from "../src/game/sim/types";
import { StateReader, StateWriter } from "../src/online/wire";

const city = buildTrack(NEON_CITY);
const dunes = buildTrack(RED_DUNES);
const pass = buildTrack(CLOUD_PASS);
beforeAll(loadPhysics);

/** Места на трассе: путь, метр, сдвиг и скорость вдоль дороги, км/ч. */
interface Seat {
  path?: string;
  s: number;
  offset?: number;
  kmh?: number;
}

/** Машины, поставленные в точные места уже после старта. */
function stage(track: Track, seats: readonly Seat[], trap: "oil" | "mine" = "mine"): Simulation {
  const sim = new Simulation(
    track,
    seats.map((_, i) => ({ id: `car${i}`, def: SHERSHEN, grid: { at: -8 - 6 * i, offset: i % 2 ? 2.8 : -2.8 }, loadout: loadoutOf("rocket", trap) })),
  );
  const idle = seats.map(() => ({ ...createCommands(), brake: true }));
  for (let i = 0; i < 200; i++) sim.step(idle);
  seats.forEach((seat, i) => put(sim.racers[i], track, seat));
  return sim;
}

function put(racer: Racer, track: Track, { path = "main", s, offset = 0, kmh = 0 }: Seat): void {
  const way = path === "main" ? track.main : track.branches.find((b) => b.id === path)!.path;
  const p = way.at(s);
  const spot = way.spot(s, offset);
  const { slope } = way.ground(s);
  // Снимок ставит машину в любое место: так же это делает сеть.
  const io = new StateWriter();
  racer.sync(io);
  const bytes = io.done();
  const view = new DataView(bytes.buffer);
  const v = kmh / 3.6 / Math.hypot(1, slope);
  [spot.x, spot.y, Math.atan2(p.tx, p.ty), p.tx * v, p.ty * v, 0].forEach((x, i) => view.setFloat32(i * 4, x));
  // После шести чисел: руль, газ, касание, трение о борт, потом высота.
  const z = 4 * 6 + 4 * 2 + 1 + 4;
  [spot.z, v * slope, 0].forEach((x, i) => view.setFloat32(z + i * 4, x));
  racer.sync(new StateReader(bytes));
  // Ворота позади уже пройдены: иначе возвращать сюда было бы нельзя.
  racer.race.lap = 1;
  racer.race.nextGate = Math.max(0, track.def.gates.findIndex((at) => at > (path === "main" ? s : track.branches.find((b) => b.id === path)!.from)));
}

const go = (commands: Partial<Commands> = {}): Commands => ({ ...createCommands(), ...commands });

describe("профиль дороги", () => {
  it("между точками высота идёт плавно, а обрыв остаётся обрывом", () => {
    const p = new Profile([{ at: 0, z: 0 }, { at: 100, z: 7 }, { at: 200, z: 7, slope: 0.1 }, { at: 200, z: 1 }], 300, true);
    expect(p.at(50).z).toBeCloseTo(3.5);
    expect(p.at(0).slope).toBeCloseTo(0);
    expect(p.at(199.999).slope).toBeCloseTo(0.1, 2);
    expect(p.at(200).z).toBe(1);
    expect(p.at(299.9).z).toBeCloseTo(0, 2);
    for (let s = 1; s < 199; s++) expect(p.at(s).slope).toBeCloseTo((p.at(s + 0.01).z - p.at(s - 0.01).z) / 0.02, 3);
    expect(p.cliffs).toEqual([{ at: 200, top: 7, bottom: 1 }]);
  });

  it.each([city, dunes, pass])("$def.name проходит проверку трассы, длина и ширина в пределах плана", (track) => {
    expect(validateTrack(track)).toEqual([]);
    expect(track.main.length).toBeGreaterThan(800);
    expect(track.main.length).toBeLessThan(980);
    expect(track.rows).toHaveLength(3);
    for (const row of track.rows) expect(row.spots.length).toBeGreaterThanOrEqual(3);
  });
});

describe("подъём и мост", () => {
  it("машина держится за дорогу на всём круге города и нигде не отрывается", () => {
    const sim = stage(city, [{ s: 150, kmh: 80 }]);
    const [car] = sim.racers;
    let top = 0;
    for (let i = 0; i < 60 * 20; i++) {
      const p = city.main.at(car.location.s + 14);
      const want = Math.atan2(p.x - car.car.x, p.y - car.car.y) - car.car.heading;
      sim.step([go({ steer: Math.max(-1, Math.min(1, 3 * Math.atan2(Math.sin(want), Math.cos(want)))), brake: Math.hypot(car.car.vx, car.car.vy) > 21 })]);
      expect(car.car.z).toBeCloseTo(groundAt(city, car.location).z, 1);
      top = Math.max(top, car.car.z);
    }
    expect(top).toBeCloseTo(7, 1);
    expect(car.car.air).toBe(0);
  });

  it("в гору машина разгоняется хуже, под гору лучше", () => {
    const after = (s: number) => {
      const sim = stage(pass, [{ s, kmh: 60 }]);
      for (let i = 0; i < 60; i++) sim.step([go()]);
      return Math.hypot(sim.racers[0].car.vx, sim.racers[0].car.vy);
    };
    const flat = after(780);
    expect(after(60)).toBeLessThan(flat - 0.4);
    expect(after(636)).toBeGreaterThan(flat + 0.4);
  });

  it("на мосту и под ним машины не сталкиваются, не видят друг друга и числятся каждая на своей дороге", () => {
    const over = city.main.spot(428, 0);
    const under = locate(city, over.x, over.y, 0).s;
    const sim = stage(city, [{ s: 428 }, { s: under }]);
    const [up, down] = sim.racers;
    expect(Math.hypot(up.car.x - down.car.x, up.car.y - down.car.y)).toBeLessThan(0.6);
    for (let i = 0; i < 120; i++) {
      sim.step([go({ brake: true }), go({ brake: true })]);
      expect([...up.events, ...down.events].filter((e) => e.type === "bump" || e.type === "touch")).toEqual([]);
    }
    expect(up.car.z).toBeCloseTo(7, 2);
    expect(down.car.z).toBeCloseTo(0, 2);
    expect(up.location.s).toBeCloseTo(428, 0);
    expect(down.location.s).toBeCloseTo(under, 0);
    expect(firstDeck(city, down.car, up.car)).not.toBeNull();
    expect(sees(city, down.placed, up.placed)).toBe(false);
  });

  it("с моста машина не съезжает: держат его собственные борта, а нижние борта ей не мешают", () => {
    for (const steer of [-1, 1]) {
      const sim = stage(city, [{ s: 404, kmh: 70 }]);
      const [car] = sim.racers;
      for (let i = 0; i < 90; i++) {
        sim.step([go({ steer: steer * 0.4 })]);
        expect(Math.abs(car.location.offset)).toBeLessThan(city.main.at(car.location.s).halfWidth);
        expect(car.car.z).toBeGreaterThan(5);
      }
      expect(car.location.s).toBeGreaterThan(425);
    }
  });

  it("возврат с моста ставит на мост, а из-под него — под мост", () => {
    const over = city.main.spot(428, 0);
    const under = locate(city, over.x, over.y, 0).s;
    for (const [s, z] of [[416, 7], [under - 12, 0]]) {
      const sim = stage(city, [{ s, kmh: 60 }]);
      const [car] = sim.racers;
      for (let i = 0; i < 30; i++) sim.step([go()]);
      sim.step([go({ reset: true })]);
      expect(car.car.z).toBeCloseTo(z, 1);
      expect(car.events.some((e) => e.type === "return")).toBe(true);
      for (let i = 0; i < 30; i++) sim.step([go({ brake: true })]);
      expect(car.car.z).toBeCloseTo(z, 1);
    }
  });
});

describe("прыжок", () => {
  /** Проехать трамплин с этой скоростью на подходе и рассказать, что вышло. */
  function leap(kmh: number, each?: (sim: Simulation) => Commands) {
    const sim = stage(dunes, [{ s: 444.2, kmh }]);
    const [car] = sim.racers;
    const events: SimEvent[] = [];
    let start: { s: number; z: number; v: number } | null = null;
    let top = 0;
    let end = { s: 0, v: 0 };
    for (let i = 0; i < 120; i++) {
      sim.step([each?.(sim) ?? go()]);
      events.push(...car.events);
      if (car.flying) {
        start ??= { s: car.location.s, z: car.car.z, v: Math.hypot(car.car.vx, car.car.vy) };
        top = Math.max(top, car.car.z);
      }
      if (car.events.some((e) => e.type === "land")) end = { s: car.location.s, v: Math.hypot(car.car.vx, car.car.vy) };
    }
    return { car, events, start, top, end };
  }

  it("90 км/ч и 8°: высота над точкой отрыва и время полёта как у брошенного тела", () => {
    const { events, top, end, start } = leap(90);
    const [v, a] = [25, Math.atan(0.1405)];
    const [up, along] = [v * Math.sin(a), v * Math.cos(a)];
    // Край рампы попадает внутрь такта, отсюда до шести сантиметров разницы.
    expect(Math.abs(top - 1.55 - up ** 2 / (2 * GRAVITY))).toBeLessThan(0.07);
    // Площадка ниже отрыва на 1,55 м, поэтому полёт длиннее расчётных 0,71 с.
    const time = (up + Math.sqrt(up ** 2 + 2 * GRAVITY * 1.55)) / GRAVITY;
    const land = events.find((e) => e.type === "land")!;
    expect(land.type === "land" && land.air).toBeCloseTo(time, 1);
    expect(end.s - 445).toBeGreaterThan(along * time * 0.93);
    expect(end.s - 445).toBeLessThan(along * time * 1.05);
    // Скорость по ходу в полёте не меняется, а приземление её не отнимает.
    expect(end.v).toBeCloseTo(start!.v, 1);
    expect(events.filter((e) => e.type === "leap")).toHaveLength(1);
    expect(events.filter((e) => e.type === "land")).toHaveLength(1);
  });

  it("тормоз машину в воздухе не останавливает, руль почти не поворачивает", () => {
    const plain = leap(90);
    const braked = leap(90, (sim) => go({ brake: sim.racers[0].flying, steer: sim.racers[0].flying ? 1 : 0 }));
    expect(braked.end.s).toBeCloseTo(plain.end.s, 0);
    expect(braked.end.v).toBeCloseTo(plain.end.v, 1);
  });

  it.each([20, 45, 70, 90, 112, 140])("с %i км/ч машина приземляется на дорогу и едет дальше сама", (kmh) => {
    const { car, events, end } = leap(kmh);
    expect(events.some((e) => e.type === "return")).toBe(false);
    expect(car.car.z).toBeCloseTo(groundAt(dunes, car.location).z, 2);
    expect(car.location.s).toBeGreaterThan(455);
    if (kmh >= 90) expect(end.s).toBeLessThan(500);
  });

  it("задом на трамплин не въехать: снизу он стена", () => {
    const sim = stage(dunes, [{ s: 456 }]);
    const [car] = sim.racers;
    car.shove(0);
    // Разворачиваем машину против движения и давим газ в обрыв.
    const io = new StateWriter();
    car.sync(io);
    const bytes = io.done();
    const view = new DataView(bytes.buffer);
    view.setFloat32(8, view.getFloat32(8) + Math.PI);
    car.sync(new StateReader(bytes));
    for (let i = 0; i < 100; i++) {
      sim.step([go()]);
      expect(car.location.s).toBeGreaterThan(446);
      expect(car.car.z).toBeLessThan(0.1);
    }
  });

  it("гребень перевала: на обычной скорости колёса на дороге, на высокой — короткий отрыв", () => {
    const over = (kmh: number) => {
      const sim = stage(pass, [{ s: 355, kmh }]);
      const [car] = sim.racers;
      let air = 0;
      for (let i = 0; i < 90; i++) {
        sim.step([go({ brake: false })]);
        air = Math.max(air, car.car.air);
      }
      return air;
    };
    expect(over(80)).toBe(0);
    expect(over(125)).toBeGreaterThan(0.2);
    expect(over(125)).toBeLessThan(1.2);
  });
});

describe("оружие на разной высоте", () => {
  it("в воздухе ловушка не ставится и заряда не стоит, а ракета вылетает", () => {
    const sim = stage(dunes, [{ s: 444.2, kmh: 100 }]);
    const [car] = sim.racers;
    for (let i = 0; i < 12; i++) sim.step([go()]);
    expect(car.flying).toBe(true);
    const { energy } = car.fighter;
    sim.step([go({ trap: true })]);
    expect(car.events).toContainEqual({ type: "denied", slot: "rear", reason: "air" });
    expect(car.fighter.energy).toBe(energy);
    sim.step([go({ fire: true })]);
    expect(sim.arsenal.rockets).toHaveLength(1);
  });

  it("на площадке приземления ловушку не оставить", () => {
    const sim = stage(dunes, [{ s: 474, kmh: 40 }]);
    sim.step([go({ trap: true })]);
    expect(sim.racers[0].events).toContainEqual({ type: "denied", slot: "rear", reason: "room" });
    const later = stage(dunes, [{ s: 505, kmh: 40 }]);
    later.step([go({ trap: true })]);
    expect(later.arsenal.traps).toHaveLength(1);
  });

  it("мина под низким прыжком срабатывает, под высоким нет; пятно на другом этаже не мешает", () => {
    const over = (gap: number) => {
      const sim = stage(dunes, [{ s: 20 }, { s: 700 }]);
      const [car] = sim.racers;
      sim.arsenal.traps.push(trapAt(dunes, { id: 5, def: sim.racers[1].fighter.loadout.rear, owner: "car1", x: car.car.x, y: car.car.y, z: 0 }));
      car.car.z = gap;
      car.car.vz = 0;
      car.car.air = 0.1;
      sim.step([go(), go({ brake: true })]);
      return sim.arsenal.traps.length === 0;
    };
    expect(over(0.35)).toBe(true);
    expect(over(1)).toBe(false);

    const at = city.main.spot(428, 0);
    const under = locate(city, at.x, at.y, 0).s;
    const sim = stage(city, [{ s: under }, { s: 700 }]);
    sim.arsenal.traps.push(trapAt(city, { id: 6, def: sim.racers[1].fighter.loadout.rear, owner: "car1", x: at.x, y: at.y, z: 7 }));
    expect(sim.arsenal.traps[0].z).toBeCloseTo(7, 2);
    sim.step([go({ brake: true }), go({ brake: true })]);
    expect(sim.arsenal.traps).toHaveLength(1);
  });

  it("волна не проходит сквозь мост, ЭМИ достаёт оба этажа", () => {
    const at = city.main.spot(428, 0);
    const under = locate(city, at.x, at.y, 0).s;
    for (const [item, reached] of [["impulse", false], ["emp", true]] as const) {
      const sim = stage(city, [{ s: 428 }, { s: under }, { s: 436, offset: 2 }]);
      sim.racers[0].fighter.item = item;
      const hurt = new Set<string>();
      for (let i = 0; i < 120; i++) {
        sim.step([go({ boost: i === 0, brake: true }), go({ brake: true }), go({ brake: true })]);
        for (const r of sim.racers) if (r.events.some((e) => e.type === "hurt")) hurt.add(r.id);
      }
      expect(hurt.has("car1"), item).toBe(reached);
      expect(hurt.has("car2"), item).toBe(true);
    }
  });

  it("ракета с моста не попадает в машину под ним, а в подъём не врезается и догоняет цель наверху", () => {
    const sim = stage(city, [{ s: 176 }, { s: 214 }]);
    const [, target] = sim.racers;
    expect(target.car.z).toBeGreaterThan(sim.racers[0].car.z + 1);
    let hit = false;
    for (let i = 0; i < 200 && !hit; i++) {
      sim.step([go({ brake: true, fire: i === 10 }), go({ brake: true })]);
      hit = target.events.some((e) => e.type === "hurt" && e.cause === "rocket");
      for (const r of sim.arsenal.rockets) expect(r.z).toBeGreaterThanOrEqual(groundAt(city, locate(city, r.x, r.y, r.z)).z - 0.05);
    }
    expect(sim.arsenal.rockets).toHaveLength(0);
  });

  it("за гребнем цель не видно, и ракета уходит над ней", () => {
    const sim = stage(pass, [{ s: 344 }, { s: 404 }]);
    const [me, target] = sim.racers;
    sim.step([go({ brake: true }), go({ brake: true })]);
    expect(sees(pass, me.placed, target.placed)).toBe(false);
    expect(me.aim).toBeNull();
    let hurt = false;
    for (let i = 0; i < 240; i++) {
      sim.step([go({ brake: true, fire: i === 0 }), go({ brake: true })]);
      hurt ||= target.events.some((e) => e.type === "hurt");
    }
    expect(hurt).toBe(false);
  });
});

describe("высота по сети", () => {
  it("заезд, восстановленный из снимка в полёте, продолжается так же", () => {
    const sim = stage(dunes, [{ s: 430, kmh: 100 }, { s: 410, kmh: 90 }]);
    for (let i = 0; i < 40; i++) sim.step([go(), go({ fire: i === 5 })]);
    expect(sim.racers[0].flying || sim.racers[1].flying).toBe(true);
    const io = new StateWriter();
    sim.sync(io);
    const twin = stage(dunes, [{ s: 100 }, { s: 60 }]);
    twin.sync(new StateReader(io.done()));
    for (let i = 0; i < 90; i++) {
      for (const s of [sim, twin]) s.step([go(), go()]);
    }
    sim.racers.forEach((r, i) => {
      const { x, y, z } = twin.racers[i].car;
      expect(Math.hypot(r.car.x - x, r.car.y - y)).toBeLessThan(0.02);
      expect(Math.abs(r.car.z - z)).toBeLessThan(0.02);
    });
  });

});
