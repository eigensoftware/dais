import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export type MatKey = 'matte' | 'satin' | 'metal' | 'gloss' | 'wood' | 'glass' | 'glow' | 'fabric' | 'leaf' | 'skin';

export interface Place {
  x?: number; y?: number; z?: number;
  rx?: number; ry?: number; rz?: number;
  sx?: number; sy?: number; sz?: number; s?: number;
  /** Multiplier on the color. Above 1 it feeds the bloom pass. */
  gain?: number;
}

const tmpColor = new THREE.Color();

/**
 * Collects many small parts and merges them into one mesh per material, with the color in a
 * vertex attribute. A whole department wing then costs under ten draw calls.
 */
export class Batch {
  private parts = new Map<MatKey, THREE.BufferGeometry[]>();
  private stack: THREE.Matrix4[] = [new THREE.Matrix4()];

  push(p: Place): this {
    this.stack.push(this.top.clone().multiply(matrixOf(p)));
    return this;
  }

  pop(): this {
    this.stack.pop();
    return this;
  }

  /** Run `fn` in a moved frame. */
  at(p: Place, fn: () => void): this {
    this.push(p);
    fn();
    return this.pop();
  }

  private get top(): THREE.Matrix4 {
    return this.stack[this.stack.length - 1];
  }

  add(geo: THREE.BufferGeometry, mat: MatKey, color: THREE.ColorRepresentation, p: Place = {}): this {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (mat === 'wood') boxUv(g, 0.55);
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    const n = g.attributes.position.count;
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    g.morphAttributes = {};
    g = g.applyMatrix4(this.top.clone().multiply(matrixOf(p)));
    tmpColor.set(color).multiplyScalar(p.gain ?? 1);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) tmpColor.toArray(col, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.clearGroups();
    const list = this.parts.get(mat);
    if (list) list.push(g);
    else this.parts.set(mat, [g]);
    return this;
  }

  box(mat: MatKey, color: THREE.ColorRepresentation, w: number, h: number, d: number, p: Place = {}, r = 0): this {
    const geo = r > 0 ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.01, h / 2.01, d / 2.01)) : new THREE.BoxGeometry(w, h, d);
    return this.add(geo, mat, color, p);
  }

  cyl(mat: MatKey, color: THREE.ColorRepresentation, rTop: number, rBottom: number, h: number, p: Place = {}, seg = 24, open = false): this {
    return this.add(new THREE.CylinderGeometry(rTop, rBottom, h, seg, 1, open), mat, color, p);
  }

  ball(mat: MatKey, color: THREE.ColorRepresentation, r: number, p: Place = {}, seg = 18): this {
    return this.add(new THREE.SphereGeometry(r, seg, Math.ceil(seg * 0.7)), mat, color, p);
  }

  capsule(mat: MatKey, color: THREE.ColorRepresentation, r: number, len: number, p: Place = {}): this {
    return this.add(new THREE.CapsuleGeometry(r, len, 5, 14), mat, color, p);
  }

  torus(mat: MatKey, color: THREE.ColorRepresentation, r: number, tube: number, p: Place = {}, arc = Math.PI * 2, seg = 48): this {
    return this.add(new THREE.TorusGeometry(r, tube, 10, seg, arc), mat, color, p);
  }

  /** One merged geometry per material. */
  geometries(): Map<MatKey, THREE.BufferGeometry> {
    const out = new Map<MatKey, THREE.BufferGeometry>();
    for (const [key, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (merged) out.set(key, merged);
    }
    this.parts.clear();
    return out;
  }

  build(materials: Record<MatKey, THREE.Material>, shadows = true): THREE.Group {
    const group = new THREE.Group();
    for (const [key, geo] of this.geometries()) {
      const mesh = new THREE.Mesh(geo, materials[key]);
      mesh.castShadow = shadows && key !== 'glow' && key !== 'glass';
      mesh.receiveShadow = key !== 'glow';
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
    return group;
  }
}

const euler = new THREE.Euler();
function matrixOf(p: Place): THREE.Matrix4 {
  const s = p.s ?? 1;
  return new THREE.Matrix4().compose(
    new THREE.Vector3(p.x ?? 0, p.y ?? 0, p.z ?? 0),
    new THREE.Quaternion().setFromEuler(euler.set(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0, 'YXZ')),
    new THREE.Vector3((p.sx ?? 1) * s, (p.sy ?? 1) * s, (p.sz ?? 1) * s),
  );
}

/** Project the texture along the main axis of each face, in world units. */
export function boxUv(g: THREE.BufferGeometry, scale: number): void {
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(nor.getX(i));
    const ay = Math.abs(nor.getY(i));
    const az = Math.abs(nor.getZ(i));
    const [u, v] = ay >= ax && ay >= az ? [pos.getX(i), pos.getZ(i)] : ax >= az ? [pos.getZ(i), pos.getY(i)] : [pos.getX(i), pos.getY(i)];
    uv[i * 2] = u * scale;
    uv[i * 2 + 1] = v * scale;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/** A flat ring sector on the floor. `u` runs along the arc and `v` runs outward. */
export function sector(inner: number, outer: number, theta: number, span: number, seg = 48): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    const a = theta - span / 2 + (span * i) / seg;
    for (const [k, r] of [inner, outer].entries()) {
      pos.push(Math.sin(a) * r, 0, Math.cos(a) * r);
      uv.push(i / seg, k);
    }
    if (i < seg) {
      const b = i * 2;
      idx.push(b, b + 1, b + 2, b + 2, b + 1, b + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A ring sector with thickness and a small bevel, for platforms. The top sits at y = height. */
export function sectorSlab(inner: number, outer: number, theta: number, span: number, height: number, bevel = 0.04): THREE.BufferGeometry {
  // ExtrudeGeometry draws in xy and extrudes along z. Map (x, y) to the floor and z to up.
  const a0 = Math.PI / 2 - theta - span / 2;
  const a1 = Math.PI / 2 - theta + span / 2;
  const s = new THREE.Shape();
  const n = Math.max(12, Math.ceil(span * 28));
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    const x = Math.cos(a) * (outer - bevel);
    const y = Math.sin(a) * (outer - bevel);
    if (i) s.lineTo(x, y);
    else s.moveTo(x, y);
  }
  for (let i = n; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / n;
    s.lineTo(Math.cos(a) * (inner + bevel), Math.sin(a) * (inner + bevel));
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: height - bevel, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 1 });
  // (x, y, z) -> (x, z, y) mirrors the solid, so the triangle winding is flipped as well.
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i), p.getZ(i), p.getY(i));
  for (let i = 0; i < p.count; i += 3) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    p.setXYZ(i, p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2));
    p.setXYZ(i + 2, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}
