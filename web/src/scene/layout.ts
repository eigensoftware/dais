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
/** Angular clearance added past half of the GM island span for outer-bay bypass walkways. */
export const GM_BYPASS_PAD = 0.24;
/** Minimum walk-corridor clearances (center-to-segment) around atrium furniture. */
export const HUDDLE_CLEAR = 1.55;
export const PLANTER_CLEAR = 1.0;
/** Half of the space that a walking person takes. */
export const WALKER = 0.28;
/** From the middle of a walkway to the two low posts beside its outer end, and the largest radius of a post. */
export const POST_OUT = 0.72;
export const POST_RADIUS = 0.15;
/** Floor that one huddle pod takes, and the limits for the piece in a planter wedge. */
export const HUDDLE_RADIUS = 1.22;
export const FEATURE_RADIUS = { min: PLANTER_CLEAR - WALKER, max: 1.35 };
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
  /** True for a GM command island seated in the inner courtyard instead of an outer perimeter bay. */
  courtyard?: boolean;
  /** Look of the courtyard around that island. */
  atriumTheme?: AtriumTheme;
  /** Obstacle-free waypoints from the front of the wing to its walkway ring. */
  toRing: THREE.Vector3[];
}

export interface AtriumPod {
  theta: number;
  r: number;
  kind: 'huddle' | 'planter';
  spots: Spot[];
  /** Radius of the floor that no path and no neighbour uses. */
  room: number;
}

