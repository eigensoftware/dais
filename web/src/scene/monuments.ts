import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { EmblemKind } from '../model/emblem';
import type { ProsperityLevel } from '../model/prosperity';
import { Batch, sector, sectorSlab } from './batch';
import { BRASS, PROP_LAYER, WALNUT } from './furniture';
import type { Kit } from './kit';
import { HOME_AZIMUTH } from './rig';
import { keys, Lock, mix, ramp, Shine, swell, TAU } from './shine';
import { rng } from './textures';

export { emblemOf, type EmblemKind } from '../model/emblem';

export interface Monument {
  group: THREE.Group;
  /** How long its celebration takes, in seconds. */
  seconds: number;
  /** `show` is the progress of a celebration from 0 to 1, or null. The pose follows from it alone, so null is always a clean reset. */
  tick(time: number, level: number, pulse: number, hover: number, show: number | null): void;
  /** How well the company does. Only a monument with an aura has it. */
  setTier?(level: ProsperityLevel): void;
}

/** Build the central plaza plinth + animated 3D monument for a company deck. */
export function buildMonument(
  kind: EmblemKind,
  kit: Kit,
  accent: string,
  status: THREE.MeshBasicMaterial,
  loft: boolean,
): Monument {
  switch (kind) {
    case 'golf':
      return buildGolfMonument(kit, accent, status, loft);
    case 'scales':
      return buildScalesMonument(kit, accent, status, loft);
    case 'orrery':
      return buildOrreryMonument(kit, accent, status, loft);
    case 'film':
      return buildFilmMonument(kit, accent, status, loft);
    case 'music':
      return buildMusicMonument(kit, accent, status, loft);
    case 'chart':
      return buildChartMonument(kit, accent, status, loft);
    case 'voice':
      return buildVoiceMonument(kit, accent, status, loft);
    case 'arena':
      return buildArenaMonument(kit, accent, status, loft);
    default:
      return buildBeaconMonument(kit, accent, status, loft);
  }
}

function addBaseSteps(b: Batch, loft: boolean, twoSteps = true): void {
  const radii = twoSteps ? [1.4, 0.96] : [1.4];
  for (const [i, r] of radii.entries()) {
    b.cyl('satin', loft ? ['#f3e9d9', '#fffaf0'][i] : ['#1c2738', '#28374e'][i], r - 0.02, r, 0.12, { y: 0.06 + i * 0.12 }, 64);
    if (loft) b.torus('metal', BRASS, r - 0.01, 0.012, { y: 0.1 + i * 0.12, rx: Math.PI / 2 }, Math.PI * 2, 64);
  }
}

// ------------------------------------------------------------------ golf (putting green + red flagstick + breaking aim arc)
function buildGolfMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const b = new Batch();

  // Outer step + raised emerald putting green with mowed collar
  addBaseSteps(b, loft, false);
  const greenY = 0.28;
  // Dark turf fringe / collar
  b.cyl('matte', loft ? '#306939' : '#154728', 1.15, 1.18, 0.14, { y: 0.19 }, 64);
  // Rich velvet putting green surface
  b.cyl('matte', loft ? '#469251' : '#1f6f3b', 1.07, 1.09, 0.16, { y: 0.2 }, 64);
  // Subtle concentric mown turf rings for depth
  b.add(sector(0.55, 0.84, 0, Math.PI * 2, 56), 'matte', loft ? '#529f5c' : '#268045', { y: greenY + 0.004 });
  b.add(sector(0.16, 0.36, 0, Math.PI * 2, 48), 'matte', loft ? '#529f5c' : '#268045', { y: greenY + 0.004 });
  // Crisp brass / titanium rim around the green
  b.torus('metal', loft ? BRASS : '#8a98ad', 1.16, 0.022, { y: 0.26, rx: Math.PI / 2 }, Math.PI * 2, 64);

  // Cup position (offset so a curved putt line sweeps cleanly across the green)
  const cupX = 0.34;
  const cupZ = -0.24;
  b.cyl('matte', '#070c10', 0.135, 0.135, 0.02, { x: cupX, y: greenY + 0.002, z: cupZ }, 32);
  b.torus('metal', loft ? '#f5efe3' : '#d8e3f2', 0.142, 0.014, { x: cupX, y: greenY + 0.012, z: cupZ, rx: Math.PI / 2 }, Math.PI * 2, 32);

  // White/chrome flagstick rising cleanly out of the cup + golden finial. It pops up when the ball drops, so it reaches below the green.
  const poleH = 2.48;
  const sunk = 0.14;
  const stick = new THREE.Group();
  const sb = new Batch();
  sb.cyl('satin', loft ? '#fbf8f2' : '#e6eef9', 0.022, 0.026, poleH + sunk, { x: cupX, y: greenY + (poleH - sunk) / 2, z: cupZ }, 14);
  sb.ball('metal', BRASS, 0.052, { x: cupX, y: greenY + poleH + 0.03, z: cupZ }, 14);
  // Subtle red/gold collar accent near the base of the stick
  sb.cyl('satin', '#d93829', 0.03, 0.03, 0.14, { x: cupX, y: greenY + 0.34, z: cupZ }, 14);
  stick.add(sb.build(kit.mats));
  group.add(stick);

  // Crisp white golf ball poised on the opposite edge of the green
  const ballX = -0.54;
  const ballZ = 0.38;
  b.cyl('matte', '#0b2214', 0.115, 0.12, 0.006, { x: ballX, y: greenY + 0.004, z: ballZ }, 24);
  group.add(b.build(kit.mats));
  // The red line shows that the ball rolls.
  const ballR = 0.115;
  const ball = new Batch().ball('gloss', '#ffffff', ballR, {}, 24).torus('gloss', '#d93829', ballR - 0.002, 0.005, { rz: 0.5 }, TAU, 32).build(kit.mats);
  ball.position.set(ballX, greenY + ballR, ballZ);
  group.add(ball);

  // Glowing cup rim accent (live status)
  const cupGlow = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.014, 8, 36), status);
  cupGlow.rotation.x = Math.PI / 2;
  cupGlow.position.set(cupX, greenY + 0.018, cupZ);
  group.add(cupGlow);

  // Animated waving flag: the classic triangular red pennant
  const flagPivot = new THREE.Group();
  flagPivot.position.set(cupX, greenY + poleH - 0.28, cupZ);
  const flagShape = new THREE.Shape([
    new THREE.Vector2(0, 0.24),
    new THREE.Vector2(0.86, 0.04),
    new THREE.Vector2(0, -0.22),
  ]);
  const flagGeo = new THREE.ExtrudeGeometry(flagShape, { depth: 0.022, bevelEnabled: false });
  flagGeo.translate(0, 0, -0.011);
  const flagMat = new THREE.MeshStandardMaterial({
    color: loft ? '#d8382c' : '#e63e32',
    roughness: 0.45,
    metalness: 0.08,
    emissive: new THREE.Color('#6b110b'),
    emissiveIntensity: loft ? 0.15 : 0.45,
  });
  const flagMesh = new THREE.Mesh(flagGeo, flagMat);
  flagMesh.castShadow = true;
  flagPivot.add(flagMesh);
  // Crisp white stripe emblem on the pennant
  const stripeGeo = new THREE.BoxGeometry(0.055, 0.19, 0.028);
  const stripe = new THREE.Mesh(stripeGeo, new THREE.MeshStandardMaterial({ color: '#fffaf0', roughness: 0.4 }));
  stripe.position.set(0.24, 0.02, 0);
  flagPivot.add(stripe);
  stick.add(flagPivot);

  // Curved glowing dotted aiming line from golf ball -> cup (animated light-wave!)
  const dotGeo = new THREE.SphereGeometry(0.028, 12, 10);
  const aimDots: THREE.Mesh[] = [];
  const p0 = new THREE.Vector2(ballX, ballZ);
  const p2 = new THREE.Vector2(cupX, cupZ);
  // Gentle breaking curve midpoint
  const p1 = new THREE.Vector2(-0.24, -0.14);
  const line = new THREE.QuadraticBezierCurve(p0, p1, p2);
  const putt = line.getLength();
  const dotCount = 7;
  for (let i = 1; i <= dotCount; i++) {
    const dot = new THREE.Mesh(dotGeo, status);
    const at = line.getPoint(i / (dotCount + 1));
    dot.position.set(at.x, greenY + 0.028, at.y);
    group.add(dot);
    aimDots.push(dot);
  }

  // Subtle floating orbital status halo near the crown of the flagstick
  const crownHalo = new THREE.Group();
  crownHalo.position.set(cupX, greenY + poleH + 0.03, cupZ);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.014, 8, 36), status);
  ring.rotation.x = Math.PI / 2 + 0.28;
  crownHalo.add(ring);
  stick.add(crownHalo);

  // Subtle status ring in the green collar
  const accentCollar = new THREE.Mesh(sectorSlab(1.16, 1.21, 0, Math.PI * 1.9999, 0.025, 0.005), status);
  accentCollar.position.y = 0.24;
  group.add(accentCollar);
  void accent;

  // The putt drops, the stick pops up, and two ripples sweep over the green.
  const shine = new Shine(group, kit, loft);
  const flare = shine.flare([[cupX, greenY + poleH + 0.03, cupZ]], 2.6, shine.gold, stick);
  const splash = shine.flare([[cupX, greenY + 0.12, cupZ]], 1.5);
  const green = shine.ripple(loft ? '#b9f5a4' : '#4dffa0', 0.12);
  const gold = shine.ripple();
  green.obj.position.y = greenY + 0.014;
  gold.obj.position.y = greenY + 0.03;
  const spin = new THREE.Vector3();
  const celebrate = (p: number) => {
    const t = ramp(p, 0.02, 0.42);
    const back = ramp(p, 0.86, 0.97);
    const at = line.getPoint(t);
    const way = line.getTangent(t);
    // A tiny hop on the lip, and then down. The green hides the ball below its surface.
    const fall = p < 0.42 ? 0 : p < 0.47 ? Math.sin(((p - 0.42) / 0.05) * Math.PI) * 0.05 : -ramp(p, 0.47, 0.54) * ballR * 2.4;
    ball.visible = p < 0.54 || back > 0;
    if (back > 0) {
      ball.position.set(ballX, greenY + ballR * back, ballZ);
      ball.quaternion.identity();
      ball.scale.setScalar(back);
    } else {
      ball.position.set(at.x, greenY + ballR + fall, at.y);
      ball.quaternion.setFromAxisAngle(spin.set(way.y, 0, -way.x), (t * putt) / ballR);
    }
    // The ball takes the dots that it rolls over, and they come back with it.
    aimDots.forEach((dot, i) => { dot.scale.multiplyScalar(Math.max(0.001, back, 1 - ramp(t * (dotCount + 1), i, i + 1))); });
    stick.position.y = keys(p, [[0.48, 0], [0.54, 0.3], [0.6, 0.2], [0.66, 0.26], [0.78, 0]]);
    flagPivot.rotation.y += Math.sin(p * 90) * 0.16 * swell(p, 0.48, 0.52, 0.6, 0.78);
    flare.set(swell(p, 0.48, 0.55, 0.62, 0.84));
    splash.set(swell(p, 0.46, 0.5, 0.52, 0.66) * 0.9);
    // A ripple starts at the cup and fills the round green.
    const spread = (light: { obj: THREE.Object3D }, to: number, k: number) => {
      light.obj.scale.setScalar(mix(0.12, to, k));
      light.obj.position.setX(cupX * (1 - k)).setZ(cupZ * (1 - k));
    };
    spread(green, 1.06, ramp(p, 0.48, 0.74));
    green.set(swell(p, 0.48, 0.52, 0.62, 0.76) * 0.85);
    spread(gold, 1.42, ramp(p, 0.54, 0.92));
    gold.set(swell(p, 0.54, 0.6, 0.72, 0.92) * 0.9);
  };

  return {
    group,
    seconds: 3.8,
    tick(time, level, pulse, hover, show) {
      // Gentle breeze flutter on the red flag
      flagPivot.rotation.y = 0.35 + Math.sin(time * 2.1) * 0.14 + Math.sin(time * 3.7) * 0.05;
      // Shimmering aim-dot wave flowing from golf ball -> cup
      for (let i = 0; i < aimDots.length; i++) {
        const wave = 0.65 + 0.55 * Math.max(0, Math.sin(time * 3.2 - i * 0.62));
        const boost = 1 + level * 0.3 + hover * 0.15;
        aimDots[i].scale.setScalar(wave * boost);
      }
      crownHalo.rotation.y = time * 0.7;
      crownHalo.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.14);
      ball.scale.setScalar(1);
      if (show !== null) return celebrate(show);
      ball.visible = true;
      ball.position.set(ballX, greenY + ballR, ballZ);
      ball.quaternion.identity();
      stick.position.y = 0;
      shine.rest();
    },
  };
}

