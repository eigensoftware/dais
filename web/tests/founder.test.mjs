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
        'sovereign-crown-band',
        'sovereign-crown-jewel',
        'sovereign-sceptre',
        'sovereign-sceptre-orb',
        'sovereign-cape',
        'sovereign-cape-lining',
        'sovereign-face',
        'sovereign-mouth',
        'sovereign-mouth-cavity',
        'sovereign-mouth-teeth',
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

  for (const theme of ['obsidian', 'loft']) {
    it(`keeps speaking mouth layers cleanly ordered (lips > teeth > cavity > head) via raycasting in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      const head = founder.joints.head;
      const mouth = founder.group.getObjectByName('sovereign-mouth');
      const cavity = founder.group.getObjectByName('sovereign-mouth-cavity');
      const teeth = founder.group.getObjectByName('sovereign-mouth-teeth');
      const rc = new THREE.Raycaster();
      const invHead = new THREE.Matrix4();

      let speakingFrames = 0;
      let teethVisibleFrames = 0;
      let t = 0;

      for (const kind of ['approved', 'returned', 'greenlit']) {
        founder.decide(kind, new THREE.Vector3(0, 0.51, 3), false);
        for (let frame = 0; frame < 180; frame++) {
          t += 1 / 60;
          founder.tick(1 / 60, t, false);
          if (!cavity.visible) continue;
          speakingFrames += 1;

          founder.group.updateMatrixWorld(true);
          invHead.copy(head.matrixWorld).invert();
          const visibleMeshes = [];
          head.traverse((o) => { if (o instanceof THREE.Mesh && o.visible) visibleMeshes.push(o); });

          const mPos = mouth.geometry.attributes.position;
          const uTop = mPos.getY(12);
          const uBot = mPos.getY(13);
          const lTop = mPos.getY(38);
          const lBot = mPos.getY(39);
          const gap = uBot - lTop;
          assert.ok(gap > 0, `expected positive lip gap while speaking (${kind} frame ${frame})`);

          // Cavity & teeth vertices must stay strictly inside the parted-lip gap vertically and behind lips in Z.
          const cPos = cavity.geometry.attributes.position;
          assert.ok(cPos.getY(12) < uBot && cPos.getY(13) > lTop, `cavity exceeded lip gap (${kind} frame ${frame})`);
          assert.ok(cPos.getZ(12) < mPos.getZ(12) - 0.002, `cavity Z not recessed behind lips (${kind} frame ${frame})`);
          if (teeth.visible) {
            const tPos = teeth.geometry.attributes.position;
            assert.ok(tPos.getY(12) < uBot && tPos.getY(13) > lTop, `teeth exceeded lip gap (${kind} frame ${frame})`);
            assert.ok(tPos.getZ(12) < mPos.getZ(12) - 0.001 && tPos.getZ(12) > cPos.getZ(12) + 0.001, `teeth Z not between cavity and lips (${kind} frame ${frame})`);
          }

          const castAt = (y) => {
            const wOrig = new THREE.Vector3(0, y, 0.5).applyMatrix4(head.matrixWorld);
            const wTarg = new THREE.Vector3(0, y, 0).applyMatrix4(head.matrixWorld);
            rc.set(wOrig, wTarg.sub(wOrig).normalize());
            return rc.intersectObjects(visibleMeshes, false);
          };

          // Upper lip and lower lip must always be the frontmost hit.
          const upperHits = castAt((uTop + uBot) * 0.5);
          assert.equal(upperHits[0]?.object, mouth, `upper lip occluded by ${upperHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);
          const lowerHits = castAt((lTop + lBot) * 0.5);
          assert.equal(lowerHits[0]?.object, mouth, `lower lip occluded by ${lowerHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);

          // Upper gap hits teeth (when smiling) in front of cavity; lower gap hits cavity in front of head.
          const upperGapHits = castAt(uBot - gap * 0.25);
          if (teeth.visible) {
            teethVisibleFrames += 1;
            assert.equal(upperGapHits[0]?.object, teeth, `teeth occluded by ${upperGapHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);
            const cavIdx = upperGapHits.findIndex((h) => h.object === cavity);
            assert.ok(cavIdx > 0, `expected cavity behind teeth (${theme} ${kind} frame ${frame})`);
          } else {
            assert.equal(upperGapHits[0]?.object, cavity, `upper gap cavity occluded by ${upperGapHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);
          }

          const lowerGapHits = castAt(lTop + gap * 0.25);
          assert.equal(lowerGapHits[0]?.object, cavity, `lower gap cavity occluded by ${lowerGapHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);
          const zCav = lowerGapHits[0].point.clone().applyMatrix4(invHead).z;
          assert.ok(zCav > 0.205 && zCav < 0.208, `unexpected cavity head-local Z ${zCav}`);
        }
      }

      assert.ok(speakingFrames > 100, `expected > 100 speaking frames in ${theme}, got ${speakingFrames}`);
      assert.ok(teethVisibleFrames > 50, `expected > 50 smiling teeth frames in ${theme}, got ${teethVisibleFrames}`);
      founder.dispose();
    });

    it(`keeps sovereign crown circlet and central jewel 100% unobstructed from 360° via raycasting in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      founder.group.updateMatrixWorld(true);
      const head = founder.joints.head;
      const crown = founder.group.getObjectByName('sovereign-crown');
      const band = founder.group.getObjectByName('sovereign-crown-band');
      const jewel = founder.group.getObjectByName('sovereign-crown-jewel');
      const headMeshes = [];
      head.traverse((o) => { if (o instanceof THREE.Mesh) headMeshes.push(o); });
      const rc = new THREE.Raycaster();

      // 360° radial sweep across the full height of the gold circlet band (72 angles x 5 heights = 360 rays).
      for (const cy of [-0.02, -0.015, 0, 0.018, 0.022]) {
        for (let deg = 0; deg < 360; deg += 5) {
          const a = (deg * Math.PI) / 180;
          const wOrig = new THREE.Vector3(Math.sin(a) * 0.65, cy, Math.cos(a) * 0.65).applyMatrix4(crown.matrixWorld);
          const wTarg = new THREE.Vector3(0, cy, 0).applyMatrix4(crown.matrixWorld);
          rc.set(wOrig, wTarg.sub(wOrig).normalize());
          const hits = rc.intersectObjects(headMeshes, false);
          assert.ok(hits.length > 0, `missed crown at y=${cy}, deg=${deg} in ${theme}`);
          const first = hits[0].object;
          assert.ok(
            first === band || first === jewel,
            `crown circlet occluded at y=${cy}, deg=${deg} in ${theme} by ${first.name || 'head/hair'}`,
          );
        }
      }

      // Central sovereign crown jewel must be the frontmost hit across both crown-local and head-local front rays.
      for (const cy of [0.042, 0.05, 0.058]) {
        for (const deg of [-3, 0, 3]) {
          const a = (deg * Math.PI) / 180;
          const wOrig = new THREE.Vector3(Math.sin(a) * 0.65, cy, Math.cos(a) * 0.65).applyMatrix4(crown.matrixWorld);
          const wTarg = new THREE.Vector3(0, cy, 0).applyMatrix4(crown.matrixWorld);
          rc.set(wOrig, wTarg.sub(wOrig).normalize());
          const hits = rc.intersectObjects(headMeshes, false);
          assert.equal(hits[0]?.object, jewel, `crown jewel occluded at y=${cy}, deg=${deg} in ${theme} by ${hits[0]?.object?.name || 'head/hair'}`);
        }
      }

      const jewelWorld = new THREE.Vector3();
      jewel.getWorldPosition(jewelWorld);
      const frontOrigin = jewelWorld.clone().add(new THREE.Vector3(0, 0, 0.8).applyQuaternion(head.getWorldQuaternion(new THREE.Quaternion())));
      rc.set(frontOrigin, jewelWorld.clone().sub(frontOrigin).normalize());
      const frontHits = rc.intersectObjects(headMeshes, false);
      assert.equal(frontHits[0]?.object, jewel, `crown jewel occluded from horizontal front in ${theme} by ${frontHits[0]?.object?.name || 'head/hair'}`);

      founder.dispose();
    });
  }
});
