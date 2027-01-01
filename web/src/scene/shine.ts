import * as THREE from 'three';
import { sector } from './batch';
import { PROP_LAYER } from './furniture';
import type { Kit } from './kit';

/** Timing and light for the celebrations of the monuments. */

export const TAU = Math.PI * 2;
export const mix = THREE.MathUtils.lerp;

/** From 0 at `a` to 1 at `b`, soft at both ends. */
export const ramp = (p: number, a: number, b: number) => THREE.MathUtils.smoothstep(p, a, b);
/** Up between `a` and `b`, and down between `c` and `d`. */
export const swell = (p: number, a: number, b: number, c: number, d: number) => ramp(p, a, b) * (1 - ramp(p, c, d));

/** A soft path through `[time, value]` points. */
export function keys(p: number, points: [number, number][]): number {
  const i = points.findIndex(([t]) => t > p);
  if (i === 0) return points[0][1];
  if (i < 0) return points[points.length - 1][1];
  const [[a, from], [b, to]] = [points[i - 1], points[i]];
  return mix(from, to, ramp(p, a, b));
}

/** Lets an angle leave its own course, lock on a value, and come back. It never jumps and never unwinds the turns of the day. */
export class Lock {
  private turns: number | null = null;

  /** `weight` goes from 0, on its own course, to 1, on `target`. */
  at(own: number, target: number, weight: number): number {
    if (weight <= 0) {
      this.turns = null;
      return own;
    }
    this.turns ??= Math.round((own - target) / TAU) * TAU;
    return mix(own, target + this.turns, weight);
  }
}

export interface Light {
  readonly obj: THREE.Mesh | THREE.Points;
  /** From 0 to 1. At 0 the light is hidden, so it costs no draw call. */
  set(opacity: number): void;
}

/**
 * The lights that only a celebration shows. All of them exist from the start, so a show makes nothing new, and the
 * stage removes them with the monument. The mirror in the floor leaves them out.
 */
export class Shine {
  readonly gold: string;
  private lights: Light[] = [];

  constructor(private parent: THREE.Object3D, private kit: Kit, private loft: boolean) {
    // Pale gold is invisible on plaster.
    this.gold = loft ? '#e8a020' : '#ffc566';
  }

  private add(obj: THREE.Mesh | THREE.Points, parent: THREE.Object3D): Light {
    const material = obj.material as THREE.Material & { opacity: number };
    obj.layers.set(PROP_LAYER);
    obj.renderOrder = 4;
    const light: Light = {
      obj,
      set(opacity) {
        obj.visible = opacity > 0.004;
        material.opacity = opacity;
      },
    };
    light.set(0);
    parent.add(obj);
    this.lights.push(light);
    return light;
  }

  private look(color: string, gain: number) {
    return {
      color: this.loft ? new THREE.Color(color) : this.kit.glow(color, gain), transparent: true, depthWrite: false,
      blending: this.loft ? THREE.NormalBlending : THREE.AdditiveBlending,
    };
  }

  mesh(geo: THREE.BufferGeometry, color = this.gold, gain = 0.5, parent = this.parent): Light {
    return this.wrap(new THREE.Mesh(geo), color, gain, parent);
  }

  /** Turn a mesh into a light. */
  wrap(mesh: THREE.Mesh, color = this.gold, gain = 0.5, parent = this.parent): Light {
    (mesh.material as THREE.Material | undefined)?.dispose();
    mesh.material = new THREE.MeshBasicMaterial({ ...this.look(color, gain), side: THREE.DoubleSide });
    return this.add(mesh, parent);
  }

  /** A flat ring with radius 1, for a ripple on a floor. */
  ripple(color = this.gold, width = 0.1): Light {
    return this.mesh(sector(1 - width, 1, 0, TAU, 72), color);
  }

  /** A thin hoop with radius 1 that lies flat. */
  hoop(color = this.gold, tube = 0.018): Light {
    return this.mesh(new THREE.TorusGeometry(1, tube, 8, 72).rotateX(Math.PI / 2), color);
  }

  /** Soft spots of light that always face the camera. */
  flare(points: [number, number, number][], size: number, color = this.gold, parent = this.parent): Light {
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
    return this.add(new THREE.Points(geo, new THREE.PointsMaterial({ ...this.look(color, 0.4), map: this.kit.halo, size })), parent);
  }

  /** A cone of light from the origin along +z that fades with the distance. */
  beam(length: number, from: number, to: number, color = this.gold, parent = this.parent): Light {
    const geo = new THREE.CylinderGeometry(to, from, length, 28, 1, true).translate(0, length / 2, 0).rotateX(Math.PI / 2);
    const mesh = new THREE.Mesh(geo);
    const light = this.wrap(mesh, color, 0.4, parent);
    (mesh.material as unknown as THREE.MeshBasicMaterial).map = this.kit.beam;
    return light;
  }

  rest(): void {
    for (const l of this.lights) l.set(0);
  }
}
