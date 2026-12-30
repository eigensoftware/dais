import * as THREE from 'three';
import { Batch, sector, sectorSlab } from './batch';
import { BRASS, WALNUT } from './furniture';
import type { Kit } from './kit';

export type EmblemKind = 'golf' | 'scales' | 'orrery' | 'film' | 'music' | 'chart' | 'beacon';

export interface Monument {
  group: THREE.Group;
  tick(time: number, level: number, pulse: number, hover: number): void;
}

/** Pick a product-evoking centerpiece from an explicit emblem or generic company keywords. */
export function emblemOf(companyName: string, explicit?: string): EmblemKind {
  const raw = (explicit || '').trim().toLowerCase();
  if (raw === 'golf' || raw === 'scales' || raw === 'orrery' || raw === 'film' || raw === 'music' || raw === 'chart' || raw === 'beacon') {
    return raw;
  }
  const s = companyName.toLowerCase();
  if (/putt|golf|green|fairway|tee/.test(s)) return 'golf';
  if (/legal|counsel|law|lex|court|jur/.test(s)) return 'scales';
  if (/dais|orchestr|agent|swarm|nexus|studio|\bhq\b|\bos\b/.test(s)) return 'orrery';
  if (/film|video|cinema|cut|edit|reel|show/.test(s)) return 'film';
  if (/music|guitar|fret|audio|sound|chord|synth/.test(s)) return 'music';
  if (/stock|stonk|trade|quant|finan|market|fund|capital/.test(s)) return 'chart';
  return 'beacon';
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

  // White/chrome flagstick rising cleanly out of the cup + golden finial
  const poleH = 2.48;
  b.cyl('satin', loft ? '#fbf8f2' : '#e6eef9', 0.022, 0.026, poleH, { x: cupX, y: greenY + poleH / 2, z: cupZ }, 14);
  b.ball('metal', BRASS, 0.052, { x: cupX, y: greenY + poleH + 0.03, z: cupZ }, 14);
  // Subtle red/gold collar accent near the base of the stick
  b.cyl('satin', '#d93829', 0.03, 0.03, 0.14, { x: cupX, y: greenY + 0.34, z: cupZ }, 14);

  // Crisp white golf ball poised on the opposite edge of the green
  const ballX = -0.54;
  const ballZ = 0.38;
  b.cyl('matte', '#0b2214', 0.115, 0.12, 0.006, { x: ballX, y: greenY + 0.004, z: ballZ }, 24);
  b.ball('gloss', '#ffffff', 0.115, { x: ballX, y: greenY + 0.115, z: ballZ }, 24);

  group.add(b.build(kit.mats));

  // Glowing cup rim accent (live status)
  const cupGlow = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.014, 8, 36), status);
  cupGlow.rotation.x = Math.PI / 2;
  cupGlow.position.set(cupX, greenY + 0.018, cupZ);
  group.add(cupGlow);

  // Animated waving triangular red pennant flag (iconically evokes Puttflow's red flag #1)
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
  group.add(flagPivot);

  // Curved glowing dotted aiming line from golf ball -> cup (animated light-wave!)
  const dotGeo = new THREE.SphereGeometry(0.028, 12, 10);
  const aimDots: THREE.Mesh[] = [];
  const p0 = new THREE.Vector2(ballX, ballZ);
  const p2 = new THREE.Vector2(cupX, cupZ);
  // Gentle breaking curve midpoint
  const p1 = new THREE.Vector2(-0.24, -0.14);
  const dotCount = 7;
  for (let i = 1; i <= dotCount; i++) {
    const t = i / (dotCount + 1);
    const inv = 1 - t;
    const x = inv * inv * p0.x + 2 * inv * t * p1.x + t * t * p2.x;
    const z = inv * inv * p0.y + 2 * inv * t * p1.y + t * t * p2.y;
    const dot = new THREE.Mesh(dotGeo, status);
    dot.position.set(x, greenY + 0.028, z);
    group.add(dot);
    aimDots.push(dot);
  }

  // Subtle floating orbital status halo near the crown of the flagstick
  const crownHalo = new THREE.Group();
  crownHalo.position.set(cupX, greenY + poleH + 0.03, cupZ);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.014, 8, 36), status);
  ring.rotation.x = Math.PI / 2 + 0.28;
  crownHalo.add(ring);
  group.add(crownHalo);

  // Subtle status ring in the green collar
  const accentCollar = new THREE.Mesh(sectorSlab(1.16, 1.21, 0, Math.PI * 1.9999, 0.025, 0.005), status);
  accentCollar.position.y = 0.24;
  group.add(accentCollar);
  void accent;

  return {
    group,
    tick(time, level, pulse, hover) {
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

  return {
    group,
    tick(time, level, pulse, hover) {
      // Gentle living balance motion (weighs slightly deeper when a founder gate awaits!)
      const sway = 0.055 + level * 0.065;
      const tilt = Math.sin(time * 0.9) * sway;
      beamGroup.rotation.z = tilt;
      beamGroup.rotation.y = Math.sin(time * 0.28) * 0.22;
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

  return {
    group,
    tick(time, level, pulse, hover) {
      const speed = 1 + level * 0.45;
      outerGimbal.rotation.y = time * 0.35 * speed;
      midGimbal.rotation.y = -time * 0.58 * speed;
      midGimbal.rotation.x = 0.58 + Math.sin(time * 0.5) * 0.14;
      innerGimbal.rotation.y = time * 0.92 * speed;
      innerGimbal.rotation.z = 0.52 + Math.cos(time * 0.65) * 0.16;
      core.rotation.y = -time * 0.7;
      core.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.16);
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

  return {
    group,
    tick(time, level, pulse, hover) {
      prism.rotation.y = time * 0.55;
      prism.position.y = 1.45 + Math.sin(time * 1.5) * 0.04;
      prism.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.14);
    },
  };
}

// ------------------------------------------------------------------ music (Sculptural Chord / Soundwave Monolith)
function buildMusicMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const b = new Batch();
  addBaseSteps(b, loft, true);
  b.box(loft ? 'wood' : 'satin', loft ? WALNUT : '#263448', 0.34, 2.25, 0.12, { y: 1.36 }, 0.04);
  for (const x of [-0.09, 0, 0.09]) {
    b.cyl('metal', loft ? BRASS : '#d9e3f0', 0.008, 0.008, 2.1, { x, y: 1.36, z: 0.07 }, 8);
  }
  for (let i = 0; i < 6; i++) {
    b.box('metal', loft ? BRASS : '#8d9cb2', 0.35, 0.016, 0.016, { y: 0.55 + i * 0.32, z: 0.062 });
  }
  void accent;
  group.add(b.build(kit.mats));

  const rings: THREE.Mesh[] = [];
  const wave = new THREE.Group();
  wave.position.y = 1.75;
  for (let i = 0; i < 3; i++) {
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.36 + i * 0.18, 0.014, 8, 42), status);
    r.rotation.x = Math.PI / 2 + (i - 1) * 0.25;
    wave.add(r);
    rings.push(r);
  }
  group.add(wave);

  return {
    group,
    tick(time, level, pulse, hover) {
      wave.rotation.y = time * 0.45;
      rings.forEach((r, i) => {
        const s = 0.94 + Math.sin(time * 2.2 - i * 0.7) * 0.08 + level * (pulse - 0.7) * 0.3 + hover * 0.1;
        r.scale.setScalar(s);
      });
    },
  };
}

