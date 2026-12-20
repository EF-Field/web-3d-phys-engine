import type { quat, vec3 } from 'gl-matrix';
import { animatorHash } from '../clip/parameters';
import { sampleClipParameter } from '../clip/parameters';
import { clipTimeAt } from '../clip/pose';
import type { AnimationClip } from '../clip/types';
import type {
  AnimCompare,
  AnimCondition,
  AnimGraphDef,
  AnimLayerDef,
  AnimNodeDef,
  AnimOverlayDef,
  AnimParamType,
  AnimTransitionDef,
} from './graph';
import { clipTimeAtPhase, firstTimeAtPhase } from './sync';

/** Finds a clip by name; undefined while it is not attached yet. */
export type AnimClipSource = (name: string) => AnimationClip | undefined;

/** A write to a graph's parameters from outside: a trigger raised, or a value set. */
export type AnimParamWrite =
  | { kind: 'trigger'; param: string }
  | { kind: 'set'; param: string; value: number | boolean };

export interface AnimOverlaySample {
  clip: AnimationClip;
  time: number;
}

/** One clip's share of the frame, for the pose accumulator. */
export interface AnimContribution {
  clip: AnimationClip;
  time: number;
  // The clip time before the last advance: the clip played from here to `time` in it, across
  // its end once where it loops and `time` is the smaller. Equal to `time` for a clip that did
  // not move — one just entered, or a frozen crossfade source.
  previous: number;
  // Effective weight: the product of every blend and crossfade weight above the clip
  weight: number;
  overlays: AnimOverlaySample[];
  // The state it plays in and that state's clock (seconds since it was entered, its loops
  // included); outside any state, the graph's own clock
  state: string | undefined;
  elapsed: number;
  // Where the clip stands the character now; absent, where its carried frame
  // (AnimationClip.frame) does
  stance?: ClipStance;
}

/** Where a character's own frame stands in the model's space: rotate, then translate. */
export interface ClipStance {
  translation: vec3;
  rotation: quat;
}

/**
 * What the graph plays now, for whatever follows the playing state rather than the blend (the
 * effects a state fires on entry, its face clip, its props' visibility): the clip of the most
 * recently entered state — at the start of a crossfade too, as an Animator enters a state when
 * its transition starts — and, within a blend, the heaviest child.
 */
export interface AnimPlayback {
  clip: AnimationClip;
  time: number;
  // The state's clock (AnimContribution.elapsed); clip time is `elapsed × speed`, wrapped or held
  elapsed: number;
  loop: boolean;
  speed: number;
  state: string | undefined;
}

/** A state machine as it plays now (AnimGraphInstance.machine). */
export interface AnimMachineView {
  states: readonly string[];
  current: string;
  // Seconds the current state has played
  elapsed: number;
  // The crossfade into the current state: the state it fades out of (undefined when the
  // crossfade cut into another, whose blend it fades from) and how far it is, 0 → 1
  fading: { from: string | undefined; progress: number } | undefined;
  // Whether the state before the current one played out: it handed over at a transition's exit
  // time, not on a condition alone or a cut (`enter`)
  playedOut: boolean;
}

interface CompiledClip {
  kind: 'clip';
  clip: string;
  loop: boolean;
  speed: number;
  overlays: readonly AnimOverlayDef[];
  // The root's phase curve's hash, for a clip of a layer that follows it
  phase: number | undefined;
}

interface CompiledLayer {
  name: string;
  blending: AnimLayerDef['blending'];
  root: PlayableNode;
  weight: number | { curve: number; scale: number; offset: number };
}

/** A layer's share of the frame (AnimGraphInstance.layers). */
export interface AnimLayerSample {
  name: string;
  blending: AnimLayerDef['blending'];
  weight: number;
  // Weights within the layer, before the layer's own
  contributions: readonly AnimContribution[];
}

interface CompiledBlend1d {
  kind: 'blend1d';
  param: number;
  at: Float64Array;
  children: PlayableNode[];
  // The phase curve's hash, when the children play in phase
  sync: number | undefined;
}

interface CompiledSelect {
  kind: 'select';
  children: CompiledClip[];
}

interface CompiledEmpty {
  kind: 'empty';
}

interface CompiledCondition {
  param: number;
  op: AnimCompare;
  value: number;
}

interface CompiledCurveCondition {
  curve: number;
  op: AnimCompare;
  value: number;
}

interface CompiledTransition {
  // A state index, or ANY_STATE
  from: number;
  to: number;
  conditions: CompiledCondition[];
  curves: CompiledCurveCondition[];
  triggers: number[];
  exitTime: number | undefined;
  duration: number;
  relative: boolean;
  offset: number;
  // The phase curve's hash, when the transition enters in step
  sync: number | undefined;
  inertial: boolean;
}

interface CompiledStateMachine {
  kind: 'stateMachine';
  // Index into the instance's machine states
  index: number;
  names: string[];
  states: CompiledNode[];
  entry: number;
  transitions: CompiledTransition[];
}

type CompiledNode =
  | CompiledClip
  | CompiledBlend1d
  | CompiledSelect
  | CompiledEmpty
  | CompiledStateMachine;
// What plays: a select resolves to the child its state picked
type PlayableNode = Exclude<CompiledNode, CompiledSelect>;

