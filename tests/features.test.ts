import { describe, expect, it } from "vitest";
import { sights } from "../src/app/ui/words";
import { OFFLINE, openCups, openTracks, trackOpen } from "../src/online/features";
import { TRACK_KITS } from "./helpers";

describe("переключатели версии 0.5", () => {
  const ids = (list: readonly { id: string }[]) => list.map(({ id }) => id);

  it("без сервера открыто всё, что едет на своём устройстве", () => {
    expect(ids(openCups(OFFLINE))).toEqual(["port", "horizon"]);
    expect(openTracks(OFFLINE)).toHaveLength(6);
  });

  it("без высоты нет ни новых трасс, ни их кубка, а прежние на месте", () => {
    const flat = { ...OFFLINE, height: false };
    expect(ids(openTracks(flat))).toEqual(["terminal-07", "dry-dock", "quarry"]);
    expect(ids(openCups(flat))).toEqual(["port"]);
    expect(trackOpen(flat, "red-dunes")).toBe(false);
  });

  it("второй кубок закрыт отдельно: по трассам с высотой ездить можно", () => {
    const early = { ...OFFLINE, horizon: false };
    expect(ids(openCups(early))).toEqual(["port"]);
    expect(openTracks(early)).toHaveLength(6);
  });
});

describe("приметы трассы", () => {
  it("высоту и трамплин обещаем только там, где они есть", () => {
    const words = Object.fromEntries(TRACK_KITS.map(({ id, track }) => [id, sights(track).map((s) => s.icon).join(" ")]));
    expect(words).toEqual({ "terminal-07": "fork", "dry-dock": "fork", quarry: "fork", "neon-city": "height fork", "red-dunes": "height jump fork", "cloud-pass": "height fork" });
  });
});
