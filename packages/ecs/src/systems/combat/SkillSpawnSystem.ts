import { mat4, quat, vec3, type ReadonlyMat4, type ReadonlyVec3 } from 'gl-matrix';
import { entityTimeScale } from './TimeDilationSystem';
import { randomizedStart } from '@animation/camera/impulse';
import { AnimGraphInstance } from '@animation/graph/program';
import { EntityBlackboardComponent } from '../../components/combat/EntityBlackboardComponent';
import { type CastHitShape, hitVolumes } from '../../components/combat/CastEffectsComponent';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import {
  type ProjectileTemplate,
  type SkillCondition,
  type SkillContextTarget,
  type SkillSpawnAction,
  type SkillSpawnAnchor,
  type SkillSpawnDirection,
  type SkillSpawnModel,
  type SkillSpawnPoint,
  SkillSpawnsComponent,
  type SkillTargetFinder,
  type SkillValueOperation,
} from '../../components/combat/SkillSpawnsComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import type { SoundHold } from '../../components/audio/SoundEmitterComponent';
import { SpeakerComponent } from '../../components/audio/SpeakerComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraShakeComponent } from '../../components/rendering/camera/CameraShakeComponent';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
} from '../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import {
  type SkillEffectMount,
  SkillEffectsComponent,
} from '../../components/rendering/SkillEffectsComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { createSoundAt, requestSound } from '../../entities/sound';
import { lookRotation } from '../animation/SkillEffectSystem';
import { effectEnd } from '../rendering/particles/ParticleEffectSimulation';
import { ParticleRandom } from '../rendering/particles/random';
import { bodiesIn } from './bodies';
import { carriedWeaponFrame } from './carriedWeapon';
import {
  launchProjectile,
  projectileFinished,
  type ProjectileFlight,
  stepProjectile,
} from './projectileFlight';

// What an action's points and directions are read against
interface SpawnFrame {
  host: Entity;
  source: Entity;
  target: vec3 | undefined;
  context: Map<string, SkillContextTarget[]>;
  values: Map<string, number>;
  // World units per metre
  unit: number;
  // What a projectile does as it lands, its target where that is: on a body it met, or where it
  // was going
  reaction?: 'met' | 'reached';
}

// What an anchor stands for this frame
type Anchored = { entity: Entity } | { point: vec3 };

/**
 * Plays what a skill's timeline brings into the world besides effects (SkillSpawnsComponent):
 * an entity born where its action says, looking where it says, casting its own skill
 * (SpawnAbilityEntity); a projectile launched from one point toward another (LaunchProjectile);
 * the host finished (FinishOwnerAction); targets found and kept under a name for later actions
 * to stand on (FindTargetAction, ConvertToTargetContext), and branches on how many entities
 * those name (IfElseAction on CheckEntityNum). A cast with no target aims where its skill's aim
 * puts it, in the caster's frame, at the cast's start.
 *
 * What it spawns is a host like the caster — its own SkillCastComponent, SkillEffectsComponent and
 * SkillSpawnsComponent, from the caster's SkillSpawnLibrary — with no skeleton: its root stands for
 * every mount. It lives (SpawnedHostComponent) until its lifetime runs out, its flight finishes or
 * a timeline finishes it; then its cast ends, so its effect actions end as they do when an entity
 * dies, and it is removed once the effects it spawned are gone. A projectile finishing lets go of
 * its main effects and stops them emitting.
 *
 * A cast's sounds are asked for here as its timeline reaches them, and so is what it has its
 * speaker say; a hit sounds where the bodies stand that its volume, or a projectile, comes upon.
 *
 * Runs after the pose is composed and the cast reported, before the effects are spawned, so a
 * host born this frame plays its effects from its first frame.
 */
export class SkillSpawnSystem extends System {
  private readonly random = new ParticleRandom(0x5eed);
  private readonly warned = new Set<string>();
  private readonly frame = mat4.create();
  private readonly look = quat.create();

  constructor() {
    super('SkillSpawnSystem', SystemPriorities.SKILL_SPAWNS, 'render');
  }

