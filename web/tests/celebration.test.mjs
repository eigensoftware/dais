import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let vite, THREE, batch, celebration, emblem, model, moments, monuments, shine;

before(async () => {
  vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  THREE = await import('three');
  batch = await vite.ssrLoadModule('/src/scene/batch.ts');
  celebration = await vite.ssrLoadModule('/src/model/celebration.ts');
  emblem = await vite.ssrLoadModule('/src/model/emblem.ts');
  model = await vite.ssrLoadModule('/src/model/company.ts');
  moments = await vite.ssrLoadModule('/src/model/moments.ts');
  monuments = await vite.ssrLoadModule('/src/scene/monuments.ts');
  shine = await vite.ssrLoadModule('/src/scene/shine.ts');
});

after(async () => { await vite?.close(); });

// ------------------------------------------------------------------ what counts
const states = { ready: {}, review: {}, published: { terminal: true }, done: { terminal: true }, cancelled: { terminal: true } };
const edges = [
  { from: 'review', to: 'done', by: 'founder', verb: 'approve' }, { from: 'review', to: 'cancelled', by: 'founder', verb: 'cancel' },
  { from: 'review', to: 'published', by: 'founder', verb: 'publish' }, { from: 'ready', to: 'review', by: 'eng', verb: 'complete' },
];
const task = (id, status, over = {}) => ({ id, title: id, status, priority: 'high', updated_at: '2026-01-01 00:00:00', ...over });
const project = (name, company, kind, tasks) => {
  const tasks_by_status = {};
  for (const t of tasks) (tasks_by_status[t.status] ??= []).push(t);
  return { name, company, kind, stage_goal: '', roles: { eng: {} }, running: [], recent_runs: [], tasks_by_status, bands: { 'NEEDS YOU': ['review'] }, machine: { states, edges }, last_tick: null, pending_learnings: 0 };
};
const snapshot = (projects, goals = {}) => model.buildCompany({
  ts: '2026-01-01 00:00:00', workspace: 'ws', projects, goals, recent_runs: [], gates: 0, cooling: [], budget: null, last_tick: null, over_budget: [],
});
/** Feed the companies one by one. Returns what each company celebrates after each one. */
function play(...list) {
  const tracker = new moments.MomentTracker();
  let prev = null;
  return list.map((c) => {
    const out = celebration.celebrationsOf(c, tracker.ingest(prev, c));
    prev = c;
    return Object.fromEntries(out);
  });
}
const work = (...tasks) => snapshot([project('app', 'Acme', 'coding', tasks), project('peer', 'Peer', 'coding', [])]);
const bet = (status, verdict, goals) => snapshot([project('acme-gm', 'Acme', 'gm', [task('b', status, { verdict })])], goals);
const goal = ({ current = 5, target = 10, status = current >= target ? 'met' : 'in_progress', kind = status === 'met' ? 'goal_met' : 'bottleneck', extra = {} } = {}) =>
  snapshot([project('app', 'Acme', 'coding', [])], {
    acme: {
      company: 'Acme', slug: 'acme', kind, objective: { name: 'Grow', stage: 'live', current, target, progress_pct: 0 },
      stages: [{ id: 'first', label: 'First', current: 1, target: 9, progress: 0.1, status: 'in_progress', ...extra }, { id: 'live', label: 'Live', current, target, progress: Math.min(1, current / target), status }], constraints: [],
    },
  });

