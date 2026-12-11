import type { VfxCharacterVolumeData } from '@renderer/assets/vfx/types';
import type { SceneCharacterVolumeOverride, SceneDofSettings } from '@renderer/frame/types';
import { Component } from '../../core/ecs/Component';

export type LightGroupVolume = VfxCharacterVolumeData & { tweenDuration?: number };

export interface LightGroupMember {
  // Id of a light entity (LightSource3DComponent)
  light: string;
  // A faded member's weight follows its group's alpha; an unfaded one is fully on while its
  // group is lit at all, and switches off with it
  faded: boolean;
}

export interface LightGroupsComponentProps {
  groups: ReadonlyMap<string, readonly LightGroupMember[]>;
  // The group lit at once; absent, every group is dark
  target?: string;
  // Screen name corresponding to `target` when lit by screen
  targetScreen?: string;
  // Seconds a cross-fade between groups takes
  fadeSeconds: number;
  // Screen -> the group lit for it, for lighting by screen (`lightScreen`)
  screens?: Readonly<Record<string, string>>;
  // Per-page or per-group HGCharacterVolume overrides
  volumes?: Readonly<Record<string, LightGroupVolume>>;
  // Global CharInfo override volume underneath per-page overrides
  overrideVolume?: VfxCharacterVolumeData;
  // Optional camera Depth-of-Field settings
  dof?: SceneDofSettings;
}

export interface VolumeTweenState {
  from: SceneCharacterVolumeOverride | undefined;
  to: SceneCharacterVolumeOverride | undefined;
  elapsed: number;
  duration: number;
}

/**
 * Sets of lights of which one is lit at a time, cross-fading on a change: a lighting setup per
 * screen of a UI, say. LightGroupSystem raises the target group's alpha to 1 and lowers every
 * other lit group's to 0 at `1 / fadeSeconds` per second, and writes each member light's
 * `weight` from its group's alpha. Change the target with `light`.
 */
export class LightGroupsComponent extends Component {
  static componentName = 'LightGroups';

  groups: ReadonlyMap<string, readonly LightGroupMember[]> = new Map();
  target: string | undefined = undefined;
  targetScreen: string | undefined = undefined;
  fadeSeconds = 1;
  screens: Readonly<Record<string, string>> = {};
  // Group -> current alpha; a group absent from it is dark
  readonly alpha = new Map<string, number>();
  volumes: Readonly<Record<string, LightGroupVolume>> | undefined = undefined;
  overrideVolume: VfxCharacterVolumeData | undefined = undefined;
  dof: SceneDofSettings | undefined = undefined;
  // Current tweened volume & active DOF consumed by WebGPURenderSystem
  activeVolume: SceneCharacterVolumeOverride | undefined = undefined;
  activeDof: SceneDofSettings | undefined = undefined;
  volumeTween: VolumeTweenState | undefined = undefined;

  constructor(props: LightGroupsComponentProps) {
    super(LightGroupsComponent.componentName);
    this.apply(props);
  }

  recreate(props: LightGroupsComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.groups = new Map();
    this.target = undefined;
    this.targetScreen = undefined;
    this.fadeSeconds = 1;
    this.screens = {};
    this.alpha.clear();
    this.volumes = undefined;
    this.overrideVolume = undefined;
    this.dof = undefined;
    this.activeVolume = undefined;
    this.activeDof = undefined;
    this.volumeTween = undefined;
  }

  /** Lights `target`: cross-faded from what is lit now, or at once with `fade` off. */
  light(target: string | undefined, { fade = true }: { fade?: boolean } = {}): void {
    this.target = target;
    this.targetScreen = undefined;
    this.beginVolumeTransition(fade);
    if (fade) return;
    this.alpha.clear();
    if (target !== undefined) this.alpha.set(target, 1);
  }

  /** Lights the group of `screen`; a screen without one leaves every group dark. */
  lightScreen(screen: string, options: { fade?: boolean } = {}): void {
    this.target = this.screens[screen];
    this.targetScreen = screen;
    this.beginVolumeTransition(options.fade ?? true);
    if (options.fade === false) {
      this.alpha.clear();
      if (this.target !== undefined) this.alpha.set(this.target, 1);
    }
  }

  private beginVolumeTransition(fade: boolean): void {
    if (!this.volumes && !this.overrideVolume) {
      this.activeVolume = undefined;
      this.volumeTween = undefined;
      return;
    }
    const pageVol =
      (this.targetScreen !== undefined ? this.volumes?.[this.targetScreen] : undefined) ??
      (this.target !== undefined ? this.volumes?.[this.target] : undefined);
    const next = buildCharacterVolumeOverride(this.overrideVolume, pageVol);
    const duration = fade ? (pageVol?.tweenDuration ?? this.fadeSeconds) : 0;
    if (duration <= 0) {
      this.activeVolume = next;
      this.volumeTween = undefined;
      return;
    }
    this.volumeTween = {
      from: this.activeVolume ? cloneVolumeOverride(this.activeVolume) : undefined,
      to: next,
      elapsed: 0,
      duration,
    };
  }