  update(deltaTime: number): void {
    for (const host of this.world.getEntitiesWithComponents([
      SkillSpawnsComponent,
      SkillCastComponent,
      Transform3DComponent,
    ])) {
      const spawns = host.getComponent<SkillSpawnsComponent>(SkillSpawnsComponent.componentName);
      const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
      const spawned = host.tryGetComponent(SpawnedHostComponent);
      // Its clocks move on, the actions they reached run, and only then is its end decided: a
      // frame that carries its timeline past its end still runs what lay before it
      if (spawned) this.live(host, spawned, cast, deltaTime * entityTimeScale(this.world, host));
      this.play(host, spawned, spawns, cast);
      if (spawned) this.settle(host, spawned, cast, spawns);
      if (spawned?.finished && this.effectsGone(host)) this.world.removeEntity(host);
    }
  }

  // A spawned host's clocks: its flight, its cast, its age
  private live(
    host: Entity,
    spawned: SpawnedHostComponent,
    cast: SkillCastComponent,
    deltaTime: number,
  ): void {
    if (spawned.finished) return;
    spawned.age += deltaTime;
    if (spawned.flight) {
      stepProjectile(spawned.flight, deltaTime);
      this.place(host, spawned.flight);
      this.meet(host, spawned, spawned.flight);
    }
    if (spawned.follows) this.follow(host, spawned);
    // A model shows once its skeleton has a pose
    const render = host.tryGetComponent(MeshRenderComponent);
    if (render) render.visible = host.tryGetComponent(SkeletonComponent)?.initialized ?? true;
    if (cast.skill !== undefined) cast.elapsed += deltaTime;
  }

  // A spawned host's end, once its frame's actions ran: its cast at the timeline's end, the host
  // at its lifetime's or its flight's
  private settle(
    host: Entity,
    spawned: SpawnedHostComponent,
    cast: SkillCastComponent,
    spawns: SkillSpawnsComponent,
  ): void {
    if (spawned.finished) return;
    if (cast.skill !== undefined) {
      const duration = spawns.library.durations.get(cast.skill);
      if (duration !== undefined && cast.elapsed >= duration) cast.end('completed');
    }
    if (
      spawned.age >= spawned.lifetime ||
      (spawned.flight !== undefined && projectileFinished(spawned.flight))
    ) {
      this.finish(host, spawned, cast);
    }
  }

  private finish(host: Entity, spawned: SpawnedHostComponent, cast: SkillCastComponent): void {
    spawned.finished = true;
    cast.end();
    // Its model goes with it; what it spawned plays on until it is gone
    const render = host.tryGetComponent(MeshRenderComponent);
    if (render) render.visible = false;
    if (!spawned.flight) return;
    this.land(host, spawned, spawned.flight);
    // Its main effects are the ones its cast still holds
    for (const effect of host.tryGetComponent(SkillEffectsComponent)?.spawned ?? []) {
      if (effect.ended) continue;
      effect.followsMount = false;
      effect.followsRotationMount = false;
      this.world
        .getEntityById(effect.entity)
        ?.tryGetComponent(ParticleEffectComponent)
        ?.stopEmitting();
    }
  }

  private effectsGone(host: Entity): boolean {
    const spawned = host.tryGetComponent(SkillEffectsComponent)?.spawned ?? [];
    return spawned.every((effect) => !this.world.getEntityById(effect.entity));
  }

  // Starts the actions of the cast that its time has reached
  private play(
    host: Entity,
    spawned: SpawnedHostComponent | undefined,
    spawns: SkillSpawnsComponent,
    cast: SkillCastComponent,
  ): void {
    if (cast.cast !== spawns.cast || (cast.skill === undefined && spawns.skill !== undefined)) {
      spawns.cast = cast.cast;
      spawns.skill = cast.skill;
      spawns.started = new Set();
      spawns.context = new Map();
      spawns.values = new Map(
        cast.skill === undefined ? [] : spawns.library.values.get(cast.skill),
      );
      // A spawned host keeps the target it was born with
      if (!spawned) spawns.target = this.aim(host, spawns, cast.skill);
    }
    if (spawns.skill === undefined) return;
    const actions = spawns.bySkill.get(spawns.skill) ?? [];
    const frame: SpawnFrame = {
      host,
      source: (spawned && this.world.getEntityById(spawned.source)) || host,
      target: spawns.target,
      context: spawns.context,
      values: spawns.values,
      unit: spawned?.unit ?? scaleOf(worldOf(host)),
    };
    actions.forEach((action, index) => {
      if (spawns.started.has(index) || action.start > cast.elapsed) return;
      spawns.started.add(index);
      // A jump passed over it: it never runs
      if (cast.skipped(action.start)) return;
      this.run(frame, spawns, action, cast.elapsed - action.start);
    });
  }

