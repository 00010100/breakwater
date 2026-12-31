import * as THREE from "three";
import { asphaltTile, buildPortAtlas, concreteTile, type PortAtlas, rubberTile, waterNoise, wornPaint } from "./textures";

/**
 * Свет, который прибавляется к тому, что под ним: пятна фонарей, фары, отблески. Цвет вершин идёт
 * на экран как есть: от этого пятно гаснет к краю ровно, а не обрывается.
 */
export function lightMaterial(): THREE.MeshBasicMaterial {
  const light = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
  patch(light, "light", (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <colorspace_fragment>", "");
  });
  return light;
}

/** Общие числа всех материалов порта: меняются раз в кадр. */
export interface PortUniforms {
  time: THREE.IUniform<number>;
  /** Куда смотрит камера. */
  view: THREE.IUniform<THREE.Vector3>;
  /** Отрезок дороги, который ничто не должно закрывать: машина и путь перед ней (x, z, x, z). */
  focus: THREE.IUniform<THREE.Vector4>;
  /** Высота дороги у машины и впереди: мост над ней мешает, а мост, по которому едут, — нет. */
  base: THREE.IUniform<THREE.Vector2>;
}

/** С какой высоты над дорогой предмет мешает: стена у дороги и полотно моста, метры. */
const LOW = [0.6, 1.4] as const;
const HIGH = [2.6, 3.4] as const;
/** Радиус окна вокруг машины: внутри постройки почти прозрачны, снаружи нет. */
const CLEAR = { inner: 5.5, outer: 9.5, keep: 0.16 };

type Patch = Parameters<THREE.Material["onBeforeCompile"]>[0];

function patch(material: THREE.Material, key: string, edit: (shader: Patch) => void): void {
  material.onBeforeCompile = edit;
  material.customProgramCacheKey = () => key;
}

const WORLD = {
  pars: "varying vec3 vPlace;",
  vertex: "vPlace = (modelMatrix * vec4(transformed, 1.0)).xyz;",
};

/**
 * Материалы порта. Всё освещается одинаково: солнце с запечённой картой теней
 * и небо. Рисунок берётся из атласа, цвет из вершин.
 */
export class PortMaterials {
  readonly atlas: PortAtlas = buildPortAtlas();
  readonly uniforms: PortUniforms = {
    time: { value: 0 },
    view: { value: new THREE.Vector3(0, -1, 0) },
    focus: { value: new THREE.Vector4() },
    base: { value: new THREE.Vector2() },
  };
  /** Низкие предметы: дорогу не закрывают. */
  readonly low: THREE.MeshLambertMaterial;
  /** Высокие: рассеиваются там, где закрыли бы машину. */
  readonly tall: THREE.MeshLambertMaterial;
  readonly ground: THREE.MeshLambertMaterial;
  readonly road: THREE.MeshLambertMaterial;
  readonly rubber: THREE.MeshLambertMaterial;
  /** Краска на земле: цвет из вершин. */
  readonly paint: THREE.MeshLambertMaterial;
  readonly water: THREE.MeshLambertMaterial;
  /** Бетонные плиты: ими же вымощен гараж. */
  readonly concrete: THREE.DataTexture;
  private readonly textures: readonly THREE.Texture[];

