import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let vite;
let layoutMod;
let idleMod;
let gongMod;

before(async () => {
  vite = await createServer({
    root: webRoot,
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
  });
  layoutMod = await vite.ssrLoadModule('/src/scene/layout.ts');
  idleMod = await vite.ssrLoadModule('/src/scene/idle.ts');
  gongMod = await vite.ssrLoadModule('/src/scene/gong.ts');
});

after(async () => {
  await vite?.close();
});

function makeCompany({ campus, outerCount, gmAgents }) {
  const wings = [];
  if (gmAgents > 0) {
    wings.push({
      name: 'acme-gm',
      kind: 'gm',
      agents: Array.from({ length: gmAgents }, (_, i) => ({
        key: `acme-gm/gm${i}`,
        role: i === 0 ? 'gm' : `gm_${i}`,
        project: 'acme-gm',
      })),
    });
  }
  const kinds = ['coding', 'ops', 'marketing', 'support', 'advisory'];
  for (let i = 0; i < outerCount; i++) {
    const name = `acme-w${i}`;
    wings.push({
      name,
      kind: kinds[i % kinds.length],
      agents: [
        { key: `${name}/lead`, role: 'lead', project: name },
        { key: `${name}/eng`, role: 'eng', project: name },
      ],
    });
  }
  const primary = { name: 'Acme', index: 0, emblem: 'beacon', atrium: 'beacon', wings, gates: [], running: 0 };
  const companies = campus
    ? [
        primary,
        {
          name: 'Peer',
          index: 1,
          emblem: 'beacon',
          atrium: 'beacon',
          wings: [
            {
              name: 'peer-app',
              kind: 'coding',
              agents: [{ key: 'peer-app/eng', role: 'eng', project: 'peer-app' }],
            },
          ],
          gates: [],
          running: 0,
        },
      ]
    : [primary];
  return { campus, companies };
}

function distPointToSeg2D(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-9) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function minDistPolylineToPoint(pts, px, pz) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distPointToSeg2D(px, pz, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z);
    if (d < best) best = d;
  }
  return best;
}

function spotPolyline(spot) {
  return [spot.pos, ...spot.exit];
}

