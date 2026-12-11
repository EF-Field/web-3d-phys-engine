import type { CameraImpulse, ShakeSignal } from '@animation/camera/impulse';
import type { Curve } from '@animation/curve';
import type { HGRPBattle, HGRPCameraSignal, HGRPSkillAction } from '../formats/battle';
import { curveFromKeys, type UnityCurveKeys } from '../formats/curve';

type ImpulseAction = Extract<HGRPSkillAction, { kind: 'cameraImpulse' }>;

/** Reads a battle's camera impulses into shakes, each signal once. */
export class CameraImpulseReader {
  private readonly signals = new Map<string, ShakeSignal>();

  constructor(private readonly battle: HGRPBattle) {}

  /** The shake a CameraImpulseAction sets off, or why it is left out. */
  read(action: ImpulseAction): CameraImpulse | string {
    if (!action.legacy) return 'a camera impulse not of the legacy kind';
    if (action.signal === null) return 'a camera impulse with no signal';
    const signal = this.signal(action.signal);
    if (!signal) return 'a camera impulse whose signal battle.json lacks';
    if (action.repeat === null) return 'a camera impulse of an unnamed repeat mode';
    if (action.dissipation.mode === null) return 'a camera impulse of an unnamed dissipation';
    const { envelope } = action;
    const shape = (keys: UnityCurveKeys | null, name: string) =>
      keys ? curveFromKeys(keys, `${action.signal} ${name}`) : undefined;
    return {
      signal,
      amplitude: action.amplitude,
      frequency: action.frequency,
      repeat: action.repeat,
      randomize: action.randomize,
      envelope: {
        attack: envelope.attack,
        sustain: envelope.sustain,
        decay: envelope.decay,
        attackShape: shape(envelope.attackShape, 'attack'),
        decayShape: shape(envelope.decayShape, 'decay'),
        holdForever: envelope.holdForever,
      },
      radius: action.radius,
      dissipation: { mode: action.dissipation.mode, distance: action.dissipation.distance },
    };
  }

  private signal(key: string): ShakeSignal | undefined {
    const known = this.signals.get(key);
    if (known) return known;
    const raw = this.battle.cameraSignals[key];
    if (!raw) return undefined;
    const signal = shakeSignal(raw, key);
    this.signals.set(key, signal);
    return signal;
  }
}

// Axes and turns stay in the signal's own frame, Unity's camera space: CameraShakeSystem
// carries the summed shake into the engine's camera frame
function shakeSignal(raw: HGRPCameraSignal, key: string): ShakeSignal {
  if (raw.kind === 'noise') {
    return { kind: 'noise', position: raw.position, orientation: raw.orientation };
  }
  const axis = (keys: UnityCurveKeys | null, name: string): Curve | undefined =>
    keys ? curveFromKeys(keys, `${key} ${name}`) : undefined;
  return {
    kind: 'fixed',
    duration: raw.duration,
    x: axis(raw.x, 'x'),
    y: axis(raw.y, 'y'),
    z: axis(raw.z, 'z'),
  };
}
