import { type BodyCapsule, fitBodyCapsules } from '@animation/cloth/capsules';
import { DEFAULT_CHAINS, type JointSettings, skeletonCloth } from '@animation/cloth/chains';
import { attachSkinnedClothRig } from '@renderer/assets/clothWeave';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { skinnedVertices } from '@renderer/assets/skinnedVertices';
import { instancesMovedBy } from '@renderer/assets/skinRegion';
import type { GeometryData } from '@renderer/geometry/GeometryFactory';
import { geometryTriangles } from '@renderer/geometry/subset';
import { AnimGraphComponent } from '../components/rendering/AnimGraphComponent';
import { ClothComponent } from '../components/rendering/ClothComponent';
import { PoseSourceComponent } from '../components/rendering/PoseSourceComponent';
import { StanceComponent } from '../components/rendering/StanceComponent';
import { MeshRenderComponent } from '../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { createSocketedModel } from './socketedModel';
import {
  type BodyContour,
  type BodyEnd,
  type FigureGrid,
  type FigureShape,
  refigured,
  seamed,
} from '../wardrobe/figure';
import {
  baredBody,
  coveredBody,
  bodyTriangles,
  shedLayers,
  drawnNodes,
  hiddenBody,
  nodeTriangles,
  type Outfit,
  type WardrobeBody,
  type WardrobeItem,
  type WardrobeStance,
  shownItems,
  wornItems,
} from '../wardrobe/outfit';

/** A model items come from, on stage: one entity, of which the nodes of the items worn are drawn. */
export interface WardrobeSource {
  id: string;
  entity: Entity;
  model: GLTFModel;
  items: readonly WardrobeItem[];
  // The entity is not the wardrobe's own (the character whose head it is): undressing draws it
  // whole again and leaves it on stage
  kept?: boolean;
  // The joints it is posed alike by, where they are not the body's shared ones: a model cut
  // from the leader's own has every joint of it
  shared?: (joint: string) => boolean;
  // The figure its items were made on, where the body has figures (DressedBody.figures)
  madeOn?: FigureShape;
  // The model's mesh instances that hang from chains of its own (hair, skirts, ribbons), which
  // are simulated while no clip poses them: another source leads, or the body does; absent where
  // it has no such chain
  hanging?: ReadonlySet<number>;
}

/** A complete body with the sources of what it wears. */
export interface DressedBody {
  world: World;
  body: Entity;
  model: GLTFModel;
  shape: WardrobeBody;
  // The joints every source has and the body with them: what is posed alike across them
  shared: (joint: string) => boolean;
  // The source that poses the body and the others, whatever is worn of it: who the wearer is,
  // whose clips play
  lead?: string;
  // Without one, the source of the item in this slot does, and with the slot empty the first
  // source something is worn of. Neither: the body plays its own clips and poses every source
  leadSlot?: string;
  // How the body stands on its bare feet, where its clips were made for heels: the stance while
  // no item worn brings one
  stance?: WardrobeStance;
  // The source of the shoes its clips were made in: in any others, and on bare feet, its ankles are
  // kept to what an ankle does
  ownSource?: string;
  // The body is the one a skeleton's characters share, drawn in the figure of the one who wears
  // it (`wearer`; the body's own where absent), and so is what is worn on it
  figures?: {
    grid: FigureGrid;
    wearer?: FigureShape;
    // What the body has another model's outline of, over the wearer's figure (contourBody)
    contour?: BodyContour;
    drawn: Map<string, GeometryData | undefined>;
  };
  // How the body ends at the wearer's head: the vertices it draws elsewhere and its triangles
  // under the head, a bit each
  seam?: BodyEnd;
  sources: Map<string, WardrobeSource>;
  // The body's limbs, which what hangs from any of its sources is kept out of: fitted on first need
  limbs?: BodyCapsule[];
}

/** The body's model with its meshes in `figure`; as it is where absent. */
export function bodyInFigure(
  { model, figures }: DressedBody,
  figure: FigureShape | undefined,
): GLTFModel {
  if (!figures || !figure) return model;
  const { grid } = figures;
  const meshes = [...model.meshes];
  const instances = model.instances.map((instance, i) => {
    const geometry = refigured(grid, model, i, undefined, figure);
    if (!geometry) return instance;
    const mesh = meshes[instance.meshIndex];
    const [first, ...rest] = mesh.primitives;
    meshes.push({ ...mesh, primitives: [{ ...first, geometry }, ...rest] });
    return { ...instance, meshIndex: meshes.length - 1 };
  });
  return { ...model, meshes, instances };
}

