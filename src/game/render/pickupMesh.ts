import * as THREE from "three";
import type { ItemId } from "../content/items";
import type { Racer } from "../sim/racer";
import type { Vec2 } from "../sim/spline";
import { itemAt, type PickupSpot, type Track } from "../sim/track";
import { Batch, ring, wedge } from "./effects";
import { ITEM_TINT, itemAtlas } from "./itemArt";

/** Жетон над дорогой: высота середины и размер, метры. */
const TOKEN = { height: 1.85, size: 3.1 };
/** Знак на асфальте: ширина и длина. Вытянут вдоль дороги, иначе сзади он сплющен. */
const SIGN = { width: 3, length: 4.6 };
/** С занятым слотом предмет не взять: он бледнеет. */
const FAINT = 0.34;

interface Place {
  group: string;
  spot: PickupSpot;
  token: THREE.Mesh;
  sign: { mesh: THREE.Mesh; at: Vec2; heading: number; arrow: number } | null;
  /** Предмет, который сейчас нарисован. */
  drawn: ItemId | null;
}

/** Предметы на трассе такими, какими их видит игрок: взятые им на этом круге исчезают. */
export class PickupMesh {
  readonly group = new THREE.Group();
  private readonly atlas = itemAtlas();
  private readonly bright: THREE.MeshBasicMaterial;
  private readonly faint: THREE.MeshBasicMaterial;
  private readonly halos = new Batch(ring(0.78), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false }), 12);
  private readonly arrows = new Batch(wedge(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, depthWrite: false }), 12);
  private places: Place[] = [];
  private clock = 0;

  constructor() {
    const look = { map: this.atlas.texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false } as const;
    this.bright = new THREE.MeshBasicMaterial(look);
    this.faint = new THREE.MeshBasicMaterial({ ...look, opacity: FAINT });
    this.halos.mesh.renderOrder = this.arrows.mesh.renderOrder = 4;
    this.group.add(this.halos.mesh, this.arrows.mesh);
  }

  /** Другая трасса или другой заезд. on — предметы в нём есть. */
  load(track: Track, on: boolean): void {
    for (const { token, sign } of this.places) {
      for (const mesh of [token, sign?.mesh]) {
        mesh?.geometry.dispose();
        mesh?.removeFromParent();
      }
    }
    this.places = !on ? [] : track.pickups.flatMap(({ id, spots }) =>
      spots.map((spot): Place => {
        const token = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.bright);
        token.renderOrder = 6;
        this.group.add(token);
        if (!spot.sign) return { group: id, spot, token, sign: null, drawn: null };
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.bright);
        mesh.renderOrder = 4;
        const p = track.main.at(spot.sign.at);
        const at = track.main.offsetPoint(spot.sign.at, spot.sign.offset);
        const heading = Math.atan2(p.tx, p.ty);
        mesh.position.set(at.x, 0.06, -at.y);
        mesh.rotation.y = -heading;
        this.group.add(mesh);
        return { group: id, spot, token, sign: { mesh, at, heading, arrow: Math.sign(spot.sign.offset) * 0.5 }, drawn: null };
      }),
    );
  }

  update({ race, fighter }: Racer, camera: THREE.Camera, frameSeconds: number): void {
    this.clock += frameSeconds;
    this.halos.begin();
    this.arrows.begin();
    this.places.forEach((place, i) => {
      const { token, sign, spot } = place;
      const taken = race.pickups.includes(place.group);
      token.visible = !taken;
      if (sign) sign.mesh.visible = !taken;
      if (taken) return;
      const item = itemAt(spot, race.lap);
      if (item !== place.drawn) {
        place.drawn = item;
        for (const mesh of [token, sign?.mesh]) if (mesh) this.show(mesh.geometry as THREE.PlaneGeometry, item);
      }
      const material = fighter.item === null ? this.bright : this.faint;
      const beat = Math.sin(this.clock * 2.6 + i * 1.7);
      token.material = material;
      token.position.set(spot.x, TOKEN.height + 0.14 * beat, -spot.y);
      token.quaternion.copy(camera.quaternion);
      token.scale.setScalar(TOKEN.size);
      const r = 1.5 + 0.1 * beat;
      this.halos.add(spot.x, spot.y, 0.07, 0, r, 1, r, ITEM_TINT[item]);
      if (!sign) return;
      sign.mesh.material = material;
      sign.mesh.scale.set(SIGN.width, 1, SIGN.length);
      // Стрелка за знаком показывает, на какой ветке лежит предмет.
      const { at, heading, arrow } = sign;
      const d = SIGN.length / 2 + 0.7;
      this.arrows.add(at.x + Math.sin(heading) * d, at.y + Math.cos(heading) * d, 0.06, heading + arrow, 2, 1, 2.6, ITEM_TINT[item]);
    });
    this.halos.end();
    this.arrows.end();
  }

  private show(geometry: THREE.PlaneGeometry, item: ItemId): void {
    const [u, v, w, h] = this.atlas.cell(item);
    const uv = geometry.attributes.uv as THREE.BufferAttribute;
    // Углы плоскости: верхний левый, верхний правый, нижний левый, нижний правый.
    [[0, 1], [1, 1], [0, 0], [1, 0]].forEach(([x, y], i) => uv.setXY(i, u + x * w, v + y * h));
    uv.needsUpdate = true;
  }
}