describe('what a company celebrates', () => {
  it('celebrates shipped work, and nothing that was there at the first look', () => {
    assert.deepEqual(play(work(task('a', 'done'), task('b', 'review')), work(task('a', 'done'), task('b', 'done')), work(task('a', 'done'), task('b', 'done'))), [{}, { Acme: 'shipped' }, {}]);
  });

  it('stays quiet for dropped work and for steps on the way', () => {
    assert.deepEqual(play(work(task('a', 'ready'), task('b', 'review')), work(task('a', 'review'), task('b', 'cancelled'))), [{}, {}]);
  });

  it('follows the end states of a custom machine', () => {
    assert.deepEqual(play(work(task('a', 'review')), work(task('a', 'published'))), [{}, { Acme: 'shipped' }]);
  });

  it('makes one celebration of many tasks', () => {
    const ids = Array.from({ length: 8 }, (_, i) => `t${i}`);
    assert.deepEqual(play(work(...ids.map((i) => task(i, 'review'))), work(...ids.map((i) => task(i, 'done'))))[1], { Acme: 'shipped' });
  });

  it('celebrates a bet only when it worked', () => {
    for (const verdict of ['flat', 'hurt', 'inconclusive']) assert.deepEqual(play(bet('review', null), bet('done', JSON.stringify({ verdict })))[1], {}, verdict);
    assert.deepEqual(play(bet('review', null), bet('done', null))[1], {});
    assert.deepEqual(play(bet('review', '{"verdict":"worked"}'), bet('done', '{"verdict":"worked"}'))[1], { Acme: 'bet' });
    assert.deepEqual(play(bet('review', '{"verdict":"worked"}'), bet('cancelled', '{"verdict":"worked"}'))[1], {});
    const closed = { acme: { company: 'Acme', slug: 'acme', stages: [], bets: { active: [], waiting: [], recent_closed: [{ id: 'b', title: 'b', status: 'done', verdict: 'worked' }] } } };
    assert.deepEqual(play(bet('review', null), bet('done', null, closed))[1], { Acme: 'bet' }, 'an older server has the verdict only in the goal');
  });

  it('celebrates a stage, and the whole goal goes first', () => {
    assert.deepEqual(play(goal(), goal({ extra: { current: 9, progress: 1, status: 'met' } }), goal({ current: 10 })), [{}, { Acme: 'stage' }, { Acme: 'goal' }]);
  });

  it('does not take the focus on one stage for the whole goal', () => {
    assert.deepEqual(play(goal(), goal({ kind: 'goal_met', extra: { status: 'met', progress: 1 } }))[1], { Acme: 'stage' });
  });

  it('celebrates a target once, also when the data grows old or a limit breaks', () => {
    const met = goal({ current: 10 });
    const old = goal({ current: 10, status: 'stale', kind: 'unmeasured' });
    const broken = goal({ current: 10, kind: 'constraint_breach' });
    assert.deepEqual(play(met, old, met, broken, met), [{}, {}, {}, {}, {}]);
    assert.deepEqual(play(old, met), [{}, {}], 'it was met before the first look');
    assert.deepEqual(play(broken, met), [{}, {}]);
    assert.deepEqual(play(goal(), met, goal(), met), [{}, { Acme: 'goal' }, {}, {}]);
  });

  it('counts again when the founder moves the target', () => {
    assert.deepEqual(play(goal({ current: 10 }), goal({ current: 10, target: 20 }), goal({ current: 20, target: 20 })), [{}, {}, { Acme: 'goal' }]);
  });
});

describe('the clock of a show', () => {
  const run = (clock, seconds, dt = 0.05) => Array.from({ length: Math.round(seconds / dt) }, () => clock.tick(dt));

  it('rests, plays once and rests again', () => {
    const clock = new celebration.ShowClock(3);
    assert.equal(clock.tick(0.05), null);
    clock.start();
    const list = run(clock, 4);
    assert.ok(list[0] > 0 && list[0] < 0.1);
    const end = list.indexOf(null);
    assert.ok(Math.abs(end * 0.05 - 3) < 0.11, `it took ${end * 0.05} seconds`);
    assert.ok(list.slice(end).every((p) => p === null));
  });

  it('takes more news into the running show', () => {
    const clock = new celebration.ShowClock(3);
    clock.start();
    const half = run(clock, 1.5).at(-1);
    for (let i = 0; i < 5; i++) clock.start('bet');
    assert.ok(clock.tick(0.05) > half);
    assert.equal(run(clock, 2).at(-1), null);
  });

  it('plays twice for the whole goal', () => {
    const clock = new celebration.ShowClock(3);
    clock.start();
    run(clock, 1);
    clock.start('goal');
    const list = run(clock, 6);
    assert.ok(list[Math.round(2.5 / 0.05)] !== null);
    assert.equal(list.at(-1), null);
  });
});

