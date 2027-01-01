import { companyOfProject, type Company, type Wing } from './company';
import type { Moment } from './moments';

/** What a company celebrates at its own monument, and for how long. The gong is a different thing: it rings for milestones only. */

/** From the smallest to the largest. */
const REASONS = ['shipped', 'stage', 'bet', 'goal'] as const;
export type CelebrationReason = (typeof REASONS)[number];

/** End states that mean "dropped". The same list as `_NEGATIVE_END_STATES` in harness/board.py. */
const DROPPED = new Set(['cancelled', 'canceled', 'rejected', 'abandoned', 'wont_do']);

/** The work ended well. An older server sends no states, and then only `done` counts. */
export const isGoodEnd = (w: Wing, state: string): boolean =>
  !DROPPED.has(state.toLowerCase()) && (w.project.machine?.states?.[state]?.terminal ?? state === 'done');

function reasonOf(c: Company, m: Moment): CelebrationReason | null {
  switch (m.kind) {
    case 'goal-met': return 'goal';
    case 'stage-met': return 'stage';
    case 'bet-won': return 'bet';
    case 'handoff': {
      // A bet also ends in `done` when it did not work. Only `bet-won` tells.
      const wing = c.wings.find((w) => w.name === m.project);
      return wing && wing.kind !== 'gm' && m.from && isGoodEnd(wing, m.to) ? 'shipped' : null;
    }
    default: return null;
  }
}

/** One celebration per company, for the largest thing that happened. A release that closes ten tasks is one party. */
export function celebrationsOf(c: Company, moments: Moment[]): Map<string, CelebrationReason> {
  const out = new Map<string, CelebrationReason>();
  for (const m of moments) {
    const reason = reasonOf(c, m);
    const name = reason && m.project && companyOfProject(c, m.project)?.name;
    if (!name) continue;
    const was = out.get(name);
    if (!was || REASONS.indexOf(reason) > REASONS.indexOf(was)) out.set(name, reason);
  }
  return out;
}

/** The clock of one monument. News that comes during a show joins it, so the show never starts again in the middle. */
export class ShowClock {
  private at: number | null = null;
  private rounds = 0;

  constructor(private seconds: number) {}

  /** The whole goal is worth an encore. */
  start(reason: CelebrationReason = 'shipped'): void {
    this.at ??= 0;
    this.rounds = Math.max(this.rounds, reason === 'goal' ? 2 : 1);
  }

  /** From 0 to 1, or null when there is no show. */
  tick(dt: number): number | null {
    if (this.at === null) return null;
    this.at += dt;
    if (this.at >= this.seconds) {
      this.at = --this.rounds > 0 ? 0 : null;
      if (this.at === null) return null;
    }
    return this.at / this.seconds;
  }
}
