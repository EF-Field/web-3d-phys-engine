import { mat4, quat, vec3 } from 'gl-matrix';
import type { CutsceneSources } from '@animation/cutscene/sources';
import type { Cutscene, CutsceneActor, CutscenePlace } from '@animation/cutscene/types';
import { nodePaths } from '@animation/rig';
import { SequenceRun } from '@animation/sequence/evaluate';
import { lipItems } from '../audio/CutsceneAudio';
import {
  CutsceneComponent,
  type CutsceneLamp,
  type CutscenePlayer,
  type CutsceneSoundtrack,
} from '../components/cutscene/CutsceneComponent';
import { CharacterMovementComponent } from '../components/movement/CharacterMovementComponent';
import { Mesh3DComponent } from '../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { ClipEffectsComponent } from '../components/rendering/ClipEffectsComponent';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
} from '../components/rendering/EntityRenderVfxComponent';
import { LightSource3DComponent } from '../components/rendering/LightSource3DComponent';
import { ParticleEffectComponent } from '../components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '../components/rendering/ParticleRenderComponent';
import { RootFrameComponent } from '../components/rendering/RootFrameComponent';
import type { SequenceItem } from '@animation/sequence/types';
import { SequenceComponent } from '../components/rendering/SequenceComponent';
import {
  SocketComponent,
  type SocketComponentProps,
} from '../components/rendering/SocketComponent';
import { MeshRenderComponent } from '../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../core/ecs/Entity';
import type { ComponentType, IComponent } from '../core/ecs/types';
import type { World } from '../core/ecs/World';
import type { EntityVfxEvent } from '../systems/rendering/entityVfx/playback';
import { resolveGLTFModel } from '../systems/animation/skeletonModel';

export interface PlayCutsceneProps {
  cutscene: Cutscene;
  sources: CutsceneSources;
  // The entity playing each actor, by the actor's id, its model loaded. An actor without one is
  // left out
  cast: ReadonlyMap<string, Entity>;
  // The entity of each of its own lights, by the light's source, placed in the cutscene's frame.
  // One without is left out; all are off before and after
  lights?: ReadonlyMap<string, Entity>;
  // Entities out of the picture while it plays: the rest of the stage
  hidden?: readonly Entity[];
  // World units per metre, of the models at scale 1 too
  unitsPerMetre?: number;
  soundtrack?: CutsceneSoundtrack;
  // false: it waits on its first frame
  playing?: boolean;
  speed?: number;
  // Stays on its last frame at the end, paused, rather than ending
  hold?: boolean;
  // Called when it comes to stay there
  onHold?: () => void;
  // Called as the picture cuts, with the shot cut to, sought or played to
  onShot?: (shot: SequenceItem) => void;
  // Called at every frame with the time it shows, before the frame is drawn
  onTime?: (time: number) => void;
  // Called when it is over, skipped or at its end, with everything handed back
  onEnd?: () => void;
}

/**
 * Plays a cutscene with the entities of `cast` as its actors: takes over where they stand, what
 * poses them and whether they are seen until `endCutscene`, or its end, puts all of it back.
 * The entity returned carries its CutsceneComponent, to pause, seek and speed it by. One plays at
 * a time: another one playing ends. Throws, having touched nothing, on an actor under control or
 * carried by what is not there.
 */
