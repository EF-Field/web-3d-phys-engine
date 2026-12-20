import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import type { AnimatedModel } from '@animation/rig';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import {
  ClipFollowComponent,
  type FollowTrack,
} from '@ecs/components/rendering/ClipFollowComponent';
import {
  type ClipSpan,
  ClipVisibilityComponent,
} from '@ecs/components/rendering/ClipVisibilityComponent';
import { PoseSourceComponent } from '@ecs/components/rendering/PoseSourceComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import {
  type ClipSocket,
  SocketComponent,
  type SocketPlace,
} from '@ecs/components/rendering/SocketComponent';
import { VisibilityParentComponent } from '@ecs/components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createSocketedModel } from '@ecs/entities/socketedModel';
import { type ByteSource, readJson } from '@renderer/assets/download';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { mat4 } from 'gl-matrix';
import type {
  WuwaAttachment,
  WuwaAttachmentPlacement,
  WuwaFixedProp,
  WuwaPreset,
} from '../formats/preset';
import {
  WUWA_ATTACKING,
  wuwaAttackClips,
  wuwaFollowTracks,
  wuwaPlayedRows,
  wuwaPlaysClips,
  wuwaRestGraph,
} from './attachmentClips';
import { attachWuwaClips, type WuwaClipFile } from './clips';
import { loadWuwaModel, readWuwaPreset } from './model';

/**
 * Where an attachment rides on its carrier: for a rigid one a node of the carrier's pose (its
 * model origin when undefined) and the frame below it, and for a weapon also where it rests put
 * away; a skinned one sits on the carrier's origin, posed from the carrier's skeleton.
 */
export type WuwaAttachmentPlace =
  | { skinned: false; at: SocketPlace; sheathed?: SocketPlace; byClip?: ClipSocket[] }
  | { skinned: true };

/**
 * The frame `placement` names on a carrier of `preset` and `model`: the socket's bone and its
 * transform, or the bone, or the carrier's origin, then the placement's own transform below it.
 * A string says why it has none.
 */
export function wuwaPlacementOf(
  preset: WuwaPreset,
  model: AnimatedModel,
  placement: WuwaAttachmentPlacement,
): SocketPlace | string {
  const nodeOf = (name: string) => model.nodes?.findIndex((node) => node.name === name) ?? -1;
  const own = mat4.fromRotationTranslationScale(
    mat4.create(),
    placement.rotation ?? [0, 0, 0, 1],
    placement.translation ?? [0, 0, 0],
    placement.scale ?? [1, 1, 1],
  );
  if (placement.socket !== undefined) {
    const socket = preset.sockets?.find((entry) => entry.name === placement.socket);
    if (!socket) return `no socket ${placement.socket}`;
    const node = nodeOf(socket.bone);
    if (node < 0) return `socket ${socket.name} hangs on ${socket.bone}, which the rig lacks`;
    const local = mat4.fromRotationTranslationScale(
      mat4.create(),
      socket.rotation,
      socket.translation,
      socket.scale,
    );
    return { node, local: mat4.multiply(local, local, own) };
  }
  if (placement.bone !== undefined) {
    const node = nodeOf(placement.bone);
    if (node < 0) return `no bone ${placement.bone}`;
    return { node, local: own };
  }
  return { node: undefined, local: own };
}

/** Where `attachment` rides on a carrier of `preset` and `model`; a string says why it cannot. */
export function wuwaAttachmentPlace(
  preset: WuwaPreset,
  model: AnimatedModel,
  attachment: WuwaAttachment & Pick<Partial<WuwaFixedProp>, 'plays'>,
): WuwaAttachmentPlace | string {
  if (attachment.skinned) return { skinned: true };
  const at = wuwaPlacementOf(preset, model, attachment.states?.drawn ?? attachment);
  if (typeof at === 'string') return at;
  if (attachment.plays) {
    const byClip: ClipSocket[] = [];
    for (const { clip, translation, rotation, scale } of attachment.plays) {
      const { bone, socket } = attachment;
      const place = wuwaPlacementOf(preset, model, { bone, socket, translation, rotation, scale });
      if (typeof place === 'string') return `${clip}: ${place}`;
      byClip.push({ ...place, tags: [clip] });
    }
    return { skinned: false, at, byClip };
  }
  if (!attachment.states) return { skinned: false, at };
  const sheathed = wuwaPlacementOf(preset, model, attachment.states.sheathed);
  if (typeof sheathed === 'string') return `sheathed: ${sheathed}`;
  return { skinned: false, at, sheathed };
}

/**
 * The carrier's parts a skinned outfit mesh draws again in a form of its own (Daniya's burst
 * splits her body into `_Body` and `_Up1` / `_Up2`, each a copy of some of her sections): those
 * whose part id is one of its sections' main slot without `MI_`. Drawn together, the two copies
 * fight over the same depth, so showing the mesh takes these parts off the carrier.
 */
export function wuwaReplacedParts(
  carrierParts: readonly { id: string }[],
  attachment: WuwaPreset,
): string[] {
  const own = new Set(
    attachment.sections.flatMap((section) =>
      section.passes[0] ? [section.passes[0].replace(/^MI_/, '')] : [],
    ),
  );
  return carrierParts.filter((part) => own.has(part.id)).map((part) => part.id);
}

export interface WuwaAttachmentLoad {
  world: World;
  // The character entity carrying it, and the preset and model it was loaded from
  host: Entity;
  preset: WuwaPreset;
  model: AnimatedModel;
  attachment: WuwaAttachment;
  // A file of the set by its path below the set's root, as for loadWuwaModel
  file: (path: string) => ByteSource | undefined;
  priority?: 'low' | 'normal' | 'high';
}

