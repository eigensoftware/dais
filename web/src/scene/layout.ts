import * as THREE from 'three';
import type { Company, CompanyGroup } from '../model/company';

/**
 * The floorplan. Angle 0 points along +z and grows toward +x, so a group with `rotation.y = theta`
 * has its local +z axis pointing outward.
 *
 * One company: a single deck with the founder's dais in the middle. The lounge owns angle 0, on the
 * camera side, because it has no walls to block the view.
 *
 * Two or more companies: the dais stands on a raised hub at the origin, and each company has a deck
 * of its own around it. The front stays open for the lounge terrace. A bridge joins each deck to
 * the hub, and the departments of a deck face that bridge.
 */
export const DAIS_RADIUS = 2.85;
export const WAIT_RADIUS = 3.6;
export const RING_RADIUS = 4.4;
/** The walkway around the small plaza in the middle of a company deck. */
export const PLAZA_RING = 2.75;
export const HUB_RADIUS = 6.1;
export const HUB_HEIGHT = 0.9;
export const TERRACE = { z: 9.35, r: 4.35 };
export const BRIDGE_WIDTH = 1.9;
const BRIDGE_LENGTH = 6;
const LOUNGE_SPAN = 0.74;
const MAX_SPAN = 1.32;
/** Free arc on a company deck, for the bridge, the pocket lounge and the garden. */
const FREE_SPAN = 1.95;
/** Extra characters that one role can have at work at the same time. */
export const OVERFLOW = 2;
export const PAD_RADIUS = 1.35;
/** How far the middle of a pad stands outside the rim. */
const PAD_OUT = 0.75;
const PAD_TOP = 0.08;
/** From the middle of a pad to the handrail, and to the people behind it. */
export const PAD_RAIL = 1.62;
const PAD_CROWD = 1.98;
export const CROWD = 6;
export const ROW_GAP = 2.5;
export const FRONT_PAD = 1.65;
const BACK_PAD = 1.65;

/** A circular walkway. Every spot leads to one, and bridges join them through the hub. */
export interface Ring {
  origin: THREE.Vector3;
  r: number;
  /** From this ring to the hub ring, in walking order. Null on the hub itself. */
  bridge: THREE.Vector3[] | null;
}

/** A spot where a character can be, with the way out to the ring walkway. */
export interface Spot {
  pos: THREE.Vector3;
  yaw: number;
  sit: boolean;
  /** From the spot to the ring, in walking order. */
  exit: THREE.Vector3[];
  theta: number;
  ring: Ring;
}

export interface StationLayout {
  key: string;
  role: string;
  /** In the frame of the wing. */
  local: { x: number; z: number; yaw: number };
  spot: Spot;
  /** Where a colleague stands who brings something: in the aisle, at the end of the desk. */
  visit: Spot;
  /** Fold-out seats for more runs of the same role: on the side of the wall first, then on the side of the aisle. */
  overflow: Spot[];
}

/** Where a release waits and takes off. It stands on the outer rim of a deck. */
export interface LaunchPad {
  company: string;
  index: number;
  /** Middle of the top. */
  pos: THREE.Vector3;
  /** Direction from the deck center to the pad. */
  theta: number;
  /** Places for spectators, in an arc at the handrail on the side of the deck. */
  rail: Spot[];
}

export interface WingLayout {
  name: string;
  /** Center of the deck that carries this wing. */
  origin: THREE.Vector3;
  theta: number;
  span: number;
  inner: number;
  outer: number;
  platform: number;
  rows: number;
  stations: StationLayout[];
  center: THREE.Vector3;
}

export interface DeckLayout {
  company: string;
  index: number;
  origin: THREE.Vector3;
  /** Direction from the hub to this deck. */
  theta: number;
  radius: number;
  inner: number;
  outer: number;
  ring: Ring;
  wings: WingLayout[];
  /** Angles, seen from the deck center, of the pocket lounge and of the free arc on both sides of the bridge. */
  lounge: { theta: number; spots: Spot[] };
  free: { side: 1 | -1; from: number; to: number }[];
}