export function playCutscene(world: World, props: PlayCutsceneProps): Entity {
  const { cutscene, sources, cast, unitsPerMetre = 1 } = props;
  const sockets = new Map(
    cutscene.actors
      .filter(({ id }) => cast.has(id))
      .map((actor) => {
        if (cast.get(actor.id)!.hasComponent(CharacterMovementComponent.componentName)) {
          throw new Error(`cutscene ${cutscene.id}: ${actor.id} is under control`);
        }
        return [actor.id, socketOf(cutscene, actor, cast)] as const;
      }),
  );
  const looks = new Map(
    cutscene.actors
      .filter(({ id }) => cast.has(id))
      .map((actor) => [actor.id, lookEvents(cutscene, actor, cast.get(actor.id)!)]),
  );
  for (const playing of world.getEntitiesWithComponents([CutsceneComponent])) {
    endCutscene(world, playing);
  }

  // Handed back in reverse: what is first is done last
  const handBack: (() => void)[] = props.onEnd ? [props.onEnd] : [];
  const restore = (entity: Entity, put: () => void) => {
    const { id } = entity;
    // An entity removed meanwhile has nothing to be given back, and may be another by now
    handBack.push(() => {
      if (world.getEntityById(id) === entity) put();
    });
  };
  const players: CutscenePlayer[] = [];
  for (const actor of cutscene.actors) {
    const entity = cast.get(actor.id);
    if (!entity) continue;
    restoreShown(entity, restore);
    const model = entity.hasComponent(Mesh3DComponent.componentName)
      ? resolveGLTFModel(entity)
      : undefined;
    const run = new SequenceRun(
      {
        name: actor.id,
        sources: [],
        tracks: [
          { kind: 'body', name: 'body', items: actor.body },
          { kind: 'face', name: 'face', items: actor.face },
          { kind: 'lip', name: 'lip', items: lipItems(cutscene, actor.id) },
        ],
      },
      (source) => sources.clip(actor.id, source) ?? '',
      {
        placement: actor.placement,
        humanScale: (model?.proxy?.source ?? model)?.humanoid?.rig.scale ?? 1,
        duration: cutscene.duration,
      },
    );
    run.facialOf = (source) => sources.facial(actor.id, source);
    players.push({ actor, entity: entity.id, run });
    swap(
      entity,
      SequenceComponent,
      world.createComponent<SequenceComponent, typeof SequenceComponent>(SequenceComponent, {
        run,
        camera: false,
      }),
      restore,
    );
    place(world, entity, cutscene.origin, actor, sockets.get(actor.id), unitsPerMetre, restore);

    // Effects outlive the clip that fired them: those of what it played before are not the scene's,
    // nor the scene's what it goes back to's
    const clipEffects = entity.tryGetComponent(ClipEffectsComponent);
    if (clipEffects) {
      restore(entity, () => (clipEffects.restart = true));
      clipEffects.restart = true;
    }

    const effect = entity.tryGetComponent(ParticleEffectComponent);
    if (effect) {
      const { clock, elapsed, removeWhenFinished } = effect;
      restore(entity, () => Object.assign(effect, { clock, elapsed, removeWhenFinished }));
      effect.clock = { kind: 'free', paused: true };
      effect.removeWhenFinished = false;
    }

    // Its looks play on its surface by the cutscene's time, alone
    const vfx = actor.looks && entity.tryGetComponent(EntityRenderVfxComponent);
    if (vfx) {
      const { clock, elapsed, events, timeline } = vfx;
      restore(entity, () => Object.assign(vfx, { clock, elapsed, events, timeline }));
      vfx.clock = { kind: 'free', paused: true };
      vfx.events = looks.get(actor.id)!;
      vfx.timeline = [];
    }
  }
  const lamps: CutsceneLamp[] = [];
  for (const light of cutscene.lights ?? []) {
    const entity = props.lights?.get(light.source);
    const lamp = entity?.tryGetComponent(LightSource3DComponent);
    const transform = entity?.tryGetComponent(Transform3DComponent);
    if (!entity || !lamp || !transform) continue;
    transform.parentMatrix = new Float32Array(
      cutsceneFrame(mat4.create(), cutscene.origin, unitsPerMetre),
    );
    const [x, y, z] = transform.position;
    restore(entity, () => {
      lamp.weight = 0;
      transform.setPosition([x, y, z]);
    });
    lamps.push({ light, entity: entity.id });
  }
  for (const entity of props.hidden ?? []) {
    restoreShown(entity, restore);
    setShown(entity, false);
  }

  const playing = world.createEntity('object');
  playing.setLabel(`cutscene ${cutscene.id}`);
  const component = world.createComponent<CutsceneComponent, typeof CutsceneComponent>(
    CutsceneComponent,
    {
      cutscene,
      sources,
      players,
      lamps,
      unitsPerMetre,
      soundtrack: props.soundtrack,
      playing: props.playing,
      speed: props.speed,
      hold: props.hold,
      onHold: props.onHold,
      onShot: props.onShot,
      onTime: props.onTime,
      handBack,
    },
  );
  for (const { run } of players) run.clock = () => component.time;
  playing.addComponent(component);
  world.addEntity(playing);
  return playing;
}

/** Ends a cutscene, at its end or skipped: everything it took over is as it was before. */
export function endCutscene(world: World, entity: Entity): void {
  const scene = entity.tryGetComponent(CutsceneComponent);
  if (!scene) return;
  scene.soundtrack?.stop();
  for (let k = scene.handBack.length - 1; k >= 0; k--) scene.handBack[k]();
  world.removeEntity(entity);
}

/** An entity's own switch of whether it is drawn (visibility.ts `isDrawn`). */
export function setShown(entity: Entity, shown: boolean): void {
  const render = shownBy(entity);
  if (render) render.visible = shown;
}

function shownBy(entity: Entity): MeshRenderComponent | ParticleRenderComponent | undefined {
  return (
    entity.tryGetComponent(MeshRenderComponent) ?? entity.tryGetComponent(ParticleRenderComponent)
  );
}

type Restore = (entity: Entity, put: () => void) => void;

function restoreShown(entity: Entity, restore: Restore): void {
  const render = shownBy(entity);
  if (!render) return;
  const { visible } = render;
  restore(entity, () => (render.visible = visible));
}

