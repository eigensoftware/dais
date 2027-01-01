import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let vite;
let Founder;
let THEMES;

before(async () => {
  vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  ({ Founder } = await vite.ssrLoadModule('/src/scene/founder.ts'));
  ({ THEMES } = await vite.ssrLoadModule('/src/scene/themes.ts'));
});

after(async () => { await vite?.close(); });

/** Minimal headless Kit matching the materials and glow helper used by Founder & Character. */
function fakeKit(themeName) {
  const spec = THEMES[themeName];
  const loft = themeName === 'loft';
  const std = (o) => new THREE.MeshStandardMaterial({ vertexColors: true, ...o });
  return {
    spec,
    blob: null,
    halo: null,
    beam: null,
    mats: {
      matte: std({ roughness: 0.9 }),
      satin: std({ roughness: loft ? 0.6 : 0.42, metalness: loft ? 0 : 0.15 }),
      metal: std({ roughness: loft ? 0.28 : 0.34, metalness: 1 }),
      gloss: std({ roughness: 0.36, metalness: 0.2 }),
      wood: std({ roughness: 0.62 }),
      fabric: std({ roughness: 1 }),
      skin: std({ roughness: 0.78 }),
      leaf: std({ roughness: 0.55, side: THREE.DoubleSide }),
      glass: std({ roughness: 0.2, transparent: true, opacity: 0.3 }),
      glow: new THREE.MeshBasicMaterial({ vertexColors: true }),
    },
    glow(color, gain = 1) {
      return new THREE.Color(color).multiplyScalar(spec.glowGain * gain);
    },
  };
}

function makeFounder(themeName = 'obsidian') {
  const kit = fakeKit(themeName);
  const ring = { origin: new THREE.Vector3(), radius: 4, y: 0 };
  const founder = new Founder(kit, new THREE.Vector3(0, 0.51, 0), ring, [0, 1.5, -1.5, 3.1]);
  return { founder, kit };
}

function countObjects(root) {
  let n = 0;
  root.traverse(() => { n += 1; });
  return n;
}

function mouthCornerVsCenterY(mouthMesh) {
  const pos = mouthMesh.geometry.attributes.position;
  // Upper-lip vertices are at even indices 0..24; left corner = 0, center = 12, right corner = 24.
  const leftY = pos.getY(0);
  const centerY = pos.getY(12);
  const rightY = pos.getY(24);
  return (leftY + rightY) * 0.5 - centerY;
}