const ANY_STATE = -1;

/** A checked graph, shared by every instance that runs it. */
export interface AnimProgram {
  readonly name: string;
  readonly root: PlayableNode;
  readonly params: ReadonlyMap<string, { index: number; type: AnimParamType }>;
  readonly defaults: Float64Array;
  readonly machines: readonly CompiledStateMachine[];
  readonly layers: readonly CompiledLayer[];
}

/**
 * Checks a graph definition and compiles it. Every name it uses (states, parameters) is
 * resolved here, so a mistake fails at load rather than on the frame that first reaches it.
 * A state machine cannot sit inside another's state: a state's subgraph is stateless but for
 * the state's clock, which is what lets a state fade out and in again at once.
 */
export function compileAnimGraph(def: AnimGraphDef): AnimProgram {
  const fail = (message: string): never => {
    throw new Error(`AnimGraph ${def.name}: ${message}`);
  };
  const params = new Map<string, { index: number; type: AnimParamType }>();
  const defaults: number[] = [];
  for (const [name, param] of Object.entries(def.params ?? {})) {
    params.set(name, { index: defaults.length, type: param.type });
    defaults.push(param.type === 'trigger' ? 0 : Number(param.default ?? 0));
  }
  const paramOf = (name: string, where: string, types: readonly AnimParamType[]): number => {
    const param = params.get(name);
    if (!param) return fail(`${where} reads parameter ${name}, which is not declared`);
    if (!types.includes(param.type)) {
      return fail(`${where} reads ${param.type} parameter ${name} as ${types.join(' or ')}`);
    }
    return param.index;
  };
  const machines: CompiledStateMachine[] = [];

  // Whether the node being compiled is in a layer, where a clip may follow the root's phase
  let inLayer = false;
  const compileNode = (
    node: AnimNodeDef,
    where: string,
    inState: boolean,
    asState = false,
  ): CompiledNode => {
    switch (node.kind) {
      case 'clip':
        if (node.phase !== undefined && !inLayer) {
          fail(`${where} follows the root's phase outside a layer`);
        }
        return {
          kind: 'clip',
          clip: node.clip,
          loop: node.loop ?? true,
          speed: node.speed ?? 1,
          overlays: node.overlays ?? [],
          phase: node.phase === undefined ? undefined : animatorHash(node.phase),
        };
      case 'blend1d': {
        if (node.children.length === 0) fail(`${where} blends no children`);
        node.children.forEach((child, i) => {
          if (i > 0 && !(child.at > node.children[i - 1].at)) {
            fail(`${where}'s children are not in ascending order of 'at'`);
          }
        });
        if (node.sync !== undefined && !node.children.every((child) => playsInPhase(child.node))) {
          fail(`${where} syncs children that are not clips or unsynced blends of clips`);
        }
        return {
          kind: 'blend1d',
          param: paramOf(node.param, where, ['float']),
          at: Float64Array.from(node.children, (child) => child.at),
          children: node.children.map(
            (child, i) => compileNode(child.node, `${where}[${i}]`, inState) as PlayableNode,
          ),
          sync: node.sync === undefined ? undefined : animatorHash(node.sync),
        };
      }
      case 'select': {
        if (!asState) fail(`${where} selects outside a state's own node`);
        if (node.children.length === 0) fail(`${where} selects among no children`);
        return {
          kind: 'select',
          children: node.children.map(
            (child, i) => compileNode(child, `${where}[${i}]`, true) as CompiledClip,
          ),
        };
      }
      case 'empty':
        return { kind: 'empty' };
      case 'stateMachine': {
        if (inState) fail(`${where} is a state machine inside a state`);
        const names = Object.keys(node.states);
        const indexOf = (name: string, role: string): number => {
          const index = names.indexOf(name);
          return index >= 0 ? index : fail(`${where}: ${role} ${name} is not a state`);
        };
        const machine: CompiledStateMachine = {
          kind: 'stateMachine',
          index: machines.length,
          names,
          states: [],
          entry: indexOf(node.entry, 'entry'),
          transitions: [],
        };
        machines.push(machine);
        machine.states = names.map((name) =>
          compileNode(node.states[name], `${where}.${name}`, true, true),
        );
        machine.transitions = node.transitions.map((transition) => {
          const at = `${where} ${transition.from}→${transition.to}`;
          const compiled = compileTransition(transition, at, indexOf);
          const from = compiled.from === ANY_STATE ? undefined : machine.states[compiled.from];
          // A relative crossfade of no length measures nothing
          const measures =
            compiled.exitTime !== undefined || (compiled.relative && compiled.duration > 0);
          if (from?.kind === 'empty' && measures) {
            fail(`${at} measures time against a state that plays nothing`);
          }
          return compiled;
        });
        return machine;
      }
    }
  };

  const compileTransition = (
    transition: AnimTransitionDef,
    where: string,
    indexOf: (name: string, role: string) => number,
  ): CompiledTransition => {
    const when = transition.when ?? [];
    if (when.length === 0 && transition.exitTime === undefined) {
      fail(`${where} has neither a condition nor an exit time`);
    }
    if (!(transition.duration >= 0)) fail(`${where} has a negative duration`);
    const conditions: CompiledCondition[] = [];
    const curves: CompiledCurveCondition[] = [];
    const triggers: number[] = [];
    for (const condition of when as readonly AnimCondition[]) {
      if ('trigger' in condition) {
        triggers.push(paramOf(condition.trigger, where, ['trigger']));
      } else if ('curve' in condition) {
        curves.push({
          curve: animatorHash(condition.curve),
          op: condition.op,
          value: condition.value,
        });
      } else {
        conditions.push({
          param: paramOf(condition.param, where, ['float', 'bool']),
          op: condition.op,
          value: Number(condition.value),
        });
      }
    }
    return {
      from: transition.from === '*' ? ANY_STATE : indexOf(transition.from, 'source'),
      to: indexOf(transition.to, 'target'),
      conditions,
      curves,
      triggers,
      exitTime: transition.exitTime,
      duration: transition.duration,
      relative: transition.relative ?? false,
      offset: transition.offset ?? 0,
      sync: transition.sync === undefined ? undefined : animatorHash(transition.sync),
      inertial: transition.inertial ?? false,
    };
  };

  const root = compileNode(def.root, 'root', false) as PlayableNode;
  inLayer = true;
  const layers = (def.layers ?? []).map((layer): CompiledLayer => {
    const weight = layer.weight ?? 1;
    return {
      name: layer.name,
      blending: layer.blending,
      root: compileNode(layer.root, `layer ${layer.name}`, false) as PlayableNode,
      weight:
        typeof weight === 'number'
          ? weight
          : {
              curve: animatorHash(weight.curve),
              scale: weight.scale ?? 1,
              offset: weight.offset ?? 0,
            },
    };
  });
  return {
    name: def.name,
    root,
    params,
    defaults: Float64Array.from(defaults),
    machines,
    layers,
  };
}

