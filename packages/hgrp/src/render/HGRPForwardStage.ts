import { FrameData } from '@renderer/frame/types';
import type {
  FamilyForwardStage,
  FamilyStageDraws,
  ForwardAnchor,
  ForwardStageGlobals,
} from '@renderer/webGPU/core/materialFamily';
import type { DrawItem } from '@renderer/webGPU/renderer/frame/DrawListBuilder';
import { HGRPDepthPrepassStage } from './HGRPDepthPrepassStage';
import { HGRPEyeOverlayStage } from './HGRPEyeOverlayStage';
import { HGRPHairUnderBrowStage } from './HGRPHairUnderBrowStage';
import type { HGRPRenderSettings } from './settings';
import { HGRPOutlineStage } from './HGRPOutlineStage';

/** The HGRP family's stage lists (MaterialDrawRoute.stageLists). */
export const HGRP_STAGE_LIST = {
  /**
   * The depth-only pre-draws of the opaque and alpha-tested materials (see
   * HGRPDepthPrepassStage), encoded before the opaque walk: the main draws there test Equal
   * against the depth they leave.
   */
  depthPrepass: 'depthPrepass',
  /**
   * Inverted-hull outline draws of the non-blend materials with `_EnableOutline`, encoded
   * right after the opaque walk. One pipeline per distinct `_OutlineZTest`
   * (see HGRPOutlineStage).
   *
   * The hull is meant to show only in the silhouette ring, and what rejects it everywhere
   * else is the object's OWN depth — which is why the list is split by walk rather than
   * being one list encoded at one point.
   */
  outline: 'outline',
  /**
   * Inverted-hull outline draws of the blend materials with `_EnableOutline`, encoded after
   * the transparent walk for the reason above: encoded any earlier, the shell would pass the
   * depth test across the whole silhouette and fill it with outline color instead of ringing
   * it. What puts a blend material's depth in the buffer in time is its own ZWrite state
   * (`_ZWrite`), which every material reaching this list carries.
   */
  transparentOutline: 'transparentOutline',
  /**
   * Iris draws, encoded after the opaque walk (see HGRPEyeOverlayStage) instead of taking part in the opaque walk at all.
   *
   * Membership is the descriptor's declared `eyeLayer` within the `_PreZStencilRefOption`
   * show-through group; the brow shares that group but stays an ordinary opaque draw. The
   * 36 group (cloth/hair) is a different system.
   */
  eyeOverlay: 'eyeOverlay',
  /**
   * The hair strands inside the brow cut-out, re-drawn right after the opaque walk with the
   * hair stencil yield (see HGRPHairUnderBrowStage): the hair whose permutation enables
   * browThrough (`_DrawUnderBrow` with its sw_M mask present). The hair's main draw in the
   * opaque walk leaves those strands out.
   */
  hairUnderBrow: 'hairUnderBrow',
} as const;

const NO_DRAWS: DrawItem[] = [];

function list(draws: FamilyStageDraws, id: string): DrawItem[] {
  return draws.get(id) ?? NO_DRAWS;
}

/** The HGRP character draws that are not one main draw per material. */
export class HGRPForwardStage implements FamilyForwardStage {
  private readonly depthPrepass: HGRPDepthPrepassStage;
  private readonly outline: HGRPOutlineStage;
  private readonly eyeOverlay: HGRPEyeOverlayStage;
  private readonly hairUnderBrow: HGRPHairUnderBrowStage;

  constructor(globals: ForwardStageGlobals, settings: HGRPRenderSettings) {
    this.depthPrepass = new HGRPDepthPrepassStage(globals);
    this.outline = new HGRPOutlineStage(globals);
    this.eyeOverlay = new HGRPEyeOverlayStage(globals);
    this.hairUnderBrow = new HGRPHairUnderBrowStage(globals, settings);
  }

  async preload(draws: FamilyStageDraws): Promise<void> {
    await Promise.all([
      this.depthPrepass.preload(list(draws, HGRP_STAGE_LIST.depthPrepass)),
      this.outline.preload(this.hulls(draws)),
      this.eyeOverlay.preload(list(draws, HGRP_STAGE_LIST.eyeOverlay)),
      this.hairUnderBrow.preload(list(draws, HGRP_STAGE_LIST.hairUnderBrow)),
    ]);
  }

  async prepare(draws: FamilyStageDraws): Promise<void> {
    await this.depthPrepass.prepare(list(draws, HGRP_STAGE_LIST.depthPrepass));
    // One prepare over both hull lists: the stage's per-frame bind groups are keyed by
    // materialKey and cleared on entry, so preparing them separately would drop the first set.
    await this.outline.prepare(this.hulls(draws));
    await this.eyeOverlay.prepare(list(draws, HGRP_STAGE_LIST.eyeOverlay));
    await this.hairUnderBrow.prepare(list(draws, HGRP_STAGE_LIST.hairUnderBrow));
  }

  encode(
    anchor: ForwardAnchor,
    renderPass: GPURenderPassEncoder,
    draws: FamilyStageDraws,
    frameData: FrameData,
  ): void {
    switch (anchor) {
      case 'beforeOpaque':
        this.depthPrepass.encode(renderPass, list(draws, HGRP_STAGE_LIST.depthPrepass), frameData);
        return;
      case 'afterOpaque': {
        // The hair strands inside the brow cut-out with the stencil yield that lets the brow
        // show through them, then the outline hulls (depth-tested against the opaque
        // geometry), then the iris overlays, then the bangs' translucent veil over
        // the brow and iris they yielded.
        const hair = list(draws, HGRP_STAGE_LIST.hairUnderBrow);
        this.hairUnderBrow.encode(renderPass, hair, frameData);
        this.outline.encode(renderPass, list(draws, HGRP_STAGE_LIST.outline), frameData);
        this.eyeOverlay.encode(renderPass, list(draws, HGRP_STAGE_LIST.eyeOverlay), frameData);
        this.hairUnderBrow.encodeOverBrow(renderPass, hair, frameData);
        return;
      }
      case 'afterTransparent':
        // A blend material's hull comes last: it needs that material's own depth in the buffer
        // to be rejected outside the silhouette ring (HGRP_STAGE_LIST.transparentOutline).
        this.outline.encode(renderPass, list(draws, HGRP_STAGE_LIST.transparentOutline), frameData);
        return;
    }
  }

  private hulls(draws: FamilyStageDraws): DrawItem[] {
    return [
      ...list(draws, HGRP_STAGE_LIST.outline),
      ...list(draws, HGRP_STAGE_LIST.transparentOutline),
    ];
  }
}