function checkDeckCorridors(layout, company, label) {
  const deck = layout.decks[0];
  const group = company.companies[0];
  const pad = layout.pads[0];

  if (!deck.atrium) return;

  const pods = deck.atrium.pods;
  const namedPaths = [];

  for (let i = 0; i < deck.wings.length; i++) {
    const w = deck.wings[i];
    const kind = group.wings[i].kind;
    for (const st of w.stations) {
      namedPaths.push({ name: `station:${st.key}:spot`, pts: spotPolyline(st.spot), ownPod: null });
      namedPaths.push({ name: `station:${st.key}:visit`, pts: spotPolyline(st.visit), ownPod: null });
      st.overflow.forEach((ov, k) => {
        namedPaths.push({ name: `station:${st.key}:overflow:${k}`, pts: spotPolyline(ov), ownPod: null });
      });
    }
    for (const idle of idleMod.wingSpots(w, kind)) {
      namedPaths.push({ name: `idle:${idle.id}`, pts: spotPolyline(idle.spot), ownPod: null });
    }
  }

  for (const idle of idleMod.deckSpots(deck)) {
    // Exclude a huddle pod's own seat exit when checking against that exact same pod.
    let ownPod = null;
    if (idle.zone === 'atrium') {
      ownPod = pods.find((p) => p.spots.includes(idle.spot)) ?? null;
    }
    namedPaths.push({ name: `deckIdle:${idle.id}`, pts: spotPolyline(idle.spot), ownPod });
  }

  if (pad) {
    pad.rail.forEach((sp, k) => {
      namedPaths.push({ name: `pad:${k}`, pts: spotPolyline(sp), ownPod: null });
    });
  }

  // Bridge / lounge entrance radial corridor.
  const inward = layout.campus ? deck.theta + Math.PI : 0;
  namedPaths.push({
    name: 'inward-bridge',
    pts: [
      layoutMod.polar(inward, deck.ring.r).add(deck.origin),
      layoutMod.polar(inward, deck.inner + 1.5).add(deck.origin),
    ],
    ownPod: null,
  });

  // Verify every walk corridor stays strictly outside every atrium pod obstacle footprint.
  for (const pod of pods) {
    const center = layoutMod.polar(pod.theta, pod.r).add(deck.origin);
    const minReq = pod.kind === 'huddle' ? layoutMod.HUDDLE_CLEAR - 0.01 : layoutMod.PLANTER_CLEAR - 0.01;
    for (const { name, pts, ownPod } of namedPaths) {
      if (ownPod === pod) continue;
      const d = minDistPolylineToPoint(pts, center.x, center.z);
      assert.ok(
        d >= minReq,
        `[${label}] ${name} passes ${d.toFixed(3)}m from ${pod.kind} at theta=${pod.theta.toFixed(2)} r=${pod.r.toFixed(2)} (min ${minReq.toFixed(2)}m)`,
      );
    }
  }

  // Also verify full shortcut(route(from, to)) paths from every desk and garden idle spot to the lounge/bridge.
  const hubSpot = layout.lounge.spots[0];
  const deckLoungeSpot = deck.lounge.spots[0];
  const targets = [hubSpot, ...(deckLoungeSpot ? [deckLoungeSpot] : [])];
  for (const w of deck.wings) {
    for (const st of w.stations) {
      for (const target of targets) {
        const path = layoutMod.shortcut(layoutMod.route(st.spot, target));
        for (const pod of pods) {
          const center = layoutMod.polar(pod.theta, pod.r).add(deck.origin);
          const minReq = pod.kind === 'huddle' ? layoutMod.HUDDLE_CLEAR - 0.01 : layoutMod.PLANTER_CLEAR - 0.01;
          const d = minDistPolylineToPoint(path, center.x, center.z);
          assert.ok(
            d >= minReq,
            `[${label}] routed path from ${st.key} passes ${d.toFixed(3)}m from ${pod.kind} (min ${minReq.toFixed(2)}m)`,
          );
        }
      }
    }
  }

  // Verify pods do not overlap each other. `atrium.test.mjs` checks the real floor of each piece.
  for (let i = 0; i < pods.length; i++) {
    const ci = layoutMod.polar(pods[i].theta, pods[i].r).add(deck.origin);
    for (let j = i + 1; j < pods.length; j++) {
      const cj = layoutMod.polar(pods[j].theta, pods[j].r).add(deck.origin);
      const minGap = pods[i].kind === 'huddle' && pods[j].kind === 'huddle' ? 2.45 : pods[i].kind === 'planter' && pods[j].kind === 'planter' ? 1.3 : 1.95;
      const dist = ci.distanceTo(cj);
      assert.ok(dist >= minGap, `[${label}] pods ${i} (${pods[i].kind}) & ${j} (${pods[j].kind}) overlap: ${dist.toFixed(3)}m < ${minGap}m`);
    }
  }
}

