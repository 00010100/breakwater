import { REACH } from "../sim/relief";
import type { Vec2 } from "../sim/spline";
import { levelsNear, locate, MAIN, pathOf, type Track, type Wall } from "../sim/track";

/** Отрезок стены и её этаж. */
type Piece = [Vec2, Vec2, number];
const segments = ({ points, closed, level }: Wall): Piece[] =>
  (closed ? points : points.slice(0, -1)).map((p, i) => [p, points[(i + 1) % points.length], level]);

/** Круче этого дорога не бывает: 8° у трамплина и чуть больше на спусках, метры на метр. */
const STEEP = 0.16;
/** Под мостом столько места от дороги до дороги, метры. */
const CLEARANCE = 5.5;

const side = (a: Vec2, b: Vec2, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

const crosses = ([a, b, k]: Piece, [c, d, l]: Piece) =>
  k === l && side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

function distanceToSegment(p: Vec2, [a, b]: Piece): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Проверка трассы. Пустой список — ошибок нет. */
export function validateTrack(track: Track): string[] {
  const errors: string[] = [];
  const { main, def } = track;
  const walls = track.walls.flatMap((w) => segments(w));

  const wantWalls = 2 + track.branches.length;
  const loops = new Set(track.walls.map((w) => w.id.replace(/-\d+$/, ""))).size;
  if (loops !== wantWalls) {
    errors.push(`стен ${loops}, ожидалось ${wantWalls}: ветка не отходит от дороги`);
  }

  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      if (crosses(walls[i], walls[j])) {
        const p = walls[i][0];
        errors.push(`стены пересекаются около ${p.x.toFixed(0)}, ${p.y.toFixed(0)}`);
      }
    }
  }

  // Дорога свободна на всю заявленную ширину по обеим веткам.
  for (const id of [MAIN, ...track.branches.map((b) => b.id)]) {
    const path = pathOf(track, id);
    path.samples.forEach((p, i) => {
      const levels = levelsNear(track, { path: id, s: i * path.step, offset: 0, progress: 0 });
      const free = Math.min(...walls.filter((w) => levels & (w[2] + 1)).map((w) => distanceToSegment(p, w)));
      // Покрытие свободно целиком, а грунтовую обочину нос острова может немного срезать.
      if (free < Math.min(p.halfWidth - 0.4, p.paved === p.halfWidth ? Infinity : p.paved + 0.5)) {
        errors.push(`${id}, метр ${(i * path.step).toFixed(0)}: до стены ${free.toFixed(1)} м`);
      }
    });
  }

  if (def.gates[0] !== 0) errors.push("первые ворота должны быть линией финиша, метр 0");
  def.gates.forEach((at, i) => {
    if (at < 0 || at >= main.length) errors.push(`ворота ${i} вне круга`);
    if (i > 0 && at <= def.gates[i - 1]) errors.push(`ворота ${i} не по порядку`);
  });
  for (const b of track.branches) {
    if (!def.gates.some((at) => at > b.from && at < b.to)) {
      errors.push(`на развилке ${b.id} нет ворот`);
    }
  }

  if (track.relief) errors.push(...heights(track));

  for (const strip of def.strips) {
    const path = pathOf(track, strip.path);
    if (strip.path !== MAIN && path === main) errors.push(`полоса ${strip.id}: нет пути ${strip.path}`);
    if (strip.from >= strip.to || strip.to > path.length) errors.push(`полоса ${strip.id}: границы`);
    for (let s = strip.from; s <= strip.to; s += 5) {
      if (Math.abs(strip.offset) + strip.width / 2 > path.at(s).paved) {
        errors.push(`полоса ${strip.id} выходит за дорогу на метре ${s}`);
        break;
      }
    }
  }

  def.grid.forEach((slot, i) => {
    if (slot.at >= -3) errors.push(`место ${i + 1} на решётке заходит за линию старта`);
    if (Math.abs(slot.offset) > main.at(slot.at).paved - 1.5) {
      errors.push(`место ${i + 1} на решётке слишком близко к борту`);
    }
    for (const other of def.grid.slice(0, i)) {
      const apart = Math.hypot(slot.at - other.at, slot.offset - other.offset);
      if (apart < 6) errors.push(`места на решётке слишком близко: ${apart.toFixed(1)} м`);
    }
  });
  return errors;
}

/** Высоты: ветки сходятся на одном уровне, уклоны посильные, обрывы только вниз, под мостом хватает места. */
function heights(track: Track): string[] {
  const errors: string[] = [];
  const { main } = track;
  for (const [id, path] of [[MAIN, main] as const, ...track.branches.map((b) => [b.id, b.path] as const)]) {
    for (let s = 0; s < path.length; s += 1) {
      const { slope } = path.ground(s);
      if (Math.abs(slope) > STEEP) {
        errors.push(`${id}, метр ${s}: уклон ${(slope * 100).toFixed(0)} %`);
        break;
      }
    }
    for (const c of path.profile?.cliffs ?? []) if (c.bottom >= c.top) errors.push(`${id}, метр ${c.at}: обрыв вверх`);
  }
  for (const { id, path } of track.branches) {
    for (let s = 0; s <= path.length; s += 2) {
      const p = path.spot(s, 0);
      const on = main.project(p.x, p.y, p.z);
      // Пока дороги перекрываются, машина может числиться на любой из них.
      if (on.distance > main.at(on.s).halfWidth + path.at(s).halfWidth) continue;
      const step = Math.abs(main.ground(on.s, on.offset).z - p.z);
      if (step > 0.03) errors.push(`${id}, метр ${s}: дорога на ${step.toFixed(2)} м не совпадает с главным путём`);
    }
  }
  for (const deck of track.decks) {
    const path = pathOf(track, deck.path);
    for (let s = deck.from; s <= deck.to; s += 2) {
      const p = path.spot(s, 0);
      const under = locate(track, p.x, p.y, 0);
      const low = pathOf(track, under.path).at(under.s);
      if (Math.hypot(low.x - p.x, low.y - p.y) > low.halfWidth + path.at(s).halfWidth) continue;
      const room = p.z - pathOf(track, under.path).ground(under.s).z;
      if (room < Math.max(CLEARANCE, REACH.level[1])) errors.push(`мост, метр ${s}: под ним ${room.toFixed(1)} м`);
    }
  }
  for (const j of track.def.jumps ?? []) {
    const lip = pathOf(track, j.path).profile?.cliffs.some((c) => c.at === j.lip);
    if (!lip || j.from >= j.lip || j.lip >= j.to) errors.push(`прыжок на метре ${j.lip}: нет отрыва`);
  }
  return errors;
}
