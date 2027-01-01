import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let vite;
let goal;
let buildCompany;
let DemoSource;

before(async () => {
  vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  goal = await vite.ssrLoadModule('/src/model/goal.ts');
  ({ buildCompany } = await vite.ssrLoadModule('/src/model/company.ts'));
  ({ DemoSource } = await vite.ssrLoadModule('/src/demo/demoSource.ts'));
});

after(async () => { await vite?.close(); });

const stage = (over = {}) => ({ id: 'live', label: 'Live', current: 17, target: 30, progress: 17 / 30, status: 'in_progress', direction: 'up', ...over });
const task = (id, status, over = {}) => ({ id, title: id, status, priority: 'high', updated_at: '2026-01-01 00:00:00', ...over });
/** A company with one GM department. `bands` is what the server derives from the machine. */
function firm(tasks, diagnosis = null, bands = {}) {
  const tasks_by_status = {};
  for (const t of tasks) (tasks_by_status[t.status] ??= []).push(t);
  return { name: 'Acme', goal: diagnosis, wings: [{ name: 'acme-gm', kind: 'gm', project: { name: 'acme-gm', tasks_by_status, bands } }] };
}
const ids = (list) => list.map((b) => b.id);

describe('the words of a stage and a limit', () => {
  it('shows current and target for each state', () => {
    assert.equal(goal.stageNumbers(stage()), '17 of 30');
    assert.equal(goal.stageNumbers(stage({ current: null, status: 'unmeasured' })), 'Target 30');
    assert.equal(goal.stageNumbers(stage({ direction: 'down', current: 12, target: 9 })), '12, at most 9');
    assert.equal(goal.stageState(stage()), 'In progress, 57%');
    assert.equal(goal.stageState(stage({ status: 'stale' })), 'Old data');
    assert.equal(goal.stageState(stage({ status: 'unmeasured' })), 'No data yet');
  });

  it('never shows 100% before the stage is met', () => {
    assert.equal(goal.stagePercent(stage({ progress: 0.9999 })), 99);
    assert.equal(goal.stagePercent(stage({ status: 'met', progress: 1 })), 100);
  });

  it('keeps a limit of zero and a value of zero', () => {
    assert.equal(goal.limitNumbers({ value: 0, max: 100, unit: 'usd' }), '$0, at most $100');
    assert.equal(goal.limitNumbers({ value: 3, max: 0, min: null }), '3, at most 0');
    assert.equal(goal.limitNumbers({ value: null, min: 99.9, unit: '%' }), 'at least 99.9%');
  });

  it('marks one open stage as the bottleneck, and none when the goal is met', () => {
    const x = { kind: 'bottleneck', bottleneck_stage: 'live', bottleneck_label: 'Live' };
    assert.ok(goal.isBottleneck(x, stage()));
    assert.ok(!goal.isBottleneck(x, stage({ id: 'other' })));
    assert.ok(!goal.isBottleneck({ ...x, kind: 'goal_met' }, stage()));
    assert.ok(goal.isBottleneck({ kind: 'bottleneck', bottleneck_label: 'Live' }, stage()), 'an older server sends only the label');
  });
});

describe('the bets of a company', () => {
  it('puts each state of the GM machine in its group', () => {
    const g = goal.betsOf(firm(['proposed', 'proposal_review', 'active', 'measuring', 'scoring', 'verdict_review', 'deferred', 'done', 'cancelled'].map((s) => task(s, s))));
    assert.deepEqual(ids(g.needsYou).sort(), ['proposal_review', 'verdict_review']);
    assert.deepEqual(ids(g.running).sort(), ['active', 'measuring', 'scoring']);
    assert.deepEqual(ids(g.later).sort(), ['deferred', 'proposed']);
    assert.deepEqual(ids(g.closed).sort(), ['cancelled', 'done']);
  });

  it('follows the band for a state that it does not know', () => {
    const g = goal.betsOf(firm([task('a', 'legal_check')], null, { 'NEEDS YOU': ['legal_check'] }));
    assert.deepEqual(ids(g.needsYou), ['a']);
  });

  it('lists a bet once, keeps its plan, and opens only what the board has', () => {
    const listed = { id: 'a', title: 'A', status: 'measuring', target_stage: 'live', target_metric: 'acme/live', window_days: 14, updated_at: '2026-01-02 00:00:00' };
    const old = { id: 'old', title: 'Old', status: 'done', verdict: 'flat', updated_at: '2025-01-01 00:00:00' };
    const diagnosis = { stages: [stage({ label: 'Merchants live' })], bets: { active: [listed], waiting: [], recent_closed: [old] } };
    const g = goal.betsOf(firm([task('a', 'measuring')], diagnosis));
    assert.equal(g.running.length, 1);
    assert.equal(g.running[0].open, true);
    assert.equal(g.closed[0].open, false);
    assert.deepEqual(goal.betPlan(g.running[0], diagnosis), ['Merchants live', 'acme/live', '14 day window']);
  });

  it('shows the newest closed bets first, and ten at most', () => {
    const g = goal.betsOf(firm(Array.from({ length: 14 }, (_, i) => task(`t${i}`, 'done', { updated_at: `2026-01-${String(i + 1).padStart(2, '0')} 00:00:00`, verdict: '{"verdict":"hurt"}' }))));
    assert.equal(g.closed.length, 10);
    assert.equal(g.closed[0].id, 't13');
    assert.equal(g.closed[0].verdict, 'hurt');
  });

  it('survives a verdict that is not JSON', () => assert.equal(goal.verdictOf('looks good'), null));
});

describe('the demo', () => {
  const portfolio = () => buildCompany(new DemoSource().snapshot());

  it('has a company with a goal and a GM, one with only a goal, and one without a goal', () => {
    const by = Object.fromEntries(portfolio().companies.map((g) => [g.name, g]));
    assert.ok(by['Meridian Capital'].goal && goal.gmWing(by['Meridian Capital']));
    assert.ok(by['Sundial Studio'].goal && !goal.gmWing(by['Sundial Studio']));
    assert.equal(by['Harbor Counsel'].goal, null);
  });

  it('shows all stage states, both limit states and all bet groups, and each bet opens a task', () => {
    const c = portfolio();
    const states = new Set(c.companies.flatMap((g) => g.goal?.stages ?? []).map((s) => s.status));
    assert.deepEqual([...states].sort(), ['in_progress', 'met', 'stale', 'unmeasured']);
    const limits = new Set(c.companies.flatMap((g) => g.goal?.constraints ?? []).map((x) => x.status));
    assert.deepEqual([...limits].sort(), ['breached', 'ok']);
    const bets = goal.betsOf(c.companies.find((g) => g.name === 'Meridian Capital'));
    for (const [name, list] of Object.entries(bets)) assert.ok(list.length && list.every((b) => b.open), `${name} is empty or has a dead link`);
  });
});