// ------------------------------------------------------------------ scales (Sculpted Scales of Justice + Floating Legal Seal)
function buildScalesMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const metalCol = loft ? BRASS : '#d1b06b';
  const metalDark = loft ? '#8f7238' : '#7b6a46';

  const b = new Batch();
  addBaseSteps(b, loft, true);

  // Stepped classical plinth collar + tapered central column
  b.cyl('metal', metalDark, 0.28, 0.36, 0.16, { y: 0.32 }, 24);
  b.torus('metal', metalCol, 0.28, 0.028, { y: 0.41, rx: Math.PI / 2 }, Math.PI * 2, 32);
  b.cyl('metal', metalCol, 0.055, 0.105, 1.96, { y: 1.4 }, 20);
  // Decorative shaft rings + capital
  b.torus('metal', metalCol, 0.095, 0.02, { y: 1.12, rx: Math.PI / 2 }, Math.PI * 2, 24);
  b.torus('metal', metalCol, 0.08, 0.018, { y: 1.92, rx: Math.PI / 2 }, Math.PI * 2, 24);
  b.cyl('metal', metalCol, 0.15, 0.065, 0.14, { y: 2.34 }, 24);
  // Accent floor inlay on top step
  if (!loft) {
    b.add(sector(0.56, 0.62, 0, Math.PI * 2, 48), 'glow', accent, { y: 0.245, gain: 1.2 });
  } else {
    b.add(sector(0.56, 0.6, 0, Math.PI * 2, 48), 'metal', BRASS, { y: 0.244 });
  }
  group.add(b.build(kit.mats));

  // Pivoting balance beam at y = 2.44
  const beamGroup = new THREE.Group();
  beamGroup.position.y = 2.44;
  const beamBatch = new Batch();
  // Horizontal sculpted crossbar with tapered ends + finials
  beamBatch.cyl('metal', metalCol, 0.032, 0.032, 1.72, { rz: Math.PI / 2 }, 14);
  beamBatch.cyl('metal', metalCol, 0.065, 0.045, 0.12, { y: 0.01 }, 16);
  for (const s of [-1, 1]) {
    beamBatch.ball('metal', metalCol, 0.055, { x: s * 0.88 }, 14);
    beamBatch.torus('metal', metalCol, 0.042, 0.012, { x: s * 0.8, y: -0.05 }, Math.PI * 2, 18);
  }
  beamGroup.add(beamBatch.build(kit.mats));

  // Two hanging scale pans (counter-rotated so pans stay level under gravity!)
  const pans: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const pan = new THREE.Group();
    pan.position.set(s * 0.8, -0.06, 0);
    const pb = new Batch();
    const drop = 0.82;
    // Three crisp suspension chains/rods forming a tripod from pivot ring -> saucer rim
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
      const rx = Math.cos(a) * 0.29;
      const rz = Math.sin(a) * 0.29;
      const len = Math.hypot(drop, 0.29);
      const rod = new THREE.CylinderGeometry(0.008, 0.008, len, 6);
      // Orient rod from (0, 0, 0) to (rx, -drop, rz)
      const dir = new THREE.Vector3(rx, -drop, rz).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      rod.applyQuaternion(quat);
      rod.translate(rx / 2, -drop / 2, rz / 2);
      pb.add(rod, 'metal', metalCol);
    }
    // Shallow sculpted brass/gold saucer pan
    pb.cyl('metal', metalCol, 0.34, 0.19, 0.075, { y: -drop - 0.035 }, 32);
    pb.torus('metal', metalCol, 0.34, 0.018, { y: -drop, rx: Math.PI / 2 }, Math.PI * 2, 32);
    pan.add(pb.build(kit.mats));

    // Luminous glowing balance disc inside each pan (live status color!)
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.22, 0.022, 28), status);
    disc.position.y = -drop + 0.006;
    pan.add(disc);

    beamGroup.add(pan);
    pans.push(pan);
  }
  group.add(beamGroup);

  // Floating luminous hexagonal seal / legal crest above the fulcrum
  const seal = new THREE.Group();
  seal.position.y = 2.94;
  const sealMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.045, 6), status);
  sealMesh.rotation.x = Math.PI / 2;
  const sealRim = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.016, 8, 36), kit.mats.metal);
  seal.add(sealMesh, sealRim);
  group.add(seal);

  // The beam tips far to both sides, snaps level, and stands still in gold light while a ring rises around it.
  const shine = new Shine(group, kit, loft);
  const gilt = shine.mesh(mergeGeometries([
    new THREE.CylinderGeometry(0.045, 0.045, 1.74, 12).rotateZ(Math.PI / 2),
    ...[-1, 1].map((s) => new THREE.TorusGeometry(0.345, 0.03, 8, 36).rotateX(Math.PI / 2).translate(s * 0.8, -0.88, 0)),
  ]), shine.gold, 0.45, beamGroup);
  const flare = shine.flare([[0, 0.5, 0], [-0.8, -0.86, 0], [0.8, -0.86, 0]], 1.9, shine.gold, beamGroup);
  const rings = [shine.hoop(shine.gold, 0.022), shine.hoop(shine.gold, 0.012)];

  return {
    group,
    seconds: 3.6,
    tick(time, level, pulse, hover, show) {
      // Gentle living balance motion (weighs slightly deeper when a founder gate awaits!)
      const sway = 0.055 + level * 0.065;
      let tilt = Math.sin(time * 0.9) * sway;
      if (show === null) shine.rest();
      else {
        tilt = mix(tilt, keys(show, [[0, 0], [0.15, 0.38], [0.31, -0.3], [0.41, 0.07], [0.46, 0]]), swell(show, 0, 0.08, 0.84, 1));
        const still = swell(show, 0.42, 0.5, 0.74, 0.94);
        gilt.set(still * 0.85);
        flare.set(still * 0.8);
        rings.forEach((r, i) => {
          const at = show - i * 0.1;
          r.obj.position.y = mix(0.5, 3.15, ramp(at, 0.42, 0.86));
          r.obj.scale.setScalar(mix(1.3, 1.12, ramp(at, 0.42, 0.86)));
          r.set(swell(at, 0.42, 0.5, 0.68, 0.88) * (i ? 0.6 : 1));
        });
      }
      beamGroup.rotation.z = tilt;
      // Level looks level only from the front, so it turns to the home view of the camera.
      beamGroup.rotation.y = mix(Math.sin(time * 0.28) * 0.22, HOME_AZIMUTH, show === null ? 0 : swell(show, 0.1, 0.42, 0.84, 1));
      for (const pan of pans) pan.rotation.z = -tilt;
      seal.rotation.y = time * 0.55;
      seal.position.y = 2.94 + Math.sin(time * 1.6) * 0.035;
      seal.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.14);
    },
  };
}

// ------------------------------------------------------------------ orrery (Sculptural Armillary / Autonomous Company Orrery)
function buildOrreryMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const metalCol = loft ? BRASS : '#d4b36a';
  const metalCool = loft ? '#9a7e45' : '#8d9cb5';

  const b = new Batch();
  addBaseSteps(b, loft, true);

  // Miniature stepped dais pedestal with radial meridian lines + central spire support
  b.cyl('satin', loft ? '#f5ead6' : '#1b2638', 0.64, 0.72, 0.12, { y: 0.3 }, 48);
  b.torus('metal', metalCol, 0.66, 0.018, { y: 0.36, rx: Math.PI / 2 }, Math.PI * 2, 48);
  if (!loft) {
    b.add(sector(0.76, 0.81, 0, Math.PI * 2, 48), 'glow', '#ffbe55', { y: 0.245, gain: 1.3 });
  }
  // Curved meridian cradle supporting the armillary sphere
  b.cyl('metal', metalCol, 0.06, 0.12, 0.68, { y: 0.68 }, 20);
  b.torus('metal', metalCol, 0.86, 0.032, { y: 1.88, rz: Math.PI }, Math.PI, 48);
  b.torus('metal', metalCool, 0.86, 0.016, { y: 1.88, ry: Math.PI / 2, rz: Math.PI }, Math.PI, 48);
  // Subtle compass tick finials on the cradle horizon
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    b.ball('metal', metalCol, 0.045, { x: Math.sin(a) * 0.86, y: 1.88, z: Math.cos(a) * 0.86 }, 12);
  }
  group.add(b.build(kit.mats));

  // Animated 3-ring armillary orrery centered at y = 1.88
  const center = new THREE.Group();
  center.position.y = 1.88;

  // Outer brass gimbal ring + orbiting agent satellite
  const outerGimbal = new THREE.Group();
  const ob = new Batch();
  ob.torus('metal', metalCol, 0.74, 0.022, { rx: Math.PI / 2 }, Math.PI * 2, 56);
  ob.torus('glow', accent, 0.74, 0.008, { rx: Math.PI / 2, y: 0.026, gain: loft ? 1 : 1.3 }, Math.PI * 2, 48);
  outerGimbal.add(ob.build(kit.mats));
  const sat1 = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 12), status);
  sat1.position.set(0.74, 0, 0);
  outerGimbal.add(sat1);
  outerGimbal.rotation.z = 0.42;
  center.add(outerGimbal);

  // Middle tilted status ring + second orbiting satellite
  const midGimbal = new THREE.Group();
  const midRing = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.017, 10, 48), status);
  midRing.rotation.x = Math.PI / 2;
  const sat2 = new THREE.Mesh(new THREE.SphereGeometry(0.056, 14, 10), kit.mats.metal);
  sat2.position.set(-0.56, 0, 0);
  midGimbal.add(midRing, sat2);
  midGimbal.rotation.set(0.58, 0.4, -0.35);
  center.add(midGimbal);

  // Inner fast precision ring + third orbiting satellite
  const innerGimbal = new THREE.Group();
  const ib = new Batch();
  ib.torus('metal', metalCool, 0.39, 0.014, { rx: Math.PI / 2 }, Math.PI * 2, 42);
  innerGimbal.add(ib.build(kit.mats));
  const sat3 = new THREE.Mesh(new THREE.SphereGeometry(0.048, 14, 10), status);
  sat3.position.set(0, 0, 0.39);
  innerGimbal.add(sat3);
  innerGimbal.rotation.set(-0.62, 0, 0.52);
  center.add(innerGimbal);

  // Glowing golden Founder core at the center of the orrery
  const core = new THREE.Group();
  const coreOrb = new THREE.Mesh(new THREE.OctahedronGeometry(0.18, 1), status);
  const coreHalo = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.012, 8, 32), kit.mats.metal);
  coreHalo.rotation.x = Math.PI / 2;
  core.add(coreOrb, coreHalo);
  center.add(core);

  group.add(center);

  // The rings speed up, fall into one plane with all three satellites in a row, and then go their own ways again.
  const shine = new Shine(center, kit, loft);
  const cyan = loft ? '#1c9fc4' : '#57dcff';
  const flare = shine.flare([[0, 0, 0]], 3.6);
  const spark = shine.flare([[0, 0, 0]], 1.8, cyan);
  const wave = shine.hoop(cyan, 0.014);
  const IN_LINE = -Math.PI / 4;
  const ray = shine.mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.06, 8).rotateZ(Math.PI / 2).translate(0.53, 0, 0).rotateY(IN_LINE), cyan, 1);
  const locks = [new Lock(), new Lock(), new Lock()];

  return {
    group,
    seconds: 3.9,
    tick(time, level, pulse, hover, show) {
      const speed = 1 + level * 0.45;
      outerGimbal.rotation.y = time * 0.35 * speed;
      midGimbal.rotation.y = -time * 0.58 * speed;
      midGimbal.rotation.x = 0.58 + Math.sin(time * 0.5) * 0.14;
      innerGimbal.rotation.y = time * 0.92 * speed;
      innerGimbal.rotation.z = 0.52 + Math.cos(time * 0.65) * 0.16;
      core.rotation.y = -time * 0.7;
      const size = 1 + level * (pulse - 0.7) * 0.45 + hover * 0.16;
      const p = show ?? 0;
      const held = swell(p, 0.1, 0.44, 0.6, 0.94);
      // Each ring has its satellite at another place, so each one locks at its own angle.
      [outerGimbal, midGimbal, innerGimbal].forEach((g, i) => {
        // Whole turns only, so the end is the start.
        const turns = [1, -2, 3][i] * ramp(p, 0, 0.44) + [1, -1, 2][i] * ramp(p, 0.58, 1);
        g.rotation.y = locks[i].at(g.rotation.y, IN_LINE + [0, Math.PI, Math.PI / 2][i], held) + turns * TAU;
      });
      outerGimbal.rotation.z = 0.42 * (1 - held);
      midGimbal.rotation.x *= 1 - held;
      midGimbal.rotation.z = -0.35 * (1 - held);
      innerGimbal.rotation.x = -0.62 * (1 - held);
      innerGimbal.rotation.z *= 1 - held;
      if (show === null) {
        core.scale.setScalar(size);
        return shine.rest();
      }
      const flash = swell(p, 0.38, 0.47, 0.56, 0.84);
      core.scale.setScalar(size + flash * 0.55);
      flare.set(flash);
      spark.set(flash);
      ray.set(swell(p, 0.42, 0.47, 0.56, 0.68));
      wave.obj.scale.setScalar(mix(0.2, 1.5, ramp(p, 0.46, 0.84)));
      wave.set(swell(p, 0.46, 0.5, 0.64, 0.84));
    },
  };
}

