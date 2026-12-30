import * as THREE from 'three';
import type { Kit } from './kit';

const TRAIL = 30;
const MAX = 14;

interface Packet {
  curve: THREE.QuadraticBezierCurve3;
  color: THREE.Color;
  t: number;
  speed: number;
}

/** Handoffs: a bright orb with a trail that flies along an arc from one place to another. */
export class Packets {
  readonly mesh: THREE.InstancedMesh;
  private live: Packet[] = [];
  private rings: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>; age: number }[] = [];
  readonly group = new THREE.Group();

  constructor(private kit: Kit) {
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 12, 9), new THREE.MeshBasicMaterial({ fog: false }), TRAIL * MAX);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.setColorAt(0, new THREE.Color());
    this.group.add(this.mesh);
  }

  send(from: THREE.Vector3, to: THREE.Vector3, color: string): void {
    if (this.live.length >= MAX || from.distanceTo(to) < 0.3) return;
    const dist = from.distanceTo(to);
    const mid = from.clone().lerp(to, 0.5);
    mid.y += 1.6 + dist * 0.28;
    this.live.push({ curve: new THREE.QuadraticBezierCurve3(from.clone(), mid, to.clone()), color: this.kit.glow(color, 0.8), t: 0, speed: 1 / (1.1 + dist * 0.085) });
  }

  tick(dt: number): void {
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const c = new THREE.Color();
    let n = 0;
    for (const k of this.live) {
      k.t += dt * k.speed;
      const lead = ease(Math.min(1, k.t));
      for (let i = 0; i < TRAIL; i++) {
        const u = lead - i * 0.0075 * Math.min(1, k.t * 6);
        if (u < 0 || (k.t > 1 && i < (k.t - 1) * TRAIL * 5)) continue;
        k.curve.getPoint(Math.min(1, u), p);
        const f = 1 - i / TRAIL;
        m.compose(p, q, s.setScalar(i ? f * 0.55 : 1));
        this.mesh.setMatrixAt(n, m);
        this.mesh.setColorAt(n++, c.copy(k.color).multiplyScalar(i ? 0.25 + f * 0.6 : 1.3));
      }
      if (k.t >= 1 && k.t - dt * k.speed < 1) this.ripple(k.curve.v2, k.color);
    }
    this.live = this.live.filter((k) => k.t < 1.22);
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;

    for (const r of this.rings) {
      r.age += dt * 1.5;
      r.mesh.scale.setScalar(0.3 + r.age * 1.6);
      r.mesh.material.opacity = Math.max(0, 1 - r.age);
      if (r.age >= 1) { this.group.remove(r.mesh); r.mesh.geometry.dispose(); r.mesh.material.dispose(); }
    }
    this.rings = this.rings.filter((r) => r.age < 1);
  }

  private ripple(at: THREE.Vector3, color: THREE.Color): void {
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.46, 40), new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.copy(at);
    this.group.add(mesh);
    this.rings.push({ mesh, age: 0 });
  }
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
