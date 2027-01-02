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

describe('celestial Founder 3D avatar', () => {
  for (const theme of ['obsidian', 'loft']) {
    it(`builds sovereign regalia, crown, celestial staff, astrolabe halo, astral wings, levitation sigil, cape, and expressive face in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      const expected = [
        'sovereign-regalia',
        'sovereign-emblem',
        'sovereign-cuff-L',
        'sovereign-cuff-R',
        'sovereign-crown',
        'sovereign-crown-band',
        'sovereign-crown-jewel',
        'celestial-staff',
        'celestial-staff-orb',
        'celestial-staff-pommel-gem',
        'celestial-staff-ring-outer',
        'celestial-staff-ring-inner',
        'celestial-staff-aura',
        'celestial-astrolabe',
        'astrolabe-outer-ring',
        'astrolabe-mid-ring',
        'astrolabe-inner-ring',
        'astrolabe-corona',
        'celestial-wings',
        'astral-wing-L',
        'astral-wing-R',
        'astral-wing-outer-L',
        'astral-wing-outer-R',
        'astral-wing-plumes-inner-L',
        'astral-wing-plumes-inner-R',
        'astral-wing-plumes-outer-L',
        'astral-wing-plumes-outer-R',
        'celestial-sigil',
        'celestial-sigil-outer',
        'celestial-sigil-inner',
        'celestial-sigil-aura',
        'celestial-motes',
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

      // All sovereign & celestial crystals share the same synchronized luminous material.
      const emblem = founder.group.getObjectByName('sovereign-emblem');
      const jewel = founder.group.getObjectByName('sovereign-crown-jewel');
      const staffOrb = founder.group.getObjectByName('celestial-staff-orb');
      const pommelGem = founder.group.getObjectByName('celestial-staff-pommel-gem');
      const motes = founder.group.getObjectByName('celestial-motes');
      assert.equal(emblem.material, jewel.material);
      assert.equal(emblem.material, staffOrb.material);
      assert.equal(emblem.material, pommelGem.material);
      assert.ok(motes.children.length >= 10, `expected >= 10 starlight motes, got ${motes.children.length}`);
      assert.equal(motes.children[0].material, emblem.material);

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

      // Both astral wing halves share the same translucent feather material and are symmetrically mirrored.
      const wingL = founder.group.getObjectByName('astral-wing-L');
      const wingR = founder.group.getObjectByName('astral-wing-R');
      const plumesL = founder.group.getObjectByName('astral-wing-plumes-outer-L');
      const plumesR = founder.group.getObjectByName('astral-wing-plumes-outer-R');
      assert.equal(plumesL.material, plumesR.material);
      assert.equal(plumesL.material.transparent, true);
      assert.equal(plumesL.material.depthWrite, false);
      assert.ok(Math.abs(wingL.position.x + wingR.position.x) < 1e-6, 'wing roots should be symmetric in X');

      founder.dispose();
    });
  }

  for (const theme of ['obsidian', 'loft']) {
    it(`levitates cleanly above the plinth with counter-rotating sigil, rising motes, and extra greenlit ascent in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      const plinthY = 0.51;
      const sigilOuter = founder.group.getObjectByName('celestial-sigil-outer');
      const sigilInner = founder.group.getObjectByName('celestial-sigil-inner');
      const motes = founder.group.getObjectByName('celestial-motes');

      // Even on frame 0, Founder is already levitating above the plinth.
      founder.group.updateMatrixWorld(true);
      const initialBoxL = new THREE.Box3().setFromObject(founder.joints.shinL);
      const initialBoxR = new THREE.Box3().setFromObject(founder.joints.shinR);
      const initialFootY = Math.min(initialBoxL.min.y, initialBoxR.min.y);
      assert.ok(initialFootY > plinthY + 0.16, `expected hovering feet > plinthY+0.16 on frame 0, got ${initialFootY}`);

      // Idle hover bobs smoothly over 6 seconds while staying clearly aloft, and sigil rings counter-rotate.
      let idleMinHip = Infinity;
      let idleMaxHip = -Infinity;
      let minFootY = Infinity;
      const moteStartY = motes.children[0].position.y;
      for (let i = 0; i < 360; i++) {
        founder.tick(1 / 60, i / 60, false);
        idleMinHip = Math.min(idleMinHip, founder.joints.hips.position.y);
        idleMaxHip = Math.max(idleMaxHip, founder.joints.hips.position.y);
        if (i % 15 === 0) {
          founder.group.updateMatrixWorld(true);
          const bL = new THREE.Box3().setFromObject(founder.joints.shinL);
          const bR = new THREE.Box3().setFromObject(founder.joints.shinR);
          minFootY = Math.min(minFootY, bL.min.y, bR.min.y);
        }
      }
      assert.ok(idleMaxHip - idleMinHip > 0.05, `expected levitation bob amplitude > 0.05, got ${idleMaxHip - idleMinHip}`);
      assert.ok(minFootY > plinthY + 0.12, `feet dropped too close to plinth: ${minFootY} vs ${plinthY}`);
      assert.ok(sigilOuter.rotation.y > 0.5 && sigilInner.rotation.y < -1.0, 'expected counter-rotating levitation sigil rings');
      assert.notEqual(motes.children[0].position.y, moteStartY, 'expected starlight motes to rise during live ticks');

      // Greenlit proclamation ascends noticeably higher than idle hover.
      founder.decide('greenlit', new THREE.Vector3(3, plinthY, 2), false);
      let greenlitMaxHip = -Infinity;
      for (let i = 0; i < 160; i++) {
        founder.tick(1 / 60, 6 + i / 60, false);
        greenlitMaxHip = Math.max(greenlitMaxHip, founder.joints.hips.position.y);
      }
      assert.ok(greenlitMaxHip > idleMaxHip + 0.09, `expected greenlit ascent (${greenlitMaxHip}) > idle (${idleMaxHip}) + 0.09`);

      // Calm mode holds completely still across consecutive ticks while remaining gracefully levitating.
      founder.tick(1 / 60, 10, true);
      const calmSigilO = sigilOuter.rotation.y;
      const calmSigilI = sigilInner.rotation.y;
      const calmMotePos = motes.children.map((m) => m.position.clone());
      founder.tick(1 / 60, 12, true);
      assert.equal(sigilOuter.rotation.y, calmSigilO);
      assert.equal(sigilInner.rotation.y, calmSigilI);
      motes.children.forEach((m, i) => assert.ok(m.position.equals(calmMotePos[i]), `mote ${i} drifted in calm mode`));

      founder.dispose();
    });

    it(`animates astrolabe halo, articulated astral wings, and full-height command staff with strict spatial clearances in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      const plinthY = 0.51;
      const astrolabe = founder.group.getObjectByName('celestial-astrolabe');
      const outerRing = founder.group.getObjectByName('astrolabe-outer-ring');
      const midRing = founder.group.getObjectByName('astrolabe-mid-ring');
      const innerRing = founder.group.getObjectByName('astrolabe-inner-ring');
      const wings = founder.group.getObjectByName('celestial-wings');
      const wingL = founder.group.getObjectByName('astral-wing-L');
      const wingR = founder.group.getObjectByName('astral-wing-R');
      const wingOuterL = founder.group.getObjectByName('astral-wing-outer-L');
      const wingOuterR = founder.group.getObjectByName('astral-wing-outer-R');
      const staff = founder.group.getObjectByName('celestial-staff');
      const staffOuter = founder.group.getObjectByName('celestial-staff-ring-outer');
      const staffInner = founder.group.getObjectByName('celestial-staff-ring-inner');
      const crown = founder.group.getObjectByName('sovereign-crown');

      // Staff is a true full-height command staff (> 1.9 local units / > 2.2 world units tall).
      founder.group.updateMatrixWorld(true);
      const staffBox = new THREE.Box3().setFromObject(staff);
      const staffHeight = staffBox.max.y - staffBox.min.y;
      assert.ok(staffHeight > 2.1, `expected full-height command staff > 2.1 world units, got ${staffHeight}`);
      assert.ok(staffBox.min.y > plinthY + 0.04, `staff pommel dipped into plinth: ${staffBox.min.y} vs ${plinthY}`);

      // Astrolabe halo sits strictly behind the crown and below the dais pendant ring (y = 4.0).
      const crownBox = new THREE.Box3().setFromObject(crown);
      const astroBox = new THREE.Box3().setFromObject(astrolabe);
      assert.ok(astroBox.max.y < 3.92, `astrolabe halo reached pendant ring height (4.0): max.y=${astroBox.max.y}`);
      assert.ok(astrolabe.position.z <= -0.38, `astrolabe should sit cleanly behind crown, got z=${astrolabe.position.z}`);
      assert.ok(crownBox.min.y > plinthY + 1.5, 'crown should be elevated with levitating Founder');

      // Astral wings stay strictly inside the circling dossier orbit radius (1.62 world units).
      const maxRadialExtent = (root) => {
        let maxR = 0;
        const v = new THREE.Vector3();
        root.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          const pos = o.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
            maxR = Math.max(maxR, Math.hypot(v.x, v.z));
          }
        });
        return maxR;
      };
      const wingSpanRadius = maxRadialExtent(wings);
      assert.ok(wingSpanRadius > 1.0 && wingSpanRadius < 1.56, `expected stately astral wing radius in (1.0, 1.56) inside dossier orbit (1.62), got ${wingSpanRadius}`);

      // Live ticking animates counter-rotating astrolabe rings, gyroscopic staff rings, and symmetric wingbeats.
      let idleMaxWingLift = -Infinity;
      let idleMinWingLift = Infinity;
      for (let i = 0; i < 240; i++) {
        founder.tick(1 / 60, i / 60, false);
        idleMaxWingLift = Math.max(idleMaxWingLift, wingL.rotation.z);
        idleMinWingLift = Math.min(idleMinWingLift, wingL.rotation.z);
        assert.ok(Math.abs(wingL.rotation.y + wingR.rotation.y) < 1e-6, 'wing Y sweep must stay symmetric');
        assert.ok(Math.abs(wingL.rotation.z + wingR.rotation.z) < 1e-6, 'wing Z lift must stay symmetric');
        assert.ok(Math.abs(wingOuterL.rotation.y + wingOuterR.rotation.y) < 1e-6, 'outer pinion Y sweep must stay symmetric');
        assert.ok(Math.abs(wingOuterL.rotation.z + wingOuterR.rotation.z) < 1e-6, 'outer pinion Z lift must stay symmetric');
      }
      assert.ok(idleMaxWingLift - idleMinWingLift > 0.06, `expected wingbeat oscillation > 0.06 rad, got ${idleMaxWingLift - idleMinWingLift}`);
      assert.ok(outerRing.rotation.z > 0.3 && midRing.rotation.z < -0.8 && innerRing.rotation.z > 1.2, 'expected counter-rotating astrolabe rings');
      assert.ok(staffOuter.rotation.y < -1.0 && staffInner.rotation.y > 1.5, 'expected counter-rotating staff gyroscopic rings');

      const maxVertexY = (root) => {
        let maxY = -Infinity;
        const v = new THREE.Vector3();
        root.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          const pos = o.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
            maxY = Math.max(maxY, v.y);
          }
        });
        return maxY;
      };

      // Greenlit proclamation unfurls the wings dramatically wider & higher while keeping astrolabe below pendant and staff above plinth.
      founder.decide('greenlit', new THREE.Vector3(-2, plinthY, 3), false);
      let greenlitMaxWingLift = -Infinity;
      let greenlitMaxAstroY = -Infinity;
      let minStaffY = Infinity;
      for (let i = 0; i < 180; i++) {
        founder.tick(1 / 60, 4 + i / 60, false);
        greenlitMaxWingLift = Math.max(greenlitMaxWingLift, wingL.rotation.z);
        if (i % 10 === 0) {
          founder.group.updateMatrixWorld(true);
          greenlitMaxAstroY = Math.max(greenlitMaxAstroY, maxVertexY(astrolabe));
          minStaffY = Math.min(minStaffY, new THREE.Box3().setFromObject(staff).min.y);
        }
      }
      assert.ok(greenlitMaxWingLift > idleMaxWingLift + 0.08, `expected greenlit wing unfurl (${greenlitMaxWingLift}) > idle (${idleMaxWingLift})`);
      assert.ok(greenlitMaxAstroY < 3.96, `astrolabe exceeded pendant clearance during greenlit ascent: ${greenlitMaxAstroY}`);
      assert.ok(minStaffY > plinthY, `staff clipped plinth during greenlit gesture: ${minStaffY}`);

      // Calm mode snaps astrolabe, wings, and staff rings to still architectural rest.
      founder.tick(1 / 60, 9, true);
      const snap = [
        outerRing.rotation.z, midRing.rotation.z, innerRing.rotation.z,
        wingL.rotation.y, wingL.rotation.z, wingOuterL.rotation.y,
        staffOuter.rotation.y, staffInner.rotation.y,
      ];
      founder.tick(1 / 60, 11, true);
      const afterSnap = [
        outerRing.rotation.z, midRing.rotation.z, innerRing.rotation.z,
        wingL.rotation.y, wingL.rotation.z, wingOuterL.rotation.y,
        staffOuter.rotation.y, staffInner.rotation.y,
      ];
      assert.deepEqual(afterSnap, snap, 'expected calm mode to hold celestial attachments completely still');

      founder.dispose();
    });

    it(`keeps the full-height command staff strictly clear of the Dais lectern across idle, attentive, calm, and all 4 gestures in ${theme}`, () => {
      const { founder } = makeFounder(theme);
      const plinthY = 0.51;
      const LECTERN_YAW = -0.3;
      const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
      const staff = founder.group.getObjectByName('celestial-staff');
      const v = new THREE.Vector3();

      let worstDeskR = 0;
      let minStaffY = Infinity;
      let maxStaffY = -Infinity;

      const checkFrame = (label) => {
        founder.group.updateMatrixWorld(true);
        staff.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          const pos = o.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
            minStaffY = Math.min(minStaffY, v.y);
            maxStaffY = Math.max(maxStaffY, v.y);
            const r = Math.hypot(v.x, v.z);
            const dAng = Math.abs(wrapAngle(Math.atan2(v.x, v.z) - LECTERN_YAW));
            if (dAng <= 0.92 && v.y <= 1.48) {
              worstDeskR = Math.max(worstDeskR, r);
              assert.ok(
                r < 0.71,
                `staff clipped Dais lectern (${label} in ${theme}): r=${r.toFixed(3)} at y=${v.y.toFixed(3)}, dAng=${dAng.toFixed(3)}`,
              );
            }
          }
        });
      };

      // Frame 0 and calm mode.
      checkFrame('frame-0');
      founder.tick(1 / 60, 0.5, true);
      checkFrame('calm');

      // Idle hover facing the lectern.
      let t = 0;
      for (let i = 0; i < 180; i++) {
        t += 1 / 60;
        founder.tick(1 / 60, t, false);
        if (i % 6 === 0) checkFrame(`idle#${i}`);
      }

      // Attentive lean toward lectern heading.
      const lecternTarget = new THREE.Vector3(Math.sin(LECTERN_YAW) * 3, plinthY, Math.cos(LECTERN_YAW) * 3);
      founder.attend(lecternTarget);
      for (let i = 0; i < 90; i++) {
        t += 1 / 60;
        founder.tick(1 / 60, t, false);
        if (i % 6 === 0) checkFrame(`attentive#${i}`);
      }
      founder.attend(null);

      // All 4 decision gestures facing the lectern and angled toward adjacent headings.
      const targets = [
        ['lectern', lecternTarget],
        ['left-of-lectern', new THREE.Vector3(Math.sin(LECTERN_YAW - 0.6) * 3, plinthY, Math.cos(LECTERN_YAW - 0.6) * 3)],
        ['right-of-lectern', new THREE.Vector3(Math.sin(LECTERN_YAW + 0.6) * 3, plinthY, Math.cos(LECTERN_YAW + 0.6) * 3)],
      ];
      for (const [dirName, target] of targets) {
        for (const kind of ['approved', 'returned', 'rejected', 'greenlit']) {
          founder.decide(kind, target, false);
          for (let i = 0; i < 210; i++) {
            t += 1 / 60;
            founder.tick(1 / 60, t, false);
            if (i % 3 === 0) checkFrame(`${kind}@${dirName}#${i}`);
          }
        }
      }

      assert.ok(worstDeskR < 0.71, `expected max staff radius below lectern height < 0.71, got ${worstDeskR}`);
      assert.ok(minStaffY > plinthY + 0.04, `staff pommel dipped too close to plinth: ${minStaffY}`);
      assert.ok(maxStaffY < 4.0, `staff finial reached pendant plane (y=4.0): ${maxStaffY}`);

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

          const upperHits = castAt((uTop + uBot) * 0.5);
          assert.equal(upperHits[0]?.object, mouth, `upper lip occluded by ${upperHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);
          const lowerHits = castAt((lTop + lBot) * 0.5);
          assert.equal(lowerHits[0]?.object, mouth, `lower lip occluded by ${lowerHits[0]?.object?.name || 'head'} (${theme} ${kind} frame ${frame})`);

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
