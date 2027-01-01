import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createServer } from 'vite';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The bar on the terrace of a campus. */
const BAR = new THREE.Vector3(-1.6, 0.9, 10.1);

let vite;
let coffeeShot;
let CameraRig;
let withQuota;

before(async () => {
  vite = await createServer({ root: webRoot, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  ({ coffeeShot } = await vite.ssrLoadModule('/src/scene/jars.ts'));
  ({ CameraRig } = await vite.ssrLoadModule('/src/scene/rig.ts'));
  ({ withQuota } = await vite.ssrLoadModule('/src/model/quota.ts'));
});

after(async () => { await vite?.close(); });

/** A rig at a window size, with the space that the panels cover. Reduced motion, so each shot is there at once. */
function rigAt(w, h, left, right) {
  const rig = new CameraRig(null);
  rig.reduced = true;
  rig.setFloor({ radius: 40, wings: 6, discs: null }, true);
  rig.resize(w, h);
  rig.setInsets(left, right);
  rig.tick(0.016);
  return rig;
}

/** Where a point in the frame of the bar is on the screen, in pixels. */
function pixel(rig, w, h, x, y, z) {
  rig.camera.updateMatrixWorld();
  const p = new THREE.Vector3(x, y, z).add(BAR).project(rig.camera);
  return { x: ((p.x + 1) / 2) * w, y: ((1 - p.y) / 2) * h };
}

describe('the close-up of the espresso bar', () => {
  const sizes = [[1440, 900, 0, 406], [1440, 900, 354, 406], [1920, 1080, 354, 406], [1180, 800, 0, 406], [1000, 760, 0, 386], [2560, 1300, 0, 406]];
  for (const [w, h, left, right] of sizes) for (const jars of [1, 2, 3, 5]) {
    it(`keeps ${jars} jar(s) and the machine clear of the panels at ${w}x${h}, ${left} left and ${right} right`, () => {
      const rig = rigAt(w, h, left, right);
      rig.fly(coffeeShot(BAR, jars));
      rig.tick(0.016);
      const points = [];
      for (let i = 0; i < jars; i++) for (const dx of [-0.11, 0.11]) for (const y of [0.98, 1.32]) points.push([-0.5 + (i - (jars - 1) / 2) * 0.25 + dx, y, 0]);
      for (const x of [0.2, 0.9]) for (const y of [0.98, 1.48]) points.push([x, y, 0.21]);
      for (const at of points) {
        const p = pixel(rig, w, h, ...at);
        assert.ok(p.x > left && p.x < w - right, `${at} is at x ${p.x.toFixed(0)}, outside ${left} to ${w - right}`);
        assert.ok(p.y > 110 && p.y < h - 110, `${at} is at y ${p.y.toFixed(0)}, below a bar`);
      }
    });
  }

  it('lifts the jars above the sheet of a phone', () => {
    const [w, h, sheet, bars] = [390, 844, 498, 150];
    const rig = rigAt(w, h, 0, 0);
    rig.setInsets(0, 0, sheet - bars);
    rig.fly(coffeeShot(BAR, 2));
    rig.tick(0.016);
    for (const x of [-0.73, -0.27]) for (const y of [0.98, 1.32]) {
      const p = pixel(rig, w, h, x, y, 0);
      assert.ok(p.x > 0 && p.x < w && p.y > bars && p.y < h - sheet, `a jar is at ${p.x.toFixed(0)}, ${p.y.toFixed(0)}`);
    }
  });

  it('shows the jars large', () => {
    const rig = rigAt(1440, 900, 0, 406);
    rig.fly(coffeeShot(BAR, 2));
    rig.tick(0.016);
    const tall = pixel(rig, 1440, 900, -0.5, 0.98, 0).y - pixel(rig, 1440, 900, -0.5, 1.31, 0).y;
    assert.ok(tall > 200, `a jar is ${tall.toFixed(0)} px tall`);
  });

  it('gives the wheel its usual limit back after the next flight', () => {
    for (const reduced of [true, false]) {
      const rig = rigAt(1440, 900, 0, 406);
      rig.reduced = reduced;
      const settle = () => { for (let i = 0; i < 200; i++) rig.tick(0.016); };
      rig.fly(coffeeShot(BAR, 2));
      settle();
      assert.ok(rig.distance < 3.5, `distance ${rig.distance}`);
      assert.ok(rig.controls.minDistance < rig.distance);
      rig.fly({ target: new THREE.Vector3(), azimuth: 0, polar: 1, distance: 15 });
      settle();
      assert.equal(rig.controls.minDistance, 5);
      assert.ok(Math.abs(rig.distance - 15) < 0.01);
    }
  });
});

describe('the providers in the jars', () => {
  const quota = (min, n = 1) => ({ min_remaining_pct: min, buckets: Array(n).fill({}) });
  it('takes only providers that report a quota', () => {
    const providers = [{ id: 'a', quota: quota(40) }, { id: 'b', quota: null }, { id: 'c' }, { id: 'd', quota: quota(0) }, { id: 'e', quota: quota(NaN) }, { id: 'f', quota: quota(50, 0) }];
    assert.deepEqual(withQuota({ available: true, providers }).map((p) => p.id), ['a', 'd']);
    assert.deepEqual(withQuota({ available: false, providers }), []);
    assert.deepEqual(withQuota(null), []);
  });
});
