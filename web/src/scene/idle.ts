import type { Agent, WingKind } from '../model/company';
import { hash } from '../model/format';
import type { Character, Mode } from './character';
import { FRONT_PAD, gardenIdleAngles, polar, toPlaza, toWorld, type DeckLayout, type Layout, type Spot, type WingLayout } from './layout';
import { rng } from './textures';

/** What people do when they have no work: the places for it, and who goes where and when. */

type Zone = 'desk' | 'props' | 'stretch' | 'plaza' | 'atrium' | 'garden' | 'pocket' | 'hub';

/** A place for a pause. One person at a time. */
export interface IdleSpot {
  /** The same in each theme, so a new look does not move anybody. */
  id: string;
  spot: Spot;
  mode: Mode;
  zone: Zone;
  /** The place next to this one. Two people there talk with each other. */
  mate?: string;
  fits(a: Agent, company: string): boolean;
}

/** How often people choose a place. A trip to the hub of a campus is long, so it stays rare. */
const WEIGHT: Record<Zone, number> = { desk: 3, props: 2, stretch: 2, plaza: 1.2, atrium: 1.4, garden: 1, pocket: 1.6, hub: 0.35 };
const COMPANY = 3;
/** Seconds in one place. */
const DWELL = [20, 45];
/** A talk lasts at least this long. */
const TALK = 14;

/**
 * The places in one department: the desk, the free floor behind the chair, and the props at the wall.
 * The numbers follow `WingView.buildWall` and `kindProps`.
 */
export function wingSpots(w: WingLayout, kind: WingKind): IdleSpot[] {
  const out: IdleSpot[] = w.stations.flatMap(({ key, spot }): IdleSpot[] => {
    const fits = (a: Agent) => a.key === key;
    return [
      { id: `desk:${key}`, spot, mode: 'sit', zone: 'desk', fits },
      { id: `stretch:${key}`, spot: { ...spot, pos: spot.exit[0], yaw: w.theta + Math.PI, sit: false, exit: spot.exit.slice(1) }, mode: 'stretch', zone: 'stretch', fits },
    ];
  });
  const ring = w.stations[0]?.spot.ring;
  if (!ring) return out;

  const at = (x: number, z: number) => toWorld(w.theta, x, z, w.platform).add(w.origin);
  if (w.courtyard) {
    // Open-air GM command island: stand just inward of the island edge overlooking the monument, well clear of the command table.
    out.push({
      id: `props:${w.name}:0`, mode: 'admire', zone: 'props', fits: (a) => a.project === w.name,
      spot: {
        pos: polar(w.theta, w.inner - 0.24).add(w.origin), yaw: w.theta + Math.PI, sit: false, theta: w.theta, ring,
        exit: [polar(w.theta, ring.r).add(w.origin)],
      },
    });
    return out;
  }
  const R = w.outer - 0.28;
  const board = Math.min(4.7, w.span * R * 0.5);
  const wall = R * Math.cos(Math.min(0.5, board / 2 / R)) - 0.4;
  const edge = (w.outer - 0.8) * Math.tan(w.span / 2) - 0.75;
  const prop = Math.min(Math.max(board / 2 + 0.75, 1.9), edge - 0.5) + 0.3;
  // Racks are deep, so stand farther away, and more to the middle because of the plant in the corner.
  const x = prop - (kind === 'ops' ? 0.7 : 0.4);
  const z = wall - (kind === 'ops' ? 0.85 : 0.7);
  // The meeting table of a small team stands in the aisle, so walk around it.
  const front = w.inner + FRONT_PAD + 0.95;
  const table = w.stations.length <= 2 && w.rows > 1;
  for (const s of [-1, 1]) {
    const aisle = table ? [at(s * 1.7, z), at(s * 1.7, front), at(0, front)] : [at(0, z)];
    out.push({
      id: `props:${w.name}:${s}`, mode: 'browse', zone: 'props', fits: (a) => a.project === w.name,
      spot: {
        pos: at(s * x, z), yaw: w.theta + s * Math.atan2(prop - x, wall - z), sit: false, theta: w.theta, ring,
        exit: [...aisle, at(0, w.inner + 0.3), ...w.toRing.map((p) => p.clone())],
      },
    });
  }
  return out;
}

/** Collaborative huddle pods in a large deck's mid-ring atrium. */
export function atriumSpots(d: DeckLayout): IdleSpot[] {
  if (!d.atrium) return [];
  const fits = (_: Agent, company: string) => company === d.company;
  const id = (i: number) => `atrium:${d.company}:${i}`;
  const out: IdleSpot[] = [];
  let idx = 0;
  for (const pod of d.atrium.pods) {
    if (!pod.spots.length) continue;
    const base = idx;
    pod.spots.forEach((spot, k) => {
      out.push({
        id: id(base + k),
        mode: 'sit',
        zone: 'atrium',
        mate: pod.spots.length > 1 ? id(base + (k ^ 1)) : undefined,
        fits,
        spot,
      });
    });
    idx += pod.spots.length;
  }
  return out;
}