describe('upgraded Founder 3D avatar', () => {
  for (const theme of ['obsidian', 'loft']) {
    it(`builds sovereign regalia, crown, sceptre, flowing cape, and expressive face in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      const expected = [
        'sovereign-regalia',
        'sovereign-emblem',
        'sovereign-cuff-L',
        'sovereign-cuff-R',
        'sovereign-crown',
        'sovereign-crown-jewel',
        'sovereign-sceptre',
        'sovereign-sceptre-orb',
        'sovereign-cape',
        'sovereign-cape-lining',
        'sovereign-face',
        'sovereign-mouth',
      ];
      for (const name of expected) {
        const obj = founder.group.getObjectByName(name);
        assert.ok(obj, `missing ${name} in ${theme}`);
      }

      // All three sovereign gems share the same synchronized luminous material.
      const emblem = founder.group.getObjectByName('sovereign-emblem');
      const jewel = founder.group.getObjectByName('sovereign-crown-jewel');
      const orb = founder.group.getObjectByName('sovereign-sceptre-orb');
      assert.equal(emblem.material, jewel.material);
      assert.equal(emblem.material, orb.material);

      // Cape outer and crimson lining share the same deforming cloth geometry with opposite sides.
      const cape = founder.group.getObjectByName('sovereign-cape');
      const lining = founder.group.getObjectByName('sovereign-cape-lining');
      assert.equal(cape.geometry, lining.geometry);
      assert.equal(cape.material.side, THREE.FrontSide);
      assert.equal(lining.material.side, THREE.BackSide);

      // Outward cape normals at the center back point in -z (away from the back).
      const norm = cape.geometry.attributes.normal;
      const midRowCenterIdx = 7 * 17 + 8;
      assert.ok(norm.getZ(midRowCenterIdx) < -0.5, `expected outward normal.z < -0.5, got ${norm.getZ(midRowCenterIdx)}`);

      founder.dispose();
    });
  }

  it('animates the flowing cape with fixed shoulders, floor clearance, turn-lag, and calm-mode stillness', () => {
    const { founder } = makeFounder('obsidian');
    const cape = founder.group.getObjectByName('sovereign-cape');
    const pos = cape.geometry.attributes.position;

    // Record shoulder pin row (r = 0) and hem rest positions.
    const shoulderRest = [];
    for (let c = 0; c <= 16; c++) shoulderRest.push([pos.getX(c), pos.getY(c), pos.getZ(c)]);
    const hemIdx = 14 * 17 + 8;
    const hemRestZ = pos.getZ(hemIdx);

    // Tick during active surveying + sharp turn toward an envoy + greenlit proclamation.
    founder.decide('greenlit', new THREE.Vector3(4, 0.51, -3), false);
    let maxDisp = 0;
    let minY = Infinity;
    for (let i = 0; i < 120; i++) {
      founder.tick(1 / 60, i / 60, false);
      maxDisp = Math.max(maxDisp, Math.abs(pos.getZ(hemIdx) - hemRestZ));
      for (let v = 0; v < pos.count; v++) minY = Math.min(minY, pos.getY(v));
      // Shoulder pins never drift.
      for (let c = 0; c <= 16; c++) {
        assert.equal(pos.getX(c), shoulderRest[c][0]);
        assert.equal(pos.getY(c), shoulderRest[c][1]);
        assert.equal(pos.getZ(c), shoulderRest[c][2]);
      }
    }
    assert.ok(maxDisp > 0.06, `expected flowing cape billow > 0.06, got ${maxDisp}`);
    assert.ok(minY >= -0.761, `cape dipped below plinth safety bound: ${minY}`);

    // Reduced motion restores exact rest drape and holds completely still.
    founder.tick(1 / 60, 3, true);
    const snap = Float32Array.from(pos.array);
    founder.tick(1 / 60, 4, true);
    for (let i = 0; i < snap.length; i++) assert.equal(pos.array[i], snap[i]);
    assert.ok(Math.abs(pos.getZ(hemIdx) - hemRestZ) < 1e-6);

    founder.dispose();
  });

  it('produces distinct expressive facial states across decisions, hover, and calm mode', () => {
    const { founder } = makeFounder('loft');
    const mouth = founder.group.getObjectByName('sovereign-mouth');
    const face = founder.group.getObjectByName('sovereign-face');

    // Measure mouth smile curvature at rest (serene positive half-smile).
    for (let i = 0; i < 30; i++) founder.tick(1 / 30, i / 30, false);
    const idleSmile = mouthCornerVsCenterY(mouth);
    assert.ok(idleSmile > 0.002, `expected serene positive smile at rest, got ${idleSmile}`);

    // Approved decision produces a broader smile than rest.
    founder.decide('approved', new THREE.Vector3(2, 0.51, 2), false);
    for (let i = 0; i < 25; i++) founder.tick(1 / 30, 2 + i / 30, false);
    const approvedSmile = mouthCornerVsCenterY(mouth);
    assert.ok(approvedSmile > idleSmile + 0.005, `expected approved smile (${approvedSmile}) > idle (${idleSmile})`);

    // Rejected decision produces an unmistakable frown (corners lower than center).
    founder.decide('rejected', new THREE.Vector3(2, 0.51, 2), false);
    for (let i = 0; i < 30; i++) founder.tick(1 / 30, 5 + i / 30, false);
    const rejectedSmile = mouthCornerVsCenterY(mouth);
    assert.ok(rejectedSmile < -0.005, `expected rejected frown < -0.005, got ${rejectedSmile}`);

    // Greenlit proclamation parts upper and lower lips cleanly to speak.
    founder.decide('greenlit', new THREE.Vector3(2, 0.51, 2), false);
    let maxLipGap = 0;
    const mPos = mouth.geometry.attributes.position;
    for (let i = 0; i < 60; i++) {
      founder.tick(1 / 30, 8 + i / 30, false);
      // Center of upper lip bottom edge = index 13; center of lower lip top edge = index 26 + 12 = 38.
      maxLipGap = Math.max(maxLipGap, mPos.getY(13) - mPos.getY(38));
    }
    assert.ok(maxLipGap > 0.004, `expected parted speaking lips during greenlit, got gap ${maxLipGap}`);

    // Verify natural blinking occurs over 6 seconds of ticking.
    const lids = [];
    face.traverse((o) => {
      if (o instanceof THREE.Mesh && Math.abs(o.position.y - 0.039) < 1e-4) lids.push(o);
    });
    assert.equal(lids.length, 2, 'expected two upper eyelids');
    let maxLidScale = 0;
    for (let i = 0; i < 360; i++) {
      founder.tick(1 / 60, 10 + i / 60, false);
      maxLidScale = Math.max(maxLidScale, lids[0].scale.y);
    }
    assert.ok(maxLidScale > 1.0, `expected upper eyelid blink scale > 1.0, got ${maxLidScale}`);

    founder.dispose();
  });

  it('plays all four decision gestures smoothly without allocating new scene objects', () => {
    const { founder } = makeFounder('obsidian');
    const beforeCount = countObjects(founder.group);

    let t = 0;
    for (const kind of ['approved', 'returned', 'rejected', 'greenlit']) {
      founder.decide(kind, new THREE.Vector3(-3, 0.51, 2), false);
      assert.equal(founder.deciding, true, `expected deciding=true after ${kind}`);
      for (let i = 0; i < 240; i++) {
        t += 1 / 60;
        founder.tick(1 / 60, t, false);
      }
      assert.equal(founder.deciding, false, `expected deciding=false after ${kind} finished`);
      assert.equal(countObjects(founder.group), beforeCount, `scene graph grew during ${kind}`);
    }

    founder.dispose();
  });
});