  constructor() {
    const map = this.atlas.texture;
    const concrete = (this.concrete = concreteTile());
    const asphalt = asphaltTile();
    const ripple = waterNoise();
    const rubber = rubberTile();
    const worn = wornPaint();
    this.textures = [map, concrete, asphalt, ripple, rubber, worn];

    this.low = new THREE.MeshLambertMaterial({ map, vertexColors: true });
    this.tall = new THREE.MeshLambertMaterial({ map, vertexColors: true });
    this.clearView(this.tall);

    this.ground = new THREE.MeshLambertMaterial({ map: concrete, color: 0xc9baa6 });
    this.vary(this.ground, "ground", 0.117, 0.86, 1.04);
    this.road = new THREE.MeshLambertMaterial({ map: asphalt, color: 0x837b77 });
    this.vary(this.road, "road", 0.09, 0.86, 1.08);
    const decal = { transparent: true, depthWrite: false } as const;
    this.rubber = new THREE.MeshLambertMaterial({ map: rubber, ...decal, opacity: 0.5 });
    this.paint = new THREE.MeshLambertMaterial({ map: worn, vertexColors: true, side: THREE.DoubleSide, ...decal });

    this.water = new THREE.MeshLambertMaterial({ color: 0xffffff });
    patch(this.water, "port-water", (shader) => {
      Object.assign(shader.uniforms, { uTime: this.uniforms.time, uRipple: { value: ripple } });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${WORLD.pars}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${WORLD.vertex}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${WORLD.pars}\nuniform float uTime;\nuniform sampler2D uRipple;`)
        .replace(
          "#include <map_fragment>",
          /* glsl */ `
          vec2 w = vPlace.xz;
          float big = texture2D(uRipple, w * 0.012 + vec2(uTime * 0.004, 0.0)).b;
          vec3 a = texture2D(uRipple, w * 0.055 + vec2(uTime * 0.018, uTime * 0.011)).rgb;
          vec3 b = texture2D(uRipple, w.yx * 0.083 + vec2(-uTime * 0.014, uTime * 0.02)).rgb;
          float wave = a.r * b.g;
          vec3 deep = vec3(0.008, 0.155, 0.185);
          vec3 shallow = vec3(0.02, 0.36, 0.37);
          diffuseColor.rgb = mix(deep, shallow, smoothstep(0.25, 0.85, wave * 0.75 + big * 0.35));
          diffuseColor.rgb += vec3(0.05, 0.16, 0.16) * smoothstep(0.66, 0.86, wave);
          float spark = texture2D(uRipple, w * 0.31 + a.rg * 0.12 - uTime * 0.03).r;
          diffuseColor.rgb += vec3(1.2) * smoothstep(0.82, 0.9, wave) * smoothstep(0.84, 0.92, spark) * smoothstep(0.46, 0.64, big);
          `,
        );
    });
  }

  /** Копия материала для того, что бывает над машиной: полотно моста, потолок тоннеля. Освобождает её тот, кто взял. */
  over<T extends THREE.Material>(material: T): T {
    const copy = material.clone();
    copy.onBeforeCompile = material.onBeforeCompile;
    copy.customProgramCacheKey = material.customProgramCacheKey;
    this.clearView(copy, HIGH);
    return copy;
  }

  /** Крупные пятна поверх мелкого рисунка: повтор плитки не бросается в глаза. */
  private vary(material: THREE.MeshLambertMaterial, key: string, scale: number, from: number, to: number): void {
    patch(material, `port-${key}`, (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <map_fragment>",
        /* glsl */ `#include <map_fragment>
        diffuseColor.rgb *= mix(${from.toFixed(2)}, ${to.toFixed(2)}, smoothstep(0.55, 0.95, texture2D(map, vMapUv * ${scale.toFixed(3)} + 0.37).g));`,
      );
    });
  }

  /**
   * Передний план, закрывающий дорогу, рассеивается точками. Луч взгляда
   * продолжается до земли: если он попадает рядом с машиной, точка мешает.
   */
  private clearView(material: THREE.Material, [from, to]: readonly [number, number] = LOW): void {
    // Свой рисунок материала остаётся: окно вырезается после него.
    const paint = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    patch(material, `${key === String(paint) ? "" : key}-clear-${from}`, (shader) => {
      paint.call(material, shader, undefined as never);
      Object.assign(shader.uniforms, { uView: this.uniforms.view, uFocus: this.uniforms.focus, uBase: this.uniforms.base });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${WORLD.pars}`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>\n${WORLD.vertex}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${WORLD.pars}\nuniform vec3 uView;\nuniform vec4 uFocus;\nuniform vec2 uBase;`)
        .replace(
          "#include <map_fragment>",
          /* glsl */ `#include <map_fragment>
          {
            // С перспективой у каждой точки свой луч. Луч выше горизонта земли не достаёт.
            vec3 ray = isOrthographic ? uView : normalize(vPlace - cameraPosition);
            vec2 ahead = uFocus.zw - uFocus.xy;
            float run = max(dot(ahead, ahead), 0.01);
            // На склоне дорога впереди на другой высоте: сначала находим место на ней, потом меряем от него.
            float t = clamp(dot(vPlace.xz - uFocus.xy, ahead) / run, 0.0, 1.0);
            float rise = vPlace.y - mix(uBase.x, uBase.y, t);
            vec2 hit = vPlace.xz - ray.xz * (rise / min(ray.y, -0.01));
            t = clamp(dot(hit - uFocus.xy, ahead) / run, 0.0, 1.0);
            float d = length(hit - uFocus.xy - ahead * t);
            float solid = max(smoothstep(${CLEAR.inner.toFixed(1)}, ${CLEAR.outer.toFixed(1)}, d), ${CLEAR.keep});
            solid = max(solid, 1.0 - smoothstep(${from.toFixed(1)}, ${to.toFixed(1)}, rise));
            float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
            if (grain > solid) discard;
          }`,
        );
    });
  }

  dispose(): void {
    for (const t of this.textures) t.dispose();
    for (const m of [this.low, this.tall, this.ground, this.road, this.rubber, this.paint, this.water]) m.dispose();
  }
}
