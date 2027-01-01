import * as THREE from 'three';
import type { Company, CompanyGroup } from '../model/company';
import type { AtriumTheme, EmblemKind } from '../model/emblem';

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
/** The promenade in front of the departments of a large deck: from their fronts to its middle, and half of its width. */
export const PROMENADE = { out: 0.56, half: 0.47 };
/** Least floor between the plaza walkway and the departments of a deck with a courtyard: for planters only, and for all pieces. */
const COURT = { narrow: 3.1, wide: 4.3 };
/** Half of the front of a single deck, as an angle. The lounge stands there, so the promenade stops on both sides of it. */
const LOUNGE_GAP = 0.45;
/** The gong and the lounge of a single deck keep this angle free, on both sides of the front. */
const FRONT_FREE = 0.72;
/** Minimum walk-corridor clearances (center-to-segment) around atrium furniture. */
export const HUDDLE_CLEAR = 1.55;
export const PLANTER_CLEAR = 1.0;
/** Half of the space that a walking person takes. */
export const WALKER = 0.28;
/** From the middle of a crossing to the two low posts beside each of its ends, and the largest radius of a post. */
export const POST_OUT = 0.72;
export const POST_RADIUS = 0.15;
/** Floor that one huddle pod takes, the limits for a planter piece, and the floor for a small tree. */
export const HUDDLE_RADIUS = 1.22;
export const FEATURE_RADIUS = { min: PLANTER_CLEAR - WALKER, max: 1.25 };
export const TREE_RADIUS = 0.42;
/** Limits for half of the length of the long piece, along the arc of the courtyard. */
const FEATURE_LONG = { min: 1.75, max: 2.3 };
/** Extra characters that one role can have at work at the same time. */
export const OVERFLOW = 2;
export const PAD_RADIUS = 1.35;
/** How far the middle of a pad stands outside the rim. */
const PAD_OUT = 0.75;
const PAD_TOP = 0.08;
/** From the middle of a pad to the handrail, and to the people behind it. */
export const PAD_RAIL = 1.62;
const PAD_CROWD = 1.98;
/** From the side of the command island to a fold-out seat beside it. */
const GM_SEAT = 0.68;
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
  /** The second walkway of a deck with a courtyard. `placeWings` adds it when it knows the size of the deck. */
  promenade?: Promenade;
}

/** The outer walkway of a large deck. Few crossings join it to the ring around the plaza, so the court stays whole. */
export interface Promenade {
  r: number;
  /** Angles of the crossings. On a campus the first one is the way to the bridge. */
  crossings: number[];
  /** A part without a walkway. */
  gap: { at: number; half: number } | null;
}

/** A spot where a character can be, with the way out to the ring walkway. */
export interface Spot {
  pos: THREE.Vector3;
  yaw: number;
  sit: boolean;
  /** From the spot to the ring, in walking order. `route` leaves it on the promenade when that is shorter. */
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
  /** True for a GM command island seated in the inner courtyard instead of an outer perimeter bay. */
  courtyard?: boolean;
  /** Look of the courtyard around that island. */
  atriumTheme?: AtriumTheme;
  /** From the front of the wing to the ring around the plaza. On a large deck: along the promenade to the nearest crossing. */
  toRing: THREE.Vector3[];
}

export interface AtriumPod {
  theta: number;
  r: number;
  /** `feature` is one long piece in the largest lobe of the court. */
  kind: 'huddle' | 'planter' | 'feature';
  spots: Spot[];
  /** Radius of the floor that no path and no neighbour uses. For a feature: half of its depth. */
  room: number;
  /** Half of the length along the arc. It is the same as `room` for a round piece. */
  long: number;
}

export interface AtriumLayout {
  /** Radius of the concentric courtyard ring inlay. */
  ringR: number;
  /** The crossings between the plaza and the promenade, without the way to the bridge. */
  walkways: { theta: number; fromR: number; toR: number }[];
  promenade: Promenade;
  /** Huddles, planters and the long feature, in the lobes between the crossings. */
  pods: AtriumPod[];
  /** Places for small trees at the outer edge of the court, away from the command island. */
  trees: { theta: number; r: number; room: number }[];
  /** Pairs of low posts beside the crossings, where both of them leave every path free. */
  posts: { theta: number; r: number; x: number }[];
}