export interface WuwaAttached {
  entity: Entity;
  // The attachment's own preset.json
  preset: WuwaPreset;
}

/** The asset an attachment's model is registered under: shared by every carrier of the file. */
export function wuwaAttachmentAssetId(attachment: WuwaAttachment): string {
  return `wuwa:${attachment.model}`;
}

/**
 * Loads an attachment's model through the wuwa material family and puts it on the carrier, drawn
 * with it: a rigid one where its placement says (SocketSystem; a weapon's sheathed place is the
 * socket's `stow`, taken while SocketComponent.stowed), a skinned one at the carrier's origin
 * posed from the carrier's skeleton by bone name (PoseSourceComponent). The entity belongs to the
 * carrier, so removing the carrier removes it. It starts hidden: setWuwaAttachmentVisible shows it,
 * and setWuwaAttachmentClips the carrier's clips that show or hide it meanwhile.
 */
export async function attachWuwaModel(config: WuwaAttachmentLoad): Promise<WuwaAttached> {
  const { world, host, preset, attachment } = config;
  const place = wuwaAttachmentPlace(preset, config.model, attachment);
  if (typeof place === 'string') {
    throw new Error(`[wuwa] ${preset.character}: attachment ${attachment.id}: ${place}`);
  }
  const required = (path: string) => {
    const source = config.file(path);
    if (!source) throw new Error(`[wuwa] ${preset.character}: the set has no ${path}`);
    return source;
  };
  const assetId = wuwaAttachmentAssetId(attachment);
  const own = await loadWuwaModel({
    assetId,
    model: required(attachment.model),
    preset: required(attachment.preset),
    file: config.file,
    priority: config.priority,
  });
  const motion = wuwaPlaysClips(attachment)
    ? await loadOwnClips(attachment, config.file)
    : undefined;
  const label = `${host.getLabel() || preset.character}/${attachment.id}`;
  const entity = place.skinned
    ? skinnedAttachment(world, host, label, assetId)
    : createSocketedModel(world, {
        label,
        assetId,
        host: host.id,
        node: place.at.node,
        local: place.at.local,
        stow: place.sheathed,
        byClip: place.byClip,
        // A rigid mesh rigged in itself (every SkeletalMesh the cook writes) is posed on its own
        // skeleton: by its own clips, in its bind pose without any
        skinned: (AssetLoader.getAssetData<'gltf'>(assetId)?.skins?.length ?? 0) > 0,
      });
  entity.addComponent(world.createComponent(ClipVisibilityComponent, { driver: host.id }));
  if (motion) {
    entity.addComponent(world.createComponent(AnimGraphComponent, {}));
    entity.addComponent(world.createComponent(ClipFollowComponent, { driver: host.id, ...motion }));
  }
  return { entity, preset: own };
}

// What an attachment plays, with the clips that takes on its model
async function loadOwnClips(
  attachment: WuwaAttachment,
  file: (path: string) => ByteSource | undefined,
): Promise<{ rest?: AnimGraphInstance; tracks: ReadonlyMap<string, FollowTrack> }> {
  const index = attachment.clips!;
  const source = file(index);
  if (!source) throw new Error(`[wuwa] the set has no ${index}`);
  const { clips: rows } = await readJson<{ clips: readonly WuwaClipFile[] }>(source);
  const rest = wuwaRestGraph(attachment, rows);
  const tracks = wuwaFollowTracks(attachment, rows);
  await attachWuwaClips({
    assetId: wuwaAttachmentAssetId(attachment),
    rows: wuwaPlayedRows(rows, rest, tracks),
    index,
    file,
  });
  return { rest: rest && new AnimGraphInstance(compileAnimGraph(rest)), tracks };
}

function skinnedAttachment(world: World, host: Entity, label: string, assetId: string): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(label);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId },
    }),
  );
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(SkeletonComponent, {}));
  entity.addComponent(world.createComponent(PoseSourceComponent, { source: host.id }));
  entity.addComponent(
    world.createComponent(SocketComponent, { host: host.id, local: mat4.create() }),
  );
  entity.addComponent(world.createComponent(VisibilityParentComponent, { parent: host.id }));
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  world.addEntity(entity);
  return entity;
}

/** Shows or hides an attachment wherever its carrier's clip says nothing of it. */
export function setWuwaAttachmentVisible(entity: Entity, visible: boolean): void {
  clipVisibilityOf(entity).visible = visible;
}

/** Where in the carrier's clips the attachment shows, and where it hides. */
export function setWuwaAttachmentClips(
  entity: Entity,
  clips: { shownIn?: readonly ClipSpan[]; hiddenIn?: readonly ClipSpan[] },
): void {
  const visibility = clipVisibilityOf(entity);
  visibility.shownIn = clips.shownIn ?? [];
  visibility.hiddenIn = clips.hiddenIn ?? [];
}

/** Has a weapon open for its carrier's attacks, `rows` the carrier's clips/index.json. */
export function setWuwaWeaponAttacks(entity: Entity, rows: readonly WuwaClipFile[]): void {
  const follow = entity.tryGetComponent(ClipFollowComponent);
  if (follow) follow.flags = [{ param: WUWA_ATTACKING, clips: wuwaAttackClips(rows) }];
}

function clipVisibilityOf(entity: Entity): ClipVisibilityComponent {
  return entity.getComponent<ClipVisibilityComponent>(ClipVisibilityComponent.componentName);
}

/** Puts a weapon away (its sheathed place) or in hand. */
export function setWuwaSheathed(entity: Entity, sheathed: boolean): void {
  entity.getComponent<SocketComponent>(SocketComponent.componentName).stowed = sheathed;
}