// ------------------------------------------------------------------ the monuments
function kitOf(name) {
  const loft = name === 'loft';
  const mats = Object.fromEntries(['matte', 'satin', 'metal', 'gloss', 'wood', 'glass', 'glow', 'fabric', 'leaf', 'skin'].map((k) => [k, new THREE.MeshBasicMaterial()]));
  return { spec: { name, glowGain: loft ? 1.15 : 2.1 }, mats, halo: new THREE.Texture(), beam: new THREE.Texture(), glow: (c, gain = 1) => new THREE.Color(c).multiplyScalar(gain * (loft ? 1.15 : 2.1)) };
}

/** Everything that a viewer can see: the place of each object, and the opacity of each light. */
function poseOf(group) {
  group.updateMatrixWorld(true);
  const out = [];
  group.traverseVisible((o) => {
    if (o.isMesh || o.isPoints) out.push([o.id, ...o.matrixWorld.elements, o.material.opacity]);
  });
  return out;
}
const far = (a, b) => (a.length !== b.length ? Infinity : Math.max(...a.map((row, i) => Math.max(...row.map((v, k) => Math.abs(v - b[i][k]))))));
const count = (root) => { let n = 0; root.traverse(() => n++); return n; };

const KINDS = ['golf', 'scales', 'orrery', 'film', 'music', 'chart', 'voice', 'arena', 'beacon'];
const build = (kind, look) => {
  const kit = kitOf(look);
  return monuments.attachProsperityAura(monuments.buildMonument(kind, kit, '#48c8f7', new THREE.MeshBasicMaterial(), look === 'loft'), kit, '#48c8f7', look === 'loft');
};