// ------------------------------------------------------------------ film (Cinema Arch + Floating Play Prism)
function buildFilmMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const b = new Batch();
  addBaseSteps(b, loft, true);
  const frameCol = loft ? WALNUT : '#2a374b';
  const trim = loft ? BRASS : '#93a2b8';
  // Twin film-strip pillars with sprocket notches
  for (const s of [-1, 1]) {
    b.box('satin', frameCol, 0.16, 1.95, 0.24, { x: s * 0.62, y: 1.22 }, 0.02);
    for (let i = 0; i < 5; i++) {
      b.box('glow', accent, 0.175, 0.09, 0.09, { x: s * 0.62, y: 0.58 + i * 0.32, gain: loft ? 1 : 1.3 });
    }
  }
  b.box('metal', trim, 1.5, 0.12, 0.28, { y: 2.22 }, 0.02);
  group.add(b.build(kit.mats));

  const prism = new THREE.Group();
  prism.position.y = 1.45;
  const play = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.14, 3), status);
  play.rotation.set(Math.PI / 2, 0, -Math.PI / 2);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.015, 8, 42), status);
  halo.rotation.x = Math.PI / 2 + 0.35;
  prism.add(play, halo);
  group.add(prism);

  // Two reels feed the strips, and the top bar is the lower half of a clapper.
  const reels = [-1, 1].map((s) => {
    const reel = new THREE.Group();
    reel.position.set(s * 0.62, 1.97, 0.185);
    reel.add(new Batch().add(reelShape(), 'metal', trim).build(kit.mats));
    group.add(reel);
    return reel;
  });
  const clapper = new THREE.Group();
  clapper.position.set(-0.74, 2.3, 0);
  const cb = new Batch().box('satin', frameCol, 1.48, 0.1, 0.2, { x: 0.74, y: 0.05 }, 0.01);
  for (let i = 0; i < 4; i++) cb.box('satin', '#f4efe4', 0.15, 0.104, 0.206, { x: 0.24 + i * 0.34, y: 0.05 });
  clapper.add(cb.build(kit.mats));
  group.add(clapper);

  const shine = new Shine(group, kit, loft);
  const shaft = shine.beam(2.8, 0.1, 0.95);
  shaft.obj.position.y = 1.45;
  shaft.obj.rotation.x = -0.3;
  const lens = shine.flare([[0, 1.45, 0.1]], 2.2);
  const snap = shine.flare([[0.5, 2.36, 0]], 1.5);

  return {
    group,
    seconds: 3.2,
    tick(time, level, pulse, hover, show) {
      // Whole turns, so the end is the start.
      const p = show ?? 0;
      const turn = ramp(p, 0, 0.9) * TAU;
      prism.rotation.y = time * 0.55 + turn * 2;
      reels.forEach((r, i) => { r.rotation.z = -time * 0.3 * (i ? 1 : 1.2) - turn * 5; });
      clapper.rotation.z = keys(p, [[0.3, 0], [0.5, 0.5], [0.56, 0], [0.6, 0.06], [0.64, 0]]);
      if (show === null) shine.rest();
      else {
        // The light of a projector flickers a little.
        const light = swell(p, 0.08, 0.24, 0.72, 0.94);
        shaft.set(light * (0.72 + Math.sin(p * 70) * 0.1));
        lens.set(light);
        snap.set(swell(p, 0.54, 0.57, 0.6, 0.72));
      }
      prism.position.y = 1.45 + Math.sin(time * 1.5) * 0.04;
      prism.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.14);
    },
  };
}

/** A film reel: a thin disc with five holes. */
function reelShape(): THREE.BufferGeometry {
  const s = new THREE.Shape().absarc(0, 0, 0.25, 0, TAU, false);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    s.holes.push(new THREE.Path().absarc(Math.cos(a) * 0.145, Math.sin(a) * 0.145, 0.058, 0, TAU, true));
  }
  return new THREE.ExtrudeGeometry(s, { depth: 0.04, bevelEnabled: false, curveSegments: 10 }).translate(0, 0, -0.02);
}

// ------------------------------------------------------------------ music (Sculpted Guitar, Boutique Tube Amp & Chord-Strum Encore)
/** Double-cutaway electric/acoustic guitar body silhouette centered around x = 0, y = 0..0.86. */
function guitarBodyShape(): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(0.24, 0, 0.37, 0.12, 0.36, 0.32);
  s.bezierCurveTo(0.35, 0.43, 0.22, 0.47, 0.22, 0.54);
  s.bezierCurveTo(0.22, 0.62, 0.31, 0.68, 0.28, 0.8);
  s.bezierCurveTo(0.26, 0.86, 0.19, 0.84, 0.15, 0.77);
  s.bezierCurveTo(0.12, 0.73, 0.09, 0.74, 0.075, 0.76);
  s.lineTo(-0.075, 0.76);
  s.bezierCurveTo(-0.09, 0.74, -0.12, 0.74, -0.16, 0.81);
  s.bezierCurveTo(-0.2, 0.89, -0.28, 0.89, -0.31, 0.78);
  s.bezierCurveTo(-0.34, 0.66, -0.22, 0.62, -0.22, 0.54);
  s.bezierCurveTo(-0.22, 0.47, -0.35, 0.43, -0.36, 0.32);
  s.bezierCurveTo(-0.37, 0.12, -0.24, 0, 0, 0);
  return s;
}

function buildMusicMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const brass = loft ? BRASS : '#d4b36a';
  const stageSlate = loft ? '#2b2428' : '#15121d';
  const cabCol = loft ? '#c9ad84' : '#1d1a26';
  const grilleCol = loft ? '#523b2c' : '#2b2434';
  const woodCol = loft ? WALNUT : '#3d2820';
  const bodyCol = loft ? '#8f3a29' : '#3a2238';
  const pickCol = loft ? '#f5ead6' : '#c9b492';
  const fretCol = loft ? '#231917' : '#100d15';
  const amber = loft ? '#e5922c' : '#ffaa44';
  const filamentCol = loft ? '#ffd27a' : '#ffbe55';
  const foot = 0.36;

  const b = new Batch();
  addBaseSteps(b, loft, true);

  // Circular acoustic recording-stage dais with inlaid vinyl groove rings & brass bevel rim
  b.cyl('satin', stageSlate, 0.84, 0.9, 0.12, { y: 0.3 }, 56);
  b.torus('metal', brass, 0.85, 0.02, { y: foot, rx: Math.PI / 2 }, TAU, 56);
  b.add(sector(0.68, 0.71, 0, TAU, 48), 'metal', brass, { y: foot + 0.003 });
  b.add(sector(0.56, 0.585, 0, TAU, 48), loft ? 'satin' : 'glow', amber, { y: foot + 0.004, gain: loft ? 1 : 1.05 });
  b.add(sector(0.42, 0.44, 0, TAU, 44), 'metal', brass, { y: foot + 0.003 });

  // Boutique Tube Amplifier Stack anchored on the rear stage deck (z = -0.28)
  const ampZ = -0.28;
  // Lower 2x12 speaker cabinet (y = 0.36..1.08)
  b.box('satin', cabCol, 0.96, 0.72, 0.42, { y: foot + 0.36, z: ampZ }, 0.028);
  for (const sx of [-1, 1]) for (const sy of [foot + 0.04, foot + 0.68]) for (const sz of [-0.19, 0.19]) {
    b.box('metal', brass, 0.068, 0.068, 0.068, { x: sx * 0.46, y: sy, z: ampZ + sz }, 0.012);
  }
  // Recessed woven grille cloth, brass piping frame & dual speaker cone silhouettes
  b.box('fabric', grilleCol, 0.82, 0.56, 0.024, { y: foot + 0.36, z: ampZ + 0.204 }, 0.006);
  for (const sy of [-0.29, 0.29]) b.box('metal', brass, 0.86, 0.022, 0.026, { y: foot + 0.36 + sy, z: ampZ + 0.208 }, 0.004);
  for (const sx of [-0.42, 0.42]) b.box('metal', brass, 0.022, 0.6, 0.026, { x: sx, y: foot + 0.36, z: ampZ + 0.208 }, 0.004);
  for (const sx of [-0.2, 0.2]) {
    b.torus('metal', brass, 0.165, 0.012, { x: sx, y: foot + 0.36, z: ampZ + 0.214 }, TAU, 28);
    b.cyl('satin', stageSlate, 0.056, 0.072, 0.018, { x: sx, y: foot + 0.36, z: ampZ + 0.212, rx: Math.PI / 2 }, 18);
  }
  b.box('metal', brass, 0.2, 0.048, 0.02, { y: foot + 0.58, z: ampZ + 0.218 }, 0.006);

  // Upper open-top walnut & brass tube amplifier head (y = 1.08..1.44)
  const headY = foot + 0.72;
  b.box('wood', woodCol, 0.88, 0.34, 0.34, { y: headY + 0.17, z: ampZ }, 0.02);
  b.box('metal', brass, 0.84, 0.024, 0.3, { y: headY + 0.35, z: ampZ }, 0.006);
  // Front brass control panel, 5 rotary tone knobs & glowing amber pilot jewel
  b.box('metal', brass, 0.78, 0.16, 0.018, { y: headY + 0.17, z: ampZ + 0.172 }, 0.004);
  for (let i = 0; i < 5; i++) {
    b.cyl('satin', stageSlate, 0.026, 0.03, 0.032, { x: -0.26 + i * 0.12, y: headY + 0.16, z: ampZ + 0.188, rx: Math.PI / 2 }, 14);
    b.cyl('metal', brass, 0.012, 0.012, 0.036, { x: -0.26 + i * 0.12, y: headY + 0.16, z: ampZ + 0.188, rx: Math.PI / 2 }, 10);
  }
  b.ball('glow', amber, 0.024, { x: 0.32, y: headY + 0.16, z: ampZ + 0.186, gain: loft ? 1.15 : 1.5 }, 12);

  // Side protective brass tube cage rails & 4 glass vacuum tube envelopes on the amp head deck
  const tubeXs = [-0.24, -0.08, 0.08, 0.24];
  const tubeDeckY = headY + 0.36;
  for (const sx of [-0.38, 0.38]) {
    for (const sz of [-0.1, 0.1]) {
      b.cyl('metal', brass, 0.012, 0.014, 0.24, { x: sx, y: tubeDeckY + 0.12, z: ampZ + sz }, 8);
    }
    b.cyl('metal', brass, 0.012, 0.012, 0.22, { x: sx, y: tubeDeckY + 0.24, z: ampZ, rx: Math.PI / 2 }, 8);
  }
  for (const tx of tubeXs) {
    b.cyl('metal', brass, 0.044, 0.048, 0.042, { x: tx, y: tubeDeckY + 0.02, z: ampZ }, 16);
    b.cyl('glass', loft ? '#f4e6d2' : '#9ed4f0', 0.036, 0.038, 0.17, { x: tx, y: tubeDeckY + 0.125, z: ampZ }, 16);
    b.ball('glass', loft ? '#f4e6d2' : '#9ed4f0', 0.036, { x: tx, y: tubeDeckY + 0.21, z: ampZ }, 14);
  }

  // Sculpted brass A-frame guitar stand on the front stage deck (z = +0.20)
  const standZ = 0.2;
  for (const sx of [-1, 1]) {
    b.cyl('metal', brass, 0.016, 0.02, 0.44, { x: sx * 0.18, y: foot + 0.21, z: standZ - 0.02, rz: sx * 0.18 }, 10);
    b.cyl('metal', brass, 0.014, 0.018, 0.42, { x: sx * 0.14, y: foot + 0.2, z: standZ - 0.11, rx: -0.34 }, 10);
    // Cushioned lower cradle arms supporting the guitar body
    b.cyl('metal', brass, 0.015, 0.015, 0.18, { x: sx * 0.15, y: foot + 0.18, z: standZ + 0.04, rx: Math.PI / 2 }, 10);
    b.ball('satin', stageSlate, 0.024, { x: sx * 0.15, y: foot + 0.18, z: standZ + 0.13 }, 10);
  }
  b.cyl('metal', brass, 0.013, 0.013, 0.28, { y: foot + 0.36, z: standZ - 0.06, rz: Math.PI / 2 }, 8);
  group.add(b.build(kit.mats));

  // Live-status VU meter strip along the upper amp faceplate
  const vuStrip = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.028, 0.018), status);
  vuStrip.position.set(0, headY + 0.295, ampZ + 0.174);
  group.add(vuStrip);

  // Animated glowing vacuum-tube filament cores (surge warmly during overdrive & chord strum)
  const tubes = new THREE.Group();
  tubes.position.set(0, tubeDeckY + 0.04, ampZ);
  const filamentMat = new THREE.MeshBasicMaterial({ color: loft ? new THREE.Color(filamentCol) : kit.glow(filamentCol, 1.35) });
  const filamentGeo = new THREE.CylinderGeometry(0.014, 0.018, 0.13, 12).translate(0, 0.065, 0);
  const filaments: THREE.Mesh[] = [];
  for (const tx of tubeXs) {
    const core = new THREE.Mesh(filamentGeo, filamentMat);
    core.position.x = tx;
    tubes.add(core);
    filaments.push(core);
  }
  group.add(tubes);

  // Hero Guitar Sculpture (cradled on the front A-frame stand at y = foot + 0.18 = 0.54, z = 0.20)
  const guitar = new THREE.Group();
  const guitarBaseY = foot + 0.18;
  guitar.position.set(0, guitarBaseY, standZ + 0.02);
  const gb = new Batch();
  const bodyGeo = new THREE.ExtrudeGeometry(guitarBodyShape(), {
    depth: 0.084,
    bevelEnabled: true,
    bevelThickness: 0.016,
    bevelSize: 0.014,
    bevelSegments: 2,
    curveSegments: 16,
  }).translate(0, 0, -0.042);
  gb.add(bodyGeo, loft ? 'gloss' : 'satin', bodyCol);
  // Stylized pickguard, bridge, stopbar tailpiece, dual brass humbuckers & volume/tone knobs
  gb.box('satin', pickCol, 0.16, 0.34, 0.012, { x: 0.16, y: 0.38, z: 0.058, rz: -0.14 }, 0.008);
  gb.box('metal', brass, 0.18, 0.032, 0.024, { y: 0.2, z: 0.064 }, 0.006);
  gb.box('metal', brass, 0.19, 0.034, 0.028, { y: 0.29, z: 0.066 }, 0.006);
  for (const py of [0.41, 0.65]) {
    gb.box('metal', brass, 0.185, 0.076, 0.024, { y: py, z: 0.064 }, 0.008);
    gb.box('satin', fretCol, 0.145, 0.04, 0.028, { y: py, z: 0.066 }, 0.004);
  }
  for (const [kx, ky] of [[0.18, 0.24], [0.24, 0.35], [0.15, 0.14]] as const) {
    gb.cyl('metal', brass, 0.024, 0.028, 0.026, { x: kx, y: ky, z: 0.068, rx: Math.PI / 2 }, 12);
  }
  gb.cyl('metal', brass, 0.012, 0.012, 0.032, { x: -0.17, y: 0.63, z: 0.066, rx: Math.PI / 2 }, 10);

  // Tapered neck, dark fretboard, 10 brass frets, position inlay dots & brass nut
  gb.box('wood', woodCol, 0.125, 1.24, 0.054, { y: 1.36, z: 0.012 }, 0.016);
  gb.box('satin', fretCol, 0.132, 1.22, 0.018, { y: 1.37, z: 0.046 }, 0.004);
  for (let i = 0; i < 10; i++) {
    const fy = 0.84 + i * 0.114;
    gb.box('metal', brass, 0.134, 0.01, 0.012, { y: fy, z: 0.058 });
    if (i === 1 || i === 3 || i === 5 || i === 7) {
      gb.cyl('satin', pickCol, 0.015, 0.015, 0.006, { y: fy + 0.057, z: 0.056, rx: Math.PI / 2 }, 10);
    }
  }
  gb.box('metal', brass, 0.136, 0.02, 0.022, { y: 1.98, z: 0.06 }, 0.004);

  // Sculpted angled headstock with 6 brass tuning pegs (3 per side)
  gb.at({ y: 1.98, z: 0.02, rx: -0.14 }, () => {
    gb.box(loft ? 'gloss' : 'satin', bodyCol, 0.18, 0.34, 0.036, { y: 0.17 }, 0.014);
    gb.box('metal', brass, 0.06, 0.12, 0.04, { y: 0.15 }, 0.006);
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
      const py = 0.08 + i * 0.095;
      gb.cyl('metal', brass, 0.012, 0.012, 0.04, { x: s * 0.052, y: py, z: 0.026, rx: Math.PI / 2 }, 8);
      gb.cyl('metal', brass, 0.009, 0.009, 0.065, { x: s * 0.11, y: py, rz: Math.PI / 2 }, 8);
      gb.box('metal', brass, 0.034, 0.048, 0.018, { x: s * 0.145, y: py }, 0.006);
    }
  });
  guitar.add(gb.build(kit.mats));

  // Live-status glowing rosette inlay seated cleanly between the bridge & neck pickups
  const bodyCrest = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.011, 8, 28), status);
  bodyCrest.position.set(0, 0.53, 0.06);
  guitar.add(bodyCrest);

  // Six individually animated guitar strings spanning bridge (y = 0.29) -> nut (y = 1.98)
  const stringXs = [-0.045, -0.027, -0.009, 0.009, 0.027, 0.045];
  const stringMat = new THREE.MeshBasicMaterial({ color: loft ? '#ecd084' : '#ffe6a3' });
  const strings: THREE.Mesh[] = stringXs.map((sx, i) => {
    const r = 0.0052 - i * 0.00042;
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1.69, 6), stringMat);
    mesh.position.set(sx, 1.135, 0.072);
    guitar.add(mesh);
    return mesh;
  });
  group.add(guitar);

  // Floating harmonic soundwave rings orbiting around the upper guitar neck & tube amp
  const rings: THREE.Mesh[] = [];
  const wave = new THREE.Group();
  const waveBaseY = 1.92;
  wave.position.y = waveBaseY;
  for (let i = 0; i < 3; i++) {
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.44 + i * 0.18, 0.014, 8, 42), status);
    r.rotation.x = Math.PI / 2 + (i - 1) * 0.26;
    wave.add(r);
    rings.push(r);
  }
  group.add(wave);

  // Signature celebration: Chord-Strum Encore!
  // Tubes warm up & flare amber, all 6 strings strum sequentially low-to-high with damped oscillation,
  // guitar lifts in an encore bow while twin golden/accent soundwave hoops and a stage ripple radiate outward.
  const shine = new Shine(group, kit, loft);
  const tubeFlares = shine.flare(
    [...tubeXs.map((tx): [number, number, number] => [tx, tubeDeckY + 0.12, ampZ]), [0, 1.07, standZ + 0.1]],
    1.55,
    amber,
  );
  const strumFlare = shine.flare([[0, 0.43, 0.1], [0, 0.63, 0.1], [0, 1.05, 0.1]], 1.45, accent, guitar);
  const waveGold = shine.hoop(shine.gold, 0.02);
  const waveAccent = shine.hoop(accent, 0.016);
  const stageRipple = shine.ripple(amber, 0.11);
  stageRipple.obj.position.y = foot + 0.012;

  return {
    group,
    seconds: 3.6,
    tick(time, level, pulse, hover, show) {
      const p = show ?? 0;
      const speed = 1 + level * 0.45;
      const overdrive = show === null ? 0 : swell(p, 0.04, 0.2, 0.68, 0.94);
      const encoreLift = show === null
        ? 0
        : keys(p, [[0, 0], [0.16, -0.025], [0.42, 0.16], [0.72, 0.13], [0.98, 0]]);
      const encoreSway = show === null
        ? 0
        : keys(p, [[0, 0], [0.16, -0.16], [0.46, 0.22], [0.74, -0.08], [0.98, 0]]);
      const encoreTilt = show === null
        ? 0
        : keys(p, [[0, 0], [0.16, -0.06], [0.44, 0.1], [0.76, 0.05], [0.98, 0]]);

      // Subtle idle resonance + heroic encore lift & bow
      guitar.position.y = guitarBaseY + Math.sin(time * 1.4) * 0.008 + encoreLift;
      guitar.rotation.set(encoreTilt, encoreSway, Math.sin(time * 1.2) * 0.012);
      guitar.scale.setScalar(1 + hover * 0.05 + overdrive * 0.04);

      // Vacuum tube filament pulse & celebration overdrive surge
      filaments.forEach((core, i) => {
        const idleGlow = 1 + Math.sin(time * 2.6 + i * 0.9) * 0.06 + level * (pulse - 0.7) * 0.28;
        const boost = overdrive * (0.42 + Math.sin(p * 42 - i * 0.8) * 0.1);
        core.scale.set(1 + boost * 0.6, idleGlow + boost, 1 + boost * 0.6);
      });

      // Staggered 6-string low-to-high chord strum cascade with damped harmonic vibration
      strings.forEach((str, i) => {
        const start = 0.18 + i * 0.042;
        if (show === null || p <= start) {
          str.position.x = stringXs[i];
          str.scale.set(1, 1, 1);
          return;
        }
        const env = swell(p, start, start + 0.03, start + 0.16, Math.min(0.96, start + 0.56));
        const vib = Math.sin((p - start) * 110) * env;
        str.position.x = stringXs[i] + vib * 0.024;
        str.scale.set(1 + env * 0.85, 1, 1 + env * 0.45);
      });

      // Floating harmonic soundwave crown
      wave.position.y = waveBaseY + Math.sin(time * 1.5) * 0.035 + encoreLift * 0.45;
      wave.rotation.y = time * 0.45 * speed + ramp(p, 0.02, 0.96) * TAU * 2;
      rings.forEach((r, i) => {
        const s = 0.95 + Math.sin(time * 2.2 - i * 0.7) * 0.07 + level * (pulse - 0.7) * 0.3 + hover * 0.1;
        const chord = overdrive * (0.14 + Math.sin(p * 34 - i * 1.2) * 0.1);
        r.scale.setScalar(s + chord);
      });

      if (show === null) return shine.rest();
      tubeFlares.set(overdrive * (0.85 + Math.sin(p * 36) * 0.1));
      strumFlare.set(swell(p, 0.18, 0.32, 0.56, 0.86) * (0.78 + Math.sin(p * 48) * 0.15));
      waveGold.obj.position.y = 1.15 + encoreLift * 0.5;
      waveGold.obj.scale.setScalar(mix(0.32, 1.85, ramp(p, 0.24, 0.78)));
      waveGold.set(swell(p, 0.24, 0.32, 0.56, 0.78) * 0.95);
      waveAccent.obj.position.y = 1.72 + encoreLift * 0.5;
      waveAccent.obj.scale.setScalar(mix(0.3, 1.92, ramp(p, 0.38, 0.9)));
      waveAccent.set(swell(p, 0.38, 0.46, 0.68, 0.9) * 0.9);
      stageRipple.obj.scale.setScalar(mix(0.22, 1.44, ramp(p, 0.28, 0.88)));
      stageRipple.set(swell(p, 0.28, 0.38, 0.68, 0.88) * 0.88);
    },
  };
}