export interface DeckLayout {
  company: string;
  index: number;
  emblem: EmblemKind;
  atriumTheme: AtriumTheme;
  origin: THREE.Vector3;
  /** Direction from the hub to this deck. */
  theta: number;
  radius: number;
  inner: number;
  outer: number;
  ring: Ring;
  wings: WingLayout[];
  /** Inner-courtyard GM command island, if this company has a GM wing alongside execution wings. */
  gm: WingLayout | null;
  /** Mid-ring courtyard atrium geometry and seating pods when the deck annulus is wide. */
  atrium: AtriumLayout | null;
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
  return c.companies.map((g) => `${g.name}:${g.emblem}:${g.atrium}=${g.wings.map((w) => `${w.name}:${w.kind}:${w.agents.map((a) => a.role).join(',')}`).join('|')}`).join('||');
}

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function distPointToSeg2D(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-9) return Math.hypot(px - ax, pz - az);
  const t = THREE.MathUtils.clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

const outerWingsOf = (g: CompanyGroup) => {
  const gm = g.wings.length > 1 ? g.wings.find((w) => w.kind === 'gm') ?? null : null;
  return { gm, outer: gm ? g.wings.filter((w) => w !== gm) : g.wings };
};

const rowsOf = (g: CompanyGroup, min: number) => {
  const { outer } = outerWingsOf(g);
  return Math.max(min, ...outer.map((w) => Math.ceil(w.agents.length / 2)));
};

/**
 * The two side crossings, as an angle from the middle department. Three equal lobes are best. A department near that
 * angle gets the crossing straight at its door. `least` keeps the command island and its seats free.
 */
function crossingOffset(doors: number[], least: number): number {
  const ideal = Math.max(Math.PI / 3, least);
  const miss = (a: number) => Math.abs(a - ideal);
  return doors.map(Math.abs).filter((a) => a >= least && miss(a) <= 0.25).sort((a, b) => miss(a) - miss(b))[0] ?? ideal;
}

/** The turn on the promenade from one angle to another: the short way, unless the gap is there. */
function turn(p: Promenade, from: number, to: number): number {
  const d = wrapAngle(to - from);
  const gap = p.gap && wrapAngle(p.gap.at - from);
  return gap !== null && Math.sign(gap) === Math.sign(d) && Math.abs(gap) < Math.abs(d) ? d - Math.sign(d) * Math.PI * 2 : d;
}

/** The way from the front of a deck at this angle to the plaza: along the promenade to the nearest crossing. */
export function toPlaza(ring: Ring, theta: number): THREE.Vector3[] {
  const p = ring.promenade;
  if (!p) return [polar(theta, ring.r).add(ring.origin)];
  const d = p.crossings.map((c) => turn(p, theta, c)).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
  return [polar(theta, p.r).add(ring.origin), ...sweep(ring, p.r, theta, d), polar(theta + d, ring.r).add(ring.origin)];
}

/** Points on a circle around the deck, without the start and with the end. */
function sweep(ring: Ring, r: number, from: number, d: number): THREE.Vector3[] {
  if (Math.abs(d) * r < 1e-3) return [];
  const steps = Math.max(1, Math.floor((Math.abs(d) * r) / 0.7));
  return Array.from({ length: steps }, (_, i) => polar(from + (d * (i + 1)) / steps, r).add(ring.origin));
}