// The state a machine fades out of: still playing on its own clock, or, when a transition
// interrupted another, the blend it had reached, frozen
type FadeSource =
  | {
      kind: 'live';
      state: number;
      elapsed: number;
      phase: number;
      elapsedFrom: number;
      phaseFrom: number;
      selected: number;
    }
  | { kind: 'frozen'; contributions: AnimContribution[] };

interface MachineState {
  current: number;
  elapsed: number;
  // The current state's normalized time (PhaseClock)
  phase: number;
  // The clock and phase before the last advance, where the state's clips played from
  elapsedFrom: number;
  phaseFrom: number;
  // The child a select state plays (0 for any other state)
  selected: number;
  source: FadeSource | undefined;
  // Seconds into the crossfade, of `duration`
  progress: number;
  duration: number;
  playedOut: boolean;
}

/**
 * A clock's normalized time: the cycles of what it plays that have gone by, which is what a
 * synced blend plays its clips at. It runs at 1 / the length of what it plays — a blend's
 * weighted mean length — so it moves at the blend's pace as the weights move, and the clips
 * keep their phase where a clip time `elapsed × speed` would jump. NaN for a clock just set: it
 * is then `elapsed / length`, the phase a constant blend would have reached.
 */
type PhaseClock = number;

// Where a transition enters its target state (entryOf)
interface AnimEntry {
  selected: number;
  // Seconds of the target's clock; undefined for the transition's offset
  elapsed: number | undefined;
  phase: PhaseClock;
}

// A clock over the last advance: where it is and where it was, phases resolved
interface ClockSpan {
  elapsed: number;
  phase: number;
  elapsedFrom: number;
  phaseFrom: number;
}

/**
 * One entity's run of a program: its parameters, the graph's clock and each state machine's
 * state. A frame is `advance` (while playing) then `evaluate`, which flattens the graph into
 * per-clip effective weights for the pose accumulator.
 */
export class AnimGraphInstance {
  readonly params: Float64Array;
  private clock = 0;
  private phase: PhaseClock = Number.NaN;
  private clockFrom = 0;
  /** How many times the playhead was sought: a clock that moved by a seek played nothing between. */
  seeks = 0;
  private phaseFrom: PhaseClock = Number.NaN;
  private readonly machines: MachineState[];
  // The longest inertialization an inertial transition asked since the last take
  private inertialization: number | undefined;
  private readonly output: AnimContribution[] = [];
  private readonly pool: AnimContribution[] = [];
  private readonly layerSamples: AnimLayerSample[];
  private readonly layerPools: AnimContribution[][];
  // What the root plays, while the layers are collected: the clip their clips follow in phase
  private phaseSource: { clip: AnimationClip; time: number } | undefined;
  private readonly playback: AnimPlayback = {
    clip: undefined as unknown as AnimationClip,
    time: 0,
    elapsed: 0,
    loop: true,
    speed: 1,
    state: undefined,
  };

  constructor(readonly program: AnimProgram) {
    this.params = Float64Array.from(program.defaults);
    this.layerSamples = program.layers.map((layer) => ({
      name: layer.name,
      blending: layer.blending,
      weight: 0,
      contributions: [],
    }));
    this.layerPools = program.layers.map(() => []);
    this.machines = program.machines.map((machine) => ({
      current: machine.entry,
      elapsed: 0,
      phase: Number.NaN,
      elapsedFrom: 0,
      phaseFrom: Number.NaN,
      selected: 0,
      source: undefined,
      progress: 0,
      duration: 0,
      playedOut: false,
    }));
  }