  // A cast with no target aims at the caster's point plus its root's turn of the aim offset
  private aim(host: Entity, spawns: SkillSpawnsComponent, skill: string | undefined) {
    const aim = skill === undefined ? undefined : spawns.aims.get(skill);
    return aim ? vec3.transformMat4(vec3.create(), aim, worldOf(host)) : undefined;
  }

  private run(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    action: SkillSpawnAction,
    ran: number,
  ): void {
    switch (action.kind) {
      case 'entity':
        return this.spawnEntity(frame, spawns, action, ran);
      case 'projectile':
        return this.launch(frame, spawns, action);
      case 'finish': {
        // Only a spawned entity is finished: a character named lives on
        for (const entity of this.entitiesOf(frame, action.of)) {
          const spawned = entity.tryGetComponent(SpawnedHostComponent);
          if (!spawned || spawned.finished) continue;
          this.finish(
            entity,
            spawned,
            entity.getComponent<SkillCastComponent>(SkillCastComponent.componentName),
          );
        }
        return;
      }
      case 'wear':
        return this.wear(frame, spawns, action, ran);
      case 'find':
        return this.find(frame, action);
      case 'keep': {
        const from = this.resolve(frame, action.from);
        if (!from) return void frame.context.delete(action.key);
        frame.context.set(action.key, [
          action.placed ? { point: vec3.clone(anchoredPoint(from)) } : contextTarget(from),
        ]);
        return;
      }
      case 'animator': {
        const graph = frame.host.tryGetComponent(AnimGraphComponent)?.graph;
        if (!graph) return this.skip('an Animator write on a host showing no model');
        graph.apply(action.set);
        return;
      }
      case 'shake':
        return this.shake(frame, action, ran);
      case 'sound':
        return this.sound(frame, spawns, action, ran);
      case 'voice': {
        const { trigger, interrupt } = action;
        frame.host.tryGetComponent(SpeakerComponent)?.cues.push({
          trigger,
          late: ran,
          hold: {
            end: Infinity,
            cast: castOf(frame.host),
            interrupt,
            interruptFade: VOICE_FADE,
            stopFade: null,
          },
        });
        return;
      }
      case 'hit':
        return this.hit(frame, spawns, action, ran);
      case 'value': {
        const value = frame.values.get(action.key) ?? 0;
        frame.values.set(action.key, applyValueOperation(value, action.operation, action.operand));
        return;
      }
      case 'branch': {
        const taken = action.when.every((condition) => this.holds(frame, condition));
        for (const inner of taken ? action.then : action.else) {
          this.run(frame, spawns, inner, ran);
        }
        return;
      }
    }
  }

  // An effect's render VFX on the entities named, played from `ran` seconds ago
  private wear(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    action: Extract<SkillSpawnAction, { kind: 'wear' }>,
    ran: number,
  ): void {
    const { loaded, rendererVfx } = spawns.library;
    const effect = loaded.get(action.effect)?.effect;
    if (!effect) return;
    const runs = action.end === undefined ? effectEnd(effect) : action.end - action.start;
    for (const entity of this.entitiesOf(frame, action.on)) {
      const vfx = entity.tryGetComponent(EntityRenderVfxComponent);
      if (!vfx) continue;
      const at = vfx.time - ran;
      for (const name of effect.entityVfx) {
        const asset = rendererVfx.get(name);
        if (!asset) continue;
        vfx.register(asset);
        const call = { name, helper: ENTITY_ROOT_HELPER, force: false, owner: action.effect };
        vfx.timeline.push({ ...call, kind: 'play', at });
        if (Number.isFinite(runs)) vfx.timeline.push({ ...call, kind: 'stop', at: at + runs });
      }
    }
  }

  // PlaySoundAction: on each entity named, or at the point
  private sound(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    action: Extract<SkillSpawnAction, { kind: 'sound' }>,
    ran: number,
  ): void {
    const bank = spawns.library.sounds;
    if (!bank) return;
    const { event, start, end, interrupt, interruptFade, stopFade } = action;
    const hold: SoundHold = {
      // A reaction runs on no cast's clock
      ...(frame.reaction ? { end: end - start } : { end, cast: castOf(frame.host) }),
      interrupt,
      interruptFade,
      stopFade,
    };
    const request = { bank, event, kind: 'effect', late: ran, hold } as const;
    const anchored = this.resolve(frame, action.at);
    if (!anchored) return;
    if ('point' in anchored) createSoundAt(this.world, anchored.point, frame.unit, request);
    else
      for (const entity of this.entitiesOf(frame, action.at))
        requestSound(this.world, entity, request);
  }