export interface Layout {
  key: string;
  campus: boolean;
  decks: DeckLayout[];
  wings: WingLayout[];
  /** Floor height below the dais. */
  hubY: number;
  hubRing: Ring;
  lounge: { theta: number; span: number; inner: number; outer: number; spots: Spot[] };
  /** One per deck, in the same order. */
  pads: LaunchPad[];
  radius: number;
}

export const polar = (theta: number, r: number, y = 0) => new THREE.Vector3(Math.sin(theta) * r, y, Math.cos(theta) * r);

export function toWorld(theta: number, x: number, z: number, y = 0): THREE.Vector3 {
  return new THREE.Vector3(x * Math.cos(theta) + z * Math.sin(theta), y, -x * Math.sin(theta) + z * Math.cos(theta));
}

export function layoutKey(c: Company): string {
  return c.companies.map((g) => `${g.name}=${g.wings.map((w) => `${w.name}:${w.kind}:${w.agents.map((a) => a.role).join(',')}`).join('|')}`).join('||');
}

const rowsOf = (g: CompanyGroup, min: number) => Math.max(min, ...g.wings.map((w) => Math.ceil(w.agents.length / 2)));

/** Rings of departments around one center. `middle` is the angle of the middle department. */
function placeWings(g: CompanyGroup, o: { ring: Ring; free: number; floor: number; rows: number; middle: number; platform: number }) {
  const { ring, rows, platform } = o;
  const { origin } = ring;
  const n = Math.max(1, g.wings.length);
  const span = Math.min(MAX_SPAN, (Math.PI * 2 - o.free) / n);
  // The first row needs room for two desks and an aisle.
  const inner = Math.max(o.floor, 3.75 / Math.tan(span / 2 - 0.04) - FRONT_PAD);
  const outer = inner + FRONT_PAD + (rows - 1) * ROW_GAP + 1.3 + BACK_PAD;
  const gap = 0.32 / ((inner + outer) / 2);
  const first = o.middle - (span * (n - 1)) / 2;
  const wings = g.wings.map((w, i): WingLayout => {
    const theta = first + span * i;
    const half = span / 2 - gap;
    const at = (x: number, z: number) => toWorld(theta, x, z, platform).add(origin);
    const stations = w.agents.map((a, k): StationLayout => {
      const side = k % 2 === 0 ? -1 : 1;
      const z = inner + FRONT_PAD + Math.floor(k / 2) * ROW_GAP;
      const x = side * THREE.MathUtils.clamp(z * Math.tan(half) - 1.7, 1.75, 2.9);
      const yaw = Math.PI + 0.42 * side;
      const [fx, fz] = [Math.sin(yaw), Math.cos(yaw)];
      const back = { x: x - fx * 0.85, z: z - fz * 0.85 };
      const out = [at(0, back.z), at(0, inner + 0.3), polar(theta, ring.r).add(origin)];
      // One step behind the main desk and to the side of it. This is the only floor that the next row and the corner plant leave free.
      const seat = (away: number, behind: number, exit: (z: number) => THREE.Vector3[]): Spot => {
        const [sx, sz] = [x - away * side * fz - behind * fx, z + away * side * fx - behind * fz];
        return { pos: at(sx, sz), yaw: yaw + theta, sit: true, theta, ring, exit: exit(sz) };
      };
      // 1.35 to the side of the chair and 0.85 in front of it, with the face to the desk.
      const [vx, vz] = [x + side * 1.35 * fz + 0.85 * fx, z - side * 1.35 * fx + 0.85 * fz];
      const visit: Spot = { pos: at(vx, vz), yaw: theta + Math.atan2(x + 0.6 * fx - vx, z + 0.6 * fz - vz), sit: false, theta, ring, exit: [at(0, vz), ...out.slice(1)] };
      return {
        key: a.key, role: a.role, local: { x, z, yaw }, visit,
        spot: { pos: at(x, z), yaw: yaw + theta, sit: true, theta, ring, exit: [at(back.x, back.z), ...out] },
        overflow: [seat(0.92, 0.95, () => [at(back.x, back.z), ...out]), seat(-0.95, 0.9, (sz) => [at(0, sz), ...out.slice(1)])],
      };
    });
    return { name: w.name, origin, theta, span: half * 2, inner, outer, platform, rows, stations, center: polar(theta, (inner + outer) / 2).add(origin) };
  });
  return { wings, inner, outer, first: first - span / 2, last: first + span * (n - 0.5) };
}

