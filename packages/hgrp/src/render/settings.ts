import { paramDefaults, type ParamSchema, type ParamValues } from '@renderer/params/schema';

/** How the family's passes draw. The depth pre-draw leaves the picture the same. */
export const HGRP_PASS_PARAMS = {
  depthPrepass: {
    type: 'bool',
    default: true,
    description: 'Lay the character depth first, so each pixel is shaded once',
  },
  furVertexLighting: {
    type: 'bool',
    default: true,
    description: 'Evaluate the slow lighting of transparent fur per vertex (slightly smoother)',
  },
} as const satisfies ParamSchema;

/**
 * The HGRP family's presentation knobs: what a stage or the workbench dials and the family's
 * draws read each frame. One object per family instance (createHGRPMaterialFamily), owned by
 * whoever created the family.
 */
export interface HGRPRenderSettings extends ParamValues<typeof HGRP_PASS_PARAMS> {
  /**
   * How much the bangs cover the brows and eyes they yield to (HGRPHairUnderBrowStage). The
   * stencil yield leaves the brow and the iris fully in front of the bangs, yet in the reference
   * renders the strands read as a translucent veil over them; how that blend is made is not in
   * the export, so this is a calibrated knob, not a captured value (guess ledger J1). 0 = the
   * bare yield, 1 = the bangs hide what they cover.
   */
  hairOverBrowOpacity: number;
  /** Leaves the OverlayShadow shells out of the frame, to see what they contribute. */
  hideShadowShells: boolean;
  /** The character light rig the shading takes from the frame's lights (render/lights.ts). */
  lights: HGRPLightRigSettings;
}

export interface HGRPLightRigSettings {
  /**
   * Whether the rig reaches the shading at all — the stage's switch, so the picture can be
   * compared against the key-light-only lighting the shading was calibrated with.
   */
  enabled: boolean;
  /**
   * Multiplier on every light's color. A Unity light's `intensity` is converted into the
   * radiance written into the light buffer, and that conversion is not in the export (guess
   * ledger): 1 means "the intensity is the radiance", as URP's unitless punctual lights work,
   * which is what the `m_falloffExponent < 0` curve belongs to.
   */
  intensityScale: number;
  /** Per-type switches, for telling the formulas apart on screen. */
  types: { diffuse: boolean; ramp: boolean; specular: boolean; rim: boolean; fog: boolean };
}

export function createHGRPRenderSettings(): HGRPRenderSettings {
  return {
    ...paramDefaults(HGRP_PASS_PARAMS),
    hairOverBrowOpacity: 0.5,
    hideShadowShells: false,
    // Rim and fog start off: both wash the showcase picture out
    lights: {
      enabled: false,
      intensityScale: 1,
      types: { diffuse: true, ramp: true, specular: true, rim: false, fog: false },
    },
  };
}