  // The sounds of a DamageAction, where each body it reaches stands
  private hit(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    action: Extract<SkillSpawnAction, { kind: 'hit' }>,
    ran: number,
  ): void {
    const bank = spawns.library.sounds;
    const around = bank && this.resolve(frame, action.around);
    if (!around) return;
    const { shapes, sounds } = action;
    let places: ReadonlyVec3[];
    if (!shapes && frame.reaction === 'met' && 'point' in around) places = [around.point];
    else {
      const placed =
        'point' in around
          ? mat4.fromRotationTranslationScale(
              mat4.create(),
              mat4.getRotation(quat.create(), worldOf(frame.host)),
              around.point,
              [frame.unit, frame.unit, frame.unit],
            )
          : worldOf(around.entity);
      places = bodiesIn(this.world, hitVolumes(shapes ?? AT_TARGET), placed).map(({ at }) => at);
    }
    for (const place of places) {
      for (const event of sounds) {
        createSoundAt(this.world, place, frame.unit, { bank, event, kind: 'effect', late: ran });
      }
    }
  }

  // The bodies a projectile comes upon sound as hit by it, each once
  private meet(host: Entity, spawned: SpawnedHostComponent, flight: ProjectileFlight): void {
    const { template, unit } = flight;
    if (template.onHit.length === 0) return;
    const ball = hitVolumes([{ ...AT_TARGET[0], radius: template.radius }]);
    for (const { id, at } of bodiesIn(this.world, ball, worldOf(host))) {
      if (spawned.met.has(id)) continue;
      spawned.met.add(id);
      this.react(host, spawned, template.onHit, at, unit, 'met');
    }
  }

  // A projectile's end: what it sounded along its flight stops with its cast
  private land(host: Entity, spawned: SpawnedHostComponent, flight: ProjectileFlight): void {
    const { template, unit, position } = flight;
    const bank = host.tryGetComponent(SkillSpawnsComponent)?.library.sounds;
    const { reach, finish } = template.sounds;
    for (const event of [flight.reached ? reach : undefined, finish]) {
      if (bank && event) {
        createSoundAt(this.world, position, unit, { bank, event, kind: 'effect', late: 0 });
      }
    }
    if (flight.reached) this.react(host, spawned, template.onReach, position, unit, 'reached');
  }

  private react(
    host: Entity,
    spawned: SpawnedHostComponent,
    actions: readonly SkillSpawnAction[],
    target: ReadonlyVec3,
    unit: number,
    reaction: 'met' | 'reached',
  ): void {
    const spawns = host.getComponent<SkillSpawnsComponent>(SkillSpawnsComponent.componentName);
    const frame: SpawnFrame = {
      host,
      source: this.world.getEntityById(spawned.source) ?? host,
      target: vec3.clone(target),
      context: new Map(),
      values: new Map(),
      unit,
      reaction,
    };
    // All at once, those due later ahead of their time: their sounds wait for it
    for (const action of actions) this.run(frame, spawns, action, -action.start);
  }

  // CameraImpulseAction: the active camera takes the shake on, `ran` seconds into it
  private shake(
    frame: SpawnFrame,
    action: Extract<SkillSpawnAction, { kind: 'shake' }>,
    ran: number,
  ): void {
    const origin = action.at === 'view' ? null : this.pointOf(frame, action.at);
    if (origin === undefined) return;
    for (const camera of this.world.getEntitiesWithComponents([
      Camera3DComponent,
      ActiveCameraTag,
    ])) {
      let shakes = camera.tryGetComponent(CameraShakeComponent);
      if (!shakes) {
        shakes = this.world.createComponent<CameraShakeComponent, typeof CameraShakeComponent>(
          CameraShakeComponent,
          {},
        );
        camera.addComponent(shakes);
      }
      shakes.running.push({
        impulse: action.impulse,
        age: ran,
        start: randomizedStart(action.impulse, this.random.next()),
        origin,
      });
    }
  }