function mainLounge(ring: Ring, outer: number): Layout['lounge'] {
  const at = (x: number, z: number) => new THREE.Vector3(x, 0, z).add(ring.origin);
  const spot = (x: number, z: number, yaw: number, sit: boolean, via: [number, number][]): Spot => ({
    pos: at(x, z), yaw, sit, theta: 0, ring,
    exit: [...via.map(([vx, vz]) => at(vx, vz)), polar(x > 0 ? 0.1 : -0.1, ring.r).add(ring.origin)],
  });
  return {
    theta: 0, span: LOUNGE_SPAN, inner: 5.6, outer: Math.max(outer, 12.4),
    spots: [
      // Within reach of the espresso machine
      spot(-1.05, 9.25, 0, false, [[-0.5, 8]]),
      spot(1.3, 10.35, Math.PI, true, [[0.35, 9.75], [0.2, 7.4]]),
      spot(-2.05, 8.95, 0.5, false, [[-1.1, 7.9]]),
      spot(2.25, 10.35, Math.PI, true, [[0.35, 9.75], [0.2, 7.4]]),
      spot(-0.35, 7.35, 1.2, false, [[-0.3, 6.4]]),
      spot(0.75, 7.6, -1.75, false, [[0.5, 6.5]]),
    ],
  };
}

export function buildLayout(c: Company, platform: number): Layout {
  return c.campus ? campusLayout(c, platform) : singleLayout(c, platform);
}

function singleLayout(c: Company, platform: number): Layout {
  const hubRing: Ring = { origin: new THREE.Vector3(), r: RING_RADIUS, bridge: null };
  const g = c.companies[0];
  const placed = g
    ? placeWings(g, { ring: hubRing, free: LOUNGE_SPAN, floor: 5.25, rows: rowsOf(g, 2), middle: Math.PI, platform })
    : { wings: [], inner: 5.25, outer: 12.35 };
  const { wings, inner, outer } = placed;
  const lounge = mainLounge(hubRing, outer);
  const radius = outer + 1.1;
  return {
    key: layoutKey(c), campus: false, wings, hubY: 0, hubRing, lounge, radius, pads: g ? [singlePad(g.name, hubRing, radius)] : [],
    decks: g ? [{ company: g.name, index: 0, origin: hubRing.origin, theta: Math.PI, radius, inner, outer, ring: hubRing, wings, lounge, free: [] }] : [],
  };
}

/** Where the pocket lounge puts its furniture, in the frame of its angle. The scenery reads this too. */
export const pocketZ = (d: { inner: number; outer: number }) => Math.min(d.inner + 2.9, d.outer - 2);

/** Where the garden of a deck stands on the free arcs, seen from the deck center. Odd plots have a tree near the plaza. */
export function gardenPlots(d: Pick<DeckLayout, 'free' | 'lounge'>): { a: number; i: number }[] {
  const clear = (a: number) => Math.abs(Math.atan2(Math.sin(a - d.lounge.theta), Math.cos(a - d.lounge.theta))) > 0.52;
  return d.free.flatMap((f) => {
    const room = f.to - f.from - 0.16;
    const n = Math.max(1, Math.round(room / 0.46));
    return Array.from({ length: n }, (_, i) => ({ a: f.from + 0.08 + ((i + 0.5) * room) / n, i }));
  }).filter((x) => clear(x.a));
}

