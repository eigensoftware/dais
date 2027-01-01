import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export interface Shot {
  target: THREE.Vector3;
  /** Horizontal angle, angle from the vertical, and distance. */
  azimuth: number;
  polar: number;
  distance: number;
  /** Half of the width that must stay visible. A narrow window then moves the camera back. */
  span?: number;
}

export interface Floor {
  radius: number;
  wings: number;
  /** Circles that the overview must contain. Null uses the classic shot of one deck. */
  discs: { x: number; z: number; r: number; top: number }[] | null;
}

/** A slow movement round a shot that stands: it swings to both sides and can move closer. It never leaves the framing. */
export interface Drift {
  /** Radians to each side. */
  swing: number;
  /** Part of the distance that the camera moves in, then out again. */
  push: number;
  /** Seconds for the full swing. */
  period: number;
}

/** Where the camera stands for the overview. */
export const HOME_AZIMUTH = -0.36;
/** How close the wheel can go. A shot that is closer lowers the limit until the next flight ends. */
const CLOSEST = 5;

/** Orbit camera with damping, limits and tweened shots. */
export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(27, 1, 0.5, 700);
  readonly controls: OrbitControls;
  private tween: { from: Shot; to: Shot; t: number; time: number } | null = null;
  private inset = { left: 0, right: 0, bottom: 0 };
  private insetNow = { left: 0, right: 0, bottom: 0 };
  private size = { w: 1, h: 1 };
  private overviewNow = true;
  private floor: Floor = { radius: 16, wings: 4, discs: null };
  reduced = false;
  /** Somebody took the camera with the pointer or the wheel. */
  onTake: () => void = () => {};
  private drift: (Drift & { from: Shot | null; t: number }) | null = null;

  constructor(dom: HTMLElement) {
    const c = new OrbitControls(this.camera, dom);
    c.enableDamping = true;
    c.dampingFactor = 0.07;
    c.minPolarAngle = 0.25;
    c.maxPolarAngle = 1.38;
    c.minDistance = CLOSEST;
    c.maxDistance = 78;
    c.zoomSpeed = 0.7;
    c.rotateSpeed = 0.62;
    c.panSpeed = 0.8;
    c.screenSpacePanning = false;
    c.addEventListener('start', () => {
      this.tween = null;
      this.drift = null;
      this.overviewNow = false;
      this.onTake();
    });
    this.controls = c;
  }

  resize(w: number, h: number): void {
    this.size = { w, h };
    this.homeDistance = 0;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.applyInset();
    this.settleDrift();
    if (!this.overviewNow) return;
    if (this.tween) this.tween.to = { ...this.overview(), azimuth: this.tween.to.azimuth };
    else this.apply(this.overview());
  }

  setFloor(floor: Floor, jump: boolean): void {
    const old = this.floor;
    const changed = Math.abs(floor.radius - old.radius) > 0.1 || floor.wings !== old.wings || !floor.discs !== !old.discs;
    this.floor = floor;
    this.homeDistance = 0;
    const shot = this.overview();
    this.controls.maxDistance = Math.max(floor.radius * 5.2, shot.distance * 1.3);
    if (jump) {
      // The panels can start a flight before the first data arrives. That flight goes to an empty floor.
      this.tween = null;
      this.overviewNow = true;
      this.settleDrift();
      this.apply(shot);
    } else if (changed && this.overviewNow) this.flyOverview(1.2);
  }

  /** Space that the panels cover. The picture shifts, so the subject stays centered in the free part. */
  setInsets(left: number, right: number, bottom = 0): void {
    const { inset } = this;
    if (left === inset.left && right === inset.right && bottom === inset.bottom) return;
    this.inset = { left, right, bottom };
    this.homeDistance = 0;
    if (this.overviewNow) this.flyOverview();
  }

  /** Pixels that the panels cover now. */
  get covered(): { left: number; right: number } {
    return this.insetNow;
  }

  get distance(): number {
    return this.camera.position.distanceTo(this.controls.target);
  }

  /** Distance compared with the overview shot: 1 shows the whole floor, and smaller is closer. */
  get reach(): number {
    if (this.overviewNow && !this.tween) return 1;
    this.homeDistance ||= this.overview().distance;
    return this.distance / this.homeDistance;
  }
  private homeDistance = 0;

  /** The point that the camera looks at, or will look at when the flight ends. */
  get aim(): THREE.Vector3 {
    return this.tween?.to.target ?? this.controls.target;
  }

  get flying(): boolean {
    return !!this.tween;
  }

  get atOverview(): boolean {
    return this.overviewNow;
  }

  /** Tangents of half the free picture: to the side, up and down. */
  private view(): { h: number; up: number; down: number } {
    const { w, h } = this.size;
    const v = Math.tan((this.camera.fov * Math.PI) / 360);
    const free = Math.max(300, w - this.inset.left - this.inset.right);
    return { h: v * (free / h), up: v * Math.max(0.5, 1 - 235 / h), down: v * Math.max(0.5, 1 - 215 / h) };
  }

  private overview(): Shot {
    if (this.floor.discs?.length) return this.fit(this.floor.discs);
    const { radius, wings } = this.floor;
    const polarAngle = 0.93;
    const zoom = wings <= 2 ? 0.86 : 1;
    const fitW = (radius * zoom) / this.view().h;
    const fitH = (radius * zoom * (Math.cos(polarAngle) + 0.17)) / Math.tan((this.camera.fov * Math.PI) / 360);
    return { target: new THREE.Vector3(-0.3, 0, wings <= 2 ? -0.7 : 0.75), azimuth: HOME_AZIMUTH, polar: polarAngle, distance: Math.max(fitW, fitH) * 1.03 };
  }

  /**
   * The closest shot that contains all discs. Each point gives a lower bound on the distance that is
   * linear in the camera offset, so the two worst points per axis solve it exactly.
   */
  private fit(discs: NonNullable<Floor['discs']>): Shot {
    const { h, up: tUp, down: tDown } = this.view();
    // A tall window gets a steeper look: the campus is wide, and depth is what the window has.
    const steep = THREE.MathUtils.clamp((h - 0.12) / 0.2, 0, 1);
    const polarAngle = 0.62 + 0.29 * steep;
    const solve = (azimuth: number): Shot => {
      const back = new THREE.Vector3().setFromSphericalCoords(1, polarAngle, azimuth);
      const right = new THREE.Vector3(Math.cos(azimuth), 0, -Math.sin(azimuth));
      const up = back.clone().cross(right);
      let [r, l, u, d] = [-Infinity, -Infinity, -Infinity, -Infinity];
      const p = new THREE.Vector3();
      for (const disc of discs) for (let i = 0; i < 24; i++) for (const y of [-1.7, disc.top]) {
        const a = (i / 24) * Math.PI * 2;
        p.set(disc.x + Math.sin(a) * disc.r, y, disc.z + Math.cos(a) * disc.r);
        const near = p.dot(back);
        r = Math.max(r, p.dot(right) / h + near);
        l = Math.max(l, -p.dot(right) / h + near);
        u = Math.max(u, p.dot(up) / tUp + near);
        d = Math.max(d, -p.dot(up) / tDown + near);
      }
      const x = ((r - l) * h) / 2;
      const y = (u - d) / (1 / tUp + 1 / tDown);
      // Shift along the floor instead of along the picture plane, so the orbit center stays on the floor.
      const target = right.multiplyScalar(x).add(new THREE.Vector3(-Math.sin(azimuth), 0, -Math.cos(azimuth)).multiplyScalar(y / Math.cos(polarAngle)));
      return { target, azimuth, polar: polarAngle, distance: Math.max((r + l) / 2, u - y / tUp) + y * Math.tan(polarAngle) };
    };
    const home = solve(HOME_AZIMUTH);
    // Turn the campus on its side only when that shows it much larger.
    const side = solve(HOME_AZIMUTH - 1.2);
    return side.distance < home.distance * 0.74 ? side : home;
  }

  flyOverview(time?: number): void {
    this.fly(this.overview(), time);
    this.overviewNow = true;
  }

  current(): Shot {
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    return { target: this.controls.target.clone(), azimuth: s.theta, polar: s.phi, distance: s.radius };
  }

  fly(to: Shot, time = 1.15): void {
    this.overviewNow = false;
    this.drift = null;
    const from = this.current();
    let d = (to.azimuth - from.azimuth) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    const goal = { ...to, azimuth: from.azimuth + d, distance: Math.max(to.distance, (to.span ?? 0) / this.view().h) };
    // The controls push the camera back to their limit, also in the middle of a flight.
    const near = Math.min(CLOSEST, goal.distance * 0.8);
    this.controls.minDistance = this.reduced ? near : Math.min(near, from.distance);
    if (this.reduced) this.apply(goal);
    else this.tween = { from, to: goal, t: 0, time };
  }

  /** Move slowly round the shot, from the moment that the flight ends. Any new flight or any touch ends it. */
  setDrift(d: Drift | null): void {
    this.drift = d && { ...d, from: null, t: 0 };
  }

  /** Something else moved the camera: start the drift again from there. */
  private settleDrift(): void {
    if (this.drift) Object.assign(this.drift, { from: null, t: 0 });
  }

  /** Stand still, here and now. */
  halt(): void {
    if (this.tween) this.overviewNow = false;
    this.tween = null;
    this.drift = null;
  }

  private sway(d: NonNullable<CameraRig['drift']>, dt: number): void {
    const from = (d.from ??= this.current());
    d.t += dt;
    const turn = (d.t / d.period) * Math.PI * 2;
    const ease = THREE.MathUtils.smoothstep(d.t, 0, 5);
    this.apply({ ...from, azimuth: from.azimuth + d.swing * Math.sin(turn) * ease, distance: from.distance * (1 - (d.push * (1 - Math.cos(turn))) / 2) });
  }

  /** A second camera for a picture of this aspect. It frames the free part of the window, without the panels and bars. */
  portrait(aspect: number): THREE.PerspectiveCamera {
    const cam = this.camera.clone();
    const { h, up, down } = this.view();
    cam.clearViewOffset();
    cam.aspect = aspect;
    // A little air, because a print has an edge where the window has bars.
    cam.fov = THREE.MathUtils.radToDeg(Math.atan(Math.max(h / aspect, up, down) * 1.08)) * 2;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return cam;
  }

  private apply(s: Shot): void {
    this.controls.target.copy(s.target);
    this.camera.position.setFromSphericalCoords(s.distance, s.polar, s.azimuth).add(s.target);
    this.camera.lookAt(s.target);
    this.controls.update();
  }

  private applyInset(): void {
    const { w, h } = this.size;
    const shift = (this.insetNow.right - this.insetNow.left) / 2;
    const lift = this.insetNow.bottom / 2;
    if (Math.abs(shift) < 0.25 && Math.abs(lift) < 0.25) this.camera.clearViewOffset();
    else this.camera.setViewOffset(w, h, shift, lift, w, h);
  }

  tick(dt: number): void {
    const { inset, insetNow } = this;
    if (Math.abs(inset.left - insetNow.left) + Math.abs(inset.right - insetNow.right) + Math.abs(inset.bottom - insetNow.bottom) > 0.5) {
      const k = this.reduced ? 1 : Math.min(1, dt * 7);
      insetNow.left += (inset.left - insetNow.left) * k;
      insetNow.right += (inset.right - insetNow.right) * k;
      insetNow.bottom += (inset.bottom - insetNow.bottom) * k;
      this.applyInset();
    }
    if (this.tween) {
      const w = this.tween;
      w.t = Math.min(1, w.t + dt / w.time);
      const k = w.t < 0.5 ? 4 * w.t ** 3 : 1 - (-2 * w.t + 2) ** 3 / 2;
      const mix = (a: number, b: number) => a + (b - a) * k;
      this.apply({
        target: w.from.target.clone().lerp(w.to.target, k), azimuth: mix(w.from.azimuth, w.to.azimuth), polar: mix(w.from.polar, w.to.polar), distance: mix(w.from.distance, w.to.distance),
      });
      if (w.t >= 1) {
        this.tween = null;
        this.controls.minDistance = Math.min(CLOSEST, w.to.distance * 0.8);
      }
    } else if (this.drift && !this.reduced) this.sway(this.drift, dt);
    else {
      // Keep the target over the floor, so the studio never leaves the picture.
      const t = this.controls.target;
      const r = Math.hypot(t.x, t.z);
      if (r > this.floor.radius) t.multiplyScalar(this.floor.radius / r);
      t.y = Math.max(0, Math.min(3, t.y));
      this.controls.update();
    }
    // From far away, a far near plane keeps the thin floor inlays free of depth noise.
    const near = Math.max(0.5, this.distance * 0.12);
    if (Math.abs(near - this.camera.near) > this.camera.near * 0.08) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
  }
}