/** Rings of departments around one center. `middle` is the angle of the middle department. */
function placeWings(g: CompanyGroup, o: { ring: Ring; free: number; floor: number; rows: number; middle: number; platform: number }) {
  const { ring, rows, platform } = o;
  const { origin } = ring;
  const { gm: gmWing, outer: execWings } = outerWingsOf(g);

  // Inner-courtyard GM command island between the central monument/ring and the outer execution bays.
  let gmLayout: WingLayout | null = null;
  let minFloor = o.floor;
  if (gmWing) {
    const gmInner = ring.r + 0.9;
    const gmOuter = gmInner + 2.2;
    const gmAgents = Math.max(1, gmWing.agents.length);
    const gmSpan = Math.min(1.48, gmAgents === 1 ? 0.78 : 0.78 + (gmAgents - 1) * 0.44);
    const gmTheta = o.middle;
    const at = (x: number, z: number) => toWorld(gmTheta, x, z, platform).add(origin);
    const seatZ = gmOuter - 0.54;
    const halfArcW = ((gmInner + gmOuter) / 2) * Math.tan(gmSpan / 2);
    const toRing = [polar(gmTheta + gmSpan / 2 + 0.14, ring.r).add(origin)];
    const stations = gmWing.agents.map((a, k): StationLayout => {
      const spread = gmAgents === 1 ? 0 : (k - (gmAgents - 1) / 2) * Math.min(2.45, (halfArcW * 1.65) / Math.max(1, gmAgents - 1));
      const x = spread;
      const z = seatZ;
      const yaw = Math.PI - x * 0.12;
      const exitSide = x < -0.05 ? -1 : 1;
      const flankX = exitSide * Math.max(Math.abs(x) + 1.42, halfArcW + 0.16);
      const ringAt = polar(gmTheta + exitSide * (gmSpan / 2 + 0.14), ring.r).add(origin);
      const out = [at(flankX, z - 0.04), at(flankX, gmInner + 0.26), ringAt];
      const vx = x + exitSide * 1.42;
      const vz = z - 0.85;
      const visit: Spot = {
        pos: at(vx, vz),
        yaw: gmTheta + Math.atan2(x - vx, z - 0.6 - vz),
        sit: false,
        theta: gmTheta,
        ring,
        exit: [at(flankX, gmInner + 0.26), ringAt],
      };
      const overflow: Spot[] = ([-1, 1] as const).map((side) => {
        // On the arc of the island, so also a wide island keeps the promenade free.
        const a = gmTheta + side * (gmSpan / 2 + GM_SEAT / (ring.r + 2));
        return {
          pos: polar(a, (gmInner + gmOuter) / 2 + 0.15).add(origin),
          yaw: gmTheta + Math.PI - side * 0.28,
          sit: true,
          theta: gmTheta,
          ring,
          exit: [polar(a, gmInner + 0.15).add(origin), polar(a, ring.r).add(origin)],
        };
      });
      return {
        key: a.key,
        role: a.role,
        local: { x, z, yaw },
        visit,
        spot: { pos: at(x, z), yaw: yaw + gmTheta, sit: true, theta: gmTheta, ring, exit: out },
        overflow,
      };
    });
    gmLayout = {
      name: gmWing.name,
      origin,
      theta: gmTheta,
      span: gmSpan,
      inner: gmInner,
      outer: gmOuter,
      platform,
      rows: 1,
      stations,
      center: polar(gmTheta, (gmInner + gmOuter) / 2).add(origin),
      courtyard: true,
      atriumTheme: g.atrium,
      toRing,
    };
    minFloor = Math.max(o.floor, gmOuter + 0.85);
  }

  const n = Math.max(1, execWings.length);
  const span = Math.min(MAX_SPAN, (Math.PI * 2 - o.free) / n);
  // The first row needs room for two desks and an aisle.
  let inner = Math.max(minFloor, 3.75 / Math.tan(span / 2 - 0.04) - FRONT_PAD);
  const court = inner - ring.r;
  const roomy = inner > 5.25 && court >= 2.25;
  if (roomy) inner = Math.max(inner, ring.r + (court >= 3.6 ? COURT.wide : COURT.narrow));
  const outer = inner + FRONT_PAD + (rows - 1) * ROW_GAP + 1.3 + BACK_PAD;
  const gap = 0.32 / ((inner + outer) / 2);
  const first = o.middle - (span * (n - 1)) / 2;
  if (roomy) {
    const side = crossingOffset(execWings.map((_, i) => first + span * i - o.middle), gmLayout ? gmLayout.span / 2 + (GM_SEAT + 0.87) / (ring.r + 2) : 0);
    const inward = o.middle + Math.PI;
    ring.promenade = {
      r: inner - PROMENADE.out,
      crossings: [...(ring.bridge ? [inward] : []), o.middle - side, o.middle + side],
      gap: ring.bridge ? null : { at: inward, half: LOUNGE_GAP },
    };
  }

  const execMap = new Map<string, WingLayout>();
  execWings.forEach((w, i) => {
    const theta = first + span * i;
    const half = span / 2 - gap;
    const at = (x: number, z: number) => toWorld(theta, x, z, platform).add(origin);
    const toRing = toPlaza(ring, theta);
    const stations = w.agents.map((a, k): StationLayout => {
      const side = k % 2 === 0 ? -1 : 1;
      const z = inner + FRONT_PAD + Math.floor(k / 2) * ROW_GAP;
      const x = side * THREE.MathUtils.clamp(z * Math.tan(half) - 1.7, 1.75, 2.9);
      const yaw = Math.PI + 0.42 * side;
      const [fx, fz] = [Math.sin(yaw), Math.cos(yaw)];
      const back = { x: x - fx * 0.85, z: z - fz * 0.85 };
      const out = [at(0, back.z), at(0, inner + 0.3), ...toRing.map((p) => p.clone())];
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
    execMap.set(w.name, {
      name: w.name, origin, theta, span: half * 2, inner, outer, platform, rows, stations,
      center: polar(theta, (inner + outer) / 2).add(origin), toRing,
    });
  });

  // Preserve the exact input order of `g.wings` so `company.wings[i]` matches `layout.wings[i]`.
  const wings = g.wings.map((w) => (gmLayout && w.name === gmLayout.name ? gmLayout : execMap.get(w.name)!));
  return { wings, inner, outer, first: first - span / 2, last: first + span * (n - 0.5), gm: gmLayout };
}

/** The round floors that cover one piece. A long piece follows the arc of the court. */
export function footprint(p: Pick<AtriumPod, 'theta' | 'r' | 'room' | 'long'>): { at: THREE.Vector3; r: number }[] {
  const reach = p.long - p.room;
  const n = Math.ceil((reach * 2) / (p.room * 0.5));
  return Array.from({ length: n + 1 }, (_, i) => ({ at: polar(p.theta + (n ? reach * ((i * 2) / n - 1) : 0) / p.r, p.r), r: p.room }));
}

/**
 * Fill the court between the plaza and the promenade. The crossings and the command island cut it into lobes. No path
 * goes through a lobe, so its pieces stand on one arc with equal gaps. Everything is in the frame of the deck.
 */
function buildAtrium(o: { ring: Ring; inward: number; wings: WingLayout[]; gm: WingLayout | null; spots: Spot[] }): AtriumLayout | null {
  const { ring, inward, wings, gm, spots } = o;
  const { promenade } = ring;
  if (!promenade) return null;

  const edge = promenade.r - PROMENADE.half;
  const [lo, hi] = [ring.r + 0.62, edge - 0.05];
  const podR = (lo + hi) / 2;
  const depth = Math.min(FEATURE_RADIUS.max, Math.max(FEATURE_RADIUS.min, (hi - lo) / 2));
  const wide = hi - lo >= HUDDLE_RADIUS * 2;
  const cross = promenade.crossings.slice(-2);
  const walkways = cross.map((theta) => ({ theta, fromR: ring.r + 0.45, toR: edge }));

  // Every walk near the court.
  const toLocal = (p: THREE.Vector3) => p.clone().sub(ring.origin);
  const way = (s: Spot) => [toLocal(s.pos), ...s.exit.map(toLocal)];
  const circle = (r: number) => Array.from({ length: 97 }, (_, i) => polar((i / 96) * Math.PI * 2, r));
  const corridors: THREE.Vector3[][] = [
    circle(ring.r), circle(promenade.r),
    ...[inward, ...cross].map((a) => [polar(a, ring.r), polar(a, promenade.r)]),
    ...spots.map(way),
    ...wings.flatMap((w) => w.stations.flatMap((s) => [s.spot, s.visit, ...s.overflow].map(way))),
  ];
  if (gm) corridors.push([polar(gm.theta, gm.inner - 0.24), polar(gm.theta, ring.r)]);
  const walkRoom = (q: THREE.Vector3) => {
    let best = Infinity;
    for (const pts of corridors) for (let i = 0; i < pts.length - 1; i++) best = Math.min(best, distPointToSeg2D(q.x, q.z, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z));
    return best - WALKER;
  };

  const pods: AtriumPod[] = [];
  const trees: AtriumLayout['trees'] = [];
  const huddle = { kind: 'huddle', long: HUDDLE_RADIUS } as const;
  const planter = { kind: 'planter', long: depth } as const;
  const feature = { kind: 'feature', long: FEATURE_LONG.min } as const;
  type Piece = typeof huddle | typeof planter | typeof feature;

  /** `u` is the angle from the front of the court, on one side of it. The first list of pieces that fits stands there. */
  const fill = (side: 1 | -1, from: number, to: number, lists: Piece[][], grove: boolean) => {
    for (const list of lists) {
      const spare = (to - from) * podR - list.reduce((n, p) => n + p.long * 2, 0);
      if (spare / (list.length + 1) < 0.3) continue;
      const extra = list.some((p) => p.kind === 'feature') ? Math.min(FEATURE_LONG.max - FEATURE_LONG.min, spare * 0.15) : 0;
      const gap = (spare - extra * 2) / (list.length + 1);
      let u = from;
      for (const p of list) {
        const long = p.long + (p.kind === 'feature' ? extra : 0);
        const theta = inward + side * (u + (gap + long) / podR);
        u += (gap + long * 2) / podR;
        pods.push(podAt(p.kind, theta, podR, p.kind === 'huddle' ? HUDDLE_RADIUS : depth, long, ring));
        if (grove) trees.push({ theta: inward + side * (u + gap / 2 / podR), r: hi - TREE_RADIUS, room: TREE_RADIUS });
      }
      return;
    }
  };
  const aside = Math.abs(wrapAngle(cross[0] - inward));
  const verge = (PROMENADE.half + 0.15) / podR;
  const front = ring.bridge ? (BRIDGE_WIDTH / 2 + 0.3) / podR : FRONT_FREE;
  fill(1, front, aside - verge, wide ? [[feature, huddle], [planter, huddle], [huddle], [planter]] : [[planter, planter], [planter]], true);
  fill(-1, front, aside - verge, wide ? [[planter, huddle], [huddle], [planter]] : [[planter, planter], [planter]], true);
  if (gm) {
    const island = gm.span / 2 + (GM_SEAT + 0.6) / (ring.r + 2);
    for (const side of [1, -1] as const) fill(side, aside + verge, Math.PI - island, [[huddle], [planter]], false);
  } else fill(1, aside + verge, Math.PI * 2 - aside - verge, wide ? [[planter, huddle, planter], [huddle], [planter]] : [[planter, planter], [planter]], false);

  // The seats of a huddle have paths too.
  for (const p of pods) corridors.push(...p.spots.map(way));
  for (const p of pods) if (p.kind !== 'huddle') p.room = Math.min(p.room, ...footprint(p).map((f) => walkRoom(f.at)));
  const free = (at: THREE.Vector3, r: number) => walkRoom(at) >= r && pods.every((p) => footprint(p).every((f) => at.distanceTo(f.at) >= f.r + r));
  const grove = trees.filter((t) => free(polar(t.theta, t.r), t.room));
  const posts = walkways.flatMap(({ theta }) => [edge - 0.3, ring.r + 0.95].flatMap((r) => {
    const pair = [-1, 1].map((s) => ({ theta, r, x: s * POST_OUT }));
    const open = pair.every((p) => {
      const at = toWorld(theta, p.x, r);
      return free(at, POST_RADIUS) && grove.every((t) => at.distanceTo(polar(t.theta, t.r)) >= t.room + POST_RADIUS);
    });
    return open ? pair : [];
  }));
  return { ringR: (ring.r + 0.78 + edge) / 2, walkways, promenade, pods, trees: grove, posts };
}

/** One piece in the court. Only a huddle has seats, and a short step over the floor leads from them to the plaza. */
function podAt(kind: AtriumPod['kind'], theta: number, r: number, room: number, long: number, ring: Ring): AtriumPod {
  const spots = kind !== 'huddle' ? [] : ([-1, 1] as const).map((side): Spot => ({
    pos: toWorld(theta, side * 0.86, r).add(ring.origin),
    yaw: theta - side * (Math.PI / 2),
    sit: true,
    theta,
    ring,
    exit: [toWorld(theta, side * 0.86, r - 0.68).add(ring.origin), polar(theta, ring.r).add(ring.origin)],
  }));
  return { theta, r, kind, spots, room, long };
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
    : { wings: [], inner: 5.25, outer: 12.35, gm: null };
  const { wings, inner, outer, gm } = placed;
  const lounge = mainLounge(hubRing, outer);
  const radius = outer + 1.1;
  const pads = g ? [singlePad(g.name, hubRing, radius)] : [];
  const atrium = g ? buildAtrium({ ring: hubRing, inward: 0, wings, gm, spots: [...lounge.spots, ...pads.flatMap((p) => p.rail)] }) : null;
  return {
    key: layoutKey(c), campus: false, wings, hubY: 0, hubRing, lounge, radius, pads,
    decks: g ? [{ company: g.name, index: 0, emblem: g.emblem, atriumTheme: g.atrium, origin: hubRing.origin, theta: Math.PI, radius, inner, outer, ring: hubRing, wings, gm, atrium, lounge, free: [] }] : [],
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

/** Angles of the garden idle spots on a campus deck. */
export const gardenIdleAngles = (d: Pick<DeckLayout, 'free' | 'lounge'>): number[] =>
  gardenPlots(d).filter((p) => p.i % 2).slice(0, 2).map((p) => p.a);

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
    const { wings, inner, outer, first, last, gm } = placeWings(g, { ring, free: FREE_SPAN, floor: 3.75, rows: rowsOf(g, 1), middle: theta, platform });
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
      exit: [...via.map(([vx, vz]) => toWorld(lt, vx, z + vz).add(origin)), ...toPlaza(ring, lt)],
    });
    const loungeSpots = [
      spot(-0.475, 0.83, Math.PI, true, [[-0.95, 0.1], [-0.8, -1.4]]),
      spot(0.475, 0.83, Math.PI, true, [[0.95, 0.1], [0.8, -1.4]]),
      spot(-1.0, -1.1, 0.7, false, [[-0.6, -2]]),
    ];
    const atrium = buildAtrium({ ring, inward, wings, gm, spots: loungeSpots });
    return {
      company: g.name, index: g.index, emblem: g.emblem, atriumTheme: g.atrium, origin, theta, radius: size[i], inner, outer, ring, wings, gm, atrium, free,
      lounge: { theta: lt, spots: loungeSpots },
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
      // Walk along the rim to the gap beside the first department, and there in to the plaza. No plants stand in that gap.
      const gap = door + side * (edge - 0.06);
      const steps = Math.max(1, Math.ceil(Math.abs(gap - theta) / 0.3));
      const rim = Array.from({ length: steps }, (_, i) => polar(theta + ((gap - theta) * (i + 1)) / steps, d.radius - 0.6).add(d.origin));
      const pad = launchPad(d.company, d.index, d.ring, d.radius, theta, [...rim, ...toPlaza(d.ring, gap)]);
      const room = Math.min(...decks.filter((x) => x !== d).map((x) => x.origin.distanceTo(pad.pos) - x.radius), ...pads.map((x) => x.pos.distanceTo(pad.pos) - PAD_RADIUS));
      return { pad, free: room > PAD_RADIUS + 0.25 ? 1 : 0, front: Math.cos(theta) };
    });
    pads.push(options.sort((a, b) => b.free - a.free || b.front - a.front)[0].pad);
  }
  return pads;
}