export interface AtriumLayout {
  /** Radius of the concentric courtyard ring inlay. */
  ringR: number;
  /** Radial walkways connecting the inner ring / GM island to each outer bay. */
  walkways: { theta: number; fromR: number; toR: number }[];
  /** Low huddle seating pods and architectural planters placed in clear courtyard wedges. */
  pods: AtriumPod[];
  /** Pairs of low posts beside the walkways, where both of them leave every path free. */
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
        const ox = side * (halfArcW + 0.68);
        const oz = (gmInner + gmOuter) / 2 + 0.15;
        const oRing = polar(gmTheta + side * (gmSpan / 2 + 0.22), ring.r).add(origin);
        return {
          pos: toWorld(gmTheta, ox, oz, 0).add(origin),
          yaw: gmTheta + Math.PI - side * 0.28,
          sit: true,
          theta: gmTheta,
          ring,
          exit: [toWorld(gmTheta, ox, gmInner + 0.15, 0).add(origin), oRing],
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
  const inner = Math.max(minFloor, 3.75 / Math.tan(span / 2 - 0.04) - FRONT_PAD);
  const outer = inner + FRONT_PAD + (rows - 1) * ROW_GAP + 1.3 + BACK_PAD;
  const gap = 0.32 / ((inner + outer) / 2);
  const first = o.middle - (span * (n - 1)) / 2;

  const execMap = new Map<string, WingLayout>();
  execWings.forEach((w, i) => {
    const theta = first + span * i;
    const half = span / 2 - gap;
    const at = (x: number, z: number) => toWorld(theta, x, z, platform).add(origin);
    // Route cleanly around the GM command island when an outer bay sits directly behind it.
    let toRing: THREE.Vector3[];
    if (gmLayout && Math.abs(wrapAngle(theta - gmLayout.theta)) < gmLayout.span / 2 + 0.22) {
      const side = wrapAngle(theta - gmLayout.theta) >= 0 ? 1 : -1;
      const promR = Math.min(inner - 0.35, gmLayout.outer + 0.48);
      const bypass = gmLayout.theta + side * (gmLayout.span / 2 + GM_BYPASS_PAD);
      toRing = [polar(theta, promR).add(origin), polar(bypass, promR).add(origin), polar(bypass, ring.r).add(origin)];
    } else {
      toRing = [polar(theta, ring.r).add(origin)];
    }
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

/**
 * Populate the open courtyard annulus between the inner walkway ring and outer bays whenever the deck
 * grows large (`inner > 5.25` and annulus width `>= 2.25`), keeping every radial corridor, GM bypass
 * route, lounge exit, garden walk, launch-pad corridor, and the GM island completely clear.
 */
function buildAtrium(o: {
  ring: Ring;
  inner: number;
  inward: number;
  wings: WingLayout[];
  gm: WingLayout | null;
  loungeTheta: number | null;
  loungeSpots: Spot[];
  free: { side: 1 | -1; from: number; to: number }[];
  extraCorridors?: THREE.Vector3[][];
}): AtriumLayout | null {
  const { ring, inner, inward, wings, gm, loungeTheta, loungeSpots, free, extraCorridors = [] } = o;
  const gap = inner - ring.r;
  if (inner <= 5.25 || gap < 2.25) return null;

  const outerWings = wings.filter((w) => !w.courtyard);
  const ringR = (ring.r + 0.45 + inner) / 2;
  const walkways = outerWings.map((w) => {
    const behindGm = !!gm && Math.abs(wrapAngle(w.theta - gm.theta)) < gm.span / 2 + 0.18;
    const fromR = behindGm ? gm!.outer + 0.08 : ring.r + 0.45;
    return { theta: w.theta, fromR, toR: inner - 0.04 };
  });

  const canHuddle = gap >= 3.2;
  const podR = canHuddle ? THREE.MathUtils.clamp(ringR, ring.r + 1.45, inner - 1.45) : ringR;

  // Collect every deck-local walk polyline that traverses or skirts the atrium annulus so no pod obstructs any path.
  const toLocal = (p: THREE.Vector3) => p.clone().sub(ring.origin);
  const corridors: THREE.Vector3[][] = [
    [polar(inward, ring.r), polar(inward, inner + 2)],
    ...outerWings.map((w) => [polar(w.theta, inner + 0.3), ...w.toRing.map(toLocal)]),
    ...loungeSpots.map((s) => [toLocal(s.pos), ...s.exit.map(toLocal)]),
    ...extraCorridors.map((pts) => pts.map(toLocal)),
  ];
  if (gm) {
    corridors.push([polar(gm.theta, gm.inner - 0.24), polar(gm.theta, ring.r)]);
    for (const st of gm.stations) {
      corridors.push([toLocal(st.spot.pos), ...st.spot.exit.map(toLocal)]);
      corridors.push([toLocal(st.visit.pos), ...st.visit.exit.map(toLocal)]);
      for (const ov of st.overflow) corridors.push([toLocal(ov.pos), ...ov.exit.map(toLocal)]);
    }
  }
  if (loungeTheta !== null) {
    for (const ga of gardenIdleAngles({ free, lounge: { theta: loungeTheta, spots: loungeSpots } })) {
      corridors.push([polar(ga, inner + 0.5), polar(ga, ring.r)]);
    }
  }
  // Campus launch-pad spectators walk straight inward through the gap just beside the first/last wing.
  for (const f of free) {
    const gapAngle = f.side < 0 ? f.from + 0.06 : f.to - 0.06;
    corridors.push([polar(gapAngle, inner + 1), polar(gapAngle, ring.r)]);
  }

  // Candidate wedge angles: seams between adjacent outer bays, plus open courtyard sectors flanking the bridge/lounge.
  const raw: number[] = [];
  for (let i = 0; i < outerWings.length - 1; i++) {
    raw.push((outerWings[i].theta + outerWings[i + 1].theta) / 2);
  }
  for (const f of free) {
    const span = f.to - f.from;
    if (span < 0.45) continue;
    const fracs = span > 0.65 ? [0.08, 0.22, 0.36, 0.5, 0.64, 0.78, 0.92] : [0.25, 0.5, 0.75];
    for (const t of fracs) raw.push(f.from + span * t);
  }
  if (!free.length && outerWings.length >= 2) {
    // Single-company deck: also consider open wedges between the front lounge and the outermost bays.
    const first = outerWings[0].theta - outerWings[0].span / 2;
    const last = outerWings[outerWings.length - 1].theta + outerWings[outerWings.length - 1].span / 2;
    raw.push((LOUNGE_SPAN / 2 + first) / 2, (last + (Math.PI * 2 - LOUNGE_SPAN / 2)) / 2);
  }

  const clearOfObstacles = (a: number, tight: boolean): boolean => {
    const clearR = tight ? PLANTER_CLEAR : HUDDLE_CLEAR;
    if (outerWings.some((w) => Math.abs(wrapAngle(a - w.theta)) * podR < (tight ? 0.95 : 1.42))) return false;
    if (Math.abs(wrapAngle(a - inward)) * podR < (tight ? 1.15 : 1.65)) return false;
    if (loungeTheta !== null && Math.abs(wrapAngle(a - loungeTheta)) * podR < (tight ? 0.95 : 1.38)) return false;
    if (gm) {
      const d = Math.abs(wrapAngle(a - gm.theta));
      if (d < gm.span / 2 + (tight ? GM_BYPASS_PAD : GM_BYPASS_PAD + 0.1)) return false;
      if ((d - gm.span / 2) * podR < (tight ? 0.95 : 1.35)) return false;
      if (outerWings.some((w) => w.toRing.length > 1) && Math.abs(d - (gm.span / 2 + GM_BYPASS_PAD)) * podR < clearR) return false;
    }
    const px = Math.sin(a) * podR;
    const pz = Math.cos(a) * podR;
    for (const pts of corridors) {
      for (let i = 0; i < pts.length - 1; i++) {
        if (distPointToSeg2D(px, pz, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z) < clearR) return false;
      }
    }
    return true;
  };

  // Sort by angle relative to `inward` and keep candidates well separated.
  const sorted = raw
    .filter((a) => clearOfObstacles(a, !canHuddle))
    .map((a) => ({ a, rel: wrapAngle(a - (inward + Math.PI)) }))
    .sort((p, q) => p.rel - q.rel);

  const minSep = Math.max(0.42, (canHuddle ? 2.65 : 1.55) / podR);
  const valid: number[] = [];
  for (const { a } of sorted) {
    if (valid.every((v) => Math.abs(wrapAngle(a - v)) >= minSep)) valid.push(a);
  }

  // Choose 2-4 huddle pods spaced evenly around the ring, with low architectural planters in the remaining wedges.
  const huddleIdx = new Set<number>();
  if (canHuddle && valid.length) {
    const targetHuddles = Math.min(4, Math.max(2, valid.length <= 3 ? valid.length : Math.min(4, Math.ceil(valid.length * 0.55))));
    if (valid.length <= targetHuddles) {
      valid.forEach((_, i) => huddleIdx.add(i));
    } else {
      for (let k = 0; k < targetHuddles; k++) {
        const idx = Math.round((k * (valid.length - 1)) / Math.max(1, targetHuddles - 1));
        huddleIdx.add(idx);
      }
    }
  }

  const pods: AtriumPod[] = [];
  let planters = 0;
  valid.forEach((a, i) => {
    const isHuddle = huddleIdx.has(i);
    if (!isHuddle) {
      if (planters >= 4) return;
      planters++;
      pods.push({ theta: a, r: podR, kind: 'planter', spots: [], room: 0 });
      return;
    }
    const spots: Spot[] = ([-1, 1] as const).map((side) => ({
      pos: toWorld(a, side * 0.86, podR).add(ring.origin),
      yaw: a - side * (Math.PI / 2),
      sit: true,
      theta: a,
      ring,
      exit: [
        toWorld(a, side * 0.86, podR - 0.68).add(ring.origin),
        polar(a, ring.r).add(ring.origin),
      ],
    }));
    pods.push({ theta: a, r: podR, kind: 'huddle', spots, room: HUDDLE_RADIUS });
  });

  // If all wide wedges went to huddle pods (e.g. 5 outer bays + GM), add 1-2 low architectural planters in secondary wedges.
  if (planters < 2) {
    const planterClear = (a: number) => {
      const px = Math.sin(a) * podR;
      const pz = Math.cos(a) * podR;
      for (const p of pods) {
        const minArc = p.kind === 'huddle' ? Math.max(0.36, 2.25 / podR) : Math.max(0.32, 1.85 / podR);
        if (Math.abs(wrapAngle(a - p.theta)) < minArc) return false;
        for (const s of p.spots) {
          const pts = [toLocal(s.pos), ...s.exit.map(toLocal)];
          for (let i = 0; i < pts.length - 1; i++) {
            if (distPointToSeg2D(px, pz, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z) < PLANTER_CLEAR) return false;
          }
        }
      }
      return true;
    };
    const extras = raw
      .filter((a) => clearOfObstacles(a, true))
      .filter(planterClear);
    for (const a of extras) {
      if (planters >= 2) break;
      if (!planterClear(a)) continue;
      planters++;
      pods.push({ theta: a, r: podR, kind: 'planter', spots: [], room: 0 });
    }
  }

  // The seats of a huddle have paths too.
  for (const p of pods) for (const s of p.spots) corridors.push([toLocal(s.pos), ...s.exit.map(toLocal)]);
  const walkRoom = (q: THREE.Vector3) => {
    let best = Infinity;
    for (const pts of corridors) for (let i = 0; i < pts.length - 1; i++) {
      best = Math.min(best, distPointToSeg2D(q.x, q.z, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z));
    }
    return best - WALKER;
  };
  for (const p of pods) {
    if (p.kind !== 'planter') continue;
    const at = polar(p.theta, p.r);
    const others = pods.filter((x) => x !== p).map((x) => at.distanceTo(polar(x.theta, x.r)) - (x.kind === 'huddle' ? HUDDLE_RADIUS : FEATURE_RADIUS.max) - 0.15);
    p.room = Math.max(FEATURE_RADIUS.min, Math.min(FEATURE_RADIUS.max, walkRoom(at), inner - p.r - 0.3, p.r - ring.r - 0.75, ...others));
  }
  const posts = outerWings.flatMap(({ theta }) => {
    const r = inner - 0.34;
    const pair = [-1, 1].map((s) => ({ theta, r, x: s * POST_OUT }));
    const free = pair.every((p) => {
      const at = toWorld(theta, p.x, r);
      return walkRoom(at) >= POST_RADIUS && pods.every((q) => at.distanceTo(polar(q.theta, q.r)) >= q.room + POST_RADIUS);
    });
    return free ? pair : [];
  });

  return { ringR, walkways, pods, posts };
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
  const atrium = g
    ? buildAtrium({
        ring: hubRing,
        inner,
        inward: 0,
        wings,
        gm,
        loungeTheta: null,
        loungeSpots: lounge.spots,
        free: [],
        extraCorridors: pads.flatMap((p) => p.rail.map((s) => [s.pos, ...s.exit])),
      })
    : null;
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

/** Angles of the garden idle spots on a campus deck (used by both idle routines and atrium obstacle avoidance). */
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
      exit: [...via.map(([vx, vz]) => toWorld(lt, vx, z + vz).add(origin)), polar(lt, PLAZA_RING).add(origin)],
    });
    const loungeSpots = [
      spot(-0.475, 0.83, Math.PI, true, [[-0.95, 0.1], [-0.8, -1.4]]),
      spot(0.475, 0.83, Math.PI, true, [[0.95, 0.1], [0.8, -1.4]]),
      spot(-1.0, -1.1, 0.7, false, [[-0.6, -2]]),
    ];
    const atrium = buildAtrium({ ring, inner, inward, wings, gm, loungeTheta: lt, loungeSpots, free });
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
