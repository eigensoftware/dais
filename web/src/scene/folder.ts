import * as THREE from 'three';
import { MAX_TAGS } from '../model/company';
import { Batch } from './batch';
import type { Kit } from './kit';

/** Deeper than `glow.danger`. On a strip this small, the tone mapping turns that one into peach. */
const RED_LIGHT = '#ff1a12';

/** The folder of work that came back: one red tag for each time. It stands in the xy plane and its front is at +z. */
export class TaggedFolder {
  readonly group = new THREE.Group();
  private tags: THREE.Object3D[] = [];

  constructor(kit: Kit) {
    const loft = kit.spec.name === 'loft';
    const body = new Batch();
    if (loft) {
      body.box('matte', '#ead2a4', 0.31, 0.39, 0.012, { z: -0.012 }, 0.005);
      body.box('matte', '#fffaf0', 0.28, 0.36, 0.016, { x: 0.006, y: 0.006 });
      body.box('matte', '#f3dfb8', 0.31, 0.37, 0.01, { y: -0.01, z: 0.013 }, 0.004);
      body.box('matte', '#ead2a4', 0.11, 0.045, 0.012, { x: -0.08, y: 0.205, z: -0.012 }, 0.004);
      for (let i = 0; i < 2; i++) body.box('matte', '#b08f5c', 0.14 - i * 0.05, 0.012, 0.003, { x: -0.04 - i * 0.025, y: 0.08 - i * 0.035, z: 0.019 });
    } else {
      body.box('satin', '#111926', 0.31, 0.39, 0.03, {}, 0.01);
      body.box('gloss', '#1d2a3d', 0.25, 0.33, 0.006, { x: -0.012, z: 0.015 });
      body.box('metal', '#5d6b82', 0.012, 0.39, 0.036, { x: -0.152 });
    }
    this.group.add(body.build(kit.mats));
    for (let i = 0; i < MAX_TAGS; i++) {
      const tag = new Batch();
      const y = 0.125 - i * 0.125;
      if (loft) {
        // A ribbon with a cut end. It hangs out past the edge, so it shows from both sides.
        const ribbon = new THREE.Shape([[0, 0.032], [0.19, 0.032], [0.16, 0], [0.19, -0.032], [0, -0.032]].map(([x, h]) => new THREE.Vector2(x, h)));
        tag.add(new THREE.ExtrudeGeometry(ribbon, { depth: 0.006, bevelEnabled: false }), 'satin', '#c9281f', { x: 0.09, y, z: 0.017 });
      } else {
        // A strip of light round the edge, and a short one on each face.
        tag.box('glow', RED_LIGHT, 0.022, 0.1, 0.042, { x: 0.156, y, gain: kit.spec.glowGain * 0.7 });
        tag.box('glow', RED_LIGHT, 0.06, 0.022, 0.04, { x: 0.122, y, gain: kit.spec.glowGain * 0.6 });
      }
      const mesh = tag.build(kit.mats, loft);
      this.tags.push(mesh);
      this.group.add(mesh);
    }
    this.show(0);
  }

  /** With no tags, there is no folder. */
  show(tags: number): void {
    this.group.visible = tags > 0;
    this.tags.forEach((t, i) => { t.visible = i < tags; });
  }
}
