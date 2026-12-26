import type { GLTFModel } from '@renderer/assets/GltfModel';
import { describe, expect, it } from 'vitest';
import {
  applyHGRPShading,
  createHGRPMaterialFromPreset,
  hgrpMaterialsOf,
  hgrpShadingDiffers,
  HGRP_TUNABLE_FLOATS,
  snapshotHGRPShading,
} from '..';

const cloth = () =>
  createHGRPMaterialFromPreset(
    'c',
    'cloth',
    {
      shader: 'HGRP/CharacterNPR',
      textures: { _BaseMap: 'base.png' },
      floats: { _UseDiffRampMap: 1 },
      ints: {},
      colors: { _BaseColor: [1, 1, 1, 1] },
    },
    (file) => file,
  );

describe('HGRP shading state', () => {
  it('round-trips a snapshot through apply', () => {
    const source = cloth();
    const key = HGRP_TUNABLE_FLOATS.find((def) => !def.gate)!.key;
    source.floats[key] = 0.375;
    const state = snapshotHGRPShading([source]);
    const target = cloth();
    applyHGRPShading([target], state);
    expect(snapshotHGRPShading([target])).toEqual(state);
  });

  it('reports a difference only where the baseline holds a value', () => {
    const material = cloth();
    const baseline = snapshotHGRPShading([material]);
    expect(hgrpShadingDiffers(baseline, snapshotHGRPShading([material]))).toBe(false);
    const key = HGRP_TUNABLE_FLOATS.find((def) => !def.gate)!.key;
    material.floats[key] = (material.floats[key] ?? 0) + 1;
    expect(hgrpShadingDiffers(baseline, snapshotHGRPShading([material]))).toBe(true);
  });

  it('skips keys that are not tunables', () => {
    const material = cloth();
    applyHGRPShading([material], {
      schemaVersion: 1,
      materials: { cloth: { floats: { _NotATunable: 3 }, colors: {} } },
    });
    expect(material.floats._NotATunable).toBeUndefined();
  });

  it('lists the materials of the drawn instances alone', () => {
    const [seen, unseen] = ['seen', 'unseen'].map((name) => ({
      ...cloth(),
      materialName: name,
      materialKey: name,
    }));
    const model = {
      meshes: [{ primitives: [{ material: seen }] }, { primitives: [{ material: unseen }] }],
      instances: [{ meshIndex: 0 }, { meshIndex: 1 }],
    } as unknown as GLTFModel;
    expect(hgrpMaterialsOf(model)).toEqual([seen, unseen]);
    expect(hgrpMaterialsOf(model, (instance) => instance === 0)).toEqual([seen]);
  });
});
