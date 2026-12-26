import type { AnimatedModel } from '@animation/rig';
import type { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { WuwaPartCondition, WuwaPreset } from '../formats/preset';

/** A mesh node of a loaded model as its parts draw it: its mesh instances, and when they show. */
export interface WuwaModelNode {
  node: string;
  instances: readonly number[];
  // The part it is drawn with; absent for a fill, which belongs to none
  part?: string;
  when?: WuwaPartCondition;
  // Its section's main slot without `MI_`: what an outfit mesh names to draw in its place
  section: string;
}

/** What of a loaded model is shown and hidden: its parts, and every mesh node they decide. */
export interface WuwaModelParts {
  parts: readonly { id: string; hideable: boolean }[];
  nodes: readonly WuwaModelNode[];
}

/** A section's main slot without `MI_`. */
export function wuwaSectionId(section: { passes: readonly string[]; node: string }): string {
  return section.passes[0]?.replace(/^MI_/, '') ?? section.node;
}

/**
 * The preset's parts and fills on `model`, each node with the mesh instances it carries. Hiding an
 * instance hides every pass drawn from it (outline, stencil, hair-through, face shadow), since
 * each is a draw of the same RenderData. A node the model lacks is reported and left out.
 */
export function wuwaParts(preset: WuwaPreset, model: AnimatedModel): WuwaModelParts {
  const byNode = new Map<string, number[]>();
  model.instances.forEach((instance, index) => {
    const name = model.nodes?.[instance.node]?.name;
    if (name === undefined) return;
    const list = byNode.get(name);
    if (list) list.push(index);
    else byNode.set(name, [index]);
  });
  const sections = new Map(preset.sections.map((section) => [section.node, section]));
  if (!preset.parts)
    console.warn(`[wuwa] ${preset.character}: preset.json has no parts: re-cook it`);
  const nodes: WuwaModelNode[] = [];
  const add = (node: string, owner: string, part?: string, when?: WuwaPartCondition) => {
    const instances = byNode.get(node);
    const section = sections.get(node);
    if (!instances || !section) {
      console.warn(`[wuwa] ${preset.character}: ${owner} names no mesh node ${node}`);
      return;
    }
    nodes.push({ node, instances, part, when, section: wuwaSectionId(section) });
  };
  for (const part of preset.parts ?? []) {
    for (const { node, when } of part.nodes) add(node, `part ${part.id}`, part.id, when);
  }
  for (const { node, when } of preset.fills ?? []) add(node, 'a fill', undefined, when);
  return {
    parts: (preset.parts ?? []).map(({ id, hideable }) => ({ id, hideable })),
    nodes,
  };
}

/**
 * Whether each node of `parts` is drawn with the parts in `hidden` switched off: a node shows
 * while its own part is on and every part its condition names is as the condition says. A part
 * the model does not have counts as off, so a fill for "no stockings" shows on bare legs.
 */
export function wuwaDrawnNodes(parts: WuwaModelParts, hidden: ReadonlySet<string>): boolean[] {
  const on = new Set(parts.parts.map((part) => part.id).filter((id) => !hidden.has(id)));
  return parts.nodes.map(
    ({ part, when }) =>
      (part === undefined || on.has(part)) &&
      Object.entries(when ?? {}).every(([id, wanted]) => on.has(id) === wanted),
  );
}

/**
 * Draws the model's nodes as its parts say, whether or not a viewer may hide them. `replaced`:
 * the sections an outfit mesh draws in the carrier's place while it shows (wuwaReplacedSections),
 * off whatever the parts say.
 */
export function drawWuwaParts(
  render: MeshRenderComponent,
  parts: WuwaModelParts,
  hidden: ReadonlySet<string>,
  replaced: ReadonlySet<string> = new Set(),
): void {
  const drawn = wuwaDrawnNodes(parts, hidden);
  parts.nodes.forEach((node, index) => {
    const visible = drawn[index] && !replaced.has(node.section);
    for (const instance of node.instances) render.setInstanceVisible(instance, visible);
  });
}