  private apply(props: LightGroupsComponentProps): void {
    this.groups = props.groups;
    this.fadeSeconds = props.fadeSeconds;
    this.screens = props.screens ?? {};
    this.volumes = props.volumes;
    this.overrideVolume = props.overrideVolume;
    this.dof = props.dof;
    this.activeDof = props.dof?.active ? { ...props.dof } : undefined;
    this.target = props.target;
    this.targetScreen = props.targetScreen;
    this.alpha.clear();
    if (props.target !== undefined) this.alpha.set(props.target, 1);
    this.beginVolumeTransition(false);
  }
}

function buildCharacterVolumeOverride(
  base: VfxCharacterVolumeData | undefined,
  page: VfxCharacterVolumeData | undefined,
): SceneCharacterVolumeOverride | undefined {
  if (!base && !page) return undefined;
  const m: VfxCharacterVolumeData = { ...base, ...page };
  return {
    active: true,
    charMainLightControl: m.charMainLightControl,
    charMainLightMode: m.charMainLightMode,
    cameraFollowBias: m.charCameraFollowMainLightBias
      ? [m.charCameraFollowMainLightBias[0], m.charCameraFollowMainLightBias[1]]
      : undefined,
    envLightMultiplier: m.charEnvLightMultiplier,
    envShadowMultiplier: m.charEnvShadowMultiplier,
    rampBias: m.charMainLightRangeBias,
    contrast: m.charMainLightContrast,
    intensity: m.charMainLightIntensity,
    specularIntensity: m.charMainLightSpecularIntensity,
    lightColor: m.charMainLightColor
      ? [m.charMainLightColor[0], m.charMainLightColor[1], m.charMainLightColor[2]]
      : undefined,
    skinLightColor: m.charSkinMainLightOverrideColor
      ? [
          m.charSkinMainLightOverrideColor[0],
          m.charSkinMainLightOverrideColor[1],
          m.charSkinMainLightOverrideColor[2],
        ]
      : undefined,
    shadowTintColor: m.charShadowTintColor
      ? [m.charShadowTintColor[0], m.charShadowTintColor[1], m.charShadowTintColor[2]]
      : undefined,
    skinShadowTintColor: m.charSkinShadowTintColor
      ? [
          m.charSkinShadowTintColor[0],
          m.charSkinShadowTintColor[1],
          m.charSkinShadowTintColor[2],
        ]
      : undefined,
    eyeBaseLight: m.charEyeBaseLightMultiplier,
    eyeHighlight: m.charEyeHighlightMultiplier,
    eyeScatterLight: m.charEyeScatteringMultiplier,
    ignoreSceneEnv: m.charIgnoreSceneEnv,
    ignoreSceneShadow: m.charIgnoreSceneShadow,
    ambientBaseIntensity: m.charAmbientLightBaseIntensity,
    ambientDirIntensity: m.charAmbientLightDirIntensity,
    ambientDirParam: m.charAmbientLightDirParam,
    ambientCustomDir: m.charAmbientLightCustomDir
      ? [m.charAmbientLightCustomDir[0], m.charAmbientLightCustomDir[1]]
      : undefined,
  };
}

function cloneVolumeOverride(v: SceneCharacterVolumeOverride): SceneCharacterVolumeOverride {
  return {
    ...v,
    cameraFollowBias: v.cameraFollowBias ? [v.cameraFollowBias[0], v.cameraFollowBias[1]] : undefined,
    lightColor: v.lightColor ? [v.lightColor[0], v.lightColor[1], v.lightColor[2]] : undefined,
    skinLightColor: v.skinLightColor
      ? [v.skinLightColor[0], v.skinLightColor[1], v.skinLightColor[2]]
      : undefined,
    shadowTintColor: v.shadowTintColor
      ? [v.shadowTintColor[0], v.shadowTintColor[1], v.shadowTintColor[2]]
      : undefined,
    skinShadowTintColor: v.skinShadowTintColor
      ? [v.skinShadowTintColor[0], v.skinShadowTintColor[1], v.skinShadowTintColor[2]]
      : undefined,
    ambientCustomDir: v.ambientCustomDir
      ? [v.ambientCustomDir[0], v.ambientCustomDir[1]]
      : undefined,
  };
}