  /** Sets a float or bool parameter; a trigger is set with `trigger`. */
  set(name: string, value: number | boolean): void {
    const param = this.program.params.get(name);
    if (!param || param.type === 'trigger') {
      throw new RangeError(`AnimGraph ${this.program.name} has no float or bool parameter ${name}`);
    }
    this.params[param.index] = Number(value);
  }

  /** A float or bool parameter's value (a bool as 0 / 1). */
  get(name: string): number {
    const param = this.program.params.get(name);
    if (!param) throw new RangeError(`AnimGraph ${this.program.name} has no parameter ${name}`);
    return this.params[param.index];
  }

  /**
   * The root state machine as it plays now, for a view of it: undefined when the root is not
   * a state machine.
   */
  get machine(): AnimMachineView | undefined {
    const root = this.program.root;
    if (root.kind !== 'stateMachine') return undefined;
    const machine = this.machines[root.index];
    const source = machine.source;
    return {
      states: root.names,
      current: root.names[machine.current],
      elapsed: machine.elapsed,
      fading: source && {
        from: source.kind === 'live' ? root.names[source.state] : undefined,
        progress: machine.duration > 0 ? Math.min(machine.progress / machine.duration, 1) : 1,
      },
      playedOut: machine.playedOut,
    };
  }

  /** Raises a trigger until a transition consumes it or the next `advance` ends. */
  trigger(name: string): void {
    const param = this.program.params.get(name);
    if (param?.type !== 'trigger') {
      throw new RangeError(`AnimGraph ${this.program.name} has no trigger ${name}`);
    }
    this.params[param.index] = 1;
  }

  apply(write: AnimParamWrite): void {
    if (write.kind === 'trigger') this.trigger(write.param);
    else this.set(write.param, write.value);
  }

  /** The root state machine's current state; undefined when the root is not a state machine. */
  get state(): string | undefined {
    const root = this.program.root;
    return root.kind === 'stateMachine' ? root.names[this.machines[root.index].current] : undefined;
  }

  /** Cuts the root state machine to `state`, its clock at `elapsed`. */
  enter(state: string, elapsed = 0): void {
    const root = this.program.root;
    const index = root.kind === 'stateMachine' ? root.names.indexOf(state) : -1;
    if (index < 0)
      throw new RangeError(`AnimGraph ${this.program.name} has no root state ${state}`);
    const machine = this.machines[(root as CompiledStateMachine).index];
    machine.current = index;
    machine.elapsed = machine.elapsedFrom = elapsed;
    machine.phase = machine.phaseFrom = Number.NaN;
    machine.selected = 0;
    machine.source = undefined;
    machine.playedOut = false;
    this.inertialization = 0;
  }

  /**
   * The length of the inertialization an inertial transition fired since the last call asks
   * for, once: the pose it cut away from must decay into the graph's from this frame on. 0
   * after a seek or an `enter`, a jump nothing should decay across: any inertialization ends.
   */
  takeInertialization(): number | undefined {
    const duration = this.inertialization;
    this.inertialization = undefined;
    return duration;
  }

  /** Lets the pose shown before this graph took over decay into its own over `seconds`. */
  blendIn(seconds: number): void {
    this.inertialization = seconds;
  }

  /**
   * Starts over as a new instance would: parameters at their defaults, every state machine in
   * its entry state, every clock at 0 — an Animator enabled again after its object was
   * deactivated.
   */
  restart(): void {
    this.params.set(this.program.defaults);
    this.program.machines.forEach((machine, i) => {
      this.machines[i].current = machine.entry;
      this.machines[i].selected = 0;
      this.machines[i].playedOut = false;
    });
    this.seek(0);
  }

  /** Moves every playing clock to `seconds` and ends every crossfade: a seek of the playhead. */
  seek(seconds: number): void {
    this.seeks++;
    this.clock = this.clockFrom = seconds;
    this.phase = this.phaseFrom = Number.NaN;
    for (const machine of this.machines) {
      machine.elapsed = machine.elapsedFrom = seconds;
      machine.phase = machine.phaseFrom = Number.NaN;
      machine.source = undefined;
    }
    this.inertialization = 0;
  }

  /**
   * Plays `delta` seconds: the clocks move, then each state machine takes at most one
   * transition — the first in definition order out of its current state, then from '*' —
   * whose conditions hold. Triggers no transition consumed are dropped: a trigger stands for
   * this frame's input, not a request that waits.
   */
  advance(delta: number, clips: AnimClipSource): void {
    this.clockFrom = this.clock;
    this.phaseFrom = this.phase;
    this.clock += delta;
    this.phase = this.advancePhase(this.program.root, this.phase, this.clock, delta, clips);
    for (const node of this.program.machines) {
      const machine = this.machines[node.index];
      machine.elapsedFrom = machine.elapsed;
      machine.phaseFrom = machine.phase;
      machine.elapsed += delta;
      const state = stateNode(node, machine.current, machine.selected);
      machine.phase = this.advancePhase(state, machine.phase, machine.elapsed, delta, clips);
      const source = machine.source;
      if (source) {
        machine.progress += delta;
        if (source.kind === 'live') {
          source.elapsedFrom = source.elapsed;
          source.phaseFrom = source.phase;
          source.elapsed += delta;
          const from = stateNode(node, source.state, source.selected);
          source.phase = this.advancePhase(from, source.phase, source.elapsed, delta, clips);
        }
        if (machine.progress >= machine.duration) machine.source = undefined;
      }
      this.transition(node, machine, delta, clips);
    }
    for (const [, param] of this.program.params) {
      if (param.type === 'trigger') this.params[param.index] = 0;
    }
  }