// Gives a source the cloth of its own chains, the joints `posed` leaves out: posed by another
// model's joints it has no animation for them, so they are simulated. Nothing where it has none
function attachChains(
  dressed: DressedBody,
  model: GLTFModel,
  posed: (joint: string) => boolean,
  authored?: (joint: string) => JointSettings | undefined,
): ReadonlySet<number> | undefined {
  if (!model.cloth) {
    dressed.limbs ??= fitBodyCapsules(
      dressed.model,
      dressed.shared,
      skinnedVertices(dressed.model),
    );
    const limbs = dressed.limbs;
    const chains = skeletonCloth(
      model,
      posed,
      skinnedVertices(model),
      limbs,
      DEFAULT_CHAINS,
      authored,
    );
    if (chains.cloths.length === 0) return undefined;
    attachSkinnedClothRig(model, chains, { weave: false });
  }
  const { node, parent } = model.cloth!;
  const hanging = instancesMovedBy(model, new Set(node.filter((_, i) => parent[i] >= 0)));
  return hanging.size > 0 ? hanging : undefined;
}

/**
 * Puts the loaded model `assetId` on the body as the source of `items`, nothing of it drawn until
 * an outfit wears one of them (dressBody). It stands where the body does and is hidden with it,
 * and stays hidden until its caller shows it (MeshRenderComponent.visible). `cloth` is what the
 * cloth of its chains is created with, where it has chains, and `chains` how the joints of them
 * move where the model's source says.
 */
export function addWardrobeSource(
  dressed: DressedBody,
  id: string,
  assetId: string,
  model: GLTFModel,
  items: readonly WardrobeItem[],
  {
    shared,
    madeOn,
    cloth: clothProps = {},
    chains,
  }: Pick<WardrobeSource, 'shared' | 'madeOn'> & {
    cloth?: ConstructorParameters<typeof ClothComponent>[0];
    chains?: (joint: string) => JointSettings | undefined;
  } = {},
): WardrobeSource {
  // Before the entity takes its skeleton from the model: the cloth adds joints to it
  const hanging = attachChains(dressed, model, shared ?? dressed.shared, chains);
  const entity = createWornEntity(
    dressed.world,
    dressed.body,
    `${dressed.body.getLabel()}/${id}`,
    assetId,
  );
  if (hanging) {
    const cloth = dressed.world.createComponent(ClothComponent, clothProps);
    cloth.enabled = false;
    entity.addComponent(cloth);
  }
  const source = { id, entity, model, items, shared, madeOn, hanging };
  dressed.sources.set(id, source);
  return source;
}

/**
 * An entity of the loaded model `assetId` that stands where `host` does and is hidden with it,
 * with a skeleton to be posed by another's; hidden until its caller shows it.
 */
export function createWornEntity(
  world: World,
  host: Entity,
  label: string,
  assetId: string,
): Entity {
  const entity = createSocketedModel(world, { label, assetId, host: host.id, skinned: true });
  // A leading source plays the clips; the others keep their bind pose but for what they take
  // of the leader's
  entity.addComponent(world.createComponent(AnimGraphComponent, {}));
  return entity;
}

const renderOf = (entity: Entity) =>
  entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);

function nodeName(model: GLTFModel, instance: number): string | undefined {
  return model.nodes?.[model.instances[instance].node]?.name;
}

// The key of the body's geometry drawn whole where it has a seam (no source has the name)
const WHOLE = '\u0000whole';

// The body's own instance as the wearer has it: ended at its head, in its figure; undefined where
// that is as the model has it
function bodyGeometry(
  dressed: DressedBody,
  instance: number,
  seam: BodyEnd | undefined,
  head: string | undefined,
): GeometryData | undefined {
  const { figures, model } = dressed;
  if (!seam || nodeName(model, instance) !== seam.node) {
    // Whole, it is another geometry than ended at the seam
    return inFigure(dressed, dressed.seam && !seam ? WHOLE : '', { model }, instance);
  }
  // Under the source of the head it ends at, whose it goes with
  const key = `${head ? `${head}:end` : ''}:${instance}`;
  const drawn = figures?.drawn.get(key);
  if (drawn) return drawn;
  const { geometry } = model.meshes[model.instances[instance].meshIndex].primitives[0];
  const ended = seamed(geometry, seam);
  if (!figures) return ended;
  const figured =
    refigured(
      figures.grid,
      model,
      instance,
      undefined,
      figures.wearer,
      figures.contour?.body,
      ended,
    ) ?? ended;
  figures.drawn.set(key, figured);
  return figured;
}

// A model's instance in the wearer's figure; undefined where that is as the model has it
function inFigure(
  { figures }: DressedBody,
  id: string,
  { model, madeOn }: Pick<WardrobeSource, 'model' | 'madeOn'>,
  instance: number,
): GeometryData | undefined {
  if (!figures) return undefined;
  // The body itself is under no source's name
  const own = id === '' || id === WHOLE;
  const contour = own ? figures.contour?.body : figures.contour?.worn;
  const key = `${id}:${instance}`;
  if (!figures.drawn.has(key)) {
    figures.drawn.set(
      key,
      refigured(figures.grid, model, instance, madeOn, figures.wearer, contour),
    );
  }
  return figures.drawn.get(key);
}

