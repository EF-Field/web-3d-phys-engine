import { ModelBoundsComponent } from '@ecs/components/rendering/ModelBoundsComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import {
  entityWorldScale,
  entityWorldSphere,
  jointWorldPosition,
  type WorldSphere,
} from '@ecs/utils/worldBounds';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { vec3 } from 'gl-matrix';

// The parts of a body a picture can be asked for, each framed by the joints it hangs on: where the
// pose has them this frame, not where the bind pose does. Left and right are the character's own.

/** A joint of the biped rigs the character stages draw, which each spells its own way. */
export interface BipedJoint {
  side?: 'L' | 'R';
  bone: string;
}

/** Whose parts are framed, and how its rig spells a joint. */
export interface PartSubject {
  entity: Entity;
  model: GLTFModel;
  jointName(joint: BipedJoint): string;
}

interface PartFrame {
  joints: readonly BipedJoint[];
  // What lies around the joints, as a share of the character's height
  margin: number;
}

function sided(side: 'L' | 'R', bones: readonly string[]): BipedJoint[] {
  return bones.map((bone) => ({ side, bone }));
}

function bothSides(bones: readonly string[]): BipedJoint[] {
  return [...sided('L', bones), ...sided('R', bones)];
}

const FOOT = ['Foot', 'Toe0'];
const LEG = ['Thigh', 'Calf', ...FOOT];
const HAND = ['Hand', 'Finger2'];

const PART_FRAMES = {
  face: { joints: [{ bone: 'Head' }], margin: 0.11 },
  upper: { joints: [{ bone: 'Head' }, { bone: 'Pelvis' }], margin: 0.12 },
  torso: {
    joints: [{ bone: 'Neck' }, { bone: 'Pelvis' }, ...bothSides(['UpperArm'])],
    margin: 0.04,
  },
  hips: { joints: [{ bone: 'Pelvis' }, ...bothSides(['Thigh'])], margin: 0.1 },
  'left-hand': { joints: sided('L', HAND), margin: 0.05 },
  'right-hand': { joints: sided('R', HAND), margin: 0.05 },
  legs: { joints: bothSides(LEG), margin: 0.05 },
  'left-leg': { joints: sided('L', LEG), margin: 0.05 },
  'right-leg': { joints: sided('R', LEG), margin: 0.05 },
  feet: { joints: bothSides(FOOT), margin: 0.05 },
  'left-foot': { joints: sided('L', FOOT), margin: 0.05 },
  'right-foot': { joints: sided('R', FOOT), margin: 0.05 },
} as const satisfies Record<string, PartFrame>;

export type BodyPart = 'full' | keyof typeof PART_FRAMES;

export const BODY_PARTS: readonly BodyPart[] = [
  'full',
  ...(Object.keys(PART_FRAMES) as (keyof typeof PART_FRAMES)[]),
];

/** The sphere around a part of the subject, world space. Throws where its rig lacks a joint. */
export function bodyPartSphere(subject: PartSubject, part: BodyPart): WorldSphere {
  const { entity, model } = subject;
  const bounds = entity.tryGetComponent(ModelBoundsComponent);
  const scale = entityWorldScale(entity);
  const whole = entityWorldSphere(entity);
  if (!bounds || !scale || !whole) throw new Error(`no bounds to frame "${part}" by`);
  if (part === 'full') return whole;

  const { joints, margin }: PartFrame = PART_FRAMES[part];
  const points = joints.map((joint) => {
    const name = subject.jointName(joint);
    const node = model.nodes?.findIndex((candidate) => candidate.name === name) ?? -1;
    const position = jointWorldPosition(entity, node);
    if (!position) throw new Error(`no joint ${name} to frame "${part}" by`);
    return position;
  });
  const min = vec3.clone(points[0]);
  const max = vec3.clone(points[0]);
  for (const point of points) {
    vec3.min(min, min, point);
    vec3.max(max, max, point);
  }
  const center = vec3.lerp(vec3.create(), min, max, 0.5);
  const reach = Math.max(...points.map((point) => vec3.distance(center, point)));
  const height = (bounds.max[1] - bounds.min[1]) * scale;
  return { center: [center[0], center[1], center[2]], radius: reach + margin * height };
}