// ------------------------------------------------------------------ chart (Exchange Spire: Ascending Market Columns, Live Trendline & Breakout Crest)
function buildChartMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const brass = loft ? BRASS : '#d4b36a';
  const slate = loft ? '#243734' : '#141f2e';
  const emerald = loft ? '#2b8a5b' : '#34e69a';
  const foot = 0.36;
  const barFoot = foot + 0.06;
  const xs = [-0.52, -0.26, 0, 0.26, 0.52];
  const heights = [0.56, 0.96, 0.8, 1.38, 1.88];
  const surgeTargets = [1.26, 1.3, 1.56, 1.36, 1.38];

  const b = new Batch();
  addBaseSteps(b, loft, true);

  // Architectural dark-slate & brushed-brass exchange dais with concentric ticker dial rings
  b.cyl('satin', slate, 0.8, 0.86, 0.12, { y: 0.3 }, 56);
  b.torus('metal', brass, 0.82, 0.02, { y: foot, rx: Math.PI / 2 }, TAU, 56);
  b.add(sector(0.67, 0.695, 0, TAU, 48), 'metal', brass, { y: foot + 0.003 });
  b.add(sector(0.73, 0.755, 0, TAU, 48), loft ? 'satin' : 'glow', emerald, { y: foot + 0.004, gain: loft ? 1 : 1.15 });

  // Horizontal brass baseline cradle, five column sockets & rear elevation reference frame
  b.box('metal', brass, 1.38, 0.04, 0.26, { y: foot + 0.02 }, 0.008);
  for (const x of xs) {
    b.box('metal', brass, 0.19, 0.036, 0.19, { x, y: foot + 0.052 }, 0.006);
  }
  const railZ = -0.11;
  const stanchionH = 1.54;
  for (const s of [-1, 1]) {
    b.cyl('metal', brass, 0.014, 0.018, stanchionH, { x: s * 0.66, y: foot + stanchionH / 2, z: railZ }, 10);
    b.ball('metal', brass, 0.028, { x: s * 0.66, y: foot + stanchionH, z: railZ }, 10);
  }
  for (const dy of [0.5, 0.98, 1.46]) {
    b.cyl('metal', brass, 0.008, 0.008, 1.32, { y: foot + dy, z: railZ, rz: Math.PI / 2 }, 8);
  }
  group.add(b.build(kit.mats));

  // Five individually animated market columns (unit-height shaft + non-distorting brass crown cap)
  const loftCols = ['#dfd1b7', '#d4be96', '#c8b28d', '#3e9669', accent];
  const darkCols = ['#4ca6d8', '#48c4cf', '#3fa3b8', '#34e09b', accent];
  const shafts: THREE.Group[] = [];
  const caps: THREE.Group[] = [];
  const trendNodes: THREE.Mesh[] = [];
  const nodeGeo = new THREE.SphereGeometry(0.03, 12, 10);
  const capWaferGeo = new THREE.BoxGeometry(0.132, 0.012, 0.132);

  xs.forEach((x, i) => {
    const shaft = new THREE.Group();
    shaft.position.set(x, barFoot, 0);
    const sb = new Batch();
    sb.box(loft ? 'satin' : 'glass', loft ? loftCols[i] : darkCols[i], 0.152, 1, 0.152, { y: 0.5 });
    sb.box(loft ? 'metal' : 'glow', loft ? brass : emerald, 0.022, 1, 0.014, { y: 0.5, z: 0.076, gain: loft ? 1 : 0.85 });
    shaft.add(sb.build(kit.mats));
    group.add(shaft);
    shafts.push(shaft);

    const cap = new THREE.Group();
    cap.position.set(x, barFoot + heights[i], 0);
    const cb = new Batch();
    cb.box('metal', brass, 0.176, 0.032, 0.176, { y: 0.016 }, 0.004);
    cb.cyl('metal', brass, 0.009, 0.012, 0.076, { y: 0.068 }, 8);
    cap.add(cb.build(kit.mats));
    const wafer = new THREE.Mesh(capWaferGeo, status);
    wafer.position.y = 0.036;
    cap.add(wafer);
    group.add(cap);
    caps.push(cap);

    const node = new THREE.Mesh(nodeGeo, status);
    node.position.set(x, barFoot + heights[i] + 0.06, 0.12);
    group.add(node);
    trendNodes.push(node);
  });

  // Articulated ascending trendline segments connecting consecutive bar peaks
  const segGeo = new THREE.CylinderGeometry(0.012, 0.012, 1, 8).translate(0, 0.5, 0);
  const trendSegs: THREE.Mesh[] = [];
  for (let i = 0; i < xs.length - 1; i++) {
    const seg = new THREE.Mesh(segGeo, status);
    group.add(seg);
    trendSegs.push(seg);
  }

  // Sculpted apex breakout arrow crest + counter-tilted orbital status rings above the tallest column
  const crest = new THREE.Group();
  const crestBaseGap = 0.34;
  crest.position.set(xs[4], barFoot + heights[4] + crestBaseGap, 0);
  const upperTip = new THREE.Mesh(new THREE.ConeGeometry(0.145, 0.28, 4), status);
  upperTip.position.y = 0.09;
  const lowerTail = new THREE.Mesh(new THREE.ConeGeometry(0.145, 0.13, 4), status);
  lowerTail.rotation.x = Math.PI;
  lowerTail.position.y = -0.115;
  const crestTrim = new Batch()
    .torus('metal', brass, 0.155, 0.014, { y: -0.05, rx: Math.PI / 2, rz: Math.PI / 4 }, TAU, 4)
    .build(kit.mats);
  const ringOuter = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.014, 8, 36), status);
  ringOuter.rotation.x = Math.PI / 2 + 0.35;
  const ringInner = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.011, 8, 32), status);
  ringInner.rotation.set(Math.PI / 2 - 0.42, 0.3, 0);
  crest.add(upperTip, lowerTail, crestTrim, ringOuter, ringInner);
  group.add(crest);

  // Milestone surge celebration: consolidation dip -> staggered bullish cascade -> apex breakout ignition
  const shine = new Shine(group, kit, loft);
  const glows = new THREE.InstancedMesh(new THREE.BoxGeometry(0.19, 1, 0.19).translate(0, 0.5, 0), undefined, heights.length);
  glows.position.y = barFoot;
  glows.frustumCulled = false;
  const glow = shine.wrap(glows, shine.gold, 0.25);
  const m = new THREE.Matrix4();
  const peakGold = shine.flare([[0, 0.04, 0]], 3.0, shine.gold, crest);
  const peakEmerald = shine.flare([[0, 0.04, 0]], 1.85, emerald, crest);
  const apexHoop = shine.hoop(shine.gold, 0.018);
  const daisRipple = shine.ripple(emerald, 0.11);
  daisRipple.obj.position.y = foot + 0.012;

  const upAxis = new THREE.Vector3(0, 1, 0);
  const tmpDir = new THREE.Vector3();
  const curHeights = new Float64Array(heights.length);

  return {
    group,
    seconds: 3.6,
    tick(time, level, pulse, hover, show) {
      const p = show ?? 0;
      const apexFlash = swell(p, 0.42, 0.52, 0.66, 0.9);
      const lift = swell(p, 0.38, 0.52, 0.72, 0.96) * 0.26;

      for (let i = 0; i < heights.length; i++) {
        const lag = i * 0.055;
        const surge = show === null
          ? 1
          : keys(p, [
              [0, 1],
              [0.12 + i * 0.012, 0.8],
              [0.34 + lag, surgeTargets[i]],
              [0.44 + lag, surgeTargets[i] * 0.96],
              [0.72, surgeTargets[i] * 0.97],
              [0.98, 1],
            ]);
        const breath = Math.sin(time * 1.45 - i * 0.58) * 0.022 * (1 + level * 0.8 + hover * 0.4);
        const h = heights[i] * (surge + breath);
        curHeights[i] = h;
        shafts[i].scale.y = h;
        caps[i].position.y = barFoot + h;
        trendNodes[i].position.y = barFoot + h + 0.06;
        trendNodes[i].scale.setScalar(1 + level * (pulse - 0.7) * 0.35 + (show === null ? 0 : swell(p, 0.16 + lag, 0.28 + lag, 0.68, 0.92) * 0.45));
      }

      for (let i = 0; i < trendSegs.length; i++) {
        const a = trendNodes[i].position;
        const z = trendNodes[i + 1].position;
        tmpDir.subVectors(z, a);
        const len = tmpDir.length();
        trendSegs[i].position.copy(a);
        trendSegs[i].scale.set(1, len, 1);
        trendSegs[i].quaternion.setFromUnitVectors(upAxis, tmpDir.divideScalar(len));
      }

      crest.rotation.y = time * 0.55 + ramp(p, 0.06, 0.96) * TAU * 2;
      ringInner.rotation.z = -time * 0.75;
      crest.position.y = barFoot + curHeights[4] + crestBaseGap + Math.sin(time * 1.8) * 0.035 + lift;
      crest.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.14 + apexFlash * 0.32);

      if (show === null) return shine.rest();
      for (let i = 0; i < heights.length; i++) {
        const up = ramp(p, 0.14 + i * 0.06, 0.34 + i * 0.06);
        glows.setMatrixAt(i, m.makeScale(1, Math.max(0.001, curHeights[i] * up), 1).setPosition(xs[i], 0, 0));
      }
      glows.instanceMatrix.needsUpdate = true;
      glow.set(swell(p, 0.14, 0.24, 0.68, 0.92) * 0.52);
      peakGold.set(apexFlash);
      peakEmerald.set(swell(p, 0.44, 0.54, 0.64, 0.86) * 0.95);
      apexHoop.obj.position.set(crest.position.x, crest.position.y, 0);
      apexHoop.obj.scale.setScalar(mix(0.28, 1.65, ramp(p, 0.46, 0.86)));
      apexHoop.set(swell(p, 0.46, 0.52, 0.68, 0.86) * 0.92);
      daisRipple.obj.scale.setScalar(mix(0.22, 1.38, ramp(p, 0.38, 0.88)));
      daisRipple.set(swell(p, 0.38, 0.48, 0.68, 0.88) * 0.88);
    },
  };
}

