import type { Vec2 } from "../sim/spline";
import { MAIN, pathOf, type Track, type Wall } from "../sim/track";

const segments = (wall: Wall): [Vec2, Vec2][] =>
  wall.points.map((p, i) => [p, wall.points[(i + 1) % wall.points.length]]);

const side = (a: Vec2, b: Vec2, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

const crosses = ([a, b]: [Vec2, Vec2], [c, d]: [Vec2, Vec2]) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

function distanceToSegment(p: Vec2, [a, b]: [Vec2, Vec2]): number {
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
  if (track.walls.length !== wantWalls) {
    errors.push(`стен ${track.walls.length}, ожидалось ${wantWalls}: ветка не отходит от дороги`);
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
      const free = Math.min(...walls.map((w) => distanceToSegment(p, w)));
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
