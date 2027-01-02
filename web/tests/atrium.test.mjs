import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = 0.1;

let vite, emblem, model, layout, atrium, batch, grounds;

before(async () => {
  vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  emblem = await vite.ssrLoadModule('/src/model/emblem.ts');
  model = await vite.ssrLoadModule('/src/model/company.ts');
  layout = await vite.ssrLoadModule('/src/scene/layout.ts');
  atrium = await vite.ssrLoadModule('/src/scene/atrium.ts');
  batch = await vite.ssrLoadModule('/src/scene/batch.ts');
  grounds = await vite.ssrLoadModule('/src/scene/grounds.ts');
});

after(async () => { await vite?.close(); });

const project = (company, name, kind) => ({
  name, company, kind, stage_goal: '', roles: { eng: {}, qa: {} }, running: [], tasks_by_status: {}, bands: {}, machine: {}, recent_runs: [], last_tick: null, pending_learnings: 0,
});

/** A company with `outer` departments, a command island if `gm`, and a small neighbour if `campus`. */
function build({ name = 'Acme', outer = 5, gm = true, campus = true, branding } = {}) {
  const projects = Array.from({ length: outer }, (_, i) => project(name, `w${i}`, ['coding', 'ops', 'marketing'][i % 3]));
  if (gm) projects.push({ ...project(name, 'gm', 'gm'), roles: { gm: {} } });
  if (campus) projects.push(project('Peer', 'peer', 'coding'));
  return model.buildCompany({ ts: '2026-01-01 00:00:00', workspace: 'ws', projects, recent_runs: [], gates: 0, cooling: [], budget: null, last_tick: null, over_budget: [], branding });
}

const kitOf = (name) => ({ spec: { name, glowGain: name === 'loft' ? 1.15 : 2.1 } });

describe('the look of a company', () => {
  it('reads the emblem from the name, and an explicit one goes first', () => {
    assert.equal(emblem.emblemOf('Fairway Club'), 'golf');
    assert.equal(emblem.emblemOf('Fairway Club', ' Scales '), 'scales');
    assert.equal(emblem.emblemOf('Fairway Club', 'castle'), 'golf');
    assert.equal(emblem.emblemOf('Acme', null), 'beacon');
    assert.equal(emblem.emblemOf('Acme', 'voice'), 'voice');
    assert.equal(emblem.emblemOf('Acme', 'arena'), 'arena');
    for (const name of [
      'Guitar Synth', 'Velvet Chord', 'Fretboard Lab', 'Melody Works', 'Tempo Vinyl',
      'Rhythm Groove', 'Harmony Tuner', 'Strum Craft', 'Octave Riff', 'Metronome Co',
    ]) {
      assert.equal(emblem.emblemOf(name), 'music', name);
    }
    for (const name of [
      'Voice Lab', 'Speech Engine', 'Audio Works', 'Language Cloud', 'Lingua Hub',
      'Acoustic Systems', 'Sound Craft', 'Translate Co', 'Podcast House', 'Fluency Path',
    ]) {
      assert.equal(emblem.emblemOf(name), 'voice', name);
    }
    for (const name of [
      'Summit Capital', 'Alpha Quant', 'North Equity', 'Market Ticker', 'Trade Desk', 'Treasury Hub', 'Portfolio Works',
    ]) {
      assert.equal(emblem.emblemOf(name), 'chart', name);
    }
    for (const name of [
      'Apex Arena', 'Metro Stadium', 'Pulse Sports', 'Premier League', 'Matchday Live',
      'Live Scoreboard', 'Pro Esports', 'Champion Hub', 'Varsity Athletics', 'Playoff Central', 'Grand Coliseum',
    ]) {
      assert.equal(emblem.emblemOf(name), 'arena', name);
    }
  });

  it('gives each emblem a courtyard, and the plain one to those without their own', () => {
    for (const kind of emblem.EMBLEMS) assert.equal(emblem.atriumOf(kind), emblem.ATRIUMS.includes(kind) ? kind : 'beacon');
    assert.equal(emblem.atriumOf('golf', 'orrery'), 'orrery');
    assert.equal(emblem.atriumOf('golf', 'nothing'), 'golf');
  });

  it('takes the override from the snapshot by company slug, and works without one', () => {
    const look = (o) => { const { emblem: e, atrium: a } = build(o).companies[0]; return [e, a]; };
    assert.deepEqual(look({ name: 'Acme Works' }), ['beacon', 'beacon']);
    assert.deepEqual(look({ name: 'Acme Works', branding: { 'acme-works': { emblem: 'golf' } } }), ['golf', 'golf']);
    assert.deepEqual(look({ name: 'Acme Works', branding: { 'acme-works': { emblem: 'golf', atrium: 'scales' } } }), ['golf', 'scales']);
    assert.deepEqual(look({ name: 'Acme Works', branding: { other: { emblem: 'golf' } } }), ['beacon', 'beacon']);
  });

  it('builds the floor again when the look changes', () => {
    const key = (branding) => layout.layoutKey(build({ branding }));
    const keys = [key(), key({ acme: { emblem: 'golf' } }), key({ acme: { atrium: 'golf' } })];
    assert.equal(new Set(keys).size, 3);
    assert.equal(key(), key({}));
  });
});

