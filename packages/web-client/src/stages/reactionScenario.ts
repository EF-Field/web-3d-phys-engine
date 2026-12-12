import type { Air } from '@reaction/air/air';
import type { Push } from '@reaction/air/momentum';
import type { BodyProps } from '@reaction/core/body';
import type { Box } from '@reaction/core/geometry';
import { paramDefaults, type ParamSchema, type ParamValues } from '@renderer/params/schema';
import { createStore, type StoreApi } from 'zustand/vanilla';

// What the reaction bench can be set up with: the bodies it can place, its settings as one
// parameter block (the panel's controls derive from it), and named experiments that set the
// whole block at once.

export interface Specimen {
  label: string;
  description: string;
  props: BodyProps;
  // m its surface stays from what it lies against, where that is not a close joint
  gap?: number;
  // Drawn as a procedural leaf over the engine's box instead of as the box
  leaf?: boolean;
}

// Wood soaks up 3e-4 m³ of water per kg: a 1 g leaf holds about 0.3 g, a 20 g twig 6 g
export const SPECIMENS: Record<string, Specimen> = {
  ice: {
    label: '冰块',
    description: '50 g 水，-5 °C',
    props: { parts: [{ substance: 'water', mass: 0.05 }], temperature: 268.15 },
  },
  leaf: {
    label: '干叶',
    description: '1 g 木质，20 °C',
    props: { parts: [{ substance: 'wood', mass: 1e-3 }], temperature: 293.15, area: 5e-3 },
    gap: 1e-3,
    leaf: true,
  },
  wetLeaf: {
    label: '湿叶',
    description: '1 g 木质吸了 0.25 g 水',
    props: {
      parts: [
        { substance: 'wood', mass: 1e-3 },
        { substance: 'water', mass: 2.5e-4 },
      ],
      temperature: 293.15,
      area: 5e-3,
    },
    gap: 1e-3,
    leaf: true,
  },
  twig: {
    label: '树枝',
    description: '20 g 木质，20 °C',
    props: { parts: [{ substance: 'wood', mass: 0.02 }], temperature: 293.15, area: 1.2e-2 },
  },
  wetTwig: {
    label: '湿树枝',
    description: '20 g 木质吸了 5 g 水',
    props: {
      parts: [
        { substance: 'wood', mass: 0.02 },
        { substance: 'water', mass: 5e-3 },
      ],
      temperature: 293.15,
      area: 1.2e-2,
    },
  },
  log: {
    label: '木块',
    description: '500 g 木质，20 °C',
    props: { parts: [{ substance: 'wood', mass: 0.5 }], temperature: 293.15 },
  },
  iron: {
    label: '铁块',
    description: '50 g 铁，20 °C',
    props: { parts: [{ substance: 'iron', mass: 0.05 }], temperature: 293.15 },
  },
};

export interface Neighbour {
  label: string;
  description: string;
  props: BodyProps;
  // Starts at the settings' neighbour temperature instead of its own
  heated?: boolean;
}

// A second body to put against the specimen
export const NEIGHBOURS: Record<string, Neighbour> = {
  none: { label: '无', description: '只有样品', props: { parts: [], temperature: 293.15 } },
  iron: {
    label: '热铁块',
    description: '200 g 铁，初温见下',
    props: { parts: [{ substance: 'iron', mass: 0.2 }], temperature: 293.15 },
    heated: true,
  },
  ice: {
    label: '冰块',
    description: '100 g 水，-5 °C',
    props: { parts: [{ substance: 'water', mass: 0.1 }], temperature: 268.15 },
  },
  twig: {
    label: '树枝',
    description: '20 g 木质，20 °C',
    props: { parts: [{ substance: 'wood', mass: 0.02 }], temperature: 293.15 },
  },
  brand: {
    label: '燃着的树枝',
    description: '20 g 木质，初温见下（400 °C 以上即着火）',
    props: { parts: [{ substance: 'wood', mass: 0.02 }], temperature: 293.15, area: 1.2e-2 },
    heated: true,
  },
};

// The most copies of the specimen that can lie on it
export const PILE_MOST = 8;