// Draws of a model's instance the triangles `kept` names of its one primitive, or all of them;
// `figured`: its geometry where that is not the model's
function drawTriangles(
  entity: Entity,
  model: GLTFModel,
  instance: number,
  kept?: Uint32Array,
  figured?: GeometryData,
) {
  const geometry =
    figured ?? model.meshes[model.instances[instance].meshIndex].primitives[0].geometry;
  renderOf(entity).setGeometry(instance, 0, kept ? geometryTriangles(geometry, kept) : figured);
}

// Has what hangs from the source simulated where `unposed` and any of it is drawn
function simulate(source: WardrobeSource, unposed: boolean): void {
  if (!source.hanging) return;
  const render = renderOf(source.entity);
  source.entity.getComponent<ClothComponent>(ClothComponent.componentName).enabled =
    unposed && [...source.hanging].some((i) => render.isInstanceVisible(i));
}

// Poses `entity` by `leader`'s shared joints, or leaves it to itself
function follow(
  dressed: DressedBody,
  entity: Entity,
  leader: Entity | undefined,
  shared = dressed.shared,
): void {
  const pose = entity.tryGetComponent(PoseSourceComponent);
  if (!leader || leader === entity) {
    if (pose) entity.removeComponent(PoseSourceComponent.componentName);
  } else if (pose) {
    pose.source = leader.id;
    pose.follows = shared;
  } else {
    entity.addComponent(
      dressed.world.createComponent(PoseSourceComponent, {
        source: leader.id,
        follows: shared,
      }),
    );
  }
}

// Stands `entity` in `stance`, or as its clips have it
function stand(
  dressed: DressedBody,
  entity: Entity,
  stance: WardrobeStance | undefined,
  anklesShow = false,
): void {
  const standing = entity.tryGetComponent(StanceComponent);
  if (!stance) {
    if (standing) entity.removeComponent(StanceComponent.componentName);
  } else if (standing) {
    standing.stance = stance;
    standing.anklesShow = anklesShow;
  } else {
    entity.addComponent(dressed.world.createComponent(StanceComponent, { stance, anklesShow }));
  }
}

/** Gives the body `contour`, or its own outline back; drawn so from the next dressBody. */
export function contourBody({ figures }: DressedBody, contour: BodyContour | undefined): void {
  if (!figures) {
    if (contour) throw new Error('[wardrobe] a body without a figure grid takes no contour');
    return;
  }
  if (figures.contour === contour) return;
  figures.contour = contour;
  figures.drawn.clear();
}

/** What a body wears once dressed. */
export interface Dressing {
  worn: readonly WardrobeItem[];
  // The source that poses the body and the other sources; none with nothing worn
  leader?: WardrobeSource;
}

/**
 * Draws the body in `outfit`: of each source the nodes of its items worn, of the body what they
 * leave showing (`hiddenNodes`: nodes of the body switched off besides). A mesh of the body's
 * model that is no node of its shape (a prop it carries) is none of the wardrobe's and stays as
 * it is. The body and every source follow the leader by the shared joints, and the leader stands
 * in the stance of the item worn that has one. What hangs from a source that follows a leading
 * one is simulated.
 */