  /**
   * The frame's contributions: every clip with a weight above 0, weights summing to 1 once
   * every clip they reach is attached. A clip not attached yet contributes nothing.
   */
  evaluate(clips: AnimClipSource): readonly AnimContribution[] {
    this.output.length = 0;
    const root = this.program.root;
    const clock: ClockSpan = {
      elapsed: this.clock,
      phase: this.phaseOf(root, this.phase, this.clock, clips),
      elapsedFrom: this.clockFrom,
      phaseFrom: this.phaseOf(root, this.phaseFrom, this.clockFrom, clips),
    };
    this.collect(root, 1, clock, undefined, clips, this.output, this.pool);
    return this.output;
  }

  /**
   * The frame's layers, over the contributions `evaluate` returned this frame (a curve weight
   * reads them): each layer's weight and its clips, weighted within the layer. A layer whose
   * weight is 0 has no contributions.
   */
  layers(clips: AnimClipSource): readonly AnimLayerSample[] {
    const playing = this.current(clips);
    this.phaseSource = playing && { clip: playing.clip, time: playing.time };
    const clock: ClockSpan = {
      elapsed: this.clock,
      phase: Number.NaN,
      elapsedFrom: this.clockFrom,
      phaseFrom: Number.NaN,
    };
    this.program.layers.forEach((layer, i) => {
      const sample = this.layerSamples[i];
      const out = sample.contributions as AnimContribution[];
      out.length = 0;
      sample.weight = this.layerWeight(layer, clips);
      if (!(sample.weight > 0)) return;
      const span = {
        ...clock,
        phase: this.phaseOf(layer.root, Number.NaN, this.clock, clips),
        phaseFrom: this.phaseOf(layer.root, Number.NaN, this.clockFrom, clips),
      };
      this.collect(layer.root, 1, span, undefined, clips, out, this.layerPools[i]);
    });
    this.phaseSource = undefined;
    return this.layerSamples;
  }

  // A layer's weight now; a curve weight from the root's blend as evaluate left it
  private layerWeight(layer: CompiledLayer, clips: AnimClipSource): number {
    const weight = layer.weight;
    if (typeof weight === 'number') return weight;
    let sum = 0;
    let total = 0;
    for (const contribution of this.output) {
      total += contribution.weight;
      const value = sampleClipParameter(
        contribution.clip.parameters,
        weight.curve,
        contribution.time,
      );
      sum += contribution.weight * (value ?? 0);
    }
    const value = total > 0 ? sum / total : 0;
    return Math.min(Math.max(weight.offset + weight.scale * value, 0), 1);
  }

  /** The clip the current state plays; undefined while it is not attached. */
  current(clips: AnimClipSource): AnimPlayback | undefined {
    const root = this.program.root;
    if (root.kind !== 'stateMachine') {
      const phase = this.phaseOf(root, this.phase, this.clock, clips);
      return this.playbackIn(root, this.clock, phase, undefined, clips);
    }
    const machine = this.machines[root.index];
    const node = stateNode(root, machine.current, machine.selected);
    const phase = this.phaseOf(node, machine.phase, machine.elapsed, clips);
    return this.playbackIn(node, machine.elapsed, phase, root.names[machine.current], clips);
  }

  // What a machine's current state (its node given) plays now
  private playingNow(
    node: PlayableNode,
    machine: MachineState,
    clips: AnimClipSource,
  ): AnimPlayback | undefined {
    const phase = this.phaseOf(node, machine.phase, machine.elapsed, clips);
    return this.playbackIn(node, machine.elapsed, phase, undefined, clips);
  }

  // The clip a state's node plays (a blend's heaviest child) at its clock
  private playbackIn(
    node: PlayableNode,
    elapsed: number,
    phase: number,
    state: string | undefined,
    clips: AnimClipSource,
  ): AnimPlayback | undefined {
    // The synced blend the clip plays in: its phase curve and the phase it plays at
    let sync: { curve: number; phase: number } | undefined;
    for (;;) {
      if (node.kind === 'stateMachine' || node.kind === 'empty') return undefined;
      if (node.kind === 'blend1d') {
        if (node.sync !== undefined) {
          if (Number.isNaN(phase)) return undefined;
          sync = { curve: node.sync, phase };
        }
        let heaviest = node.children[0];
        let most = -1;
        forBlend1d(node, this.params, (child, weight) => {
          if (weight > most) [heaviest, most] = [child, weight];
        });
        node = heaviest;
        continue;
      }
      const clip = clips(node.clip);
      if (!clip) return undefined;
      const playback = this.playback;
      playback.clip = clip;
      playback.time = sync
        ? clipTimeAtPhase(clip, sync.curve, sync.phase, node.loop)
        : clipTimeAt(clip, elapsed * node.speed, node.loop);
      playback.elapsed = elapsed;
      playback.loop = node.loop;
      playback.speed = node.speed;
      playback.state = state;
      return playback;
    }
  }