// ------------------------------------------------------------------ voice (Acoustic Prism & Harmonic Soundwave Spire)
function buildVoiceMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const brass = loft ? BRASS : '#d4b36a';
  const slate = loft ? '#2f3b4a' : '#182232';
  const slateRim = loft ? '#445366' : '#26354a';
  const cyan = loft ? '#1c9fc4' : '#57dcff';

  const b = new Batch();
  addBaseSteps(b, loft, true);

  // Dark slate & brushed brass acoustic dais pedestal with concentric resonance grooves
  b.cyl('satin', slate, 0.78, 0.84, 0.12, { y: 0.3 }, 56);
  b.torus('metal', brass, 0.8, 0.02, { y: 0.36, rx: Math.PI / 2 }, TAU, 56);
  for (const r of [0.66, 0.52, 0.38]) {
    b.add(sector(r - 0.012, r + 0.012, 0, TAU, 48), 'metal', brass, { y: 0.363 });
  }
  if (!loft) {
    b.add(sector(0.58, 0.605, 0, TAU, 48), 'glow', cyan, { y: 0.364, gain: 1.15 });
  }

  // Central brass acoustic emitter socket + 4 sculpted curved tuning cradle prongs
  b.cyl('satin', slateRim, 0.24, 0.3, 0.14, { y: 0.43 }, 28);
  b.cyl('metal', brass, 0.15, 0.22, 0.12, { y: 0.54 }, 24);
  b.torus('metal', brass, 0.23, 0.016, { y: 0.5, rx: Math.PI / 2 }, TAU, 32);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    b.at({ ry: a }, () => {
      b.box('metal', brass, 0.042, 0.56, 0.075, { y: 0.72, z: 0.34, rx: 0.32 }, 0.012);
      b.ball('metal', brass, 0.036, { y: 1.0, z: 0.43 }, 12);
    });
  }
  group.add(b.build(kit.mats));

  // Glowing acoustic core lens inside the pedestal socket
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.135, 0.024, 24), status);
  lens.position.y = 0.605;
  group.add(lens);

  // Floating acoustic spire assembly centered at y = 1.68
  const spire = new THREE.Group();
  spire.position.y = 1.68;

  // 3 concentric floating harmonic soundwave rings (twin sculpted brass & luminous status arc ripples + node beads)
  const ringSpecs = [
    { r: 0.58, tube: 0.018, rx: 0.42, rz: -0.28, speed: 0.48, turns: [2, 1], align: 0 },
    { r: 0.80, tube: 0.016, rx: -0.36, rz: 0.44, speed: -0.36, turns: [-2, -1], align: Math.PI / 3 },
    { r: 1.02, tube: 0.014, rx: 0.28, rz: 0.32, speed: 0.26, turns: [1, 1], align: (2 * Math.PI) / 3 },
  ] as const;

  const rings: THREE.Group[] = [];
  for (const spec of ringSpecs) {
    const ring = new THREE.Group();
    const rb = new Batch();
    const span = Math.PI * 0.72;
    for (const offset of [0, Math.PI]) {
      rb.torus('metal', brass, spec.r, spec.tube, { rx: Math.PI / 2, ry: offset }, span, 36);
      const mid = offset + span / 2;
      rb.ball('metal', brass, spec.tube * 1.9, { x: Math.cos(mid) * spec.r, z: Math.sin(mid) * spec.r }, 10);
    }
    ring.add(rb.build(kit.mats));
    for (const offset of [0, Math.PI]) {
      const arc = new THREE.Mesh(new THREE.TorusGeometry(spec.r - 0.042, spec.tube * 0.65, 8, 32, span * 0.84), status);
      arc.rotation.set(Math.PI / 2, 0, offset + span * 0.08);
      ring.add(arc);
    }
    spire.add(ring);
    rings.push(ring);
  }

  // Multi-faceted translucent iridescent prism crystal + luminous status core + brass facet waist
  const prism = new THREE.Group();
  const innerCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.21, 0), status);
  innerCore.scale.set(0.72, 1.48, 0.72);
  const prismMat = new THREE.MeshStandardMaterial({
    color: loft ? '#5ac4d8' : '#7ae8ff',
    emissive: new THREE.Color(loft ? '#1c6d88' : '#28a4d4'),
    emissiveIntensity: loft ? 0.35 : 0.65,
    roughness: 0.14,
    metalness: 0.28,
    flatShading: true,
    transparent: true,
    opacity: loft ? 0.6 : 0.54,
    depthWrite: false,
  });
  const outerCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.39, 0), prismMat);
  outerCrystal.scale.set(0.76, 1.54, 0.76);
  const pb = new Batch();
  pb.torus('metal', brass, 0.315, 0.013, { rx: Math.PI / 2 }, TAU, 6);
  pb.cyl('metal', brass, 0.008, 0.052, 0.1, { y: 0.63 }, 6);
  pb.cyl('metal', brass, 0.052, 0.008, 0.1, { y: -0.63 }, 6);
  prism.add(innerCore, outerCrystal, pb.build(kit.mats));
  spire.add(prism);
  group.add(spire);

  // Signature celebration: harmonic resonance wave!
  // Prism flares luminously, expanding golden/cyan ripple rings radiate across the pedestal and prism waist,
  // while the 3 floating harmonic rings spin into aligned horizontal resonance before settling gracefully.
  const shine = new Shine(group, kit, loft);
  const flare = shine.flare([[0, 0, 0]], 3.2, shine.gold, prism);
  const spark = shine.flare([[0, 0, 0]], 1.9, cyan, prism);
  const rippleGold = shine.ripple(shine.gold, 0.11);
  const rippleCyan = shine.ripple(cyan, 0.09);
  rippleGold.obj.position.y = 0.368;
  rippleCyan.obj.position.y = 0.372;
  const waveGold = shine.hoop(shine.gold, 0.018);
  const waveCyan = shine.hoop(cyan, 0.014);
  const locks = ringSpecs.map(() => new Lock());
  void accent;

  return {
    group,
    seconds: 3.5,
    tick(time, level, pulse, hover, show) {
      const p = show ?? 0;
      const held = swell(p, 0.08, 0.4, 0.62, 0.94);
      const lift = held * 0.14;
      const peak = swell(p, 0.32, 0.46, 0.6, 0.86);
      const speed = 1 + level * 0.5;
      const resonance = level * (pulse - 0.7) * 0.4 + hover * 0.12;

      prism.position.y = Math.sin(time * 1.45) * 0.045 + lift;
      prism.rotation.y = time * 0.42 * speed + ramp(p, 0, 0.94) * TAU * 2;
      prism.scale.setScalar(1 + resonance + peak * 0.26);

      rings.forEach((ring, i) => {
        const spec = ringSpecs[i];
        const breath = 1 + Math.sin(time * 2.1 - i * 0.85) * 0.045 + resonance * 0.55;
        const chord = peak * Math.sin(p * 34 - i * 1.15) * 0.075;
        const turns = spec.turns[0] * ramp(p, 0, 0.42) + spec.turns[1] * ramp(p, 0.6, 1);
        ring.rotation.y = locks[i].at(time * spec.speed * speed, HOME_AZIMUTH + spec.align, held) + turns * TAU;
        ring.rotation.x = (spec.rx + Math.sin(time * 1.1 + i * 1.4) * 0.08) * (1 - held);
        ring.rotation.z = (spec.rz + Math.cos(time * 0.95 - i * 1.2) * 0.08) * (1 - held);
        ring.position.y = (Math.sin(time * 1.6 + i * 1.9) * 0.045) * (1 - held) + lift;
        ring.scale.setScalar(breath + chord);
      });

      if (show === null) return shine.rest();
      flare.set(peak);
      spark.set(swell(p, 0.36, 0.48, 0.58, 0.82) * 0.95);
      rippleGold.obj.scale.setScalar(mix(0.24, 1.38, ramp(p, 0.32, 0.78)));
      rippleGold.set(swell(p, 0.32, 0.4, 0.6, 0.78) * 0.9);
      rippleCyan.obj.scale.setScalar(mix(0.22, 1.42, ramp(p, 0.44, 0.9)));
      rippleCyan.set(swell(p, 0.44, 0.52, 0.7, 0.9) * 0.85);
      const waistY = 1.68 + prism.position.y;
      waveGold.obj.position.y = waistY;
      waveGold.obj.scale.setScalar(mix(0.42, 1.62, ramp(p, 0.36, 0.8)));
      waveGold.set(swell(p, 0.36, 0.44, 0.62, 0.8) * 0.95);
      waveCyan.obj.position.y = waistY;
      waveCyan.obj.scale.setScalar(mix(0.38, 1.68, ramp(p, 0.48, 0.92)));
      waveCyan.set(swell(p, 0.48, 0.56, 0.74, 0.92) * 0.85);
    },
  };
}

