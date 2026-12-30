import * as THREE from 'three';
import type { WingKind } from '../model/company';
import type { MatKey } from './batch';
import { beam, gradientBackground, herringbone, plankGrain, radial, screenTexture, slate, terrazzo } from './textures';
import type { ThemeSpec } from './themes';

/** The materials, textures and environment map of one theme. Built once, then cached. */
export class Kit {
  readonly mats: Record<MatKey, THREE.Material>;
  readonly env: THREE.Texture;
  readonly background: THREE.Texture;
  readonly blob = radial(1);
  readonly halo = radial(1.6);
  readonly beam = beam();
  readonly floor: THREE.MeshStandardMaterial;
  readonly platform: THREE.MeshStandardMaterial;
  private screens = new Map<string, THREE.CanvasTexture>();

  constructor(readonly spec: ThemeSpec, renderer: THREE.WebGLRenderer) {
    const loft = spec.name === 'loft';
    this.background = gradientBackground(spec.background);
    this.env = buildEnvironment(spec, renderer);
    const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ vertexColors: true, ...o });
    this.mats = {
      matte: std({ roughness: 0.9 }),
      satin: std({ roughness: loft ? 0.6 : 0.42, metalness: loft ? 0 : 0.15 }),
      metal: std({ roughness: loft ? 0.28 : 0.34, metalness: 1, envMapIntensity: loft ? 1.6 : 1.3 }),
      gloss: std({ roughness: 0.36, metalness: 0.2, envMapIntensity: 1.1 }),
      wood: std({ roughness: 0.62, map: plankGrain() }),
      fabric: std({ roughness: 1 }),
      skin: std({ roughness: 0.78, envMapIntensity: 0.7 }),
      leaf: std({ roughness: 0.55, side: THREE.DoubleSide }),
      // Not perfectly smooth: a mirror finish turns the key light into a white flare on the bridges.
      glass: std({ roughness: loft ? 0.06 : 0.3, metalness: 0.1, transparent: true, opacity: loft ? 0.24 : 0.34, depthWrite: false, envMapIntensity: 1.6 }),
      glow: new THREE.MeshBasicMaterial({ vertexColors: true, fog: true }),
    };
    if (loft) {
      const stone = terrazzo();
      stone.repeat.set(0.21, 0.21);
      this.floor = new THREE.MeshStandardMaterial({ map: stone, roughness: 0.5 });
      const oak = herringbone();
      oak.repeat.set(0.24, 0.24);
      oak.rotation = Math.PI / 4;
      this.platform = new THREE.MeshStandardMaterial({ map: oak, roughness: 0.58 });
    } else {
      const s = slate();
      s.map.repeat.set(0.1, 0.1);
      s.rough.repeat.set(0.1, 0.1);
      const deck = s.map.clone();
      deck.repeat.set(0.17, 0.17);
      this.floor = new THREE.MeshStandardMaterial({ map: s.map, roughnessMap: s.rough, roughness: 1, metalness: 0.12 });
      this.platform = new THREE.MeshStandardMaterial({ map: deck, color: '#b9c3d2', roughness: 0.62, metalness: 0.15 });
    }
  }

  accent(kind: WingKind, variant: number): string {
    const list = this.spec.accents[kind];
    return list[variant % list.length];
  }

  screen(kind: WingKind, accent: string): THREE.CanvasTexture {
    const key = kind + accent;
    let t = this.screens.get(key);
    if (!t) this.screens.set(key, (t = screenTexture(kind, accent, this.spec.name === 'loft')));
    return t;
  }

  /** A color scaled for the bloom pass. */
  glow(color: THREE.ColorRepresentation, gain = 1): THREE.Color {
    return new THREE.Color(color).multiplyScalar(this.spec.glowGain * gain);
  }
}

/** A small studio of light panels, prefiltered into the reflections every material sees. */
function buildEnvironment(spec: ThemeSpec, renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const loft = spec.name === 'loft';
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(20, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        top: { value: new THREE.Color(loft ? '#cfe6f5' : '#1a2638') },
        mid: { value: new THREE.Color(loft ? '#fff3df' : '#0c121c') },
        low: { value: new THREE.Color(loft ? '#c99f72' : '#05080d') },
      },
      vertexShader: 'varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: 'varying vec3 p; uniform vec3 top, mid, low; void main(){ vec3 c = p.y > 0. ? mix(mid, top, smoothstep(0.,.7,p.y)) : mix(mid, low, smoothstep(0.,.35,-p.y)); gl_FragColor = vec4(c,1.); }',
    }),
  );
  scene.add(shell);
  const panel = (color: string, gain: number, w: number, h: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(gain), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    scene.add(m);
  };
  if (loft) {
    for (let i = -1; i <= 1; i++) panel('#fff0d0', 9, 2.6, 8, i * 4 - 4, 12, 3);
    panel('#ffe2bd', 3, 7, 6, -12, 5, 2);
    panel('#d8ecff', 2, 6, 6, 12, 5, -4);
  } else {
    for (let i = -2; i <= 2; i++) panel('#dcebff', 7, 0.7, 11, i * 3.4, 12, 0);
    panel('#3aa9ff', 5, 1.2, 8, -13, 4, -6);
    panel('#ffb066', 2.4, 1, 6, 13, 3, 7);
    panel('#7f8dff', 2.6, 9, 0.8, 0, 3, -14);
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.03);
  pmrem.dispose();
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  return rt.texture;
}
