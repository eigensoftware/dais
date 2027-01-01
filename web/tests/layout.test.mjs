import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let vite;
let layoutMod;
let idleMod;

before(async () => {
  vite = await createServer({
    root: webRoot,
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
  });
  layoutMod = await vite.ssrLoadModule('/src/scene/layout.ts');
  idleMod = await vite.ssrLoadModule('/src/scene/idle.ts');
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

  // Verify pods do not overlap each other.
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
});