  // FindTargetAction: the targets the finder picks around the center, looking along the direction
  private find(frame: SpawnFrame, action: Extract<SkillSpawnAction, { kind: 'find' }>): void {
    const center = this.resolve(frame, action.center);
    if (!center) return void frame.context.delete(action.key);
    const point =
      'point' in center
        ? vec3.clone(center.point)
        : mat4.getTranslation(vec3.create(), worldOf(center.entity));
    if (action.grounded) point[1] = this.groundOf(frame);
    const along = this.direction(frame, action.direction, point);
    frame.context.set(action.key, this.pick(frame, action.finder, point, along));
  }

  private pick(
    frame: SpawnFrame,
    finder: SkillTargetFinder,
    center: vec3,
    along: vec3,
  ): SkillContextTarget[] {
    switch (finder.kind) {
      case 'point': {
        // FixedPointFinder: the offset in the look along the direction, turned by the rotation
        const look = quat.create();
        if (vec3.squaredLength(along) > 0) lookRotation(look, along);
        quat.multiply(look, look, finder.rotation);
        const offset = vec3.scale(vec3.create(), finder.offset, frame.unit);
        vec3.transformQuat(offset, offset, look);
        return [{ point: vec3.add(offset, center, offset) }];
      }
      case 'mainCharacter':
        return [{ entity: frame.source.id }];
      case 'hostile':
        return this.world
          .getEntitiesByType('enemy')
          .filter((entity) => entity.active)
          .map((entity) => ({ entity: entity.id }));
      case 'spawned': {
        const by = this.resolve(frame, finder.by);
        if (!by || 'point' in by) return [];
        return this.world.getEntitiesWithComponents([SpawnedHostComponent]).flatMap((entity) => {
          const spawned = entity.getComponent<SpawnedHostComponent>(
            SpawnedHostComponent.componentName,
          );
          const picked =
            spawned.owner === by.entity.id &&
            !spawned.finished &&
            !spawned.flight &&
            finder.tags.every((tag) => spawned.tags.includes(tag));
          return picked ? [{ entity: entity.id }] : [];
        });
      }
    }
  }

  // Every entity an anchor names: the context's entities for a context, else the one it stands on
  private entitiesOf(frame: SpawnFrame, anchor: SkillSpawnAnchor): Entity[] {
    if (typeof anchor === 'object') {
      return (frame.context.get(anchor.context) ?? []).flatMap((target) => {
        const entity = 'entity' in target ? this.world.getEntityById(target.entity) : undefined;
        return entity ? [entity] : [];
      });
    }
    const anchored = this.resolve(frame, anchor);
    return anchored && 'entity' in anchored ? [anchored.entity] : [];
  }

  // CheckEntityNum: the entities named, compared
  private holds(frame: SpawnFrame, condition: SkillCondition): boolean {
    if ('blackboard' in condition) {
      const value =
        frame.source.tryGetComponent(EntityBlackboardComponent)?.values.get(condition.blackboard) ??
        0;
      return compare(value, condition.compare, condition.than);
    }
    if ('value' in condition) {
      return compare(frame.values.get(condition.value) ?? 0, condition.compare, condition.than);
    }
    if ('distance' in condition) {
      const from = this.resolve(frame, condition.distance.from);
      const to = this.resolve(frame, condition.distance.to);
      if (!from || !to) return false;
      const metres = vec3.distance(anchoredPoint(from), anchoredPoint(to)) / frame.unit;
      return compare(metres, condition.compare, condition.than);
    }
    const { of } = condition;
    let targets: SkillContextTarget[];
    if (of.kind === 'find') {
      targets = this.pick(frame, of.finder, vec3.create(), vec3.create());
    } else if (typeof of.anchor === 'object') {
      targets = frame.context.get(of.anchor.context) ?? [];
    } else {
      const anchored = this.resolve(frame, of.anchor);
      targets = anchored ? [contextTarget(anchored)] : [];
    }
    const count = targets.filter(
      (target) => 'entity' in target && this.world.getEntityById(target.entity),
    ).length;
    return compare(count, condition.compare, condition.than);
  }

  // The entity or point an anchor stands for; undefined when it names nothing there is
  private resolve(frame: SpawnFrame, anchor: SkillSpawnAnchor): Anchored | undefined {
    if (anchor === 'owner') return { entity: frame.host };
    if (anchor === 'source') return { entity: frame.source };
    if (anchor === 'target') return frame.target && { point: frame.target };
    const [first] = frame.context.get(anchor.context) ?? [];
    if (!first) return undefined;
    if ('point' in first) return { point: first.point };
    const entity = this.world.getEntityById(first.entity);
    return entity && { entity };
  }