  private transition(
    node: CompiledStateMachine,
    machine: MachineState,
    delta: number,
    clips: AnimClipSource,
  ): void {
    const from = stateNode(node, machine.current, machine.selected);
    const fromLength = lengthOf(from, this.params, clips);
    for (const transition of node.transitions) {
      const applies =
        transition.from === machine.current ||
        (transition.from === ANY_STATE && transition.to !== machine.current);
      if (!applies || !this.conditionsHold(transition)) continue;
      if (transition.curves.length > 0 && !this.curvesHold(transition, from, machine, clips)) {
        continue;
      }
      // The time past the exit point carries into the target, so the handover holds no frame
      let overshoot = 0;
      if (transition.exitTime !== undefined) {
        const past = machine.elapsed - transition.exitTime * fromLength;
        if (!(past >= 0)) continue;
        overshoot = Math.min(past, delta);
      }
      const entry = this.entryOf(node, machine, transition, clips);
      const to = stateNode(node, transition.to, entry.selected);
      const toLength = lengthOf(to, this.params, clips);
      const duration = transition.relative ? transition.duration * fromLength : transition.duration;
      if (Number.isNaN(toLength) || Number.isNaN(duration)) continue;

      machine.source = transition.inertial
        ? undefined
        : machine.source
          ? { kind: 'frozen', contributions: this.snapshot(node, machine, clips) }
          : {
              kind: 'live',
              state: machine.current,
              elapsed: machine.elapsed,
              phase: machine.phase,
              elapsedFrom: machine.elapsedFrom,
              phaseFrom: machine.phaseFrom,
              selected: machine.selected,
            };
      machine.current = transition.to;
      machine.playedOut = transition.exitTime !== undefined;
      machine.selected = entry.selected;
      machine.elapsedFrom = entry.elapsed ?? transition.offset * toLength;
      machine.elapsed = machine.elapsedFrom + overshoot;
      machine.phaseFrom = entry.phase;
      const cycle = cycleLengthOf(to, this.params, clips);
      machine.phase = cycle > 0 ? entry.phase + overshoot / cycle : Number.NaN;
      machine.progress = overshoot;
      machine.duration = duration;
      if (overshoot >= duration) machine.source = undefined;
      // After a seek this frame the pose jumped anyway: nothing to carry across it
      if (transition.inertial && duration > 0 && this.inertialization !== 0) {
        this.inertialization = Math.max(this.inertialization ?? 0, duration);
      }
      for (const trigger of transition.triggers) this.params[trigger] = 0;
      return;
    }
  }

  /**
   * Where a transition enters its target: in step with the source on the transition's phase
   * curve when it syncs and both sides carry the curve — a synced blend at that phase, a clip
   * or a select's soonest child at the first time its curve passes it — else at the offset.
   */
  private entryOf(
    node: CompiledStateMachine,
    machine: MachineState,
    transition: CompiledTransition,
    clips: AnimClipSource,
  ): AnimEntry {
    const unsynced: AnimEntry = { selected: 0, elapsed: undefined, phase: Number.NaN };
    const curve = transition.sync;
    if (curve === undefined) return unsynced;
    const playing = this.playingNow(
      stateNode(node, machine.current, machine.selected),
      machine,
      clips,
    );
    const p = playing && sampleClipParameter(playing.clip.parameters, curve, playing.time);
    if (p === undefined) return unsynced;
    const target = node.states[transition.to];
    switch (target.kind) {
      case 'blend1d':
        return target.sync === curve ? { selected: 0, elapsed: undefined, phase: p } : unsynced;
      case 'clip':
      case 'select': {
        let entry = unsynced;
        let soonest = Infinity;
        const children = target.kind === 'clip' ? [target] : target.children;
        children.forEach((child, i) => {
          const clip = clips(child.clip);
          const time =
            clip &&
            (child.loop ? clipTimeAtPhase(clip, curve, p, true) : firstTimeAtPhase(clip, curve, p));
          if (time !== undefined && time < soonest) {
            soonest = time;
            entry = { selected: i, elapsed: time / child.speed, phase: Number.NaN };
          }
        });
        return entry;
      }
      case 'empty':
      case 'stateMachine':
        return unsynced;
    }
  }

  private conditionsHold(transition: CompiledTransition): boolean {
    for (const trigger of transition.triggers) if (!(this.params[trigger] > 0)) return false;
    for (const { param, op, value } of transition.conditions) {
      if (!compare(this.params[param], op, value)) return false;
    }
    return true;
  }

  // The transition's curve conditions on what the machine's current state plays now
  private curvesHold(
    transition: CompiledTransition,
    from: PlayableNode,
    machine: MachineState,
    clips: AnimClipSource,
  ): boolean {
    const playing = this.playingNow(from, machine, clips);
    if (!playing) return false;
    for (const { curve, op, value } of transition.curves) {
      const v = sampleClipParameter(playing.clip.parameters, curve, playing.time);
      if (v === undefined || !compare(v, op, value)) return false;
    }
    return true;
  }