export const REACTION_SETTINGS = {
  specimen: { type: 'enum', options: Object.keys(SPECIMENS), default: 'ice', label: '样品' },
  pile: {
    type: 'i32',
    default: 0,
    min: 0,
    max: PILE_MOST,
    step: 1,
    label: '叠放副本数',
    commit: 'release',
  },
  pileSpacing: { type: 'f32', default: 0.9, min: 0, max: 20, step: 0.1, label: '副本错开 (cm)' },
  neighbour: { type: 'enum', options: Object.keys(NEIGHBOURS), default: 'none', label: '邻体' },
  neighbourCelsius: {
    type: 'f32',
    default: 600,
    min: -100,
    max: 1500,
    step: 10,
    label: '邻体初温 (°C)',
    commit: 'release',
  },
  touching: { type: 'bool', default: true, label: '与样品接触' },
  neighbourAbove: { type: 'bool', default: false, label: '邻体悬在样品上方' },
  neighbourLift: { type: 'f32', default: 3, min: 0, max: 20, step: 0.5, label: '悬空高度 (cm)' },
  floor: { type: 'bool', default: true, label: '地面接住流下的水' },
  sourceOn: { type: 'bool', default: false, label: '热源' },
  sourceCelsius: {
    type: 'f32',
    default: 1200,
    min: -200,
    max: 1500,
    step: 10,
    label: '热源温度 (°C)',
  },
  sourceContact: { type: 'f32', default: 60, min: 1, max: 500, step: 1, label: '接触 (W/m²K)' },
  pour: { type: 'bool', default: false, label: '浇水' },
  pourRate: { type: 'f32', default: 1, min: 0.01, max: 20, step: 0.01, label: '流量 (g/s)' },
  pourCelsius: { type: 'f32', default: 20, min: 1, max: 99, step: 1, label: '水温 (°C)' },
  electricOn: { type: 'bool', default: false, label: '电源（接样品，对地）' },
  electricKilovolts: { type: 'f32', default: 5, min: 0, max: 300, step: 0.1, label: '电压 (kV)' },
  electricLead: {
    type: 'f32',
    default: 3,
    min: 0,
    max: 9,
    step: 0.1,
    label: '电源内阻 (10^x Ω)',
  },
  airCelsius: { type: 'f32', default: 20, min: -40, max: 60, step: 1, label: '气温 (°C)' },
  wind: { type: 'f32', default: 0, min: -20, max: 20, step: 0.1, label: '风速 (m/s，沿 x)' },
  humidity: { type: 'f32', default: 50, min: 0, max: 100, step: 1, label: '相对湿度 (%)' },
  oxygen: { type: 'f32', default: 21, min: 0, max: 100, step: 1, label: '氧气 (%)' },
  closed: { type: 'bool', default: false, label: '封闭箱' },
  placedAir: { type: 'bool', default: false, label: '空气分格（热气上升）' },
  swingImpulse: {
    type: 'f32',
    default: 5,
    min: 0,
    max: 50,
    step: 0.5,
    label: '挥击冲量 (mN·s)',
  },
  swingLift: { type: 'f32', default: 30, min: 0, max: 90, step: 5, label: '挥击上扬角 (°)' },
  boxVolume: {
    type: 'f32',
    default: 0.2,
    min: 0.01,
    max: 5,
    step: 0.01,
    label: '箱容积 (m³)',
    commit: 'release',
  },
  wallLoss: { type: 'f32', default: 2, min: 0, max: 50, step: 0.5, label: '箱壁散热 (W/K)' },
} as const satisfies ParamSchema;

export type ReactionSettings = ParamValues<typeof REACTION_SETTINGS>;
export type ReactionSetting = keyof ReactionSettings;

// Fields that decide what the bench holds: changing one starts the experiment over. The others
// act on the running experiment
export const RESTART_FIELDS: ReadonlySet<ReactionSetting> = new Set<ReactionSetting>([
  'specimen',
  'pile',
  'neighbour',
  'neighbourCelsius',
  'closed',
  'placedAir',
  'boxVolume',
  'floor',
]);

