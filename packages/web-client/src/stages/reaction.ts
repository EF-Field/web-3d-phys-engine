import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import type { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { rgba } from '@ecs/utils/color';
import { STANDARD_CONTENT } from '@reaction/content/standard';
import { createBody, phaseMassOf, type Body, type BodyProps } from '@reaction/core/body';
import { STANDARD_PRESSURE } from '@reaction/core/constants';
import type { FlameExposure } from '@reaction/core/flame';
import { createGasVolume, partialPressure } from '@reaction/core/gas';
import { plumeReach } from '@reaction/core/plume';
import { blackbodyRadiance } from '@reaction/core/radiance';
import { createAir } from '@reaction/core/medium';
import { compileRules, type Rules } from '@reaction/core/rules';
import type { Source } from '@reaction/core/step';
import { vaporPressure } from '@reaction/core/vapor';
import { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { ReactionSystem } from '@reaction/ecs/ReactionSystem';
import { ReactiveBodyComponent } from '@reaction/ecs/ReactiveBodyComponent';
import {
  CLEAR_MEDIUM_SHADER_ID,
  createReactionShaderLibrary,
  FLAME_VOLUME_SHADER_ID,
  PLUME_VOLUME_SHADER_ID,
  STATE_COLOR_SHADER_ID,
} from '@reaction/render/library';
import type { RendererExtensions } from '@renderer/webGPU/core/materialFamily';
import { Pane } from 'tweakpane';
import type { CameraConfig } from '../app/boot';
import { registerDebugTab } from '../ui/debugPanel';
import { ReactionStatusPanel } from './reactionStatus';

// The reaction engine's test bench (`?stage=reaction`): one body in air over a basin that
// catches the liquid it sheds, optionally with a second body touching it, and the system's
// sources and sinks on a panel. A block's size follows its body's volume, its color what the
// body is made of right now, its glow the temperature; the numbers are on the panel.

export const REACTION_CAMERA: CameraConfig = {
  target: [0, 0.6, 0],
  distance: 9,
  elevationDegrees: 16,
};

type Rgb = [number, number, number];

interface Specimen {
  label: string;
  props: BodyProps;
  // Width : height : depth of the block that stands for the body
  proportions: Rgb;
}

const SPECIMENS: Record<string, Specimen> = {
  ice: {
    label: 'ice block, 50 g at -5 °C',
    props: { parts: [{ substance: 'water', mass: 0.05 }], temperature: 268.15 },
    proportions: [1, 1, 1],
  },
  leaf: {
    label: 'dry leaf, 1 g',
    props: { parts: [{ substance: 'wood', mass: 1e-3 }], temperature: 293.15, area: 5e-3 },
    proportions: [1, 0.06, 1],
  },
  twig: {
    label: 'twig, 20 g',
    props: { parts: [{ substance: 'wood', mass: 0.02 }], temperature: 293.15, area: 1.2e-2 },
    proportions: [1.6, 0.25, 0.25],
  },
  iron: {
    label: 'iron nugget, 50 g',
    props: { parts: [{ substance: 'iron', mass: 0.05 }], temperature: 293.15 },
    proportions: [1, 1, 1],
  },
};

// A second body to put against the specimen; `heated` ones start at the panel's temperature
const NEIGHBOURS: Record<string, { label: string; props: BodyProps; heated?: boolean }> = {
  none: { label: 'none', props: { parts: [], temperature: 293.15 } },
  iron: {
    label: 'iron block, 200 g, heated',
    props: { parts: [{ substance: 'iron', mass: 0.2 }], temperature: 293.15 },
    heated: true,
  },
  ice: {
    label: 'ice block, 100 g at -5 °C',
    props: { parts: [{ substance: 'water', mass: 0.1 }], temperature: 268.15 },
  },
  twig: {
    label: 'twig, 20 g',
    props: { parts: [{ substance: 'wood', mass: 0.02 }], temperature: 293.15 },
  },
};
// A block resting against another on one face
const FACE_SHARE = 1 / 6;
// W/(m²·K) between a body and the puddle it stands in
const PUDDLE_CONTACT = 2000;
// How a body stands to the flame of the body beside it, touching and a gap away. Fixed shares
// for the bench's two layouts; a scene would derive them from where the bodies are
const FLAME_BESIDE: FlameExposure = { immersed: 0.5, view: 0.25 };
const FLAME_APART: FlameExposure = { immersed: 0, view: 0.1 };

// What catches the liquid the specimen sheds: an empty basin, its contents a 3 mm layer
const PUDDLE: BodyProps = { parts: [], temperature: 293.15, thickness: 3e-3, basin: true };
// The floor's height, and the size in world units of the specimen at its start
const FLOOR = -0.4;
const BLOCK_SIZE = 1.6;

// Linear colors of the condensed phases, by substance and phase
const LOOKS: Record<string, Partial<Record<'solid' | 'liquid', Rgb>>> = {
  water: { solid: [0.75, 0.9, 1.0], liquid: [0.1, 0.3, 0.7] },
  wood: { solid: [0.45, 0.28, 0.12] },
  char: { solid: [0.02, 0.02, 0.02] },
  ash: { solid: [0.55, 0.55, 0.55] },
  iron: { solid: [0.35, 0.36, 0.4], liquid: [0.5, 0.4, 0.35] },
};

// How the clear condensed phases treat light, per meter of path (linear RGB where by channel).
// Water's absorption is that of pure water; the ice is a block frozen fast, clouded by
// trapped air and cracked
interface ClearLook {
  absorption: Rgb;
  scatter: number;
  ior: number;
  cracks: number;
}
const CLEAR_LOOKS: Record<string, Partial<Record<'solid' | 'liquid', ClearLook>>> = {
  water: {
    solid: { absorption: [0.45, 0.06, 0.02], scatter: 18, ior: 1.31, cracks: 1.2 },
    liquid: { absorption: [0.45, 0.06, 0.02], scatter: 0.3, ior: 1.33, cracks: 0 },
  },
};
// A surface with no liquid on it is frosted; a film of this share of the volume makes it wet
const DRY_GLOSS = 0.3;
const FILM_SHARE = 0.02;

// A plume is drawn up to where its optical depth across has fallen to this, and no taller
// than this many world units
const PLUME_FAINT = 0.04;
const PLUME_TALLEST = 14;

type BlockKind = 'opaque' | 'flame' | 'clear' | 'plume';
const BLOCK_SHADERS: Record<BlockKind, string> = {
  opaque: STATE_COLOR_SHADER_ID,
  flame: FLAME_VOLUME_SHADER_ID,
  clear: CLEAR_MEDIUM_SHADER_ID,
  plume: PLUME_VOLUME_SHADER_ID,
};

interface Bench {
  rules: Rules;
  scene: ReactionMediumComponent;
  reactive: ReactiveBodyComponent;
  puddle: ReactiveBodyComponent;
  neighbour: ReactiveBodyComponent;
  // The boxes the two bodies' flames are drawn in
  flames: [Entity, Entity];
  // The boxes the smoke and steam of the specimen, the neighbour and the puddle are drawn in
  plumes: [Entity, Entity, Entity];
  // The boxes the specimen, the neighbour and the puddle are drawn in while they are clear
  clear: [Entity, Entity, Entity];
  // The volume the block's size is measured against: the specimen's at its start
  startVolume: number;
  settings: {
    specimen: string;
    airCelsius: number;
    wind: number;
    humidity: number;
    oxygen: number;
    neighbour: string;
    neighbourCelsius: number;
    touching: boolean;
    contactQuality: number;
    closed: boolean;
    boxVolume: number;
    wallLoss: number;
    sourceOn: boolean;
    sourceCelsius: number;
    sourceContact: number;
    pour: boolean;
    pourRate: number;
    pourCelsius: number;
  };
  readout: {
    temperature: string;
    celsius: number;
    mass: number;
    saturation: number;
    states: string;
    composition: string;
    flows: string;
    outside: string;
    puddle: string;
    neighbour: string;
    air: string;
    time: number;
  };
}

/** What the renderer needs to draw this stage: the reaction package's shaders. */
export function reactionRendererExtensions(): RendererExtensions {
  return { shaderLibraries: [createReactionShaderLibrary()] };
}

export async function createReactionStage(world: World): Promise<void> {
  const rules = compileRules(STANDARD_CONTENT);
  const scene = new ReactionMediumComponent({
    rules,
    medium: createAir(rules.substances.length),
  });
  const reactive = new ReactiveBodyComponent({
    body: createBody(rules, SPECIMENS.ice.props),
  });
  const puddle = new ReactiveBodyComponent({ body: createBody(rules, PUDDLE) });
  const neighbour = new ReactiveBodyComponent({ body: createBody(rules, NEIGHBOURS.none.props) });
  reactive.drain = puddle;
  neighbour.drain = puddle;
  scene.basin = puddle;
  const flames: [Entity, Entity] = [
    createBlock(world, 'flame', 'flame'),
    createBlock(world, 'neighbour flame', 'flame'),
  ];
  for (const flame of flames) world.addEntity(flame);
  const plumes: [Entity, Entity, Entity] = [
    createBlock(world, 'plume', 'plume'),
    createBlock(world, 'neighbour plume', 'plume'),
    createBlock(world, 'puddle plume', 'plume'),
  ];
  for (const plume of plumes) world.addEntity(plume);
  const clear: [Entity, Entity, Entity] = [
    createBlock(world, 'clear body', 'clear'),
    createBlock(world, 'clear neighbour', 'clear'),
    createBlock(world, 'clear puddle', 'clear'),
  ];
  for (const block of clear) world.addEntity(block);
  const bench: Bench = {
    rules,
    scene,
    reactive,
    puddle,
    neighbour,
    flames,
    plumes,
    clear,
    startVolume: reactive.body.volume,
    settings: {
      specimen: 'ice',
      airCelsius: 20,
      wind: 0,
      humidity: 50,
      oxygen: 21,
      neighbour: 'none',
      neighbourCelsius: 600,
      touching: true,
      contactQuality: 1000,
      closed: false,
      boxVolume: 0.2,
      wallLoss: 2,
      sourceOn: false,
      sourceCelsius: 1200,
      sourceContact: 60,
      pour: false,
      pourRate: 1,
      pourCelsius: 20,
    },
    readout: {
      temperature: '',
      celsius: 0,
      mass: 0,
      saturation: 0,
      states: '',
      composition: '',
      flows: '',
      outside: '',
      puddle: '',
      neighbour: '',
      air: '',
      time: 0,
    },
  };
  applySettings(bench);

  const entity = createBlock(world, 'reactive body');
  entity.addComponent(reactive);
  entity.addComponent(scene);
  world.addEntity(entity);
  const beside = createBlock(world, 'neighbour');
  beside.addComponent(neighbour);
  world.addEntity(beside);
  const basin = createBlock(world, 'puddle');
  basin.addComponent(puddle);
  world.addEntity(basin);

  const status = new ReactionStatusPanel(rules, scene, [
    { name: 'specimen', reactive },
    { name: 'neighbour', reactive: neighbour },
    { name: 'puddle', reactive: puddle },
  ]);
  world.addSystem(new ReactionSystem());
  world.addSystem(new BenchViewSystem(bench, status));
  registerDebugTab({
    id: 'reaction',
    label: 'Reaction',
    mount: (container, onVisibleFrame) => mountTab(bench, container, onVisibleFrame),
  });
}

function createBlock(world: World, label: string, kind: BlockKind = 'opaque'): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(label);
  entity.addComponent(world.createComponent(Mesh3DComponent, { descriptor: { type: 'cube' } }));
  entity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
  entity.addComponent(world.createComponent(MeshRenderComponent, {}));
  entity.addComponent(
    world.createComponent(MaterialComponent, {
      material: {
        albedo: rgba('#000000'),
        metallic: 0,
        roughness: 0.5,
        emissive: rgba('#000000'),
        emissiveIntensity: 0,
        customShaderId: BLOCK_SHADERS[kind],
        shaderParams: {},
        materialType: 'normal' as const,
        ...(kind === 'opaque'
          ? {}
          : { alphaMode: 'blend' as const, blendMode: 'premultiplied' as const }),
      },
    }),
  );
  return entity;
}

function resetSpecimen(bench: Bench): void {
  bench.reactive.body = createBody(bench.rules, SPECIMENS[bench.settings.specimen].props);
  bench.puddle.body = createBody(bench.rules, PUDDLE);
  const { settings, rules } = bench;
  const neighbour = NEIGHBOURS[settings.neighbour];
  bench.neighbour.body = createBody(rules, {
    ...neighbour.props,
    temperature: neighbour.heated
      ? settings.neighbourCelsius + 273.15
      : neighbour.props.temperature,
  });
  // The air settings are the reservoir's values in the open, and what the box starts with
  bench.scene.gas = settings.closed
    ? createGasVolume(rules, {
        volume: settings.boxVolume,
        temperature: settings.airCelsius + 273.15,
        pressure: STANDARD_PRESSURE,
        composition: { oxygen: settings.oxygen / 100, nitrogen: 1 - settings.oxygen / 100 },
        humidity: { water: settings.humidity / 100 },
      })
    : undefined;
  applySettings(bench);
  bench.startVolume = bench.reactive.body.volume;
  bench.readout.time = 0;
}

// The panel's values, in the units a person reads, into the medium and the body's sources
function applySettings(bench: Bench): void {
  const { settings, rules } = bench;
  const { medium } = bench.scene;
  const water = rules.substance('water');
  const ambient = settings.airCelsius + 273.15;
  medium.speed = settings.wind;
  // Walls in a box, everything around in the open: both at the ambient temperature
  medium.surroundings = ambient;
  bench.scene.enclosure = { temperature: ambient, conductance: settings.wallLoss };
  if (!bench.scene.gas) {
    const air = createAir(rules.substances.length);
    medium.temperature = ambient;
    medium.pressure = air.pressure;
    medium.density = air.density;
    medium.heatCapacity = air.heatCapacity;
    medium.oxygen = settings.oxygen / 100;
    medium.vapor.fill(0);
    medium.vapor[water.index] =
      (settings.humidity / 100) * vaporPressure(water, ambient, medium.pressure);
    medium.supply = undefined;
  }
  const sources: Source[] = [];
  if (settings.sourceOn) {
    sources.push({
      kind: 'bath',
      temperature: settings.sourceCelsius + 273.15,
      conductance: settings.sourceContact,
    });
  }
  if (settings.pour) {
    sources.push({
      kind: 'pour',
      substance: 'water',
      rate: settings.pourRate / 1000,
      temperature: settings.pourCelsius + 273.15,
    });
  }
  bench.reactive.sources = sources;
  // Both bodies stand in the puddle; a wetted joint conducts well
  const standing = { share: FACE_SHARE, conductance: PUDDLE_CONTACT };
  const contacts: ReactionMediumComponent['contacts'] = [
    { a: bench.reactive, b: bench.puddle, ...standing },
  ];
  if (settings.neighbour !== 'none') {
    contacts.push({ a: bench.neighbour, b: bench.puddle, ...standing });
    if (settings.touching) {
      contacts.push({
        a: bench.reactive,
        b: bench.neighbour,
        share: FACE_SHARE,
        conductance: settings.contactQuality,
      });
    }
  }
  bench.scene.contacts = contacts;
  // Side by side, each stands in the other's flame; apart, only its radiation reaches
  const exposure = settings.touching ? FLAME_BESIDE : FLAME_APART;
  bench.scene.exposures =
    settings.neighbour !== 'none'
      ? [
          { source: bench.reactive, target: bench.neighbour, ...exposure },
          { source: bench.neighbour, target: bench.reactive, ...exposure },
        ]
      : [];
}

/** The block follows the body: size from volume, color from composition, glow from heat. */
class BenchViewSystem extends System {
  constructor(
    private readonly bench: Bench,
    private readonly status: ReactionStatusPanel,
  ) {
    super('ReactionBenchViewSystem', SystemPriorities.PARTICLES, 'render');
  }

  update(deltaTime: number): void {
    const { bench } = this;
    const { body } = bench.reactive;
    const entity = bench.reactive.entity as Entity | null;
    if (!entity) return;
    if (!bench.scene.paused) bench.readout.time += deltaTime * bench.scene.timeScale;

    const { proportions } = SPECIMENS[bench.settings.specimen];
    // World units per meter, fixed by the specimen's size at its start
    const scale = BLOCK_SIZE / Math.cbrt(bench.startVolume);
    const size = scale * Math.cbrt(Math.max(body.volume, 0));
    const height = size * proportions[1];
    const width = size * proportions[0];
    const box: Rgb = [width, height, size * proportions[2]];
    show(entity, bench.clear[0], bench.rules, body, box, 0, FLOOR + height / 2, scale, 0);
    showFlame(bench.flames[0], body, 0, FLOOR + height / 2, width, 0);
    showPlume(bench.plumes[0], bench.rules, body, 0, FLOOR + height, width, 3);

    const beside = bench.neighbour.entity as Entity | null;
    if (beside) {
      const other = bench.neighbour.body;
      const side = scale * Math.cbrt(Math.max(other.volume, 0));
      // Against the specimen's side when touching, a gap away when not
      const gap = bench.settings.touching ? 0 : 0.4;
      const x = width / 2 + side / 2 + gap;
      show(
        beside,
        bench.clear[1],
        bench.rules,
        other,
        [side, side, side],
        x,
        FLOOR + side / 2,
        scale,
        17,
      );
      showFlame(bench.flames[1], other, x, FLOOR + side / 2, side, 31);
      showPlume(bench.plumes[1], bench.rules, other, x, FLOOR + side, side, 41);
    }

    const puddle = bench.puddle.body;
    const basin = bench.puddle.entity;
    if (basin) {
      const side = scale * Math.sqrt(puddle.area);
      const depth = scale * (puddle.thickness ?? 0);
      const pool: Rgb = [side, depth, side];
      show(
        basin as Entity,
        bench.clear[2],
        bench.rules,
        puddle,
        pool,
        0,
        FLOOR + depth / 2,
        scale,
        5,
      );
      showPlume(bench.plumes[2], bench.rules, puddle, 0, FLOOR + depth, side, 53);
    }
    updateReadout(bench);
    this.status.update(deltaTime, bench.readout.time);
  }
}

// A block with nothing in it shrinks to nothing rather than to a degenerate matrix
function place(entity: Entity, size: Rgb, x: number, y: number): void {
  const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
  transform.setScale([Math.max(size[0], 1e-4), Math.max(size[1], 1e-4), Math.max(size[2], 1e-4)]);
  transform.setPosition([x, y, 0]);
}

/**
 * The flame's box over a body drawn `width` wide and centered at (x, y). The flame is drawn to
 * the body's scale: as many times the body's width as its height is of its base diameter.
 */
function showFlame(
  entity: Entity,
  body: Body,
  x: number,
  y: number,
  width: number,
  seed: number,
): void {
  const { flame } = body;
  if (!(flame.power > 0)) {
    place(entity, [0, 0, 0], x, y);
    return;
  }
  const unitsPerMeter = width / flame.diameter;
  const height = flame.height * unitsPerMeter;
  // The box holds the flame's base with room to sway, and is never a needle
  const span = Math.max(1.5 * width, 0.4 * height);
  place(entity, [span, height, span], x, y + height / 2);
  const material = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
  const detail = 3;
  // The noise climbs at about half the speed a buoyant plume reaches over the flame's height
  const speed = 0.5 * Math.sqrt(9.81 * flame.height);
  material.material.shaderParams = {
    core_color: incandescence(flame.temperature),
    tip_color: incandescence(0.72 * flame.temperature),
    base_color: [0.08, 0.2, 0.9],
    level: 2.2,
    opacity: 6 / span,
    veil: Math.min(1, 0.25 + 4 * flame.emissivity),
    premix: 0.6,
    rise: (speed / flame.height) * (height / span) * detail,
    detail,
    seed,
  };
}

/**
 * Draws a body as the box of `size` at (x, y): in the clear box while most of what it holds
 * lets light through, in the opaque one otherwise. `unitsPerMeter` turns the optical lengths
 * of the substances into the drawing's.
 */
function show(
  opaque: Entity,
  clear: Entity,
  rules: Rules,
  body: Body,
  size: Rgb,
  x: number,
  y: number,
  unitsPerMeter: number,
  seed: number,
): void {
  const look = clearLook(rules, body);
  if (!look) {
    place(opaque, size, x, y);
    place(clear, [0, 0, 0], x, y);
    paint(opaque, rules, body);
    return;
  }
  place(clear, size, x, y);
  place(opaque, [0, 0, 0], x, y);
  const material = clear.getComponent<MaterialComponent>(MaterialComponent.componentName);
  const perUnit = 1 / unitsPerMeter;
  const reflectance = ((look.ior - 1) / (look.ior + 1)) ** 2;
  material.material.shaderParams = {
    absorption: [
      look.absorption[0] * perUnit,
      look.absorption[1] * perUnit,
      look.absorption[2] * perUnit,
    ],
    scatter: look.scatter * perUnit,
    f0: reflectance,
    ior: look.ior,
    gloss: DRY_GLOSS + (1 - DRY_GLOSS) * Math.min(1, look.liquid / FILM_SHARE),
    // Only a surface that is liquid through and through ripples
    ripple: look.liquid > 0.9 ? 0.25 : 0,
    cracks: look.cracks,
    crack_scale: 1.5,
    glow: incandescence(body.temperature),
    seed,
  };
}

/**
 * The optics of a body whose condensed volume is mostly clear substance, mixed by volume, and
 * the liquid's share of that volume; undefined for a body light does not get through.
 */
function clearLook(rules: Rules, body: Body): (ClearLook & { liquid: number }) | undefined {
  const mix: ClearLook = { absorption: [0, 0, 0], scatter: 0, ior: 0, cracks: 0 };
  let clear = 0;
  let liquid = 0;
  let total = 0;
  for (const substance of rules.substances) {
    for (let phase = 0; phase < substance.phases.length; phase++) {
      const name = substance.phases[phase];
      if (name === 'gas') continue;
      const density = substance.def.mechanics.density[name];
      const mass = phaseMassOf(body, substance.index, phase);
      if (!density || mass === 0) continue;
      const volume = mass / density;
      total += volume;
      const look = CLEAR_LOOKS[substance.id]?.[name];
      if (!look) continue;
      clear += volume;
      if (name === 'liquid') liquid += volume;
      for (let i = 0; i < 3; i++) mix.absorption[i] += look.absorption[i] * volume;
      mix.scatter += look.scatter * volume;
      mix.ior += look.ior * volume;
      mix.cracks += look.cracks * volume;
    }
  }
  if (!(clear > 0.5 * total)) return undefined;
  return {
    absorption: [mix.absorption[0] / clear, mix.absorption[1] / clear, mix.absorption[2] / clear],
    scatter: mix.scatter / clear,
    ior: mix.ior / clear,
    cracks: mix.cracks / clear,
    liquid: liquid / clear,
  };
}

/**
 * The plume's box over a body drawn `width` wide whose top is at (x, y). Like the flame it is
 * drawn to the body's scale, up to where it can no longer be seen.
 */
function showPlume(
  entity: Entity,
  rules: Rules,
  body: Body,
  x: number,
  y: number,
  width: number,
  seed: number,
): void {
  const { plume } = body;
  const reach = plumeReach(rules, plume, PLUME_FAINT);
  if (!(reach > 0)) {
    place(entity, [0, 0, 0], x, y);
    return;
  }
  const unitsPerMeter = width / plume.diameter;
  const height = Math.min(reach * unitsPerMeter, PLUME_TALLEST);
  // As wide at the top as the air drawn in on the way has made it
  const top = width + 2 * rules.content.plume.entrainment * height;
  place(entity, [top, height, top], x, y + height / 2);
  const material = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
  const detail = 3;
  material.material.shaderParams = {
    light_color: [0.9, 0.9, 0.9],
    haze: plume.haze / unitsPerMeter,
    haze_albedo: plume.hazeAlbedo,
    fog: plume.fog / unitsPerMeter,
    fog_albedo: plume.fogAlbedo,
    clears: plume.clears,
    base: width / top,
    rise: ((plume.velocity * unitsPerMeter) / top) * detail,
    detail,
    seed,
  };
}

function paint(entity: Entity, rules: Rules, body: Body): void {
  const material = entity.getComponent<MaterialComponent>(MaterialComponent.componentName);
  material.material.shaderParams = {
    color: compositionColor(rules, body),
    glow: incandescence(body.temperature),
  };
}

// Volume-weighted color of the condensed phases the body holds
function compositionColor(rules: Rules, body: Body): Rgb {
  const color: Rgb = [0, 0, 0];
  let volume = 0;
  for (const substance of rules.substances) {
    const looks = LOOKS[substance.id];
    if (!looks) continue;
    for (let phase = 0; phase < substance.phases.length; phase++) {
      const name = substance.phases[phase];
      if (name === 'gas') continue;
      const look = looks[name];
      const density = substance.def.mechanics.density[name];
      const mass = phaseMassOf(body, substance.index, phase);
      if (!look || !density || mass === 0) continue;
      const share = mass / density;
      volume += share;
      for (let i = 0; i < 3; i++) color[i] += look[i] * share;
    }
  }
  if (volume === 0) return [0, 0, 0];
  return [color[0] / volume, color[1] / volume, color[2] / volume];
}

// What the eye makes of thermal light spans many orders of magnitude between a dull red heat
// and white heat; the glow keeps the black body's hue and puts its brightness on a log scale
// between these two temperatures (K)
const GLOW_FROM = 800;
const GLOW_FULL = 2000;
const GLOW_PEAK = 1.8;
const luminance = (rgb: Rgb): number => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
const GLOW_FLOOR = Math.log(luminance(blackbodyRadiance(GLOW_FROM)));
const GLOW_SPAN = Math.log(luminance(blackbodyRadiance(GLOW_FULL))) - GLOW_FLOOR;

// A hot body's own light: black body radiation at its temperature
function incandescence(temperature: number): Rgb {
  if (!(temperature > GLOW_FROM)) return [0, 0, 0];
  const light = blackbodyRadiance(temperature);
  const level = Math.min(1, (Math.log(luminance(light)) - GLOW_FLOOR) / GLOW_SPAN);
  const peak = Math.max(light[0], light[1], light[2]);
  const gain = (GLOW_PEAK * level) / peak;
  return [light[0] * gain, light[1] * gain, light[2] * gain];
}

function updateReadout(bench: Bench): void {
  const { rules, readout } = bench;
  const { body } = bench.reactive;
  // A body that holds nothing has no temperature; the graph keeps its last point
  readout.temperature = celsius(body.temperature);
  if (body.mass > 0) readout.celsius = body.temperature - 273.15;
  readout.mass = body.mass * 1000;
  readout.saturation = body.saturation;
  readout.states =
    rules.states
      .filter((state) => (body.states & state.bit) !== 0)
      .map((state) => state.def.id)
      .join(', ') || '-';

  readout.composition = compositionText(rules, body);

  const { flows } = body;
  const lines = [
    `source        ${watts(flows.source)}`,
    `convection    ${watts(flows.convection)}`,
    `radiation     ${watts(flows.radiation)}`,
    `contact       ${watts(flows.conduction)}`,
    `other's flame ${watts(flows.flame)}`,
    `evaporation   ${watts(flows.phaseExchange)}`,
    `reactions     ${watts(flows.reaction)}`,
    `to the air    ${watts(flows.released)}`,
  ];
  for (const reaction of rules.reactions) {
    const rate = flows.reactionRate[reaction.index];
    if (rate > 1e-12) lines.push(`${reaction.def.id}  ${grams(rate)}/s`);
  }
  const { flame } = body;
  const { plume } = body;
  if (plume.haze + plume.fog > 0) {
    const across = (plume.haze + plume.fog) * plume.diameter;
    lines.push(
      `plume  ${plume.fog > plume.haze ? 'steam' : 'smoke'}  depth ${across.toFixed(2)}  ${plume.velocity.toFixed(1)} m/s`,
    );
  }
  if (flame.power > 0) {
    lines.push(
      `flame  ${watts(flame.power)}  ${(flame.height * 100).toFixed(0)} cm  ${celsius(flame.temperature)}`,
    );
  }
  readout.flows = lines.join('\n');

  // Where what left the specimen is now: nothing leaves the bench unaccounted for
  const puddle = bench.puddle.body;
  const water = rules.substance('water');
  // In the open, what the bodies gave the air stays on their own tally
  let given = 0;
  for (const mass of body.effluent.gas) given += mass;
  for (const mass of puddle.effluent.gas) given += mass;
  const { gas } = bench.scene;
  if (gas) {
    const vapour = gas.masses[water.index];
    const saturation = vaporPressure(water, gas.temperature, Infinity);
    const humidity = partialPressure(rules, gas, water.index) / saturation;
    readout.air = [
      `T             ${celsius(gas.temperature)}`,
      `pressure      ${(gas.pressure / 1000).toFixed(1)} kPa`,
      `oxygen        ${(bench.scene.medium.oxygen * 100).toFixed(1)} %`,
      `humidity      ${(humidity * 100).toFixed(0)} %  (${grams(vapour)} vapour)`,
      `smoke         ${grams(gas.masses[rules.substance('smoke').index])}`,
      `unburnt gas   ${grams(gas.masses[rules.substance('volatiles').index])}`,
    ].join('\n');
  } else {
    readout.air = 'open air: a boundless reservoir\nat the temperature set above';
  }
  readout.puddle =
    puddle.mass > 0 ? `${compositionText(rules, puddle)}\n${celsius(puddle.temperature)}` : 'empty';
  const other = bench.neighbour.body;
  readout.neighbour =
    other.mass > 0 ? `${compositionText(rules, other)}\n${celsius(other.temperature)}` : 'none';
  let dust = 0;
  for (const mass of body.effluent.solid) dust += mass;
  readout.outside = [
    `fell to dust  ${grams(dust)}`,
    `gas to air    ${bench.scene.gas ? 'see the air below' : grams(given)}`,
    `heat to air   ${(-(body.ledger.convection + body.ledger.radiation - body.ledger.released) / 1000).toFixed(2)} kJ`,
    `from source   ${(body.ledger.source / 1000).toFixed(2)} kJ`,
  ].join('\n');
}

function compositionText(rules: Rules, body: Body): string {
  const parts: string[] = [];
  for (const substance of rules.substances) {
    for (let phase = 0; phase < substance.phases.length; phase++) {
      const mass = phaseMassOf(body, substance.index, phase);
      if (mass > 0) parts.push(`${substance.id} (${substance.phases[phase]})  ${grams(mass)}`);
    }
  }
  return parts.join('\n') || 'nothing left';
}

function celsius(kelvin: number): string {
  return Number.isNaN(kelvin) ? 'none (no matter)' : `${(kelvin - 273.15).toFixed(1)} °C`;
}

function grams(kilograms: number): string {
  const value = kilograms * 1000;
  return value >= 0.1 ? `${value.toFixed(2)} g` : `${(value * 1000).toFixed(2)} mg`;
}

function watts(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(Math.abs(value) < 10 ? 2 : 0)} W`;
}

function mountTab(
  bench: Bench,
  container: HTMLElement,
  onVisibleFrame: (tick: () => void) => void,
): () => void {
  const { settings, readout, scene } = bench;
  const pane = new Pane({ container });
  const apply = (): void => applySettings(bench);

  pane
    .addBinding(settings, 'specimen', {
      options: Object.fromEntries(Object.entries(SPECIMENS).map(([id, s]) => [s.label, id])),
    })
    .on('change', () => resetSpecimen(bench));
  pane.addButton({ title: 'reset specimen' }).on('click', () => resetSpecimen(bench));
  pane.addBinding(scene, 'timeScale', { label: 'time x', min: 1, max: 600, step: 1 });
  pane.addBinding(scene, 'paused');

  const reset = (): void => resetSpecimen(bench);
  const contact = pane.addFolder({ title: 'Neighbour (a second body)' });
  contact
    .addBinding(settings, 'neighbour', {
      label: 'body',
      options: Object.fromEntries(Object.entries(NEIGHBOURS).map(([id, n]) => [n.label, id])),
    })
    .on('change', reset);
  contact
    .addBinding(settings, 'neighbourCelsius', {
      label: 'heated to (°C)',
      min: -100,
      max: 1500,
      step: 10,
    })
    .on('change', reset);
  contact.addBinding(settings, 'touching').on('change', apply);
  contact
    .addBinding(settings, 'contactQuality', {
      label: 'contact (W/m²K)',
      min: 10,
      max: 5000,
      step: 10,
    })
    .on('change', apply);
  contact.addBinding(readout, 'neighbour', {
    label: 'holds',
    readonly: true,
    multiline: true,
    rows: 3,
  });

  const sources = pane.addFolder({ title: 'Sources and sinks' });
  sources.addBinding(settings, 'sourceOn', { label: 'heat source' }).on('change', apply);
  sources
    .addBinding(settings, 'sourceCelsius', { label: 'its T (°C)', min: -200, max: 1500, step: 10 })
    .on('change', apply);
  sources
    .addBinding(settings, 'sourceContact', { label: 'contact (W/m²K)', min: 1, max: 500, step: 1 })
    .on('change', apply);
  sources.addBinding(settings, 'pour', { label: 'pour water' }).on('change', apply);
  sources
    .addBinding(settings, 'pourRate', { label: 'water (g/s)', min: 0.01, max: 20, step: 0.01 })
    .on('change', apply);
  sources
    .addBinding(settings, 'pourCelsius', { label: 'water (°C)', min: 1, max: 99, step: 1 })
    .on('change', apply);

  const medium = pane.addFolder({ title: 'Medium (air)' });
  medium.addBinding(settings, 'closed', { label: 'closed box' }).on('change', reset);
  medium
    .addBinding(settings, 'boxVolume', { label: 'box (m³)', min: 0.01, max: 5, step: 0.01 })
    .on('change', reset);
  medium
    .addBinding(settings, 'wallLoss', { label: 'wall loss (W/K)', min: 0, max: 50, step: 0.5 })
    .on('change', apply);
  medium
    .addBinding(settings, 'airCelsius', { label: 'temperature (°C)', min: -40, max: 60, step: 1 })
    .on('change', apply);
  medium
    .addBinding(settings, 'wind', { label: 'wind (m/s)', min: 0, max: 20, step: 0.1 })
    .on('change', apply);
  medium
    .addBinding(settings, 'humidity', { label: 'humidity (%)', min: 0, max: 100, step: 1 })
    .on('change', apply);
  medium
    .addBinding(settings, 'oxygen', { label: 'oxygen (%)', min: 0, max: 100, step: 1 })
    .on('change', apply);

  const body = pane.addFolder({ title: 'Specimen (the block)' });
  body.addBinding(readout, 'time', { label: 'time (s)', readonly: true });
  body.addBinding(readout, 'temperature', { label: 'T', readonly: true });
  body.addBinding(readout, 'celsius', {
    label: 'T (°C)',
    readonly: true,
    view: 'graph',
    min: -50,
    max: 1200,
  });
  body.addBinding(readout, 'mass', { label: 'mass (g)', readonly: true });
  body.addBinding(readout, 'saturation', { readonly: true });
  body.addBinding(readout, 'states', { readonly: true });
  body.addBinding(readout, 'composition', { readonly: true, multiline: true, rows: 5 });
  body.addBinding(readout, 'flows', {
    label: 'heat flows',
    readonly: true,
    multiline: true,
    rows: 11,
  });

  body.addBinding(readout, 'outside', {
    label: 'left the body',
    readonly: true,
    multiline: true,
    rows: 3,
  });

  const puddle = pane.addFolder({ title: 'Puddle (the blue sheet: liquid it shed)' });
  puddle.addBinding(readout, 'puddle', {
    label: 'holds',
    readonly: true,
    multiline: true,
    rows: 3,
  });

  const air = pane.addFolder({ title: 'Air' });
  air.addBinding(readout, 'air', { label: 'state', readonly: true, multiline: true, rows: 6 });

  onVisibleFrame(() => pane.refresh());
  return () => pane.dispose();
}