/** The places on a company deck outside the departments. */
export function deckSpots(d: DeckLayout): IdleSpot[] {
  const fits = (_: Agent, company: string) => company === d.company;
  const on = (a: number, r: number, yaw: number, exit = [polar(a, d.ring.r).add(d.origin)]): Spot => ({ pos: polar(a, r).add(d.origin), yaw, sit: false, theta: a, ring: d.ring, exit });
  const id = (zone: Zone, i: number) => `${zone}:${d.company}:${i}`;
  const door = d.theta + Math.PI;
  // Two pairs between the monument and the walkway, clear of the bridge.
  const plaza = [0.72, 1.18, -2.43, -1.97].map((da, i): IdleSpot => ({
    id: id('plaza', i), mode: 'admire', zone: 'plaza', mate: id('plaza', i ^ 1), fits, spot: on(door + da, 2.08, door + da + Math.PI),
  }));
  const pocket = d.lounge.spots.map((spot, i): IdleSpot => ({
    id: id('pocket', i), mode: spot.sit ? 'sit' : 'mug', zone: 'pocket', mate: i < 2 ? id('pocket', i ^ 1) : undefined, fits, spot,
  }));
  const garden = gardenIdleAngles(d).map((a, i): IdleSpot => ({
    id: id('garden', i), mode: 'stretch', zone: 'garden', fits, spot: on(a, d.inner + 0.5, a + Math.PI, toPlaza(d.ring, a)),
  }));
  return [...plaza, ...pocket, ...atriumSpots(d), ...garden];
}

/** The lounge in front of the founder. It is open to all companies. */
export function hubSpots(layout: Layout): IdleSpot[] {
  const modes: Mode[] = ['espresso', 'sit', 'espresso', 'sit', 'mug', 'stand'];
  const mates = [2, 3, 0, 1, 5, 4];
  return layout.lounge.spots.map((spot, i) => ({ id: `hub:${i}`, spot, mode: modes[i], zone: 'hub', mate: `hub:${mates[i]}`, fits: () => true }));
}

interface Plan {
  id: string;
  /** Counts the choices. With the agent key it seeds the next one. */
  n: number;
  /** When to move on. Null on the way there. */
  until: number | null;
  /** The next place is a lounge. */
  rest: boolean;
}

/**
 * Gives each idle person a place, and now and then another one. It only knows people without work:
 * `release` ends the routine at once when a task or a decision arrives.
 */
export class IdleLife {
  private spots = new Map<string, IdleSpot>();
  private plans = new Map<string, Plan>();
  private campus = false;

  /** A new floor. People keep their place when it still exists. */
  stage(spots: IdleSpot[], campus: boolean, agents: Map<string, Agent>): void {
    this.campus = campus;
    this.spots = new Map(spots.map((s) => [s.id, s]));
    for (const [key, plan] of this.plans) if (!agents.has(key) || !this.spots.has(plan.id)) this.plans.delete(key);
  }

  release(key: string): void {
    this.plans.delete(key);
  }

  /** Where this person is now. Somebody who just finished starts at the desk. `spread` picks a place at once, for a new floor. */
  place(a: Agent, company: string, spread: boolean): [Spot, Mode] {
    let plan = this.plans.get(a.key);
    if (!plan) {
      this.plans.set(a.key, (plan = { id: `desk:${a.key}`, n: 0, until: null, rest: false }));
      if (spread) this.choose(a, company, plan);
    }
    const { spot, mode } = this.spots.get(plan.id)!;
    return [spot, mode];
  }

  /** Send somebody to a lounge next. */
  rest(key: string): void {
    const plan = this.plans.get(key);
    if (plan) Object.assign(plan, { until: 0, rest: true });
  }

  /** `calm` keeps everybody in place. */
  tick(time: number, people: Map<string, Character>, companyOf: Map<string, string>, calm: boolean): void {
    for (const [key, plan] of this.plans) {
      const c = people.get(key);
      if (!c || c.walking || c.occupied) continue;
      if (plan.until === null) {
        plan.until = time + this.dwell(key, plan.n);
        const mate = this.mateOf(plan);
        if (mate) for (const p of [plan, mate[1]]) p.until = Math.max(p.until!, time + TALK);
      }
      if (calm || time < plan.until) continue;
      this.choose(c.agent, companyOf.get(c.agent.project) ?? '', plan);
      const { spot, mode } = this.spots.get(plan.id)!;
      c.go(spot, mode, true);
    }
    for (const [key, c] of people) {
      const plan = this.plans.get(key);
      const mate = plan && !c.walking && this.mateOf(plan);
      const other = mate && people.get(mate[0]);
      c.chat = other && !other.walking ? { at: other.group.position, lead: key < mate[0] } : null;
    }
  }

  private dwell(key: string, n: number): number {
    return DWELL[0] + (hash(`${key}#${n}`) % 1000) / 1000 * (DWELL[1] - DWELL[0]);
  }

  /** The person who already stands at the place next to this one. */
  private mateOf(plan: Plan): [string, Plan] | undefined {
    const { mate } = this.spots.get(plan.id)!;
    return mate ? [...this.plans].find(([, p]) => p.id === mate && p.until !== null) : undefined;
  }

  private choose(a: Agent, company: string, plan: Plan): void {
    const taken = new Set([...this.plans.values()].map((p) => p.id));
    const busy = new Set([...this.plans.values()].filter((p) => p !== plan && p.until !== null).map((p) => p.id));
    const free = [...this.spots.values()].filter((s) => !taken.has(s.id) && s.fits(a, company));
    const lounges = free.filter((s) => s.zone === 'pocket' || s.zone === 'hub');
    const list = plan.rest && lounges.length ? lounges : free;
    const weights = list.map((s) => {
      const base = s.zone === 'hub' && !this.campus ? WEIGHT.pocket : WEIGHT[s.zone];
      return base * (s.mate && busy.has(s.mate) ? COMPANY : 1);
    });
    let x = rng(hash(`${a.key}@${++plan.n}`))() * weights.reduce((n, w) => n + w, 0);
    const i = weights.findIndex((w) => (x -= w) < 0);
    // With no free place, stay and look again later.
    if (list[i]) plan.id = list[i].id;
    plan.until = null;
    plan.rest = false;
  }
}