  private spawnEntity(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    action: Extract<SkillSpawnAction, { kind: 'entity' }>,
    ran: number,
  ): void {
    const point = this.pointOf(frame, action.at);
    if (!point) return;
    const direction = this.direction(frame, action.facing, point);
    if (action.clampToXZ) direction[1] = 0;
    const rotation = quat.create();
    if (vec3.squaredLength(direction) > 0) lookRotation(rotation, direction);
    quat.multiply(rotation, rotation, action.rotationOffset);
    const placed = new Float32Array(16);
    mat4.fromRotationTranslationScale(placed, rotation, point, [
      frame.unit,
      frame.unit,
      frame.unit,
    ]);
    const { follows } = action.entity;
    let follow: SpawnedHostComponent['follows'];
    if (follows) {
      const mounted = this.mountFrame(frame.source, follows.mount, mat4.create());
      if (!mounted) return void this.skip('the source it follows has no pose yet');
      if (!follows.rotation) {
        mat4.fromTranslation(mounted, mat4.getTranslation(vec3.create(), mounted));
      }
      const offset = mat4.invert(mat4.create(), mounted);
      if (!offset) return void this.skip('the mount it follows is degenerate');
      follow = { ...follows, offset: mat4.multiply(offset, offset, placed) };
    }
    const entity = this.addHost(
      frame,
      spawns,
      action.entity.id,
      placed,
      {
        source: frame.source.id,
        owner: frame.host.id,
        tags: action.entity.tags,
        lifetime: action.entity.lifetime,
        unit: frame.unit,
        follows: follow,
      },
      spawns.library.models.get(action.entity.id),
    );
    if (action.key !== undefined) frame.context.set(action.key, [{ entity: entity.id }]);
    if (action.skill !== undefined) {
      entity
        .getComponent<SkillCastComponent>(SkillCastComponent.componentName)
        .begin(action.skill, ran);
    }
    // Born behind the cast (a clip sought past its birth): its life and its model are as far along
    // as its skill
    entity.getComponent<SpawnedHostComponent>(SpawnedHostComponent.componentName).age = ran;
    entity.tryGetComponent(AnimGraphComponent)?.graph?.seek(ran);
  }

  private launch(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    action: Extract<SkillSpawnAction, { kind: 'projectile' }>,
  ): void {
    const from = this.pointOf(frame, action.from);
    const to = from && this.pointOf(frame, action.to);
    if (!from || !to) return;
    const template: ProjectileTemplate = action.projectile;
    const flight = launchProjectile(template, from, to, frame.unit, () => this.random.next());
    const rotation = lookRotation(quat.create(), flight.heading);
    const placed = new Float32Array(16);
    mat4.fromRotationTranslationScale(placed, rotation, from, [frame.unit, frame.unit, frame.unit]);
    const entity = this.addHost(frame, spawns, template.id, placed, {
      source: frame.source.id,
      owner: frame.host.id,
      tags: [],
      lifetime: Infinity,
      unit: frame.unit,
      flight,
    });
    entity.getComponent<SkillCastComponent>(SkillCastComponent.componentName).begin(template.skill);
    const bank = spawns.library.sounds;
    if (!bank) return;
    const { launch, loop } = template.sounds;
    if (launch) {
      createSoundAt(this.world, from, frame.unit, {
        bank,
        event: launch,
        kind: 'effect',
        late: 0,
      });
    }
    if (loop) {
      const hold: SoundHold = {
        end: Infinity,
        cast: castOf(entity),
        interrupt: 0,
        interruptFade: 0,
        stopFade: FLIGHT_FADE,
      };
      requestSound(this.world, entity, { bank, event: loop, kind: 'effect', late: 0, hold });
    }
  }