const angleOn = (ring: Ring, p: THREE.Vector3) => Math.atan2(p.x - ring.origin.x, p.z - ring.origin.z);

/** A place on a walkway of one deck: on the promenade, or on the ring around the plaza. */
interface Dock { a: number; outer: boolean }

/** The way from a spot to the first walkway that it meets. */
function leave(s: Spot): { way: THREE.Vector3[]; dock: Dock } {
  const p = s.ring.promenade;
  const i = p ? s.exit.findIndex((q) => Math.abs(Math.hypot(q.x - s.ring.origin.x, q.z - s.ring.origin.z) - p.r) < 1e-3) : -1;
  const way = i < 0 ? s.exit : s.exit.slice(0, i + 1);
  return { way, dock: { a: angleOn(s.ring, way[way.length - 1] ?? s.pos), outer: i >= 0 } };
}

const lengthOf = (path: THREE.Vector3[]) => path.slice(1).reduce((n, p, i) => n + p.distanceTo(path[i]), 0);

/** The shortest walk between two places of one deck, with both ends. It uses only the two walkways and the crossings. */
function deckWalk(ring: Ring, from: Dock, to: Dock): THREE.Vector3[] {
  const p = ring.promenade;
  const at = (a: number, outer: boolean) => polar(a, outer ? p!.r : ring.r).add(ring.origin);
  const along = (a: number, b: number, outer: boolean) => [at(a, outer), ...sweep(ring, outer ? p!.r : ring.r, a, outer ? turn(p!, a, b) : wrapAngle(b - a))];
  if (!p || (!from.outer && !to.outer)) return along(from.a, to.a, false);
  const ways: THREE.Vector3[][] = from.outer && to.outer ? [along(from.a, to.a, true)] : [];
  for (const x of from.outer ? p.crossings : [from.a]) for (const y of to.outer ? p.crossings : [to.a]) {
    ways.push([...(from.outer ? along(from.a, x, true) : []), ...along(x, y, false), ...(to.outer ? along(y, to.a, true) : [])]);
  }
  return ways.sort((a, b) => lengthOf(a) - lengthOf(b))[0];
}