export interface Scenario {
  id: string;
  title: string;
  group: string;
  // What to watch for
  description: string;
  settings: Partial<ReactionSettings>;
  timeScale: number;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'ice-room',
    title: '冰块在室温下融化',
    group: '冰与水',
    description: '温度先升到 0 °C 停住（融化平台），液体流进水盘',
    settings: { specimen: 'ice' },
    timeScale: 60,
  },
  {
    id: 'ice-hot-iron',
    title: '冰块贴热铁',
    group: '冰与水',
    description: '接触传热：铁降温、冰融化，水碰到热铁沸腾成蒸汽',
    settings: { specimen: 'ice', neighbour: 'iron', neighbourCelsius: 600 },
    timeScale: 10,
  },
  {
    id: 'ice-boil',
    title: '加热冰块到沸腾',
    group: '冰与水',
    description: '两个平台：0 °C 融化，100 °C 沸腾，蒸汽羽流升起',
    settings: { specimen: 'ice', sourceOn: true, sourceCelsius: 400, sourceContact: 60 },
    timeScale: 30,
  },
  {
    id: 'ice-box',
    title: '封闭小箱里的冰',
    group: '冰与水',
    description: '箱内空气被冰冷却、水汽趋于饱和；箱壁散热决定能否回温',
    settings: { specimen: 'ice', closed: true, boxVolume: 0.05, wallLoss: 0.5 },
    timeScale: 120,
  },
  {
    id: 'leaf-ignite',
    title: '点燃一片干叶',
    group: '火',
    description: '干燥、热解、起焰、炭化；撤掉热源留下一片炭，热源一直贴着炭会烧成灰散掉',
    settings: { specimen: 'leaf', sourceOn: true, sourceCelsius: 700, sourceContact: 60 },
    timeScale: 1,
  },
  {
    id: 'wet-leaf-ignite',
    title: '点燃湿叶',
    group: '火',
    description: '先在 100 °C 附近把水蒸干，才轮到热解起火；对比干叶慢多少',
    settings: { specimen: 'wetLeaf', sourceOn: true, sourceCelsius: 700, sourceContact: 60 },
    timeScale: 1,
  },
  {
    id: 'leaf-heap',
    title: '叶堆燃烧蔓延',
    group: '火',
    description: '底下一片被点燃，火焰向上逐片引燃副本；静风里明火过后炭很快凉下来，留下炭片',
    settings: { specimen: 'leaf', pile: 6, sourceOn: true, sourceCelsius: 700 },
    timeScale: 1,
  },
  {
    id: 'leaf-heap-wind',
    title: '风中的叶堆',
    group: '火',
    description: '风使火焰倾斜，也把空气送进叶片之间：明火过后炭被吹得通红，继续烧成灰',
    settings: { specimen: 'leaf', pile: 6, sourceOn: true, sourceCelsius: 700, wind: 5 },
    timeScale: 1,
  },
  {
    id: 'twig-ignite',
    title: '点燃树枝',
    group: '火',
    description: '表层先着火成炭，里面的木头隔着炭层继续热解；烧一分多钟，留下一段炭',
    settings: { specimen: 'twig', sourceOn: true, sourceCelsius: 800, sourceContact: 60 },
    timeScale: 1,
  },
  {
    id: 'log-ignite',
    title: '点燃木块',
    group: '火',
    description: '厚的木头只有表面一薄层热到就着火，里面还是凉的；能烧很久',
    settings: { specimen: 'log', sourceOn: true, sourceCelsius: 800, sourceContact: 60 },
    timeScale: 5,
  },
  {
    id: 'twig-hot-iron',
    title: '树枝贴赤热铁块',
    group: '火',
    description: '没有明火，只靠接触传热把木头加热到热解、自燃',
    settings: { specimen: 'twig', neighbour: 'iron', neighbourCelsius: 900 },
    timeScale: 5,
  },
  {
    id: 'twig-box',
    title: '封闭箱里烧树枝',
    group: '火',
    description: '燃烧消耗箱内氧气，氧分压下降后火焰熄灭、转为阴燃',
    settings: {
      specimen: 'twig',
      sourceOn: true,
      sourceCelsius: 800,
      closed: true,
      boxVolume: 0.02,
    },
    timeScale: 5,
  },
  {
    id: 'ice-over-heap',
    title: '冰悬在叶堆上方',
    group: '火',
    description: '火焰冲刷上方的冰，融水滴到下面的叶片上把火压灭；关掉邻体对照会烧光',
    settings: {
      specimen: 'leaf',
      pile: 6,
      sourceOn: true,
      sourceCelsius: 700,
      neighbour: 'ice',
      neighbourAbove: true,
    },
    timeScale: 1,
  },
  {
    id: 'leaf-douse',
    title: '浇水灭火',
    group: '火',
    description: '叶堆烧起来后打开「浇水」，看水吸热蒸发、湿态压住燃烧',
    settings: { specimen: 'leaf', pile: 4, sourceOn: true, sourceCelsius: 700, pourRate: 2 },
    timeScale: 1,
  },
  {
    id: 'wet-twig-current',
    title: '湿树枝通电',
    group: '电',
    description: '水是导电通路：电流发热把水烘干，变干后电阻陡增、电流几乎消失',
    settings: { specimen: 'wetTwig', electricOn: true, electricKilovolts: 5, electricLead: 3 },
    timeScale: 10,
  },
  {
    id: 'dry-twig-current',
    title: '干树枝通电（对照）',
    group: '电',
    description: '干木几乎不导电：同样电压下只带电（charged），没有可见的发热',
    settings: { specimen: 'twig', electricOn: true, electricKilovolts: 5, electricLead: 3 },
    timeScale: 10,
  },
  {
    id: 'iron-current',
    title: '铁块通大电流',
    group: '电',
    description: '铁块立在地上，电流经它入地；内阻越小越热',
    settings: { specimen: 'iron', electricOn: true, electricKilovolts: 1, electricLead: 1 },
    timeScale: 10,
  },
  {
    id: 'iron-melt',
    title: '熔化铁块',
    group: '金属',
    description: '加热到 1538 °C 出现熔化平台，液态铁流进盘里',
    settings: { specimen: 'iron', sourceOn: true, sourceCelsius: 1500, sourceContact: 500 },
    timeScale: 120,
  },
];

