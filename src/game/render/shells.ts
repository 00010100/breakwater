import * as THREE from "three";
import { ITEMS } from "../content/items";
import type { Footing } from "../sim/relief";
import { layOn } from "./effects";

/** Оболочка вокруг кузова: полуоси, метры. */
const SIZE = { x: 1.8, y: 2.2, z: 3 };
/** Последние столько секунд щит мигает: скоро погаснет. */
const FADING = 0.6;
/** Щит принял удар: оболочка вспыхивает, раздувается и гаснет. */
const POP = { seconds: 0.28, grow: 0.45 };

/** Оболочка машины. */
export interface Shell {
  x: number;
  y: number;
  z: number;
  on: Readonly<Footing>;
  heading: number;
  /** Сколько секунд ещё держится щит. */
  shield: number;
  /** И сколько длится «Шаленство». */
  frenzy: number;
}

/**
 * Оболочки вокруг машин: голубая со щитом — светлый край и соты, янтарно-малиновая
 * в «Шаленстві» — край и языки огня снизу вверх. Все машины одним вызовом.
 */
export class Shells {
  readonly mesh: THREE.InstancedMesh;
  /** Сколько секунд назад лопнул щит каждой машины. */
  private readonly popped: number[];
  private readonly power: THREE.InstancedBufferAttribute;
  /** 0 — щит, 1 — «Шаленство». */
  private readonly rage: THREE.InstancedBufferAttribute;
  private readonly time = { value: 0 };
  /** Без сот и свечения: остаётся контур. */
  private readonly plain = { value: 0 };
  private readonly matrix = new THREE.Matrix4();
  private readonly turn = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly at = new THREE.Vector3();
  private readonly size = new THREE.Vector3();

  constructor(cars: number) {
    this.popped = Array.from({ length: cars }, () => Infinity);
    const dome = new THREE.SphereGeometry(1, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    this.power = new THREE.InstancedBufferAttribute(new Float32Array(cars * 2), 1).setUsage(THREE.DynamicDrawUsage);
    this.rage = new THREE.InstancedBufferAttribute(new Float32Array(cars * 2), 1).setUsage(THREE.DynamicDrawUsage);
    dome.setAttribute("aPower", this.power);
    dome.setAttribute("aRage", this.rage);
    this.mesh = new THREE.InstancedMesh(
      dome,
      new THREE.ShaderMaterial({
        uniforms: { uTime: this.time, uPlain: this.plain },
        vertexShader: /* glsl */ `
          attribute float aPower;
          attribute float aRage;
          varying float vRage;
          varying vec3 vNormalView;
          varying vec3 vEye;
          varying vec3 vLocal;
          varying float vPower;
          void main() {
            vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            // Масштаб неровный: нормаль эллипсоида — точка, делённая на него ещё раз.
            vec3 n = normal / vec3(${SIZE.x.toFixed(2)}, ${SIZE.y.toFixed(2)}, ${SIZE.z.toFixed(2)});
            vNormalView = mat3(modelViewMatrix) * mat3(normalize(instanceMatrix[0].xyz), normalize(instanceMatrix[1].xyz), normalize(instanceMatrix[2].xyz)) * n;
            vEye = -p.xyz;
            vLocal = position;
            vPower = aPower;
            vRage = aRage;
            gl_Position = projectionMatrix * p;
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uPlain;
          varying vec3 vNormalView;
          varying vec3 vEye;
          varying vec3 vLocal;
          varying float vPower;
          varying float vRage;
          float cells(vec2 p) {
            const vec2 s = vec2(1.0, 1.7320508);
            vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
            vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
            vec2 q = abs(dot(h.xy, h.xy) < dot(h.zw, h.zw) ? h.xy : h.zw);
            return 0.5 - max(dot(q, s * 0.5), q.x);
          }
          void main() {
            float facing = abs(dot(normalize(vNormalView), normalize(vEye)));
            float rim = pow(1.0 - facing, 2.2);
            float foot = smoothstep(0.16, 0.0, vLocal.y);
            float web = smoothstep(0.07, 0.0, cells(vec2(atan(vLocal.x, vLocal.z) * 3.2, vLocal.y * 4.4)));
            float sweep = 0.5 + 0.5 * sin(vLocal.y * 9.0 - uTime * 5.0);
            float a = 0.1 + 0.85 * max(rim, foot * 0.8) + (1.0 - uPlain) * web * (0.16 + 0.2 * sweep);
            vec4 guard = vec4(mix(vec3(0.05, 0.42, 1.0), vec3(0.62, 0.9, 1.0), max(rim, foot)), a);
            float turn = atan(vLocal.x, vLocal.z);
            float tongue = 0.5 + 0.28 * sin(turn * 9.0 + uTime * 11.0) + 0.22 * sin(turn * 17.0 - uTime * 17.0);
            float fire = (1.0 - uPlain) * smoothstep(0.18 + 0.5 * tongue, 0.0, vLocal.y) * 0.5;
            vec4 fury = vec4(mix(vec3(0.95, 0.05, 0.24), vec3(1.0, 0.62, 0.1), clamp(rim + foot + fire, 0.0, 1.0)), 0.06 + 0.9 * max(rim, foot) + fire);
            gl_FragColor = mix(guard, fury, vRage);
            gl_FragColor.a *= vPower;
            #include <colorspace_fragment>
          }`,
        transparent: true,
        depthWrite: false,
        side: THREE.FrontSide,
      }),
      cars * 2,
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
  }

  set simple(on: boolean) {
    this.plain.value = on ? 1 : 0;
  }

  /** Щит машины погасил удар. */
  pop(car: number): void {
    this.popped[car] = 0;
  }

  clear(): void {
    this.popped.fill(Infinity);
  }

  /** cars — где машины нарисованы в этом кадре. */
  update(cars: readonly Shell[], frameSeconds: number): void {
    this.time.value += frameSeconds;
    let used = 0;
    const add = ({ x, y, z, on, heading }: Shell, k: number, power: number, rage: number) => {
      if (used >= this.power.count) return;
      this.at.set(x, z, -y);
      this.size.set(SIZE.x * k, SIZE.y * k, SIZE.z * k);
      this.mesh.setMatrixAt(used, this.matrix.compose(this.at, layOn(this.turn.setFromAxisAngle(this.up, -heading), on), this.size));
      this.power.setX(used, power);
      this.rage.setX(used, rage);
      used += 1;
    };
    cars.forEach((car, i) => {
      const { shield, frenzy } = car;
      if (frenzy > 0) add(car, 1.04, frenzy < ITEMS.frenzy.warn ? 0.5 + 0.5 * Math.cos(frenzy * 50) : 1, 1);
      this.popped[i] += frameSeconds;
      const gone = this.popped[i] / POP.seconds;
      if (shield <= 0 && !(gone < 1)) return;
      const blink = shield <= 0 ? 1.6 * (1 - gone) : shield < FADING ? 0.55 + 0.45 * Math.cos(shield * 32) : 1;
      add(car, shield <= 0 ? 1 + POP.grow * gone : 1, blink, 0);
    });
    this.mesh.visible = used > 0;
    this.mesh.count = used;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.power.needsUpdate = true;
    this.rage.needsUpdate = true;
  }
}