/** Walk out of one spot, along the walkways and over the bridges the short way, and into the other. */
export function route(from: Spot, to: Spot): THREE.Vector3[] {
  const [start, end] = [leave(from), leave(to)];
  const path = [from.pos.clone(), ...start.way.map((p) => p.clone())];
  if (from.ring === to.ring) path.push(...deckWalk(from.ring, start.dock, end.dock));
  else {
    // Both ends of a bridge lie on a walkway. The hub ring joins the two bridges.
    const [out, back] = [from.ring.bridge, to.ring.bridge];
    const gate = (r: Ring): Dock => ({ a: angleOn(r, r.bridge![0]), outer: !!r.promenade });
    const landing = (bridge: THREE.Vector3[]): Dock => ({ a: Math.atan2(bridge[bridge.length - 1].x, bridge[bridge.length - 1].z), outer: false });
    const hub: Ring = !out ? from.ring : !back ? to.ring : { origin: new THREE.Vector3(0, back[back.length - 1].y, 0), r: RING_RADIUS, bridge: null };
    if (out) path.push(...deckWalk(from.ring, start.dock, gate(from.ring)), ...out.slice(1).map((p) => p.clone()));
    path.push(...deckWalk(hub, out ? landing(out) : start.dock, back ? landing(back) : end.dock));
    if (back) path.push(...back.slice(1).reverse().map((p) => p.clone()), ...deckWalk(to.ring, gate(to.ring), end.dock));
  }
  path.push(...end.way.slice(0, -1).reverse().map((p) => p.clone()), to.pos.clone());
  return path.filter((p, i) => !i || p.distanceTo(path[i - 1]) > 1e-6);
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