  // The machine's blend as it stands, owned by the snapshot: its clocks no longer move
  private snapshot(
    node: CompiledStateMachine,
    machine: MachineState,
    clips: AnimClipSource,
  ): AnimContribution[] {
    const out: AnimContribution[] = [];
    this.collectMachine(node, machine, 1, clips, out, undefined);
    return out;
  }

  private collect(
    node: PlayableNode,
    weight: number,
    clock: ClockSpan,
    state: string | undefined,
    clips: AnimClipSource,
    out: AnimContribution[],
    pool: AnimContribution[] | undefined,
  ): void {
    if (weight <= 0) return;
    switch (node.kind) {
      case 'clip': {
        const clip = clips(node.clip);
        if (!clip) return;
        const followed = this.followedPhase(node);
        if (followed !== undefined) {
          const time = clipTimeAt(clip, (followed - Math.floor(followed)) * clip.duration, true);
          this.emit(node, clip, time, time, weight, clock.elapsed, state, clips, out, pool);
          return;
        }
        const time = clipTimeAt(clip, clock.elapsed * node.speed, node.loop);
        const previous = clipTimeAt(clip, clock.elapsedFrom * node.speed, node.loop);
        this.emit(node, clip, time, previous, weight, clock.elapsed, state, clips, out, pool);
        return;
      }
      case 'blend1d': {
        const sync = node.sync;
        if (sync === undefined) {
          forBlend1d(node, this.params, (child, w) =>
            this.collect(child, weight * w, clock, state, clips, out, pool),
          );
          return;
        }
        const { phase, phaseFrom } = clock;
        if (Number.isNaN(phase)) return;
        forBlendedClips(node, this.params, weight, (clipNode, w) => {
          const clip = clips(clipNode.clip);
          if (!clip) return;
          const time = clipTimeAtPhase(clip, sync, phase, clipNode.loop);
          const previous = Number.isNaN(phaseFrom)
            ? time
            : clipTimeAtPhase(clip, sync, phaseFrom, clipNode.loop);
          const at = clock.elapsed;
          this.emit(clipNode, clip, time, previous, w, at, state, clips, out, pool);
        });
        return;
      }
      case 'empty':
        return;
      case 'stateMachine':
        this.collectMachine(node, this.machines[node.index], weight, clips, out, pool);
        return;
    }
  }

  // The root's phase a layer's clip follows, where the clip the root plays carries the curve
  private followedPhase(node: CompiledClip): number | undefined {
    const source = this.phaseSource;
    if (node.phase === undefined || !source) return undefined;
    return sampleClipParameter(source.clip.parameters, node.phase, source.time);
  }

  private emit(
    node: CompiledClip,
    clip: AnimationClip,
    time: number,
    previous: number,
    weight: number,
    elapsed: number,
    state: string | undefined,
    clips: AnimClipSource,
    out: AnimContribution[],
    pool: AnimContribution[] | undefined,
  ): void {
    const contribution = this.take(out, pool);
    contribution.clip = clip;
    contribution.time = time;
    contribution.previous = previous;
    contribution.weight = weight;
    contribution.state = state;
    contribution.elapsed = elapsed;
    contribution.overlays.length = 0;
    for (const overlay of node.overlays) {
      const overlayClip = clips(overlay.clip);
      if (!overlayClip) continue;
      contribution.overlays.push({
        clip: overlayClip,
        time: clipTimeAt(overlayClip, elapsed * overlay.speed, overlay.loop),
      });
    }
  }

  // A clock's phase moved on by `delta`, its clock already at `elapsed`; held while nothing it
  // plays is attached
  private advancePhase(
    node: PlayableNode,
    phase: PhaseClock,
    elapsed: number,
    delta: number,
    clips: AnimClipSource,
  ): PhaseClock {
    const length = cycleLengthOf(node, this.params, clips);
    if (!(length > 0)) return phase;
    return Number.isNaN(phase) ? elapsed / length : phase + delta / length;
  }

  // A state clock's span over the last advance, its phases resolved
  private spanOf(
    node: PlayableNode,
    clock: { elapsed: number; phase: PhaseClock; elapsedFrom: number; phaseFrom: PhaseClock },
    clips: AnimClipSource,
  ): ClockSpan {
    return {
      elapsed: clock.elapsed,
      phase: this.phaseOf(node, clock.phase, clock.elapsed, clips),
      elapsedFrom: clock.elapsedFrom,
      phaseFrom: this.phaseOf(node, clock.phaseFrom, clock.elapsedFrom, clips),
    };
  }

  // The phase a clock playing `node` stands at; NaN while nothing it plays is attached
  private phaseOf(
    node: PlayableNode,
    phase: PhaseClock,
    elapsed: number,
    clips: AnimClipSource,
  ): number {
    return Number.isNaN(phase) ? elapsed / cycleLengthOf(node, this.params, clips) : phase;
  }