// ------------------------------------------------------------------ chart (Ascending Crystal Market Columns)
function buildChartMonument(kit: Kit, accent: string, status: THREE.MeshBasicMaterial, loft: boolean): Monument {
  const group = new THREE.Group();
  const b = new Batch();
  addBaseSteps(b, loft, true);
  const heights = [0.65, 1.05, 0.88, 1.48, 1.95];
  heights.forEach((h, i) => {
    const x = (i - 2) * 0.26;
    b.box(loft ? 'satin' : 'glass', loft ? ['#d9c7aa', '#ccb38d', '#d9c7aa', '#c9a978', accent][i] : '#89c4f4', 0.17, h, 0.17, { x, y: 0.24 + h / 2 }, 0.02);
    b.box('metal', loft ? BRASS : '#9db0c8', 0.18, 0.03, 0.18, { x, y: 0.24 + h + 0.015 });
  });
  group.add(b.build(kit.mats));

  const crest = new THREE.Group();
  crest.position.set(0.52, 2.55, 0);
  const arrow = new THREE.Mesh(new THREE.OctahedronGeometry(0.22), status);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.014, 8, 36), status);
  ring.rotation.x = Math.PI / 2 + 0.35;
  crest.add(arrow, ring);
  group.add(crest);

  return {
    group,
    tick(time, level, pulse, hover) {
      crest.rotation.y = time * 0.6;
      crest.position.y = 2.55 + Math.sin(time * 1.8) * 0.04;
      crest.scale.setScalar(1 + level * (pulse - 0.7) * 0.45 + hover * 0.14);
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

  return {
    group,
    tick(time, level, pulse, hover) {
      beacon.rotation.y = time * 0.5;
      beacon.scale.setScalar(1 + level * (pulse - 0.7) * 0.5 + hover * 0.15);
    },
  };
}