// Puts `component` (or none) in the place of the entity's own of that class, until handed back
function swap<T extends IComponent>(
  entity: Entity,
  type: ComponentType<T>,
  component: T | undefined,
  restore: Restore,
): void {
  const own = entity.tryGetComponent(type);
  const put = (next: T | undefined) => {
    entity.removeComponent(type.componentName);
    if (next) entity.addComponent(next);
  };
  restore(entity, () => put(own));
  put(component);
}

// Stands the actor at its place, whence its clips carry it, or on the node that carries it
function place(
  world: World,
  entity: Entity,
  origin: CutscenePlace,
  actor: CutsceneActor,
  socket: CarriedSocket | undefined,
  unitsPerMetre: number,
  restore: Restore,
): void {
  const transform = entity.tryGetComponent(Transform3DComponent);
  if (transform) {
    const { position, rotation, scale, parentMatrix } = transform;
    restore(entity, () => {
      Object.assign(transform, { position, rotation, scale, parentMatrix });
    });
    // The cutscene writes its own: RootFrameSystem and SocketSystem fill the arrays in place
    transform.position = [0, 0, 0];
    transform.rotation = [0, 0, 0];
    transform.scale = [1, 1, 1];
    transform.parentMatrix = undefined;
  }
  swap(
    entity,
    SocketComponent,
    socket &&
      world.createComponent<SocketComponent, typeof SocketComponent>(SocketComponent, {
        ...socket,
      }),
    restore,
  );
  const frame = world.createComponent<RootFrameComponent, typeof RootFrameComponent>(
    RootFrameComponent,
    {},
  );
  if (!socket) {
    const { home } = frame;
    const stage = cutsceneFrame(mat4.create(), origin, unitsPerMetre);
    vec3.transformMat4(home.position, actor.place.position, stage);
    quat.fromEuler(home.rotation, 0, origin.yaw + actor.place.yaw, 0);
    vec3.set(home.scale, unitsPerMetre, unitsPerMetre, unitsPerMetre);
  }
  swap(entity, RootFrameComponent, frame, restore);
}

// The plays and stops of the actor's looks
function lookEvents(
  cutscene: Cutscene,
  { id, looks = [] }: CutsceneActor,
  entity: Entity,
): EntityVfxEvent[] {
  return looks.flatMap(({ effect: name, on, start, duration }) => {
    const helper = on === undefined ? ENTITY_ROOT_HELPER : nodeOf(resolveGLTFModel(entity), on);
    if (helper === undefined) {
      throw new Error(`cutscene ${cutscene.id}: ${id} wears ${name} on ${on}, which is not there`);
    }
    return [
      { kind: 'play', name, at: start, helper, force: false },
      { kind: 'stop', name, at: start + duration, helper, force: true },
    ];
  });
}

const turn = quat.create();

/** The cutscene's own frame in the world: what is placed in it, in metres, to world units. */
export function cutsceneFrame(out: mat4, origin: CutscenePlace, unitsPerMetre: number): mat4 {
  quat.fromEuler(turn, 0, origin.yaw, 0);
  const [x, y, z] = origin.position;
  return mat4.fromRotationTranslationScale(
    out,
    turn,
    [x * unitsPerMetre, y * unitsPerMetre, z * unitsPerMetre],
    [unitsPerMetre, unitsPerMetre, unitsPerMetre],
  );
}

type CarriedSocket = Pick<SocketComponentProps, 'host' | 'node' | 'local' | 'follow'>;

function socketOf(
  cutscene: Cutscene,
  { id, kind, carriedBy }: CutsceneActor,
  cast: ReadonlyMap<string, Entity>,
): CarriedSocket | undefined {
  if (!carriedBy) return undefined;
  const host = cast.get(carriedBy.actor);
  const model = host?.hasComponent(Mesh3DComponent.componentName)
    ? resolveGLTFModel(host)
    : undefined;
  const node = nodeOf(model, carriedBy.node);
  if (!host || node === undefined) {
    throw new Error(
      `cutscene ${cutscene.id}: ${id} is carried on ${carriedBy.node} of ${carriedBy.actor}, which is not there`,
    );
  }
  // An effect is placed by its node and not sized by it; a prop is a part of what carries it
  const rotation = carriedBy.rotation !== false;
  const rigid = kind !== 'effect' && rotation;
  const { offset } = carriedBy;
  return {
    host: host.id,
    node,
    local: offset
      ? mat4.fromRotationTranslation(mat4.create(), offset.rotation, offset.position)
      : mat4.create(),
    follow: rigid ? undefined : { rotation, scale: kind !== 'effect', offset: [0, 0, 0] },
  };
}

// A node by its path below the model's root, or by its name alone
function nodeOf(
  model: ReturnType<typeof resolveGLTFModel> | undefined,
  name: string,
): number | undefined {
  if (!model?.nodes) return undefined;
  const at = model.roots && nodePaths(model.nodes, model.roots).get(name);
  if (at !== undefined) return at;
  const named = model.nodes.findIndex((node) => node.name === name);
  return named < 0 ? undefined : named;
}