export interface ReactionUIState {
  settings: ReactionSettings;
  paused: boolean;
  timeScale: number;
  // The experiment last loaded, and whether a setting has changed since
  scenario?: string;
  modified: boolean;
  panelOpen: boolean;
}

/** What the bench gives the panel: its live settings and clock, and how to act on them. */
// m: the air a stroke moves at once, a slab on the floor beside the specimen, across the bench
const SWING_BLADE = [0.06, 0.04, 0.12] as const;

export interface ReactionBenchHooks {
  // The settings object the bench reads; the controls write into it
  settings: ReactionSettings;
  scene: { paused: boolean; timeScale: number; pushes: Push[] };
  restart(): void;
  apply(): void;
  // The air as cells and the specimen's box in it, while the air has a place
  placedAir(): PlacedAir | undefined;
}

export interface PlacedAir {
  air: Air;
  subject: Box;
}

/** The bench as the panel drives it. */
export interface ReactionControls {
  readonly store: StoreApi<ReactionUIState>;
  set<K extends ReactionSetting>(name: K, value: ReactionSettings[K]): void;
  load(id: string): void;
  restart(): void;
  setPaused(paused: boolean): void;
  setTimeScale(scale: number): void;
  togglePanel(): void;
  // A stroke through the air along the floor toward the specimen, tilted upward by the
  // settings' angle
  swing(): void;
  // Simulated seconds since the experiment started, and the specimen's temperature (NaN once
  // it holds nothing): read by the panel's live readouts, never stored
  sample(): { time: number; celsius: number };
  placedAir(): PlacedAir | undefined;
}

export function createReactionControls(
  hooks: ReactionBenchHooks,
  sample: () => { time: number; celsius: number },
): ReactionControls {
  const { settings, scene } = hooks;
  const store = createStore<ReactionUIState>()(() => ({
    settings: { ...settings },
    paused: scene.paused,
    timeScale: scene.timeScale,
    modified: false,
    panelOpen: true,
  }));
  return {
    store,
    set(name, value) {
      settings[name] = value;
      store.setState({ settings: { ...settings }, modified: true });
      if (RESTART_FIELDS.has(name)) hooks.restart();
      else hooks.apply();
    },
    load(id) {
      const scenario = SCENARIOS.find((s) => s.id === id);
      if (!scenario) return;
      Object.assign(settings, paramDefaults(REACTION_SETTINGS), scenario.settings);
      scene.timeScale = scenario.timeScale;
      scene.paused = false;
      store.setState({
        settings: { ...settings },
        timeScale: scene.timeScale,
        paused: false,
        scenario: id,
        modified: false,
      });
      hooks.restart();
    },
    restart: hooks.restart,
    setPaused(paused) {
      scene.paused = paused;
      store.setState({ paused });
    },
    setTimeScale(scale) {
      scene.timeScale = scale;
      store.setState({ timeScale: scale });
    },
    togglePanel() {
      store.setState((state) => ({ panelOpen: !state.panelOpen }));
    },
    swing() {
      const placed = hooks.placedAir();
      if (!placed) return;
      const { center, size } = placed.subject;
      const lift = (settings.swingLift * Math.PI) / 180;
      const impulse = settings.swingImpulse * 1e-3;
      scene.pushes.push({
        shape: {
          kind: 'box',
          center: [center[0] - size[0] / 2 - SWING_BLADE[0] / 2, SWING_BLADE[1] / 2, center[2]],
          size: [...SWING_BLADE],
        },
        impulse: [impulse * Math.cos(lift), impulse * Math.sin(lift), 0],
      });
    },
    sample,
    placedAir: hooks.placedAir,
  };
}