function campusLayout(c: Company, platform: number): Layout {
  const hubRing: Ring = { origin: new THREE.Vector3(0, HUB_HEIGHT, 0), r: RING_RADIUS, bridge: null };
  const n = c.companies.length;
  // Leave the camera side open, so nothing hides the founder.
  const spacing = n === 2 ? 2.85 : Math.min(1.78, 4.55 / (n - 1));
  const angles = c.companies.map((_, i) => Math.PI + (i - (n - 1) / 2) * spacing);

  const size = c.companies.map((g) => {
    const probe = placeWings(g, { ring: { origin: new THREE.Vector3(), r: PLAZA_RING, bridge: null }, free: FREE_SPAN, floor: 3.75, rows: rowsOf(g, 1), middle: 0, platform });
    return probe.outer + 1.05;
  });
  // Push the decks out until neighbours keep a clear gap.
  let reach = BRIDGE_LENGTH;
  const distance = (i: number) => HUB_RADIUS + reach + size[i];
  const at = (i: number) => polar(angles[i], distance(i));
  const crowded = () => size.some((_, i) => size.some((__, k) => k > i && at(i).distanceTo(at(k)) < size[i] + size[k] + 2.4));
  while (crowded() && reach < 200) reach += 1;

  const decks = c.companies.map((g, i): DeckLayout => {
    const theta = angles[i];
    const origin = at(i);
    const inward = theta + Math.PI;
    const ring: Ring = {
      origin, r: PLAZA_RING,
      bridge: [polar(inward, PLAZA_RING).add(origin), polar(theta, HUB_RADIUS + reach), polar(theta, HUB_RADIUS - 0.2, HUB_HEIGHT), polar(theta, RING_RADIUS, HUB_HEIGHT)],
    };
    const { wings, inner, outer, first, last } = placeWings(g, { ring, free: FREE_SPAN, floor: 3.75, rows: rowsOf(g, 1), middle: theta, platform });
    // The free arc runs from the last wing, past the bridge, to the first one.
    const door = 0.24;
    const free: DeckLayout['free'] = [{ side: -1, from: last, to: inward - door }, { side: 1, from: inward + door, to: first + Math.PI * 2 }];
    // The lounge takes the side that faces the camera more.
    const mid = (f: { from: number; to: number }) => (f.to - f.from > 1.6 ? (f.from < inward - door ? f.to - 0.55 : f.from + 0.55) : (f.from + f.to) / 2);
    const [a, b] = free.map(mid);
    const lt = Math.cos(a) >= Math.cos(b) ? a : b;
    const z = pocketZ({ inner, outer });
    const spot = (x: number, dz: number, yaw: number, sit: boolean, via: [number, number][]): Spot => ({
      pos: toWorld(lt, x, z + dz).add(origin), yaw: yaw + lt, sit, theta: lt, ring,
      exit: [...via.map(([vx, vz]) => toWorld(lt, vx, z + vz).add(origin)), polar(lt, PLAZA_RING).add(origin)],
    });
    return {
      company: g.name, index: g.index, origin, theta, radius: size[i], inner, outer, ring, wings, free,
      lounge: {
        theta: lt,
        spots: [
          spot(-0.475, 0.83, Math.PI, true, [[-0.95, 0.1], [-0.8, -1.4]]),
          spot(0.475, 0.83, Math.PI, true, [[0.95, 0.1], [0.8, -1.4]]),
          spot(-1.0, -1.1, 0.7, false, [[-0.6, -2]]),
        ],
      },
    };
  });
  return {
    key: layoutKey(c), campus: true, decks, wings: decks.flatMap((d) => d.wings), hubY: HUB_HEIGHT, hubRing,
    pads: campusPads(decks), lounge: mainLounge(hubRing, 0), radius: Math.max(...decks.map((d) => d.origin.length() + d.radius)),
  };
}

/** `way` is the walk from the handrail to the ring, in world space. */
function launchPad(company: string, index: number, ring: Ring, radius: number, theta: number, way: THREE.Vector3[]): LaunchPad {
  const pos = polar(theta, radius + PAD_OUT, PAD_TOP).add(ring.origin);
  const rail = Array.from({ length: CROWD }, (_, i): Spot => {
    const b = (i - (CROWD - 1) / 2) * 0.4;
    return { pos: polar(theta + Math.PI + b, PAD_CROWD).add(pos).setY(ring.origin.y), yaw: theta + b, sit: false, theta, ring, exit: way.map((p) => p.clone()) };
  });
  return { company, index, pos, theta, rail };
}

/** The only deck: in front of the lounge, beside the espresso bar. */
function singlePad(company: string, ring: Ring, radius: number): LaunchPad {
  const way = [[-3.4, 11.2], [-3.45, 9.6], [-3.2, 8.6], [-2, 7.2]].map(([x, z]) => new THREE.Vector3(x, 0, z));
  return launchPad(company, 0, ring, radius, -0.2, [...way, polar(-0.27, ring.r)]);
}