/** All ways that people walk over the courtyard, near the middle of the deck. */
function ways(deck, pads) {
  const spots = [
    ...deck.wings.flatMap((w) => w.stations.flatMap((s) => [s.spot, s.visit, ...s.overflow])),
    ...deck.lounge.spots, ...deck.atrium.pods.flatMap((p) => p.spots), ...pads[0].rail,
  ];
  return spots.map((s) => [s.pos, ...s.exit].map((p) => p.clone().sub(deck.origin).setY(0)));
}

function distance(p, [a, b]) {
  const d = b.clone().sub(a);
  const t = Math.max(0, Math.min(1, d.lengthSq() ? p.clone().sub(a).dot(d) / d.lengthSq() : 0));
  return p.distanceTo(a.clone().addScaledVector(d, t));
}

const nearest = (p, lines) => Math.min(...lines.flatMap((l) => l.slice(1).map((q, i) => distance(p, [l[i], q]))));

describe('the courtyard themes', () => {
  const decks = [];
  before(() => {
    for (const campus of [true, false]) for (const gm of [true, false]) for (let outer = 1; outer <= 8; outer++) {
      const plan = layout.buildLayout(build({ outer, gm, campus }), PLATFORM);
      if (plan.decks[0].atrium) decks.push({ label: `campus=${campus} gm=${gm} outer=${outer}`, deck: plan.decks[0], pads: plan.pads });
    }
    assert.ok(decks.length >= 20);
  });

  /** The round floors below all pieces and trees of a court. */
  const floors = (a) => [
    ...a.pods.map((p, i) => ({ name: `${p.kind} ${i}`, kind: p.kind, discs: layout.footprint(p) })),
    ...a.trees.map((t, i) => ({ name: `tree ${i}`, kind: 'tree', discs: [{ at: layout.polar(t.theta, t.r), r: t.room }] })),
  ];

  it('keeps the pieces, the trees and the posts off every path', () => {
    for (const { label, deck, pads } of decks) {
      const lines = ways(deck, pads);
      for (const { name, kind, discs } of floors(deck.atrium)) {
        // The seats of a huddle are inside it, and `layout.test.mjs` checks the paths of all others.
        if (kind === 'huddle') continue;
        for (const { at, r } of discs) {
          const d = nearest(at, lines);
          assert.ok(d >= r + layout.WALKER - 1e-6, `${label}: a path is ${d.toFixed(2)} from ${name} with radius ${r.toFixed(2)}`);
        }
      }
      assert.equal(deck.atrium.posts.length % 2, 0);
      for (const post of deck.atrium.posts) {
        const d = nearest(layout.toWorld(post.theta, post.x, post.r), lines);
        assert.ok(d >= layout.POST_RADIUS + layout.WALKER - 1e-6, `${label}: a path is ${d.toFixed(2)} from a post`);
      }
    }
  });

  it('keeps the pieces apart, and between the plaza and the promenade', () => {
    for (const { label, deck } of decks) {
      const list = floors(deck.atrium);
      list.forEach((p, i) => {
        for (const { at, r } of p.discs) {
          assert.ok(at.length() + r <= deck.atrium.promenade.r - layout.PROMENADE.half + 1e-6, `${label}: ${p.name} reaches into the promenade`);
          assert.ok(at.length() - r >= deck.ring.r + 0.45, `${label}: ${p.name} reaches into the plaza`);
          for (const q of list.slice(i + 1)) for (const o of q.discs) {
            const gap = at.distanceTo(o.at) - r - o.r;
            assert.ok(gap >= 0, `${label}: ${p.name} and ${q.name} overlap by ${(-gap).toFixed(2)}`);
          }
        }
      });
    }
  });

  it('gives a large court a long piece, two huddles and two to four trees', () => {
    for (const { label, deck, pads } of decks) {
      const { pods, trees, walkways } = deck.atrium;
      assert.equal(walkways.length, 2, label);
      assert.ok(trees.length <= 4, label);
      if (pads.length < 2) continue;
      const count = (kind) => pods.filter((p) => p.kind === kind).length;
      assert.equal(count('feature'), 1, label);
      assert.ok(count('huddle') >= 2 && count('planter') >= 1, label);
      assert.ok(trees.length >= 2, `${label}: ${trees.length} trees`);
    }
  });

  it('keeps the trees out of the view of the monument, the command table and the signs', () => {
    for (const { label, deck, pads } of decks) {
      if (pads.length < 2) continue;
      // The camera of `World.shotOf` for a company.
      const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
      const azimuth = -0.36 + Math.max(-0.95, Math.min(0.95, wrap(deck.theta + Math.PI + 0.36)));
      const eye = layout.polar(azimuth, Math.sin(0.92) * deck.radius * 3.35).add(layout.polar(deck.theta, 0.6)).setY(Math.cos(0.92) * deck.radius * 3.35);
      const targets = [
        ['monument', layout.polar(0, 0, 0.4)],
        ...(deck.gm ? [['command table', layout.polar(deck.gm.theta, deck.gm.outer - 1.4, 0.7)]] : []),
        ...deck.wings.filter((w) => !w.courtyard).map((w) => [w.name, layout.polar(w.theta, w.inner + 0.7, 0.12)]),
      ];
      for (const [what, at] of targets) for (const t of deck.atrium.trees) for (const y of [0.4, 0.8, 1.2]) {
        const crown = layout.polar(t.theta, t.r, y);
        const ray = at.clone().sub(eye);
        const k = Math.min(1, crown.clone().sub(eye).dot(ray) / ray.lengthSq());
        const d = crown.distanceTo(eye.clone().addScaledVector(ray, k));
        assert.ok(d > 0.4, `${label}: a tree hides the ${what} (${d.toFixed(2)})`);
      }
    }
  });

  it('is flat on every path and low everywhere, in both looks', () => {
    for (const theme of emblem.ATRIUMS) for (const look of ['loft', 'obsidian']) for (const { label, deck, pads } of decks) {
      const b = new batch.Batch();
      const d = { ...deck, atriumTheme: theme };
      atrium.atriumScenery(b, kitOf(look), d, '#48c8f7', 17, pads.length > 1 ? d.theta + Math.PI : 0);
      const name = `${theme} ${look} ${label}`;
      const solid = [
        ...d.atrium.pods.flatMap((p) => layout.footprint(p).map(({ at, r }) => ({ at, r: p.kind === 'planter' ? Math.max(r, layout.PLANTER_CLEAR - 0.1) : r, top: 1.06 }))),
        // The leaves of a low plant may lean out a little more than its floor.
        ...d.atrium.trees.map((t) => ({ at: layout.polar(t.theta, t.r), r: t.room + 0.12, top: theme === 'golf' ? 1.5 : 1.06 })),
        ...d.atrium.posts.map((p) => ({ at: layout.toWorld(p.theta, p.x, p.r), r: layout.POST_RADIUS + 0.03, top: 1.06 })),
      ];
      let facing = 0;
      for (const geo of b.geometries().values()) {
        const pos = geo.attributes.position;
        const at = (i) => [pos.getX(i), pos.getY(i), pos.getZ(i)];
        for (let i = 0; i < pos.count; i++) {
          const [x, y, z] = at(i);
          if (!Number.isFinite(x + y + z)) assert.fail(`${name}: a broken vertex`);
          // A seat may stand out past the round carpet, and the leaves of the plain planter lean over its edge.
          if (y >= grounds.WAVE_Y && !solid.some((s) => y < s.top && Math.hypot(x - s.at.x, z - s.at.z) <= s.r + 0.1)) assert.fail(`${name}: ${y.toFixed(3)} high at ${x.toFixed(2)}, ${z.toFixed(2)}`);
        }
        for (let i = 0; i < pos.count; i += 3) {
          const [[ax, , az], [bx, , bz], [cx, , cz]] = [at(i), at(i + 1), at(i + 2)];
          facing += ((bz - az) * (cx - ax) - (bx - ax) * (cz - az)) / 2;
        }
      }
      // Closed shapes add nothing to this sum. A floor that faces down takes its area away, and nobody would see it.
      const court = Math.PI * ((d.inner - 0.6) ** 2 - (d.ring.r + 0.9) ** 2);
      if (theme !== 'beacon') assert.ok(facing > court * 0.7, `${name}: only ${facing.toFixed(0)} of ${court.toFixed(0)} square meters face up`);
    }
  });

  it('puts the brass of the light wave only where the theme has brass', () => {
    const { deck } = decks[0];
    const count = (theme) => atrium.atriumInlays({ ...deck, atriumTheme: theme }, 0).length;
    assert.equal(count('golf'), 0);
    for (const theme of ['scales', 'orrery', 'music', 'chart', 'voice', 'arena', 'beacon']) assert.ok(count(theme) > 0);
    assert.equal(atrium.atriumInlays({ ...deck, atrium: null }, 0).length, 0);
  });
});