// ------------------------------------------------------------------ arena (Stadium Jumbotron, Quad Floodlights & Ignition Cauldron)
function buildArenaMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const brass = loft ? BRASS : '#d4b36a';
  const slate = loft ? '#263448' : '#141e2d';
  const slateLight = loft ? '#3a4b63' : '#223146';
  const court = loft ? '#dfd0b5' : '#182436';
  const track = loft ? '#b8543d' : '#312030';
  const lane = loft ? '#f6efe2' : '#ff8d4d';
  const ember = loft ? '#e06b2b' : '#ff7b3b';
  const floodCol = loft ? '#ffe29c' : '#ffd88a';

  const foot = 0.36;
  const gantryY = 2.38;
  const baseR = 0.62;
  const topR = 0.52;
  const b = new Batch();
  addBaseSteps(b, loft, true);

  // Tiered stadium bowl dais with inlaid running track & center-court markings
  b.cyl('satin', slate, 0.84, 0.9, 0.12, { y: 0.3 }, 56);
  b.torus('metal', brass, 0.85, 0.02, { y: foot, rx: Math.PI / 2 }, TAU, 56);
  b.cyl('matte', court, 0.73, 0.74, 0.014, { y: foot + 0.004 }, 56);
  b.torus('metal', brass, 0.74, 0.016, { y: foot + 0.014, rx: Math.PI / 2 }, TAU, 56);
  b.add(sector(0.56, 0.71, 0, TAU, 56), 'matte', track, { y: foot + 0.012 });
  b.add(sector(0.555, 0.57, 0, TAU, 56), loft ? 'satin' : 'glow', lane, { y: foot + 0.014, gain: loft ? 1 : 0.85 });
  b.add(sector(0.21, 0.23, 0, TAU, 40), 'metal', brass, { y: foot + 0.014 });
  b.box(loft ? 'satin' : 'glow', lane, 0.018, 0.004, 1.1, { y: foot + 0.014, gain: loft ? 1 : 0.85 });

  // Quad cantilevered stadium light-tower pylons rising cleanly from bowl shoes to overhead truss ring
  const pylonLen = Math.hypot(gantryY - foot, topR - baseR);
  const pylonTilt = Math.atan2(topR - baseR, gantryY - foot);
  const neckDy = 0.16;
  const neckDz = 0.06;
  const neckLen = Math.hypot(neckDy, neckDz);
  const neckTilt = Math.atan2(neckDz, neckDy);
  const floodHeads: [number, number, number][] = [];
  const coneGeos: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    b.at({ ry: a }, () => {
      // Anchored pylon shoe & outer gusset brace
      b.cyl('satin', slateLight, 0.072, 0.092, 0.12, { y: foot + 0.06, z: baseR }, 16);
      b.torus('metal', brass, 0.078, 0.012, { y: foot + 0.12, z: baseR, rx: Math.PI / 2 }, TAU, 16);
      const gussetDy = 0.34;
      const gussetDz = -0.14;
      b.cyl('metal', brass, 0.014, 0.02, Math.hypot(gussetDy, gussetDz), {
        y: foot + gussetDy / 2,
        z: baseR + 0.12 + gussetDz / 2,
        rx: Math.atan2(gussetDz, gussetDy),
      }, 8);

      // Primary tapered structural pylon + inner brass truss rib
      b.cyl('satin', slateLight, 0.026, 0.042, pylonLen, { y: (foot + gantryY) / 2, z: (baseR + topR) / 2, rx: pylonTilt }, 12);
      b.cyl('metal', brass, 0.011, 0.015, pylonLen, { y: (foot + gantryY) / 2, z: (baseR + topR) / 2 - 0.032, rx: pylonTilt }, 8);

      // Floodlight yoke neck & angled stadium floodlight bank facing inward toward the arena core
      b.cyl('metal', brass, 0.018, 0.024, neckLen, { y: gantryY + neckDy / 2, z: topR + neckDz / 2, rx: neckTilt }, 10);
      b.at({ y: gantryY + neckDy, z: topR + neckDz, rx: -0.58 }, () => {
        b.box('satin', slate, 0.24, 0.115, 0.09, {}, 0.016);
        b.box('metal', brass, 0.26, 0.132, 0.026, { z: -0.04 }, 0.008);
        b.box('glow', floodCol, 0.205, 0.078, 0.016, { z: -0.05, gain: loft ? 1.15 : 1.55 });
      });

      // Radial roof cross-beam tying pylon top to the central suspension hub
      b.box('metal', brass, 0.032, 0.044, topR - 0.12, { y: gantryY + 0.04, z: (topR + 0.12) / 2 }, 0.006);
    });

    // World coordinates of each floodlight lens for converging celebration spotlights
    const headPos = new THREE.Vector3(Math.sin(a) * (topR + neckDz - 0.04), gantryY + neckDy - 0.02, Math.cos(a) * (topR + neckDz - 0.04));
    floodHeads.push([headPos.x, headPos.y, headPos.z]);
    const target = new THREE.Vector3(0, foot + 0.16, 0);
    const dir = target.clone().sub(headPos);
    const len = dir.length();
    const cone = new THREE.CylinderGeometry(0.54, 0.08, len, 20, 1, true).translate(0, len / 2, 0);
    cone.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize()));
    cone.translate(headPos.x, headPos.y, headPos.z);
    coneGeos.push(cone);
  }

  // Overhead twin stadium truss rings, vertical lattice struts & central suspension hub
  b.torus('metal', brass, topR, 0.022, { y: gantryY, rx: Math.PI / 2 }, TAU, 48);
  b.torus('metal', brass, topR, 0.016, { y: gantryY + 0.1, rx: Math.PI / 2 }, TAU, 48);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    b.cyl('metal', brass, 0.009, 0.009, 0.1, { x: Math.sin(a) * topR, y: gantryY + 0.05, z: Math.cos(a) * topR }, 6);
  }
  b.cyl('satin', slate, 0.15, 0.17, 0.12, { y: gantryY + 0.04 }, 24);
  b.torus('metal', brass, 0.16, 0.014, { y: gantryY + 0.1, rx: Math.PI / 2 }, TAU, 24);
  // Central telescoping suspension mast descending to the suspended jumbotron
  b.cyl('metal', brass, 0.032, 0.032, 0.62, { y: gantryY - 0.31 }, 14);

  // Sculpted brass stadium torch cauldron perched atop the overhead gantry hub
  b.cyl('metal', brass, 0.24, 0.13, 0.16, { y: gantryY + 0.18 }, 24);
  b.torus('metal', brass, 0.245, 0.018, { y: gantryY + 0.26, rx: Math.PI / 2 }, TAU, 28);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    b.at({ ry: a }, () => {
      b.box('metal', brass, 0.055, 0.14, 0.018, { y: gantryY + 0.3, z: 0.24, rx: 0.42 }, 0.006);
    });
  }
  group.add(b.build(kit.mats));

  // Center-court glowing status emblem medallion
  const courtCore = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.165, 0.018, 28), status);
  courtCore.position.y = foot + 0.016;
  group.add(courtCore);

  // Suspended 4-sided rotating Stadium Jumbotron Cube centered at y = 1.62
  const jumbotron = new THREE.Group();
  const jumboBaseY = 1.62;
  jumbotron.position.y = jumboBaseY;
  const jb = new Batch();
  jb.box('satin', slate, 0.5, 0.5, 0.5, {}, 0.028);
  for (const sy of [-1, 1]) {
    jb.box('metal', brass, 0.56, 0.044, 0.56, { y: sy * 0.266 }, 0.012);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    jb.box('metal', brass, 0.042, 0.52, 0.042, { x: sx * 0.252, z: sz * 0.252 }, 0.008);
  }
  // Upper swivel collar & lower broadcast ring on the jumbotron
  jb.cyl('metal', brass, 0.07, 0.09, 0.1, { y: 0.33 }, 18);
  jb.torus('metal', brass, 0.19, 0.016, { y: -0.305, rx: Math.PI / 2 }, TAU, 28);
  // 4-sided glowing scoreboard faces (bezel + twin score digit panels + lower ticker bar)
  for (let i = 0; i < 4; i++) {
    jb.at({ ry: (i * Math.PI) / 2 }, () => {
      jb.box('satin', loft ? '#1a2433' : '#0a111c', 0.41, 0.29, 0.016, { z: 0.252 }, 0.004);
      jb.box('glow', floodCol, 0.125, 0.11, 0.016, { x: -0.09, y: -0.012, z: 0.258, gain: loft ? 1.15 : 1.45 });
      jb.box('glow', ember, 0.125, 0.11, 0.016, { x: 0.09, y: -0.012, z: 0.258, gain: loft ? 1.15 : 1.45 });
      jb.box('metal', brass, 0.022, 0.09, 0.02, { y: -0.012, z: 0.258 });
      jb.box('glow', accent, 0.35, 0.026, 0.016, { y: -0.105, z: 0.258, gain: loft ? 1.1 : 1.4 });
    });
  }
  jumbotron.add(jb.build(kit.mats));

  // Luminous live-status ribbon bands & top score headers on the jumbotron
  const tickerGeo = new THREE.BoxGeometry(0.542, 0.032, 0.542);
  for (const sy of [-1, 1]) {
    const band = new THREE.Mesh(tickerGeo, status);
    band.position.y = sy * 0.214;
    jumbotron.add(band);
  }
  const headerGeo = new THREE.BoxGeometry(0.35, 0.042, 0.018);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const header = new THREE.Mesh(headerGeo, status);
    header.position.set(Math.sin(a) * 0.26, 0.094, Math.cos(a) * 0.26);
    header.rotation.y = a;
    jumbotron.add(header);
  }
  const downlight = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.018, 24), status);
  downlight.position.y = -0.295;
  jumbotron.add(downlight);
  group.add(jumbotron);

  // Sculpted Ignition Torch Flame Crystal & Orbital Stadium Halo atop the cauldron
  const flame = new THREE.Group();
  const flameBaseY = gantryY + 0.38;
  flame.position.y = flameBaseY;
  const innerFlame = new THREE.Mesh(new THREE.OctahedronGeometry(0.155, 0), status);
  innerFlame.scale.set(0.74, 1.56, 0.74);
  const outerFlameMat = new THREE.MeshStandardMaterial({
    color: ember,
    emissive: new THREE.Color(loft ? '#b84214' : '#ff6624'),
    emissiveIntensity: loft ? 0.38 : 0.78,
    roughness: 0.16,
    metalness: 0.2,
    flatShading: true,
    transparent: true,
    opacity: loft ? 0.58 : 0.52,
    depthWrite: false,
  });
  const outerFlame = new THREE.Mesh(new THREE.OctahedronGeometry(0.24, 0), outerFlameMat);
  outerFlame.scale.set(0.78, 1.62, 0.78);
  const flameHalo = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.013, 8, 36), status);
  flameHalo.rotation.x = Math.PI / 2 + 0.34;
  flame.add(innerFlame, outerFlame, flameHalo);
  group.add(flame);

  // Signature celebration: Stadium Ignition!
  // Jumbotron dips to charge & spins two full hero turns, quad floodlights ignite converging beams,
  // the overhead cauldron flame surges skyward with a rising gold ignition hoop & ember court ripple.
  const shine = new Shine(group, kit, loft);
  const floodBeams = shine.mesh(mergeGeometries(coneGeos), floodCol, 0.36);
  ((floodBeams.obj as THREE.Mesh).material as THREE.MeshBasicMaterial).map = kit.beam;
  const floodFlares = shine.flare(floodHeads, 1.85, floodCol);
  const torchFlare = shine.flare([[0, 0.1, 0]], 3.3, ember, flame);
  const ignitionHoop = shine.hoop(shine.gold, 0.02);
  const courtRipple = shine.ripple(ember, 0.12);
  courtRipple.obj.position.y = foot + 0.022;

  return {
    group,
    seconds: 3.6,
    tick(time, level, pulse, hover, show) {
      const p = show ?? 0;
      const ignite = swell(p, 0.26, 0.44, 0.64, 0.92);
      const speed = 1 + level * 0.4;
      const pulseBoost = level * (pulse - 0.7) * 0.45 + hover * 0.14;

      const dipLift = show === null
        ? 0
        : keys(p, [[0, 0], [0.18, -0.07], [0.46, 0.14], [0.72, 0.12], [0.98, 0]]);
      jumbotron.position.y = jumboBaseY + Math.sin(time * 1.4) * 0.022 + dipLift;
      jumbotron.rotation.y = time * 0.36 * speed + ramp(p, 0.02, 0.98) * TAU * 2;
      jumbotron.scale.setScalar(1 + hover * 0.06 + swell(p, 0.32, 0.48, 0.68, 0.92) * 0.1);

      const surge = show === null
        ? 0
        : keys(p, [[0, 0], [0.16, -0.05], [0.44, 0.34], [0.68, 0.28], [0.98, 0]]);
      flame.position.y = flameBaseY + Math.sin(time * 2.0) * 0.03 + surge;
      flame.rotation.y = -time * 0.72 * speed - ramp(p, 0.04, 0.96) * TAU * 3;
      flame.scale.setScalar(1 + pulseBoost + ignite * 0.42);

      if (show === null) return shine.rest();
      const beamLight = swell(p, 0.18, 0.34, 0.68, 0.92);
      floodBeams.set(beamLight * (0.76 + Math.sin(p * 48) * 0.08));
      floodFlares.set(swell(p, 0.14, 0.3, 0.7, 0.94) * 0.95);
      torchFlare.set(ignite);
      ignitionHoop.obj.position.y = mix(gantryY + 0.3, gantryY + 0.96, ramp(p, 0.36, 0.86));
      ignitionHoop.obj.scale.setScalar(mix(0.32, 1.64, ramp(p, 0.36, 0.86)));
      ignitionHoop.set(swell(p, 0.36, 0.44, 0.64, 0.86) * 0.95);
      courtRipple.obj.scale.setScalar(mix(0.22, 1.42, ramp(p, 0.28, 0.88)));
      courtRipple.set(swell(p, 0.28, 0.38, 0.68, 0.88) * 0.9);
    },
  };
}