export function dressBody(
  dressed: DressedBody,
  outfit: Outfit,
  hiddenNodes: ReadonlySet<string> = new Set(),
): Dressing {
  const { body, model, shape } = dressed;
  const sources = [...dressed.sources.values()];
  const worn = shownItems(
    shape,
    sources.flatMap((source) => wornItems(source.items, outfit)),
  );

  for (const source of sources) {
    const nodes = new Map(
      worn
        .filter((item) => item.source === source.id)
        .flatMap((item) => drawnNodes(item, worn))
        .map((node) => [node.node, node]),
    );
    // What covers the body covers what lies over the body: of the items of other sources, a
    // source's own having been made to be worn together, and none that is itself body
    const others = worn.filter((item) => item.source !== source.id && !item.body);
    const covered = others.length ? coveredBody(shape, others, worn) : undefined;
    const render = renderOf(source.entity);
    source.model.instances.forEach((_, instance) => {
      const name = nodeName(source.model, instance);
      const drawn = name === undefined ? undefined : nodes.get(name);
      render.setInstanceWorn(instance, drawn !== undefined);
      drawTriangles(
        source.entity,
        source.model,
        instance,
        drawn &&
          nodeTriangles(
            drawn,
            covered,
            worn.flatMap((item) => item.takes?.[source.id]?.[drawn.node] ?? []),
          ),
        // What is the wearer's own is in its figure already
        drawn && !source.kept ? inFigure(dressed, source.id, source, instance) : undefined,
      );
    });
  }

  const replaced = new Set(worn.flatMap((item) => item.replaces ?? []));
  const hidden = hiddenBody(shape, worn);
  // A head that brings its neck joins the body where its own cover ends, not at the seam; another
  // character's that the body goes up to joins it at that one's
  const head = worn.find((item) => item.seam);
  const seam = worn.some((item) => item.neck) ? undefined : (head?.seam ?? dressed.seam);
  seam?.hides.forEach((bits, i) => (hidden[i] |= bits));
  const bared = baredBody(shape, worn);
  shedLayers(shape, worn, hidden, bared);
  const showing = bodyTriangles(shape, hidden, replaced, bared);
  const whole = new Map(shape.nodes.map((node) => [node.node, node.triangles]));
  const bodyRender = renderOf(body);
  model.instances.forEach((_, instance) => {
    const name = nodeName(model, instance);
    if (name === undefined || !whole.has(name)) return;
    const kept = hiddenNodes.has(name) ? undefined : showing.get(name);
    bodyRender.setInstanceWorn(instance, kept !== undefined);
    const entire = kept?.length === whole.get(name);
    const figured = kept && bodyGeometry(dressed, instance, seam, head?.source);
    drawTriangles(body, model, instance, entire ? undefined : kept, figured);
  });

  // In shoes it stands as they need, whatever feet are in them
  const standing = worn.filter((item) => item.stance);
  const stands = standing.find((item) => !item.body) ?? standing[0];
  const stance = stands?.stance ?? dressed.stance;
  const anklesShow = dressed.ownSource !== undefined && stands?.source !== dressed.ownSource;
  if (dressed.lead === undefined && dressed.leadSlot === undefined) {
    for (const source of sources) {
      follow(dressed, source.entity, body, source.shared);
      simulate(source, true);
    }
    stand(dressed, body, stance, anklesShow);
    return { worn };
  }
  const lead =
    dressed.lead ?? (worn.find((item) => item.slot === dressed.leadSlot) ?? worn[0])?.source;
  const leader = lead === undefined ? undefined : dressed.sources.get(lead);
  for (const source of sources) {
    follow(dressed, source.entity, leader?.entity, source.shared);
    // The leader's clips move its own chains
    simulate(source, source !== leader);
  }
  follow(dressed, body, leader?.entity);
  for (const entity of [body, ...sources.map((source) => source.entity)]) {
    stand(dressed, entity, entity === leader?.entity ? stance : undefined, anklesShow);
  }
  return { worn, leader };
}

/** Takes a source nothing is worn of off stage, with what was made of it for the body. */
export function removeWardrobeSource(dressed: DressedBody, { id, entity }: WardrobeSource): void {
  dressed.sources.delete(id);
  const drawn = dressed.figures?.drawn;
  for (const key of drawn?.keys() ?? []) if (key.startsWith(`${id}:`)) drawn!.delete(key);
  dressed.world.removeEntity(entity);
}

/**
 * Takes off stage every source of the wardrobe's own not in `keep` (what is drawn and what an
 * outfit asked for still wears), so that its memory is given back; returns those taken off. A
 * source that is not the wardrobe's own (`kept`) stays.
 */
export function releaseUnwornSources(
  dressed: DressedBody,
  keep: ReadonlySet<string>,
): WardrobeSource[] {
  const released = [...dressed.sources.values()].filter(
    (source) => !source.kept && !keep.has(source.id),
  );
  for (const source of released) removeWardrobeSource(dressed, source);
  return released;
}

/** Takes the sources off stage and draws the body whole again. */
export function undressBody(dressed: DressedBody): void {
  for (const source of dressed.sources.values()) {
    if (!source.kept) {
      dressed.world.removeEntity(source.entity);
      continue;
    }
    drawWhole(dressed, source);
  }
  dressed.sources.clear();
  dressBody(dressed, {});
}

function drawWhole(dressed: DressedBody, { entity, model }: WardrobeSource): void {
  const render = renderOf(entity);
  model.instances.forEach((_, instance) => {
    render.setInstanceWorn(instance, true);
    drawTriangles(entity, model, instance);
  });
  follow(dressed, entity, undefined);
  stand(dressed, entity, undefined);
}

/**
 * Draws the wearer's own model complete, and neither the body nor anything else worn, all of which
 * stays on stage for the next change (dressBody).
 */
export function drawWearerWhole(dressed: DressedBody): void {
  const hide = (entity: Entity, model: GLTFModel) => {
    const render = renderOf(entity);
    model.instances.forEach((_, instance) => render.setInstanceWorn(instance, false));
  };
  hide(dressed.body, dressed.model);
  for (const source of dressed.sources.values()) {
    if (source.kept) drawWhole(dressed, source);
    else hide(source.entity, source.model);
  }
}