  private addHost(
    frame: SpawnFrame,
    spawns: SkillSpawnsComponent,
    name: string,
    placed: Float32Array,
    props: ConstructorParameters<typeof SpawnedHostComponent>[0],
    model?: SkillSpawnModel,
  ): Entity {
    const { library } = spawns;
    const entity = this.world.createEntity(props.flight ? 'projectile' : 'object');
    entity.setLabel(`${frame.host.getLabel() || frame.host.id}/${name}`);
    const scale = model?.scale ?? 1;
    const transform = this.world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [scale, scale, scale],
    }) as Transform3DComponent;
    transform.parentMatrix = placed;
    entity.addComponent(transform);
    entity.addComponent(
      this.world.createComponent(VisibilityParentComponent, { parent: frame.source.id }),
    );
    entity.addComponent(this.world.createComponent(SkillCastComponent, {}));
    const effects = this.world.createComponent(SkillEffectsComponent, {
      bySkill: library.effects,
    }) as SkillEffectsComponent;
    effects.effects = library.loaded;
    entity.addComponent(effects);
    const own = this.world.createComponent(SkillSpawnsComponent, {
      bySkill: library.spawns,
      library,
    }) as SkillSpawnsComponent;
    own.target = spawns.target && vec3.clone(spawns.target);
    entity.addComponent(own);
    entity.addComponent(this.world.createComponent(SpawnedHostComponent, props));
    if (model) this.dress(entity, model);
    this.world.addEntity(entity);
    return entity;
  }

  // The model a spawned entity shows, animated by its own graph, hidden until it is posed
  private dress(entity: Entity, model: SkillSpawnModel): void {
    entity.addComponent(
      this.world.createComponent(Mesh3DComponent, {
        descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: model.assetId },
      }),
    );
    if (model.skinned) entity.addComponent(this.world.createComponent(SkeletonComponent, {}));
    entity.addComponent(
      this.world.createComponent(AnimGraphComponent, {
        graph: model.program && new AnimGraphInstance(model.program),
      }),
    );
    entity.addComponent(this.world.createComponent(MeshRenderComponent, { visible: false }));
    entity.addComponent(this.world.createComponent(EntityRenderVfxComponent, {}));
  }

  // A spawned entity on the mount it keeps to: the mount's frame (or its point) after its offset
  private follow(host: Entity, spawned: SpawnedHostComponent): void {
    const follows = spawned.follows!;
    const source = this.world.getEntityById(spawned.source);
    const parent = host.tryGetComponent(Transform3DComponent)?.parentMatrix;
    if (!source || !parent || !this.mountFrame(source, follows.mount, this.frame)) return;
    if (!follows.rotation) {
      mat4.fromTranslation(this.frame, mat4.getTranslation(vec3.create(), this.frame));
    }
    mat4.multiply(parent, this.frame, follows.offset);
  }

  // A projectile's root on its flight, facing the way it moves
  private place(host: Entity, flight: ProjectileFlight): void {
    const parent = host.tryGetComponent(Transform3DComponent)?.parentMatrix;
    if (!parent) return;
    lookRotation(this.look, flight.heading);
    mat4.fromRotationTranslationScale(parent, this.look, flight.position, [
      flight.unit,
      flight.unit,
      flight.unit,
    ]);
  }

  // The world point of a spawn point; undefined when what it stands on is not there
  private pointOf(frame: SpawnFrame, point: SkillSpawnPoint): vec3 | undefined {
    const out = vec3.create();
    let rotation: quat | undefined;
    const anchored = this.resolve(frame, point.anchor);
    if (!anchored) {
      const { anchor } = point;
      return this.skip(
        anchor === 'target'
          ? 'no target: the skill has no aim'
          : `nothing found for '${typeof anchor === 'object' ? anchor.context : anchor}'`,
      );
    }
    if ('point' in anchored) {
      vec3.copy(out, anchored.point);
    } else {
      // A weapon the anchor does not carry stands on its root
      const mounted = point.weapon
        ? (carriedWeaponFrame(
            this.world,
            anchored.entity,
            point.weapon.index,
            point.weapon.point,
            this.frame,
          ) ?? this.mountFrame(anchored.entity, undefined, this.frame))
        : this.mountFrame(anchored.entity, point.mount, this.frame);
      if (!mounted) return this.skip('the anchor has no pose yet');
      mat4.getTranslation(out, mounted);
      rotation = mat4.getRotation(quat.create(), mounted);
    }
    if (vec3.squaredLength(point.offset) > 0) {
      const offset = vec3.scale(vec3.create(), point.offset, frame.unit);
      const { offsetIn } = point;
      if (offsetIn.kind === 'mount' && rotation) vec3.transformQuat(offset, offset, rotation);
      else if (offsetIn.kind === 'look') {
        const along = this.direction(frame, offsetIn.along, out);
        if (vec3.squaredLength(along) > 0) {
          vec3.transformQuat(offset, offset, lookRotation(this.look, along));
        }
      }
      vec3.add(out, out, offset);
    }
    if (point.grounded) out[1] = this.groundOf(frame);
    return out;
  }

  // The height of the ground the source stands on
  private groundOf(frame: SpawnFrame): number {
    return (
      frame.source.tryGetComponent(CharacterMovementComponent)?.ground?.[1] ??
      worldOf(frame.source)[13]
    );
  }

  // From `from`, the direction a spawn reads; zero where there is none
  private direction(frame: SpawnFrame, direction: SkillSpawnDirection, from: vec3): vec3 {
    const out = vec3.create();
    switch (direction.kind) {
      case 'world':
        return vec3.set(out, 0, 0, 1);
      case 'forward': {
        const anchored = this.resolve(frame, direction.of);
        if (!anchored || 'point' in anchored) return out;
        const world = worldOf(anchored.entity);
        return vec3.normalize(out, vec3.set(out, world[8], world[9], world[10]));
      }
      case 'toward': {
        const at = this.anchorPoint(frame, direction.anchor);
        return at ? vec3.subtract(out, at, from) : out;
      }
      case 'between': {
        const a = this.anchorPoint(frame, direction.from);
        const b = this.anchorPoint(frame, direction.to);
        return a && b ? vec3.subtract(out, b, a) : out;
      }
    }
  }

  private anchorPoint(frame: SpawnFrame, anchor: SkillSpawnAnchor): vec3 | undefined {
    const anchored = this.resolve(frame, anchor);
    if (!anchored) return undefined;
    if ('point' in anchored) return anchored.point;
    return mat4.getTranslation(vec3.create(), worldOf(anchored.entity));
  }

  // World matrix of a mount: entity world × posed node × local (an entity with no skeleton is
  // its root alone); with no mount, the entity's root
  private mountFrame(
    entity: Entity,
    mount: SkillEffectMount | undefined,
    out: mat4,
  ): mat4 | undefined {
    const world = worldOf(entity);
    if (!mount) return mat4.copy(out, world);
    const skeleton = entity.tryGetComponent(SkeletonComponent);
    if (!skeleton) return mat4.multiply(out, world, mount.local);
    const pose = skeleton.worldMatrices;
    if (!pose) return undefined;
    mat4.multiply(out, world, pose.subarray(mount.node * 16, mount.node * 16 + 16));
    return mat4.multiply(out, out, mount.local);
  }

  private skip(reason: string): undefined {
    if (!this.warned.has(reason)) {
      this.warned.add(reason);
      console.warn(`[SkillSpawnSystem] an action is left out: ${reason}`);
    }
    return undefined;
  }
}