describe('3D HQ courtyard GM + mid-ring atrium layout', () => {
  it('keeps all walk corridors clear of atrium pods across 1-8 outer wings (campus & single, 0/1/2 GM agents)', () => {
    for (const campus of [true, false]) {
      for (const gmAgents of [0, 1, 2]) {
        for (let outerCount = 1; outerCount <= 8; outerCount++) {
          const company = makeCompany({ campus, outerCount, gmAgents });
          const layout = layoutMod.buildLayout(company, 0.12);
          const label = `${campus ? 'campus' : 'single'} outer=${outerCount} gm=${gmAgents}`;
          checkDeckCorridors(layout, company, label);
        }
      }
    }
  });

  it('keeps GM idle spot clear of command table and spaces multi-agent GM tables without overlap', () => {
    for (const campus of [true, false]) {
      for (const gmAgents of [1, 2, 3]) {
        const company = makeCompany({ campus, outerCount: 5, gmAgents });
        const layout = layoutMod.buildLayout(company, 0.12);
        const gm = layout.decks[0].gm;
        assert.ok(gm, 'expected GM courtyard island');

        // 1. GM props idle spot must be well clear of table front edge (seatZ - 1.295 = gm.inner + 0.365).
        const propsSpot = idleMod.wingSpots(gm, 'gm').find((s) => s.id.startsWith('props:'));
        assert.ok(propsSpot, 'expected GM props idle spot');
        const localPos = propsSpot.spot.pos.clone().sub(gm.origin);
        const spotR = Math.hypot(localPos.x, localPos.z);
        const tableFrontR = gm.inner + 0.365;
        const clearance = tableFrontR - spotR;
        assert.ok(
          clearance >= 0.5,
          `${campus ? 'campus' : 'single'} gmAgents=${gmAgents}: GM idle spot only ${clearance.toFixed(3)}m from table edge`,
        );

        // 2. Adjacent GM command tables (2.25m obsidian brass rim width) must not overlap.
        const sorted = [...gm.stations].sort((a, b) => a.local.x - b.local.x);
        for (let i = 0; i < sorted.length - 1; i++) {
          const dx = sorted[i + 1].local.x - sorted[i].local.x;
          assert.ok(
            dx >= 2.38,
            `${campus ? 'campus' : 'single'} gmAgents=${gmAgents}: GM tables spaced only ${dx.toFixed(3)}m (< 2.38m)`,
          );
        }
      }
    }
  });

  it('preserves cozy small decks without atrium and populates large decks with huddles + planters', () => {
    // Small 3-wing deck without GM: unchanged cozy layout, no atrium.
    const small = layoutMod.buildLayout(makeCompany({ campus: true, outerCount: 3, gmAgents: 0 }), 0.12);
    assert.equal(small.decks[0].gm, null);
    assert.equal(small.decks[0].atrium, null);
    assert.equal(small.decks[0].inner, 3.75);

    // 6-wing deck WITH GM (5 outer + 1 GM island): atrium populated with huddles & planters.
    const largeWithGm = layoutMod.buildLayout(makeCompany({ campus: true, outerCount: 5, gmAgents: 1 }), 0.12);
    assert.ok(largeWithGm.decks[0].gm);
    assert.ok(largeWithGm.decks[0].atrium);
    const huddlesGm = largeWithGm.decks[0].atrium.pods.filter((p) => p.kind === 'huddle').length;
    const plantersGm = largeWithGm.decks[0].atrium.pods.filter((p) => p.kind === 'planter').length;
    assert.ok(huddlesGm >= 2, `expected >= 2 huddles on 5+GM deck, got ${huddlesGm}`);
    assert.ok(plantersGm >= 1, `expected >= 1 planter on 5+GM deck, got ${plantersGm}`);

    // 6-wing deck WITHOUT GM: atrium populated with huddles & planters.
    const largeNoGm = layoutMod.buildLayout(makeCompany({ campus: true, outerCount: 6, gmAgents: 0 }), 0.12);
    assert.equal(largeNoGm.decks[0].gm, null);
    assert.ok(largeNoGm.decks[0].atrium);
    const huddlesNoGm = largeNoGm.decks[0].atrium.pods.filter((p) => p.kind === 'huddle').length;
    const plantersNoGm = largeNoGm.decks[0].atrium.pods.filter((p) => p.kind === 'planter').length;
    assert.ok(huddlesNoGm >= 2, `expected >= 2 huddles on 6-no-GM deck, got ${huddlesNoGm}`);
    assert.ok(plantersNoGm >= 1, `expected >= 1 planter on 6-no-GM deck, got ${plantersNoGm}`);
  });

  /** Each large deck, with a list of spots: one for each place that people walk from. */
  function* courts() {
    for (const campus of [true, false]) for (const gmAgents of [0, 1, 2, 3]) for (let outerCount = 1; outerCount <= 8; outerCount++) {
      const company = makeCompany({ campus, outerCount, gmAgents });
      const layout = layoutMod.buildLayout(company, 0.12);
      const deck = layout.decks[0];
      if (!deck.atrium) continue;
      const kinds = company.companies[0].wings.map((w) => w.kind);
      const outer = deck.wings.flatMap((w, i) => (w.courtyard ? [] : [
        ...w.stations.map((st) => [st.key, st.spot]), ...idleMod.wingSpots(w, kinds[i]).filter((s) => s.zone === 'props').map((s) => [s.id, s.spot]),
      ]));
      // On a single deck the lounge is in front, on the way to the plaza. On a campus all of these lie outside the promenade.
      if (campus) outer.push(...idleMod.deckSpots(deck).filter((s) => s.zone === 'garden' || s.zone === 'pocket').map((s) => [s.id, s.spot]), ['pad', layout.pads[0].rail[0]]);
      yield { label: `${campus ? 'campus' : 'single'} outer=${outerCount} gm=${gmAgents}`, campus, layout, deck, outer };
    }
  }

  /** Points each 0.1 m along a path, as an angle and a radius on the deck. */
  function samples(deck, path) {
    return path.slice(1).flatMap((b, i) => {
      const a = path[i];
      const n = Math.max(1, Math.ceil(a.distanceTo(b) / 0.1));
      return Array.from({ length: n + 1 }, (_, k) => {
        const p = a.clone().lerp(b, k / n).sub(deck.origin);
        return { a: Math.atan2(p.x, p.z), r: Math.hypot(p.x, p.z) };
      });
    });
  }
  const turn = (a) => Math.atan2(Math.sin(a), Math.cos(a));

  it('has two or three crossings, and none of them near the command island', () => {
    let count = 0;
    for (const { label, campus, deck } of courts()) {
      count++;
      const { crossings } = deck.ring.promenade;
      assert.equal(crossings.length, campus ? 3 : 2, label);
      const [a, b] = crossings.slice(-2).map((c) => turn(c - (deck.theta)));
      assert.ok(Math.abs(a + b) < 1e-6, `${label}: the side crossings do not balance`);
      if (!deck.gm) continue;
      for (const c of crossings) assert.ok(Math.abs(turn(c - deck.gm.theta)) > deck.gm.span / 2 + 0.2, `${label}: a crossing touches the command island`);
      for (const st of deck.gm.stations) for (const s of st.overflow) {
        const r = Math.hypot(s.pos.x - deck.origin.x, s.pos.z - deck.origin.z);
        assert.ok(deck.ring.promenade.r - r >= 0.8, `${label}: a fold-out seat stands on the promenade`);
      }
    }
    assert.ok(count >= 40, `only ${count} large decks`);
  });

  it('walks over the court only on the crossings, and never through the command island or the lounge', () => {
    for (const { label, campus, layout, deck, outer } of courts()) {
      const { r: P, crossings } = deck.ring.promenade;
      const targets = [...outer, ['hub', layout.lounge.spots[0]]];
      if (campus) targets.push(['peer', layout.decks[1].wings[0].stations[0].spot]);
      for (const [from, a] of outer) for (const [to, b] of targets) for (const path of [layoutMod.shortcut(layoutMod.route(a, b)), layoutMod.shortcut(layoutMod.route(b, a))]) {
        for (const p of samples(deck, path)) {
          if (p.r > deck.ring.r + 0.1 && p.r < P - 0.1) {
            // The lounge of a single deck is in the front opening itself.
            const open = crossings.some((c) => Math.cos(p.a - c) > 0 && Math.abs(Math.sin(p.a - c)) * p.r < 0.05) || (!campus && to === 'hub' && Math.abs(p.a) < 0.3);
            assert.ok(open, `${label}: ${from} to ${to} crosses the court at ${p.a.toFixed(2)}, ${p.r.toFixed(2)}`);
          }
          if (!campus && to !== 'hub' && p.r > P - 0.1 && p.r < deck.inner) assert.ok(Math.abs(p.a) > 0.44, `${label}: ${from} to ${to} goes through the lounge`);
        }
      }
    }
  });

  it('takes the promenade between two neighbours, and ends each way out at the plaza', () => {
    for (const { label, deck, outer } of courts()) {
      const doors = deck.wings.filter((w) => !w.courtyard);
      for (let i = 1; i < doors.length; i++) {
        const path = layoutMod.route(doors[i - 1].stations[0].spot, doors[i].stations[0].spot);
        const low = Math.min(...samples(deck, path).map((p) => p.r));
        assert.ok(low > deck.ring.promenade.r - 0.05, `${label}: neighbours meet through the plaza`);
      }
      for (const [id, s] of outer) {
        const end = s.exit[s.exit.length - 1].clone().sub(deck.origin);
        assert.ok(Math.abs(Math.hypot(end.x, end.z) - deck.ring.r) < 1e-6, `${label}: ${id} does not reach the plaza`);
      }
    }
  });

  it('keeps straight ways on a small deck', () => {
    for (const outerCount of [1, 2, 3, 4]) {
      const deck = layoutMod.buildLayout(makeCompany({ campus: true, outerCount, gmAgents: 0 }), 0.12).decks[0];
      assert.equal(deck.ring.promenade, undefined);
      for (const w of deck.wings) {
        assert.equal(w.toRing.length, 1);
        assert.ok(w.toRing[0].distanceTo(layoutMod.polar(w.theta, deck.ring.r).add(deck.origin)) < 1e-9);
      }
    }
  });

  it('leaves room for the gong on a single deck with a court', () => {
    for (const { label, campus, layout } of courts()) {
      if (campus) continue;
      const g = gongMod.gongPlace(layout);
      assert.ok(g.clearance >= 0.3 && g.scale === 1, `${label}: the gong has ${g.clearance.toFixed(2)} to the ${g.nearest}`);
    }
  });
});
