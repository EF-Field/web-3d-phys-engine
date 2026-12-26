import { attachClothRig, type ClothJson, type ClothRig } from '@animation/cloth/cloth';
import { fitClothRadii } from '@animation/cloth/radii';
import { extendClothTips } from '@animation/cloth/tips';
import { weaveCloth } from '@animation/cloth/weave';
import { blendMatrices, restWorldMatrices } from '@animation/rig';
import { mat4 } from 'gl-matrix';
import type { GLTFModel, GLTFSkin } from './GltfModel';
import {
  readSkinnedVertex,
  skinnedGeometries,
  type SkinnedVertex,
  skinnedVertices,
  writeSkinnedVertex,
} from './skinnedVertices';

// The cloth.json a model was bound with: the model's nodes, skins and vertices carry what
// binding added to it, so binding it again reads this rather than adding it twice
const boundJson = new WeakMap<GLTFModel, ClothJson>();

/**
 * Bind cloth.json to a model, read against its skin: each chain tip whose mesh hangs past it
 * gets a particle where the mesh ends (animation's extendClothTips), and with `weave` the
 * garments are woven (animation's weaveCloth): the virtual bones join the model as derived nodes
 * and the skins as joints, and the garments' vertices are rebound onto them. Must run before the
 * model's geometry is uploaded and its skeleton built.
 */
export function attachSkinnedClothRig(
  model: GLTFModel,
  source: ClothJson,
  options: { weave: boolean },
): ClothRig {
  const known = boundJson.get(model);
  if (known) return attachClothRig(model, known);
  if (!model.nodes || !model.roots) return attachClothRig(model, source);
  const visitAll = skinnedVertices(model);

  const tips = extendClothTips(
    source,
    model.nodes,
    model.roots,
    restWorldMatrices(model),
    visitAll,
  );
  for (const { parent, node } of tips.nodes) {
    model.nodes[parent].children.push(model.nodes.length);
    model.nodes.push(node);
  }
  const bind = (json: ClothJson) => {
    const derived = new Map(
      (model.derivedNodes ?? []).map((d) => [model.nodes![d.node].name, d.node]),
    );
    const fitted = fitClothRadii(
      json,
      model.nodes!,
      model.roots!,
      restWorldMatrices(model),
      visitAll,
      derived,
    );
    boundJson.set(model, fitted);
    return attachClothRig(model, fitted);
  };
  const json = tips.json;
  if (!options.weave) return bind(json);

  const woven = weaveCloth(json, model.nodes, model.roots, visitAll);
  if (woven.nodes.length === 0) return bind(json);

  model.nodes.push(...woven.nodes);
  model.derivedNodes = woven.derived;
  const derivedOf = new Map(woven.derived.map((d) => [d.node, d]));

  // A node's joint index in `skin`, a virtual bone joining it the first time a vertex needs it:
  // its bind matrix the blend of its sources' (-1 when the skin binds neither source)
  const jointMaps = new Map<GLTFSkin, Map<number, number>>();
  const bindA = mat4.create();
  const bindB = mat4.create();
  const jointOf = (skin: GLTFSkin, node: number): number => {
    let map = jointMaps.get(skin);
    if (!map) jointMaps.set(skin, (map = new Map(skin.joints.map((n, j) => [n, j]))));
    const known = map.get(node);
    if (known !== undefined) return known;
    const d = derivedOf.get(node);
    const ja = d && map.get(d.a);
    const jb = d && map.get(d.b);
    if (!d || ja === undefined || jb === undefined) return -1;
    const ib = skin.inverseBindMatrices;
    mat4.invert(bindA, ib.subarray(ja * 16, ja * 16 + 16));
    mat4.invert(bindB, ib.subarray(jb * 16, jb * 16 + 16));
    const inverseBind = mat4.invert(mat4.create(), blendMatrices(bindA, bindA, bindB, d.t))!;
    const joint = skin.joints.length;
    skin.joints.push(node);
    const grown = new Float32Array(ib.length + 16);
    grown.set(ib);
    grown.set(inverseBind, ib.length);
    skin.inverseBindMatrices = grown;
    map.set(node, joint);
    return joint;
  };

  const vertex: SkinnedVertex = { nodes: [], weights: [], position: [] };
  const { nodes, weights } = vertex;
  for (const [geometry, skin] of skinnedGeometries(model)) {
    for (let v = 0; v < geometry.vertexCount; v++) {
      readSkinnedVertex(geometry, skin, v, vertex);
      if (!woven.reweight(nodes, weights)) continue;
      const joints = nodes.map((node, k) => (weights[k] > 0 ? jointOf(skin, node) : 0));
      if (joints.some((j, k) => j < 0 && weights[k] > 0)) continue;
      writeSkinnedVertex(
        geometry,
        v,
        joints.map((j) => Math.max(j, 0)),
        weights,
      );
    }
  }
  return bind(woven.json);
}