// Seconds over which a voice cut short and what a projectile sounds in its flight fade
const VOICE_FADE = 0.05;
const FLIGHT_FADE = 0.1;

// Whom a hit on the target reaches where its data gives no volume: what stands within a metre
const AT_TARGET = [
  { known: true, offset: [0, 0, 0], rotation: [0, 0, 0, 1], shape: 'sphere', radius: 1 },
] satisfies CastHitShape[];

const castOf = (host: Entity) => ({
  host: host.id,
  number: host.tryGetComponent(SkillCastComponent)?.cast ?? 0,
});

function worldOf(entity: Entity): ReadonlyMat4 {
  return entity
    .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
    .getWorldMatrix(mat4.create());
}

function scaleOf(world: ReadonlyMat4): number {
  return Math.hypot(world[0], world[1], world[2]);
}

function contextTarget(anchored: Anchored): SkillContextTarget {
  return 'point' in anchored
    ? { point: vec3.clone(anchored.point) }
    : { entity: anchored.entity.id };
}

// Where an anchor stands: its point, or its entity's root
function anchoredPoint(anchored: Anchored): vec3 {
  return 'point' in anchored
    ? anchored.point
    : mat4.getTranslation(vec3.create(), worldOf(anchored.entity));
}

function applyValueOperation(
  value: number,
  operation: SkillValueOperation,
  operand: number,
): number {
  switch (operation) {
    case 'assign':
      return operand;
    case 'add':
      return value + operand;
    case 'multiply':
      return value * operand;
    case 'divide':
      return value / operand;
    case 'floor':
      return Math.floor(value);
    case 'ceil':
      return Math.ceil(value);
    case 'round':
      return Math.round(value);
  }
}

function compare(value: number, op: SkillCondition['compare'], than: number): boolean {
  switch (op) {
    case 'lt':
      return value < than;
    case 'le':
      return value <= than;
    case 'gt':
      return value > than;
    case 'ge':
      return value >= than;
    case 'eq':
      return value === than;
  }
}
