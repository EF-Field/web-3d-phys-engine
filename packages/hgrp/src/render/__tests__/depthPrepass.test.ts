import { describe, expect, it, vi } from 'vitest';
import { createHGRPMaterialFamily } from '../family';
import { HGRP_STAGE_LIST } from '../HGRPForwardStage';
import { createHGRPMaterialFromPreset, hgrpDiscards } from '../material';
import { createHGRPRenderSettings } from '../settings';

vi.hoisted(() => {
  Object.assign(globalThis, { GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 } });
});

function material(
  shader: string,
  floats: Record<string, number> = {},
  textures: Record<string, string> = {},
) {
  return createHGRPMaterialFromPreset(
    'c',
    shader,
    { shader: `HGRP/${shader}`, textures, floats, ints: {}, colors: {} },
    (file) => file,
  );
}

const predrawnMaterials = {
  cloth: material('CharacterNPR'),
  cutout: material('CharacterNPR', { _EnableAlphaTest: 1 }),
  skin: material('CharacterNPR_Skin'),
  hair: material('CharacterNPR_Hair', { _DrawUnderBrow: 1 }, { _HairBrowMask: 'm' }),
  brow: material('CharacterNPR_Eye', { _PreZStencilRefOption: 52 }),
};

function drawn(depthPrepass: boolean) {
  const family = createHGRPMaterialFamily({ ...createHGRPRenderSettings(), depthPrepass });
  return (m: ReturnType<typeof material>) => {
    const { depthCompare, depthWrite } = family.pipelineFacts(m);
    const lists = family.route(m).stageLists ?? [];
    return { depthCompare, depthWrite, predrawn: lists.includes(HGRP_STAGE_LIST.depthPrepass) };
  };
}

const OWN_DEPTH = { depthCompare: 'less', depthWrite: true, predrawn: false };
const PREDRAWN = { depthCompare: 'equal', depthWrite: false, predrawn: true };

describe('the character depth pre-draw', () => {
  it('pairs an Equal main draw with a pre-draw, by default', () => {
    expect(createHGRPRenderSettings().depthPrepass).toBe(true);
    for (const [name, m] of Object.entries(predrawnMaterials)) {
      expect(drawn(true)(m), name).toEqual(PREDRAWN);
      expect(drawn(false)(m), name).toEqual(OWN_DEPTH);
    }
  });

  it('always pre-draws the opaque fur, whose strand cut runs there', () => {
    const fur = structuredClone(predrawnMaterials.cloth);
    fur.permutation = { variant: 'CharacterNPR', enabled: ['fur'] };
    expect(drawn(true)(fur)).toEqual(PREDRAWN);
    expect(drawn(false)(fur)).toEqual(PREDRAWN);
  });

  it('leaves the materials it cannot repeat to write their own depth', () => {
    const on = drawn(true);
    expect(on(material('Effect/VFXDitherAlpha'))).toEqual(OWN_DEPTH);
    expect(on(material('CharacterNPR_Eye', { _EnableAlphaTest: 1 }))).toEqual(OWN_DEPTH);
    expect(on(material('CharacterNPR', { _SurfaceType: 1 })).predrawn).toBe(false);
  });

  it('draws the iris like the brow: first in the opaque walk, stamping the bit the hair yields to', () => {
    const family = createHGRPMaterialFamily(createHGRPRenderSettings());
    const iris = material('CharacterNPR_Eye', { _EyeHighLight: 1, _PreZStencilRefOption: 52 });
    expect(family.route(iris)).toEqual(family.route(predrawnMaterials.brow));
    expect(family.route(iris)).toMatchObject({ walk: 'opaque', opaqueRank: -1, stencilRef: 52 });
  });

  it('draws a hair under the brow without a mask in the yielding stage alone', () => {
    const family = createHGRPMaterialFamily(createHGRPRenderSettings());
    const unmasked = family.route(material('CharacterNPR_Hair', { _DrawUnderBrow: 1 }));
    expect(unmasked.walk).toBeUndefined();
    expect(unmasked.stageLists).toContain(HGRP_STAGE_LIST.hairUnderBrow);
    expect(unmasked.stageLists).not.toContain(HGRP_STAGE_LIST.depthPrepass);

    const masked = family.route(predrawnMaterials.hair);
    expect(masked.walk).toBe('opaque');
    expect(masked.stageLists).toContain(HGRP_STAGE_LIST.hairUnderBrow);

    const over = family.route(material('CharacterNPR_Hair'));
    expect(over.walk).toBe('opaque');
    expect(over.stageLists).not.toContain(HGRP_STAGE_LIST.hairUnderBrow);
  });

  it('runs the discarding fragment only for a material that discards', () => {
    expect(hgrpDiscards(predrawnMaterials.cloth)).toBe(false);
    expect(hgrpDiscards(predrawnMaterials.cutout)).toBe(true);
    expect(hgrpDiscards(predrawnMaterials.hair)).toBe(true);
    const dissolving = structuredClone(predrawnMaterials.skin);
    dissolving.permutation = { variant: 'CharacterNPR_Skin', enabled: ['characterDissolve'] };
    expect(hgrpDiscards(dissolving)).toBe(true);
  });
});