describe('the celebration of each monument', () => {
  it('has one for each emblem, and it takes 2.5 to 4 seconds', () => {
    assert.deepEqual([...emblem.EMBLEMS], KINDS);
    for (const kind of KINDS) { const { seconds } = build(kind, 'loft'); assert.ok(seconds >= 2.5 && seconds <= 4, `${kind}: ${seconds}`); }
  });

  for (const look of ['obsidian', 'loft']) for (const kind of KINDS) {
    it(`${kind} in ${look} moves, returns to rest exactly, and makes no new objects`, () => {
      const m = build(kind, look);
      const T = 41.3;
      m.tick(T, 0, 0.7, 0, null);
      const rest = poseOf(m.group);
      const size = count(m.group);
      // A show that stops in the middle must leave nothing behind, as when the viewer asks for less motion.
      for (const p of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        m.tick(T, 0, 0.7, 0, p);
        const pose = poseOf(m.group);
        assert.ok(pose.flat().every(Number.isFinite), `a broken number at ${p}`);
        assert.ok(far(rest, pose) > 0.01, `nothing happens at ${p}`);
        m.tick(T, 0, 0.7, 0, null);
        assert.ok(far(rest, poseOf(m.group)) < 1e-9, `it does not return from ${p}`);
      }
      assert.equal(count(m.group), size);
    });

    it(`${kind} in ${look} starts, runs and ends without a jump`, () => {
      const m = build(kind, look);
      const fps = 240;
      const n = Math.round(m.seconds * fps);
      const at = (i) => 41.3 + i / fps;
      const spots = (show, i) => {
        m.tick(at(i), 0, 0.7, 0, show);
        m.group.updateMatrixWorld(true);
        const out = new Map();
        m.group.traverseVisible((o) => { if ((o.isMesh || o.isPoints) && o.material.opacity > 0.05) out.set(o.id, o.localToWorld(new THREE.Vector3(0.3, 0.1, 0))); });
        return out;
      };
      let prev = spots(null, 0);
      for (let i = 1; i <= n + 1; i++) {
        const next = spots(i > n ? null : Math.min(0.99999, i / n), i);
        for (const [id, v] of next) if (prev.has(id)) assert.ok(v.distanceTo(prev.get(id)) < 0.16, `a jump of ${v.distanceTo(prev.get(id)).toFixed(2)} at ${(i / n).toFixed(3)}`);
        prev = next;
      }
    });
  }

  it('shows few extra lights, and none at rest', () => {
    for (const kind of KINDS) {
      const m = build(kind, 'obsidian');
      m.tick(5, 0, 0.7, 0, null);
      const rest = poseOf(m.group).length;
      const peak = Math.max(...Array.from({ length: 60 }, (_, i) => { m.tick(5, 0, 0.7, 0, i / 60); return poseOf(m.group).length; }));
      assert.ok(peak - rest <= 6, `${kind}: ${peak - rest} more draw calls`);
    }
  });

  it('drops the golf ball in the cup, levels the scales, and puts the satellites in a row', () => {
    const golf = build('golf', 'loft');
    const ball = golf.group.children.find((o) => o.position.x === -0.54);
    golf.tick(5, 0, 0.7, 0, 0.53);
    assert.ok(Math.hypot(ball.position.x - 0.34, ball.position.z + 0.24) < 1e-6 && ball.position.y < 0.28);
    golf.tick(5, 0, 0.7, 0, 0.7);
    assert.equal(ball.visible, false);

    const scales = build('scales', 'loft');
    const beam = scales.group.children.find((o) => Math.abs(o.position.y - 2.44) < 1e-9);
    const tilt = (p) => { scales.tick(5, 0, 0.7, 0, p); return beam.rotation.z; };
    assert.ok(tilt(0.15) > 0.3 && tilt(0.31) < -0.25);
    for (const p of [0.5, 0.6, 0.8]) assert.ok(Math.abs(tilt(p)) < 1e-9);

    const orrery = build('orrery', 'loft');
    const center = orrery.group.children.find((o) => Math.abs(o.position.y - 1.88) < 1e-9);
    // The locks start from the course of the rings, so play it from the start.
    for (const t of [3, 47, 1203]) {
      orrery.tick(t, 0, 0.7, 0, null);
      for (let p = 0; p <= 0.5; p += 0.01) orrery.tick(t + p * 3.9, 0, 0.7, 0, p);
      orrery.group.updateMatrixWorld(true);
      const row = center.children.slice(0, 3).map((g) => {
        const sat = g.children.find((o) => o.position.lengthSq() > 0.1);
        const v = center.worldToLocal(sat.getWorldPosition(new THREE.Vector3()));
        return [Math.atan2(v.z, v.x), v.y];
      });
      for (const [a, y] of row) assert.ok(Math.abs(a - row[0][0]) < 1e-6 && Math.abs(y) < 1e-6, `not in a row at ${t}: ${JSON.stringify(row)}`);
    }

    const voice = build('voice', 'obsidian');
    const spire = voice.group.children.find((o) => Math.abs(o.position.y - 1.68) < 1e-9);
    voice.tick(5, 0, 0.7, 0, 0.5);
    for (const ring of spire.children.slice(0, 3)) {
      assert.ok(Math.abs(ring.rotation.x) < 1e-6 && Math.abs(ring.rotation.z) < 1e-6, `voice ring not aligned: ${ring.rotation.x}, ${ring.rotation.z}`);
    }
  });

  it('surges the chart columns in a staggered cascade, lifts the breakout crest, and keeps the trendline connected', () => {
    for (const look of ['obsidian', 'loft']) {
      const chart = build('chart', look);
      // 5 shafts live at y = 0.42 (foot 0.36 + 0.06), 5 trend nodes sit at z = 0.12, 4 trend rods connect them.
      const shafts = chart.group.children.filter((o) => Math.abs(o.position.y - 0.42) < 1e-9 && o.isGroup);
      const nodes = chart.group.children.filter((o) => o.isMesh && Math.abs(o.position.z - 0.12) < 1e-9 && o.geometry.type === 'SphereGeometry');
      const segs = chart.group.children.filter((o) => o.isMesh && o.geometry.type === 'CylinderGeometry');
      const crest = chart.group.children.find((o) => o.isGroup && Math.abs(o.position.x - 0.52) < 1e-9 && o.position.y > 2.4);
      assert.equal(shafts.length, 5, `${look}: expected 5 animated chart columns`);
      assert.equal(nodes.length, 5, `${look}: expected 5 trend nodes`);
      assert.equal(segs.length, 4, `${look}: expected 4 trend segments`);
      assert.ok(crest, `${look}: expected breakout crest`);

      chart.tick(5, 0, 0.7, 0, null);
      const restH = shafts.map((s) => s.scale.y);
      const restCrestY = crest.position.y;

      // Early consolidation dip before breakout
      chart.tick(5, 0, 0.7, 0, 0.12);
      assert.ok(shafts[0].scale.y < restH[0] * 0.9, `${look}: bar 0 did not dip before breakout`);

      // Mid-cascade: bar 0 has already surged ahead of bar 4 relative to rest
      chart.tick(5, 0, 0.7, 0, 0.3);
      assert.ok(shafts[0].scale.y / restH[0] > shafts[4].scale.y / restH[4] + 0.1, `${look}: cascade not staggered`);

      // Peak surge: every bar rises well above rest and the breakout crest climbs cleanly
      chart.tick(5, 0, 0.7, 0, 0.58);
      shafts.forEach((s, i) => assert.ok(s.scale.y > restH[i] * 1.2, `${look}: bar ${i} did not surge`));
      assert.ok(crest.position.y > restCrestY + 0.8, `${look}: breakout crest did not lift`);

      // Articulated trend segments connect consecutive nodes at rest and throughout the surge
      for (const p of [null, 0.12, 0.3, 0.58, 0.85]) {
        chart.tick(5, 0, 0.7, 0, p);
        chart.group.updateMatrixWorld(true);
        for (let i = 0; i < 4; i++) {
          const a = nodes[i].position;
          const b = nodes[i + 1].position;
          const start = segs[i].position;
          const end = new THREE.Vector3(0, 1, 0).applyMatrix4(segs[i].matrix);
          assert.ok(start.distanceTo(a) < 1e-6, `${look} p=${p}: seg ${i} start detached`);
          assert.ok(end.distanceTo(b) < 1e-6, `${look} p=${p}: seg ${i} end detached`);
        }
      }
    }
  });

  it('connects every voice monument finial to its prong and seats each ring bead on its arc', () => {
    /** Split a merged non-indexed BufferGeometry into triangle-connected vertex components. */
    function components(geo) {
      const pos = geo.attributes.position;
      const keyOf = (i) => `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`;
      const triCount = pos.count / 3;
      const parent = Int32Array.from({ length: triCount }, (_, i) => i);
      const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
      const owner = new Map();
      for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
          const key = keyOf(t * 3 + k);
          const prev = owner.get(key);
          if (prev === undefined) owner.set(key, t);
          else parent[find(prev)] = find(t);
        }
      }
      const groups = new Map();
      for (let t = 0; t < triCount; t++) {
        const root = find(t);
        let pts = groups.get(root);
        if (!pts) groups.set(root, (pts = []));
        for (let k = 0; k < 3; k++) {
          const idx = t * 3 + k;
          pts.push(new THREE.Vector3(pos.getX(idx), pos.getY(idx), pos.getZ(idx)));
        }
      }
      return [...groups.values()].map((pts) => {
        const box = new THREE.Box3().setFromPoints(pts);
        return { pts, box, size: box.getSize(new THREE.Vector3()), center: box.getCenter(new THREE.Vector3()) };
      });
    }

    for (const look of ['obsidian', 'loft']) {
      const kit = kitOf(look);
      const voice = monuments.buildMonument('voice', kit, '#48c8f7', new THREE.MeshBasicMaterial(), look === 'loft');
      const metalPedestal = voice.group.children[0].children.find((m) => m.material === kit.mats.metal);
      const upper = components(metalPedestal.geometry).filter((c) => c.box.max.y > 0.65);
      const finials = upper.filter((c) => c.size.y < 0.15);
      const prongs = upper.filter((c) => c.size.y >= 0.35);
      assert.equal(finials.length, 4, `${look}: expected 4 finials`);
      assert.equal(prongs.length, 4, `${look}: expected 4 prongs`);

      for (const finial of finials) {
        const radius = Math.max(finial.size.x, finial.size.y, finial.size.z) / 2;
        const nearest = Math.min(...prongs.flatMap((p) => p.pts.map((v) => v.distanceTo(finial.center))));
        assert.ok(nearest <= radius + 1e-3, `${look}: finial at ${finial.center.toArray().map((n) => n.toFixed(3))} detached from prongs (min dist ${nearest.toFixed(3)} > r=${radius.toFixed(3)})`);
      }
      for (const prong of prongs) {
        // Prong foot meets the central socket (y <= 0.50, radial <= 0.30) rather than hovering over the outer dais.
        const foot = prong.pts.reduce((lo, v) => (v.y < lo.y ? v : lo));
        assert.ok(Math.hypot(foot.x, foot.z) <= 0.30, `${look}: prong foot hovers outside socket at r=${Math.hypot(foot.x, foot.z).toFixed(3)}`);
      }

      const spire = voice.group.children.find((o) => Math.abs(o.position.y - 1.68) < 1e-9);
      for (const ring of spire.children.slice(0, 3)) {
        const metalRing = ring.children[0].children.find((m) => m.material === kit.mats.metal);
        const parts = components(metalRing.geometry);
        const beads = parts.filter((c) => c.size.x < 0.12 && c.size.z < 0.12);
        const arcs = parts.filter((c) => c.size.x >= 0.12 || c.size.z >= 0.12);
        assert.equal(beads.length, 2, `${look}: expected 2 ring beads`);
        assert.equal(arcs.length, 2, `${look}: expected 2 brass arcs`);
        for (const bead of beads) {
          const radius = Math.max(bead.size.x, bead.size.y, bead.size.z) / 2;
          const nearest = Math.min(...arcs.flatMap((a) => a.pts.map((v) => v.distanceTo(bead.center))));
          assert.ok(nearest <= radius, `${look}: ring bead detached from arc (min dist ${nearest.toFixed(3)} > r=${radius.toFixed(3)})`);
        }
      }
    }
  });

  it('spins and lifts the arena jumbotron, surges the cauldron flame, and ignites converging floodlights', () => {
    for (const look of ['obsidian', 'loft']) {
      const arena = build('arena', look);
      const jumbotron = arena.group.children.find((o) => o.isGroup && Math.abs(o.position.y - 1.62) < 1e-9);
      const flame = arena.group.children.find((o) => o.isGroup && Math.abs(o.position.y - 2.76) < 1e-9);
      assert.ok(jumbotron, `${look}: expected suspended jumbotron group`);
      assert.ok(flame, `${look}: expected ignition cauldron flame group`);

      arena.tick(5, 0, 0.7, 0, null);
      const restJumboY = jumbotron.position.y;
      const restFlameY = flame.position.y;
      const restFlameScale = flame.scale.y;

      // Early charge dip before ignition
      arena.tick(5, 0, 0.7, 0, 0.17);
      assert.ok(jumbotron.position.y < restJumboY - 0.04, `${look}: jumbotron did not dip to charge`);
      assert.ok(flame.position.y < restFlameY - 0.02, `${look}: cauldron flame did not compress to charge`);

      // Peak ignition: jumbotron elevates, cauldron flame surges & flares, converging floodlights illuminate
      arena.tick(5, 0, 0.7, 0, 0.48);
      assert.ok(jumbotron.position.y > restJumboY + 0.1, `${look}: jumbotron did not lift during ignition`);
      assert.ok(flame.position.y > restFlameY + 0.25, `${look}: cauldron flame did not surge skyward`);
      assert.ok(flame.scale.y > restFlameScale + 0.3, `${look}: cauldron flame did not flare`);

      const visibleBeams = arena.group.children.filter((o) => o.isMesh && o.visible && o.renderOrder === 4);
      assert.ok(visibleBeams.length >= 2, `${look}: expected converging floodlights and ignition ripples active at peak`);

      // Clean reset when celebration finishes
      arena.tick(5, 0, 0.7, 0, null);
      assert.ok(Math.abs(jumbotron.position.y - restJumboY) < 1e-9, `${look}: jumbotron did not reset`);
      assert.ok(Math.abs(flame.position.y - restFlameY) < 1e-9, `${look}: cauldron flame did not reset`);
    }
  });

  it('overdrives the music tube amp, strums all 6 guitar strings in sequence, lifts the guitar, and resets cleanly', () => {
    for (const look of ['obsidian', 'loft']) {
      const music = build('music', look);
      const tubes = music.group.children.find((o) => o.isGroup && Math.abs(o.position.z + 0.28) < 1e-9 && o.children.length === 4);
      const guitar = music.group.children.find((o) => o.isGroup && Math.abs(o.position.y - 0.54) < 1e-9);
      const wave = music.group.children.find((o) => o.isGroup && Math.abs(o.position.y - 1.92) < 1e-9);
      assert.ok(tubes, `${look}: expected 4-tube amplifier filament group`);
      assert.ok(guitar, `${look}: expected guitar sculpture group`);
      assert.ok(wave, `${look}: expected harmonic soundwave ring group`);

      const strings = guitar.children.filter((o) => o.isMesh && o.geometry.type === 'CylinderGeometry');
      assert.equal(strings.length, 6, `${look}: expected 6 individual animated guitar strings`);

      music.tick(5, 0, 0.7, 0, null);
      const restGuitarY = guitar.position.y;
      const restTubeScale = tubes.children[0].scale.y;
      const restStringXs = strings.map((s) => s.position.x);

      // Early tube overdrive warm-up & pre-strum windup
      music.tick(5, 0, 0.7, 0, 0.16);
      assert.ok(tubes.children[0].scale.y > restTubeScale + 0.2, `${look}: vacuum tubes did not surge during overdrive`);
      assert.ok(guitar.position.y < restGuitarY - 0.01, `${look}: guitar did not dip for strum windup`);

      // Staggered chord strum: at p = 0.24 low string (0) is already plucked while high string (5) is still at rest
      music.tick(5, 0, 0.7, 0, 0.24);
      assert.ok(strings[0].scale.x > 1.2, `${look}: low E string did not pluck early in strum`);
      assert.ok(Math.abs(strings[5].position.x - restStringXs[5]) < 1e-9 && strings[5].scale.x === 1, `${look}: high E string plucked too early`);

      // Peak encore: all 6 strings vibrating, guitar lifted & bowed, soundwave hoops & stage ripple active
      music.tick(5, 0, 0.7, 0, 0.45);
      strings.forEach((s, i) => assert.ok(s.scale.x > 1.15, `${look}: string ${i} not vibrating at encore peak`));
      assert.ok(guitar.position.y > restGuitarY + 0.12, `${look}: guitar did not lift for encore bow`);
      const visibleLights = music.group.children.filter((o) => (o.isMesh || o.isPoints) && o.visible && o.renderOrder === 4);
      assert.ok(visibleLights.length >= 3, `${look}: expected soundwave hoops, tube flares, and stage ripple active at peak`);

      // Clean reset when celebration finishes
      music.tick(5, 0, 0.7, 0, null);
      assert.ok(Math.abs(guitar.position.y - restGuitarY) < 1e-9, `${look}: guitar did not reset`);
      assert.ok(Math.abs(tubes.children[0].scale.y - restTubeScale) < 1e-9, `${look}: tubes did not reset`);
      strings.forEach((s, i) => {
        assert.ok(Math.abs(s.position.x - restStringXs[i]) < 1e-9, `${look}: string ${i} x did not reset`);
        assert.equal(s.scale.x, 1, `${look}: string ${i} scale did not reset`);
      });
    }
  });
});