/** On a campus: on the free arc beside the bridge, on the side that the camera sees better, and clear of the neighbours. */
function campusPads(decks: DeckLayout[]): LaunchPad[] {
  const pads: LaunchPad[] = [];
  for (const d of decks) {
    const door = d.theta + Math.PI;
    const options = d.free.map(({ side, from, to }) => {
      const edge = Math.abs((side < 0 ? from : to) - door);
      const theta = door + side * Math.min(edge - 0.24, 0.95);
      // Walk along the rim to the gap beside the first department, and there straight to the plaza. No plants stand in that gap.
      const gap = door + side * (edge - 0.06);
      const steps = Math.max(1, Math.ceil(Math.abs(gap - theta) / 0.3));
      const rim = Array.from({ length: steps }, (_, i) => polar(theta + ((gap - theta) * (i + 1)) / steps, d.radius - 0.6).add(d.origin));
      const pad = launchPad(d.company, d.index, d.ring, d.radius, theta, [...rim, polar(gap, d.ring.r).add(d.origin)]);
      const room = Math.min(...decks.filter((x) => x !== d).map((x) => x.origin.distanceTo(pad.pos) - x.radius), ...pads.map((x) => x.pos.distanceTo(pad.pos) - PAD_RADIUS));
      return { pad, free: room > PAD_RADIUS + 0.25 ? 1 : 0, front: Math.cos(theta) };
    });
    pads.push(options.sort((a, b) => b.free - a.free || b.front - a.front)[0].pad);
  }
  return pads;
}

const angleOn = (ring: Ring, p: THREE.Vector3) => Math.atan2(p.x - ring.origin.x, p.z - ring.origin.z);

/** Points along a ring, the short way round, without the two ends. */
function arc(ring: Ring, a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3[] {
  const from = angleOn(ring, a);
  let d = angleOn(ring, b) - from;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  const steps = Math.floor((Math.abs(d) * ring.r) / 0.7);
  return Array.from({ length: Math.max(0, steps - 1) }, (_, i) => polar(from + (d * (i + 1)) / steps, ring.r).add(ring.origin));
}

/** Walk out of one spot, along the rings and over the bridges the short way, and into the other. */
export function route(from: Spot, to: Spot): THREE.Vector3[] {
  const path = [from.pos.clone(), ...from.exit.map((p) => p.clone())];
  const walk = (ring: Ring, p: THREE.Vector3) => path.push(...arc(ring, path[path.length - 1], p), p.clone());
  const cross = (points: THREE.Vector3[]) => path.push(...points.map((p) => p.clone()));
  const end = to.exit[to.exit.length - 1];
  if (from.ring === to.ring) walk(from.ring, end);
  else {
    if (from.ring.bridge) {
      walk(from.ring, from.ring.bridge[0]);
      cross(from.ring.bridge.slice(1));
    }
    // Both ends of a bridge lie on a ring. The hub ring joins the two bridges.
    if (to.ring.bridge) {
      const back = [...to.ring.bridge].reverse();
      const hub = { origin: new THREE.Vector3(0, back[0].y, 0), r: RING_RADIUS, bridge: null };
      walk(hub, back[0]);
      cross(back.slice(1));
    }
    walk(to.ring, end);
  }
  path.push(...[...to.exit].slice(0, -1).reverse().map((p) => p.clone()), to.pos.clone());
  return path;
}

/** Two parts of a path that come this close are the same place. */
const NEAR = 0.3;

/** Leave out each part of a path that only comes back to where it started. */
export function shortcut(path: THREE.Vector3[]): THREE.Vector3[] {
  const out = [path[0]];
  const line = new THREE.Line3();
  for (let i = 0; i < path.length - 1;) {
    const here = out[out.length - 1];
    let next = i + 1;
    for (let j = path.length - 2; j > i; j--) {
      const back = line.set(path[j], path[j + 1]).closestPointToPoint(here, true, new THREE.Vector3());
      if (back.distanceTo(here) > NEAR) continue;
      out.push(back);
      next = j + 1;
      break;
    }
    out.push(path[next]);
    i = next;
  }
  return out.filter((p, i) => !i || p.distanceTo(out[i - 1]) > 1e-3);
}