  private collectMachine(
    node: CompiledStateMachine,
    machine: MachineState,
    weight: number,
    clips: AnimClipSource,
    out: AnimContribution[],
    pool: AnimContribution[] | undefined,
  ): void {
    const source = machine.source;
    const fade =
      source && machine.duration > 0 ? Math.min(machine.progress / machine.duration, 1) : 1;
    if (source?.kind === 'live') {
      const from = stateNode(node, source.state, source.selected);
      const clock = this.spanOf(from, source, clips);
      this.collect(from, weight * (1 - fade), clock, node.names[source.state], clips, out, pool);
    } else if (source?.kind === 'frozen' && fade < 1) {
      for (const frozen of source.contributions) {
        const contribution = this.take(out, pool);
        Object.assign(contribution, frozen, {
          previous: frozen.time,
          weight: frozen.weight * weight * (1 - fade),
          overlays: frozen.overlays.slice(),
        });
      }
    }
    const state = stateNode(node, machine.current, machine.selected);
    const clock = this.spanOf(state, machine, clips);
    this.collect(state, weight * fade, clock, node.names[machine.current], clips, out, pool);
  }

  // A contribution object appended to `out`: from `pool` for a frame's output, fresh for a
  // snapshot (no pool)
  private take(out: AnimContribution[], pool: AnimContribution[] | undefined): AnimContribution {
    let contribution: AnimContribution | undefined;
    if (pool) {
      contribution = pool[out.length];
      if (!contribution) {
        contribution = emptyContribution();
        pool.push(contribution);
      }
    } else {
      contribution = emptyContribution();
    }
    out.push(contribution);
    return contribution;
  }
}

function emptyContribution(): AnimContribution {
  return {
    clip: undefined as unknown as AnimationClip,
    time: 0,
    previous: 0,
    weight: 0,
    overlays: [],
    state: undefined,
    elapsed: 0,
  };
}

// The children of a 1D blend with a weight above 0 at the parameter's value
function forBlend1d(
  node: CompiledBlend1d,
  params: Float64Array,
  visit: (child: PlayableNode, weight: number) => void,
): void {
  const value = params[node.param];
  const { at, children } = node;
  const last = at.length - 1;
  if (!(value > at[0])) {
    visit(children[0], 1);
    return;
  }
  if (value >= at[last]) {
    visit(children[last], 1);
    return;
  }
  let i = 0;
  while (value >= at[i + 1]) i++;
  const t = (value - at[i]) / (at[i + 1] - at[i]);
  if (t < 1) visit(children[i], 1 - t);
  if (t > 0) visit(children[i + 1], t);
}

// What a synced blend may blend: a clip, or a blend of such that is not synced itself (its
// clips then take the outer blend's phase)
function playsInPhase(node: AnimNodeDef): boolean {
  if (node.kind === 'clip') return true;
  return (
    node.kind === 'blend1d' &&
    node.sync === undefined &&
    node.children.every((child) => playsInPhase(child.node))
  );
}

// The clips a blend of clips plays, each with its share of `weight`, through nested blends
function forBlendedClips(
  node: CompiledBlend1d,
  params: Float64Array,
  weight: number,
  visit: (clip: CompiledClip, weight: number) => void,
): void {
  forBlend1d(node, params, (child, w) => {
    if (child.kind === 'clip') visit(child, weight * w);
    else if (child.kind === 'blend1d') forBlendedClips(child, params, weight * w, visit);
  });
}

/**
 * A state's length in seconds of its clock: a clip's duration over its speed, a blend's the
 * weighted mean of its children's (the length its normalized time runs over), an empty state's
 * none. NaN while a clip it plays is not attached — no exit time can be measured against it, and
 * nothing enters it.
 */
function lengthOf(node: PlayableNode, params: Float64Array, clips: AnimClipSource): number {
  switch (node.kind) {
    case 'clip': {
      const clip = clips(node.clip);
      return clip ? clip.duration / node.speed : Number.NaN;
    }
    case 'blend1d': {
      let length = 0;
      forBlend1d(node, params, (child, weight) => {
        length += weight * lengthOf(child, params, clips);
      });
      return length;
    }
    case 'empty':
      return 0;
    case 'stateMachine':
      return Number.NaN;
  }
}

/**
 * The length of one cycle of what a node plays now, in seconds of its clock: a clip's duration
 * over its speed, a blend's the weighted mean of its children's — over the clips attached, so
 * the pace is that of what is seen. NaN while none is; a state machine has no single cycle.
 */
function cycleLengthOf(node: PlayableNode, params: Float64Array, clips: AnimClipSource): number {
  let weights = 0;
  let lengths = 0;
  const visit = (child: PlayableNode, weight: number): void => {
    switch (child.kind) {
      case 'clip': {
        const clip = clips(child.clip);
        if (!clip) return;
        weights += weight;
        lengths += (weight * clip.duration) / child.speed;
        return;
      }
      case 'blend1d':
        forBlend1d(child, params, (grandchild, w) => visit(grandchild, weight * w));
        return;
      case 'empty':
      case 'stateMachine':
        return;
    }
  };
  visit(node, 1);
  return weights > 0 ? lengths / weights : Number.NaN;
}

// A machine's state as it plays: a select state's picked child
function stateNode(machine: CompiledStateMachine, state: number, selected: number): PlayableNode {
  const node = machine.states[state];
  return node.kind === 'select' ? node.children[selected] : node;
}

function compare(v: number, op: AnimCompare, value: number): boolean {
  switch (op) {
    case '>':
      return v > value;
    case '<':
      return v < value;
    case '>=':
      return v >= value;
    case '<=':
      return v <= value;
    case '==':
      return v === value;
    case '!=':
      return v !== value;
  }
}
