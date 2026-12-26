import { Physics } from '@physics';
import { mat4, vec3 } from 'gl-matrix';
import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { BreakableComponent, type BreakPattern } from '../../components/physics/BreakableComponent';
import { ShardsComponent } from '../../components/physics/ShardsComponent';
import { SpatialGridComponent } from '../../components/physics/SpatialGridComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import {
  type DealtAction,
  dealtSince,
  WorldActionsComponent,
} from '../../components/physics/WorldActionsComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import type { SpatialGrid } from '../../core/spatial/SpatialGrid';
import { createShards } from '../../entities/shards';
import { levelOver, placedZones, type PlacedZone } from './physicsZones';
import {
  blastBlow,
  hitBlow,
  kickBlow,
  type LandedBlow,
  poseShards,
  type PosedShards,
  shatterBlow,
  sweepBlow,
} from './shatter';

const BREAKABLE = 'breakable';
// World units: about a body across
const CELL = 8;
// A pose reaches out of the sphere about the rest pose by up to this much of it, and a body moves
// on between the logic steps the grid is laid at
const POSED = 1.5;

/**
 * Breaks the bodies that can (BreakableComponent) where a blow lands on them harder than they hold
 * together under: the sweeps, kicks, blasts and hits dealt to the world this frame, each tried
 * against the body's shards where its pose has them; and those told to shatter, whatever they hold. The body is removed and its shards are loose props from
 * then on (createShards), drawn in its place the same frame and knowing what they were
 * (ShardsComponent). It is momentum that breaks them, so
 * only where physics is simulated: at the simple level blows have none.
 */
export class ShatterSystem extends System {
  static readonly systemName = 'ShatterSystem';
  /** Shards the world holds at once: past it the bodies broken first go. */
  mostShards = 12000;
  /**
   * The patterns bodies break in, by what is cut and how finely (makeBreakable): a mesh always
   * breaks alike, so it is cut once for the world.
   */
  readonly patterns = new Map<string, Promise<BreakPattern>>();
  private readonly placement = mat4.create();

  constructor() {
    super(ShatterSystem.systemName, SystemPriorities.SHATTER, 'render');
  }

  update(): void {
    const breakables = this.world.getEntitiesWithComponents([
      BreakableComponent,
      Transform3DComponent,
    ]);
    if (breakables.length === 0) return;
    const out = this.world.single(WorldActionsComponent);
    const grids = this.world.single(SpatialGridComponent);
    if (!out || !grids) return;
    if (!grids.tracks(BREAKABLE)) {
      grids.track(BREAKABLE, {
        cellSize: CELL,
        with: [BreakableComponent, Transform3DComponent],
        place: (entity, grid, thing) => this.place(entity, grid, thing),
      });
    }

    // Every action is tried once on each body there when it was dealt
    let since = out.serial;
    for (const entity of breakables) {
      const body = breakableOf(entity)!;
      body.taken ??= out.serial;
      since = Math.min(since, body.taken);
      body.withstood = 0;
    }
    const actions = dealtSince(out, since);
    if (actions.length > 0) {
      const flow = this.world.single(AirFlowComponent)?.field;
      const struck = this.struckBy(actions, grids);
      if (struck.size > 0) this.strike(struck, placedZones(this.world, flow), out.unit);
    }
    for (const entity of this.world.getEntitiesWithComponents([BreakableComponent])) {
      breakableOf(entity)!.taken = out.serial;
    }
  }

  private place(entity: Entity, grid: SpatialGrid, thing: number): void {
    const { pattern } = breakableOf(entity)!;
    const m = entity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getWorldMatrix(this.placement);
    const at = vec3.transformMat4(vec3.create(), pattern.center, m);
    const radius = POSED * pattern.radius * Math.cbrt(Math.abs(mat4.determinant(m)));
    grid.insertSphere(thing, at[0], at[1], at[2], radius);
  }

  // The bodies near each action that may land a blow
  private struckBy(
    actions: readonly DealtAction[],
    grids: SpatialGridComponent,
  ): Map<Entity, DealtAction[]> {
    const struck = new Map<Entity, DealtAction[]>();
    for (const action of actions) {
      const ball = ballAbout(action);
      if (!ball) continue;
      const [x, y, z, radius] = ball;
      grids.near(BREAKABLE, x, y, z, radius, (entity) => {
        // The grid is the last logic step's: a body may have gone since
        const taken = breakableOf(entity)?.taken;
        if (taken === undefined || action.serial <= taken) return;
        const list = struck.get(entity);
        if (list) list.push(action);
        else struck.set(entity, [action]);
      });
    }
    return struck;
  }