// ------------------------------------------------------------------ beacon (Default geometric mast & octahedron/orb)
function buildBeaconMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const b = new Batch();
  addBaseSteps(b, loft, true);
  if (loft) {
    b.cyl('metal', BRASS, 0.035, 0.06, 2.1, { y: 1.28 }, 14);
    b.torus('metal', BRASS, 0.3, 0.018, { y: 2.62 }, Math.PI * 2, 32);
    b.torus('metal', BRASS, 0.3, 0.018, { y: 2.62, ry: Math.PI / 2 }, Math.PI * 2, 32);
    b.box('satin', accent, 0.8, 0.4, 0.014, { x: 0.45, y: 1.9 });
    b.add(new THREE.CylinderGeometry(0.2, 0.2, 0.014, 3), 'satin', accent, { x: 0.93, y: 1.9, rx: Math.PI / 2 });
  } else {
    b.cyl('metal', '#8c97a8', 0.03, 0.09, 1.9, { y: 1.18 }, 14);
    b.torus('metal', '#8c97a8', 0.22, 0.02, { y: 2.12, rx: Math.PI / 2 }, Math.PI * 2, 32);
    for (let i = 0; i < 3; i++) b.torus('glow', accent, 0.1 + i * 0.012, 0.007, { y: 1.8 - i * 0.45, rx: Math.PI / 2, gain: 1.5 }, Math.PI * 2, 24);
  }
  group.add(b.build(kit.mats));

  const beacon = new THREE.Group();
  beacon.position.y = loft ? 2.62 : 2.75;
  beacon.add(new THREE.Mesh(loft ? new THREE.SphereGeometry(0.24, 24, 16) : new THREE.OctahedronGeometry(0.3), status));
  if (!loft) {
    for (const [r, tilt] of [[0.52, 0.5], [0.68, -0.35]]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.014, 6, 48), status);
      ring.rotation.x = Math.PI / 2 + tilt;
      beacon.add(ring);
    }
  }
  group.add(beacon);

  // A lighthouse: the crystal flares, and two beams sweep over the deck.
  const shine = new Shine(group, kit, loft);
  const sweep = new THREE.Group();
  sweep.position.y = beacon.position.y;
  group.add(sweep);
  const beams = [0, Math.PI].map((turn) => {
    const light = shine.beam(4.6, 0.1, 0.62, shine.gold, sweep);
    light.obj.rotation.set(0.12, turn, 0, 'YXZ');
    return light;
  });
  const flare = shine.flare([[0, 0, 0]], 3.4, shine.gold, sweep);
  const ripple = shine.hoop(accent);
  ripple.obj.position.y = beacon.position.y;

  return {
    group,
    seconds: 3.6,
    tick(time, level, pulse, hover, show) {
      const p = show ?? 0;
      const bright = swell(p, 0, 0.16, 0.74, 1);
      beacon.rotation.y = time * 0.5 + ramp(p, 0, 1) * TAU;
      beacon.scale.setScalar(1 + level * (pulse - 0.7) * 0.5 + hover * 0.15 + bright * 0.28);
      if (show === null) return shine.rest();
      sweep.rotation.y = ramp(p, 0.04, 0.98) * TAU * 1.25;
      for (const b of beams) b.set(bright * 0.8);
      flare.set(bright);
      ripple.obj.scale.setScalar(mix(0.3, 1.7, ramp(p, 0.1, 0.5)));
      ripple.set(swell(p, 0.1, 0.16, 0.3, 0.5) * 0.9);
    },
  };
}

// ------------------------------------------------------------------ prosperity
const GOLD = '#ffc566';
/** The rim of the lowest step, which all monuments share. */
const PLINTH = 1.4;

/** One group per tier. All of them exist from the start, so a new tier only shows or hides them. */
function tierGroups(parent: THREE.Group): { groups: THREE.Group[]; setTier(level: ProsperityLevel): void } {
  const groups = [1, 2, 3].map(() => new THREE.Group());
  const setTier = (level: ProsperityLevel) => groups.forEach((g, i) => { g.visible = level > i; });
  setTier(0);
  parent.add(...groups);
  return { groups, setTier };
}

/** The mirror in the floor leaves these out, as it does with all small props. */
function propsOnly(g: THREE.Group): THREE.Group {
  g.traverse((o) => o.layers.set(PROP_LAYER));
  return g;
}

/**
 * Light around a monument that grows with the company: a warm rim on the plinth, then a ring that floats above, and
 * then a crown with slow arcs and motes. It fits every kind, because it stays outside the plinth and its moving parts.
 */
export function attachProsperityAura(monument: Monument, kit: Kit, accent: string, loft: boolean): Monument {
  const { groups: [rim, halo, crown], setTier } = tierGroups(monument.group);
  const warm = (gain: number) => (loft ? new THREE.Color('#e9ad45') : kit.glow(GOLD, gain));
  const torus = (r: number, tube: number, arc = Math.PI * 2) => new THREE.TorusGeometry(r, tube, 8, Math.max(8, Math.round(arc * 14)), arc).rotateX(Math.PI / 2);

  rim.add(new THREE.Mesh(torus(PLINTH + 0.005, 0.02).translate(0, 0.125, 0), new THREE.MeshBasicMaterial({ color: warm(0.5) })));

  const ring = new Batch().torus(loft ? 'metal' : 'glow', loft ? BRASS : GOLD, PLINTH, 0.022, { rx: Math.PI / 2, gain: loft ? 1 : 1.3 }, Math.PI * 2, 72)
    .torus('glow', accent, PLINTH - 0.085, 0.009, { rx: Math.PI / 2, gain: loft ? 1 : 1.5 }, Math.PI * 2, 72).build(kit.mats, false);
  halo.add(ring);

  const spires = new Batch();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const h = i % 2 ? 0.15 : 0.26;
    spires.at({ x: Math.sin(a) * 1.3, y: 0.12, z: Math.cos(a) * 1.3, ry: a }, () => {
      spires.cyl('metal', BRASS, 0.006, 0.034, h, { y: h / 2 }, 8);
      spires.ball('glow', GOLD, 0.026, { y: h + 0.02, gain: loft ? 1.05 : 1.7 }, 8);
    });
  }
  spires.torus('metal', BRASS, 1.3, 0.02, { y: 0.15, rx: Math.PI / 2 }, Math.PI * 2, 64);
  // Three arcs, so the eye can see the slow turn.
  const shine = new THREE.MeshBasicMaterial({ color: warm(0.75), transparent: true, depthWrite: false });
  const arcs = new THREE.Group();
  const shape = torus(1.58, 0.014, 1.5);
  for (let i = 0; i < 3; i++) {
    const arc = new THREE.Mesh(shape, shine);
    arc.rotation.y = (i / 3) * Math.PI * 2;
    arcs.add(arc);
  }
  const r = rng(Math.round(new THREE.Color(accent).r * 997) + 5);
  const spots = new Float32Array(36 * 3);
  for (let i = 0; i < 36; i++) {
    const a = r() * 6.283;
    const d = 1.15 + r() * 0.75;
    spots.set([Math.sin(a) * d, 0.5 + r() * 2.8, Math.cos(a) * d], i * 3);
  }
  const motes = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(spots, 3)), new THREE.PointsMaterial({
    map: kit.halo, color: warm(0.55), size: loft ? 0.13 : 0.11, transparent: true, depthWrite: false, blending: loft ? THREE.NormalBlending : THREE.AdditiveBlending,
  }));
  crown.add(spires.build(kit.mats, false), arcs, motes);
  for (const g of [rim, halo, crown]) propsOnly(g);

  return {
    group: monument.group,
    seconds: monument.seconds,
    setTier,
    tick(time, level, pulse, hover, show) {
      monument.tick(time, level, pulse, hover, show);
      if (halo.visible) {
        ring.position.y = 2.36 + Math.sin(time * 0.9) * 0.05;
        ring.scale.setScalar(1 + hover * 0.05);
      }
      if (!crown.visible) return;
      arcs.position.y = 0.72 + Math.sin(time * 0.7 + 1) * 0.06;
      arcs.rotation.y = time * 0.22;
      shine.opacity = 0.62 + Math.sin(time * 1.5) * 0.22;
      motes.rotation.y = -time * 0.11;
      motes.position.y = Math.sin(time * 0.45) * 0.16;
      motes.material.opacity = 0.7 + Math.sin(time * 1.9) * 0.2;
    },
  };
}

export interface DeckTrim {
  group: THREE.Group;
  setTier(level: ProsperityLevel): void;
}

/**
 * The same four steps on the deck itself: a second ring round the plaza, then a double rim with lanterns and planters,
 * and then a collar of brass filigree. `free` tells if the rim has room for a lantern at an angle.
 */
export function buildDeckTrim(kit: Kit, accent: string, loft: boolean, o: { radius: number; ring: number; collar: [number, number]; free(angle: number): boolean }): DeckTrim {
  const group = new THREE.Group();
  const { groups, setTier } = tierGroups(group);
  const [one, two, three] = [new Batch(), new Batch(), new Batch()];
  const R = o.radius;
  const Y = loft ? 0.0045 : 0.0065;
  const inlay = (b: Batch, r: number, w: number, gold: boolean, gain: number) =>
    b.add(sector(r - w / 2, r + w / 2, 0, Math.PI * 2, 112), loft ? (gold ? 'metal' : 'satin') : 'glow', gold ? (loft ? BRASS : GOLD) : accent, { y: Y, gain: loft ? 1 : gain });

  inlay(one, o.ring + 0.65, loft ? 0.055 : 0.032, false, 1.15);

  inlay(two, R - 0.62, loft ? 0.05 : 0.026, false, 1);
  inlay(two, R - 0.76, loft ? 0.03 : 0.016, true, 0.75);
  two.add(new THREE.CylinderGeometry(R + 0.03, R + 0.03, 0.035, 128, 1, true), loft ? 'metal' : 'glow', loft ? BRASS : GOLD, { y: loft ? -0.3 : -0.25, gain: loft ? 1 : 1.1 });
  const posts = Math.round((R * Math.PI * 2) / 2.5);
  for (let i = 0; i < posts; i++) {
    const a = ((i + 0.5) / posts) * Math.PI * 2;
    if (o.free(a)) two.at({ x: Math.sin(a) * (R - 0.22), z: Math.cos(a) * (R - 0.22), ry: a }, () => (i % 3 ? lantern(two, loft) : planter(two, loft)));
  }

  const [from, to] = o.collar;
  const mid = (from + to) / 2;
  const size = (to - from) / 2 - 0.045;
  const metal = loft ? BRASS : '#d9b25c';
  for (const r of [from, to]) three.add(sector(r - 0.018, r + 0.018, 0, Math.PI * 2, 96), 'metal', metal, { y: Y });
  // Rings that overlap by half, as in a guilloche, with a light in each second one
  const links = Math.round((mid * Math.PI * 2) / (size * 1.15));
  for (let i = 0; i < links; i++) {
    const a = (i / links) * Math.PI * 2;
    const at = { x: Math.sin(a) * mid, z: Math.cos(a) * mid, ry: a };
    three.add(sector(size - 0.022, size, 0, Math.PI * 2, 24), 'metal', metal, { ...at, y: Y + 0.001 + (i % 2) * 0.0015 });
    if (i % 2) three.add(sector(0, 0.038, 0, Math.PI * 2, 10), 'glow', GOLD, { ...at, y: Y + 0.004, gain: loft ? 1.05 : 1.5 });
  }
  inlay(three, to + 0.07, loft ? 0.03 : 0.018, true, 1.2);

  [one, two, three].forEach((b, i) => groups[i].add(propsOnly(b.build(kit.mats, loft && i === 1))));
  return { group, setTier };
}

function lantern(b: Batch, loft: boolean): void {
  b.cyl(loft ? 'wood' : 'metal', loft ? WALNUT : '#39465a', 0.035, 0.045, 0.4, { y: 0.2 }, 10);
  b.cyl('glow', loft ? '#ffdf9e' : GOLD, 0.05, 0.05, 0.1, { y: 0.45, gain: loft ? 1.05 : 1.4 }, 12);
  b.cyl('metal', loft ? BRASS : '#93a0b4', 0.02, 0.075, 0.05, { y: 0.525 }, 12);
}

function planter(b: Batch, loft: boolean): void {
  b.cyl(loft ? 'matte' : 'satin', loft ? '#c7714e' : '#1f2c3e', 0.15, 0.11, 0.24, { y: 0.12 }, 16);
  b.torus('metal', loft ? BRASS : '#93a0b4', 0.15, 0.012, { y: 0.235, rx: Math.PI / 2 }, Math.PI * 2, 20);
  b.ball('matte', loft ? '#7fa463' : '#2a8068', 0.17, { y: 0.36, sy: 0.95 }, 12);
}