  private strike(
    struck: ReadonlyMap<Entity, DealtAction[]>,
    zones: readonly PlacedZone[],
    unit: number,
  ): void {
    for (const [entity, actions] of struck) {
      const body = breakableOf(entity)!;
      // Hidden, it is not there to be struck
      if (entity.tryGetComponent(MeshRenderComponent)?.visible === false) continue;
      const world = entity
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(this.placement);
      const skeleton = entity.tryGetComponent(SkeletonComponent);
      if (skeleton && !skeleton.worldMatrices) continue;
      const posed = poseShards(body.pattern, world, skeleton?.worldMatrices);
      const blow = hardestBlow(actions, body, posed, unit, anySimulated(zones, posed));
      const breaks = blow !== undefined && blow.impulse >= body.threshold;
      const landed = breaks ? blow : shattered(actions, posed);
      if (!landed) {
        body.withstood = blow?.impulse ?? 0;
        continue;
      }
      this.makeRoom(posed.count);
      createShards(this.world, entity, body, posed, landed, unit);
      this.world.removeEntity(entity);
    }
  }

  private makeRoom(count: number): void {
    const broken = [...this.world.getEntitiesWithComponents([ShardsComponent])].sort(
      (a, b) => a.numericId - b.numericId,
    );
    const held = (entity: Entity) => entity.tryGetComponent(ShardsComponent)?.count ?? 0;
    let total = broken.reduce((sum, entity) => sum + held(entity), count);
    for (const oldest of broken) {
      if (total <= this.mostShards) return;
      total -= held(oldest);
      this.world.removeEntity(oldest);
    }
  }
}

const breakableOf = (entity: Entity) => entity.tryGetComponent(BreakableComponent);

// Whether any of the body is where physics is simulated: the air's cells end a little above the
// ground, and a tall body's or a flying one's middle is over them
function anySimulated(zones: readonly PlacedZone[], { centers, count }: PosedShards): boolean {
  const at = vec3.create();
  for (let i = 0; i < count; i++) {
    vec3.set(at, centers[3 * i], centers[3 * i + 1], centers[3 * i + 2]);
    if (levelOver(zones, at) === 'simulated') return true;
  }
  return false;
}

// The hardest blow of `actions` on the body
function hardestBlow(
  actions: readonly DealtAction[],
  body: BreakableComponent,
  posed: PosedShards,
  unit: number,
  simulated: boolean,
): LandedBlow | undefined {
  if (!simulated) return undefined;
  let hardest: LandedBlow | undefined;
  for (const action of actions) {
    const blow = blowOf(action, body, posed, unit);
    if (blow && blow.impulse > (hardest?.impulse ?? 0)) hardest = blow;
  }
  return hardest;
}

function shattered(actions: readonly DealtAction[], posed: PosedShards): LandedBlow | undefined {
  for (const action of actions) {
    const landed = action.kind === 'shatter' ? shatterBlow(action, posed) : undefined;
    if (landed) return landed;
  }
  return undefined;
}

function blowOf(
  action: DealtAction,
  { pattern, mass }: BreakableComponent,
  posed: PosedShards,
  unit: number,
): LandedBlow | undefined {
  switch (action.kind) {
    case 'sweep':
      return sweepBlow(action, pattern, posed, mass, unit);
    case 'kick':
      // A jolt throws what lies on the ground: it lands no blow
      return action.jolt ? undefined : kickBlow(action, posed, mass, unit);
    case 'blast':
      return blastBlow(action, posed, mass, unit);
    case 'blow':
      return hitBlow(action, pattern, posed, mass);
    case 'push':
    case 'vortex':
    case 'shatter':
      return undefined;
  }
}

// A ball about where an action may land a blow: its center and radius
function ballAbout(action: DealtAction): [number, number, number, number] | undefined {
  switch (action.kind) {
    case 'sweep': {
      const { before, from, to, radius } = action;
      return ballOf([before.slice(0, 3), before.slice(3), from, to], radius);
    }
    case 'blow':
      return ballOf([action.from, action.to], action.radius);
    case 'kick':
      return action.jolt ? undefined : ballOf(Physics.Volume.bounds(action.shape), 0);
    case 'blast':
    case 'shatter':
      return ballOf(Physics.Volume.bounds(action.shape), 0);
    case 'push':
    case 'vortex':
      return undefined;
  }
}

// The ball about the middle of `points` that holds them all and `radius` around each
function ballOf(
  points: readonly ArrayLike<number>[],
  radius: number,
): [number, number, number, number] {
  const at = [0, 1, 2].map((k) => points.reduce((sum, p) => sum + p[k], 0) / points.length);
  let reach = 0;
  for (const p of points) {
    reach = Math.max(reach, Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]));
  }
  return [at[0], at[1], at[2], reach + radius];
}
