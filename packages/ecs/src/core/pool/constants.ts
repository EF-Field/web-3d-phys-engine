import { ClipSoundsComponent } from '../../components/audio/ClipSoundsComponent';
import { IdleTalkComponent } from '../../components/audio/IdleTalkComponent';
import { SoundEmitterComponent } from '../../components/audio/SoundEmitterComponent';
import { SpeakerComponent } from '../../components/audio/SpeakerComponent';
import { DamageComponent } from '../../components/core/DamageComponent';
import { ExperienceComponent } from '../../components/core/ExperienceComponent';
import { HealthComponent } from '../../components/core/HealthComponent';
import { LifecycleComponent } from '../../components/core/LifecycleComponent';
import { Input3DComponent } from '../../components/interaction/Input3DComponent';
import { InputComponent } from '../../components/interaction/InputComponent';
import { PickupComponent } from '../../components/interaction/PickupComponent';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { LocomotionAnimComponent } from '../../components/movement/LocomotionAnimComponent';
import { AttackComboComponent } from '../../components/combat/AttackComboComponent';
import { MotionSourceComponent } from '../../components/combat/MotionSourceComponent';
import { CastEffectsComponent } from '../../components/combat/CastEffectsComponent';
import { CombatStatesComponent } from '../../components/combat/CombatStatesComponent';
import { EntityBlackboardComponent } from '../../components/combat/EntityBlackboardComponent';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { TimeDilationComponent } from '../../components/combat/TimeDilationComponent';
import { SkillMovesComponent } from '../../components/combat/SkillMovesComponent';
import { SkillSlotsComponent } from '../../components/combat/SkillSlotsComponent';
import { SkillSpawnsComponent } from '../../components/combat/SkillSpawnsComponent';
import { SkillWeaponComponent } from '../../components/combat/SkillWeaponComponent';
import { SpawnedHostComponent } from '../../components/combat/SpawnedHostComponent';
import { FieldSimulationComponent } from '../../components/rendering/FieldSimulationComponent';
import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { PhysicsZoneComponent } from '../../components/physics/PhysicsZoneComponent';
import { SimplePhysicsComponent } from '../../components/physics/SimplePhysicsComponent';
import { AirWaveComponent } from '../../components/physics/AirWaveComponent';
import { AirWaveViewComponent } from '../../components/physics/AirWaveViewComponent';
import { WaveViewComponent } from '../../components/physics/WaveViewComponent';
import { PropLauncherComponent } from '../../components/physics/PropLauncherComponent';
import { VortexViewComponent } from '../../components/physics/VortexViewComponent';
import { VortexComponent } from '../../components/physics/VortexComponent';
import { WaveComponent } from '../../components/physics/WaveComponent';
import { AirWaveSettingsComponent } from '../../components/physics/AirWaveSettingsComponent';
import { FieldWellViewComponent } from '../../components/physics/FieldWellViewComponent';
import { ForceFieldViewComponent } from '../../components/physics/ForceFieldViewComponent';
import { StrikeTraceComponent } from '../../components/physics/StrikeTraceComponent';
import { ForceFieldComponent } from '../../components/physics/ForceFieldComponent';
import { BlastComponent } from '../../components/physics/BlastComponent';
import { WindMotorComponent } from '../../components/physics/WindMotorComponent';
import { ImpulseComponent } from '../../components/physics/ImpulseComponent';
import { HeatFieldComponent } from '../../components/physics/HeatFieldComponent';
import { SpatialGridComponent } from '../../components/physics/SpatialGridComponent';
import { StateSkillsComponent } from '../../components/combat/StateSkillsComponent';
import { WeaponBladeComponent } from '../../components/combat/WeaponBladeComponent';
import { StrikingLimbsComponent } from '../../components/combat/StrikingLimbsComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { SquadComponent } from '../../components/movement/SquadComponent';
import { SquadFollowerComponent } from '../../components/movement/SquadFollowerComponent';
import { SquadMemberComponent } from '../../components/movement/SquadMemberComponent';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { AIComponent } from '../../components/physics/AIComponent';
import { ChaseComponent } from '../../components/physics/ChaseComponent';
import { ColliderComponent } from '../../components/physics/ColliderComponent';
import { RigidPropsComponent } from '../../components/physics/RigidPropsComponent';
import { PropActionsComponent } from '../../components/physics/PropActionsComponent';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { PropEmitterComponent } from '../../components/physics/PropEmitterComponent';
import { WakeEmitterComponent } from '../../components/physics/WakeEmitterComponent';
import { PhysicsComponent } from '../../components/physics/PhysicsComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { TransformComponent } from '../../components/physics/TransformComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { PMXMeshComponent } from '../../components/physics/mesh/PMXMeshComponent';
import { ShapeComponent } from '../../components/physics/shape/ShapeComponent';
import { SpiralMovementComponent } from '../../components/projectile/SpiralProjectileComponent';
import { AnimationComponent } from '../../components/rendering/AnimationComponent';
import { AnimCurvesComponent } from '../../components/rendering/AnimCurvesComponent';
import { AnimEventsComponent } from '../../components/rendering/AnimEventsComponent';
import { PrecipitationFieldComponent } from '../../components/environment/PrecipitationFieldComponent';
import { WeatherComponent } from '../../components/environment/WeatherComponent';
import { WeatherExposureComponent } from '../../components/environment/WeatherExposureComponent';
import { WindComponent } from '../../components/environment/WindComponent';
import { RootFrameComponent } from '../../components/rendering/RootFrameComponent';
import { CutsceneComponent } from '../../components/cutscene/CutsceneComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { RootMotionComponent } from '../../components/rendering/RootMotionComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { ClipFollowComponent } from '../../components/rendering/ClipFollowComponent';
import { ClipVisibilityComponent } from '../../components/rendering/ClipVisibilityComponent';
import { ParameterToggleComponent } from '../../components/rendering/ParameterToggleComponent';
import { ParameterVisibilityComponent } from '../../components/rendering/ParameterVisibilityComponent';
import { AnimatorStateComponent } from '../../components/rendering/AnimatorStateComponent';
import { ClipEffectsComponent } from '../../components/rendering/ClipEffectsComponent';
import { SkillEffectsComponent } from '../../components/rendering/SkillEffectsComponent';
import { DamageTextComponent } from '../../components/rendering/DamageTextComponent';
import { AfterImageGhostComponent } from '../../components/rendering/AfterImageGhostComponent';
import { AnimatedMaterialComponent } from '../../components/rendering/AnimatedMaterialComponent';
import { EffectMeshComponent } from '../../components/rendering/EffectMeshComponent';
import { EyesComponent } from '../../components/rendering/EyesComponent';
import { FacialComponent } from '../../components/rendering/FacialComponent';
import { FootIKComponent } from '../../components/rendering/FootIKComponent';
import { StanceComponent } from '../../components/rendering/StanceComponent';
import { LightSource3DComponent } from '../../components/rendering/LightSource3DComponent';
import { LightFamilyDataComponent } from '../../components/rendering/LightFamilyDataComponent';
import { LightGroupsComponent } from '../../components/rendering/LightGroupsComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { EntityRenderVfxComponent } from '../../components/rendering/EntityRenderVfxComponent';
import { ParticleRenderComponent } from '../../components/rendering/ParticleRenderComponent';
import { InstanceRenderComponent } from '../../components/rendering/InstanceRenderComponent';
import { FactoryComponent } from '../../components/factory/FactoryComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { PoseSourceComponent } from '../../components/rendering/PoseSourceComponent';
import { ClothComponent } from '../../components/rendering/ClothComponent';
import { ModeModelsComponent } from '../../components/rendering/ModeModelsComponent';
import { BreakableComponent } from '../../components/physics/BreakableComponent';
import { ShardsComponent } from '../../components/physics/ShardsComponent';
import { ShatterComponent } from '../../components/physics/ShatterComponent';
import { FlinchComponent } from '../../components/movement/FlinchComponent';
import { WanderComponent } from '../../components/movement/WanderComponent';
import { ModelBoundsComponent } from '../../components/rendering/ModelBoundsComponent';
import { SkillPartsComponent } from '../../components/rendering/SkillPartsComponent';
import { SkillVisibilityComponent } from '../../components/rendering/SkillVisibilityComponent';
import { UltimateShowComponent } from '../../components/rendering/UltimateShowComponent';
import { SelectionMarkerComponent } from '../../components/rendering/SelectionMarkerComponent';
import { VisibilityParentComponent } from '../../components/rendering/VisibilityParentComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { BackdropTag } from '../../components/rendering/BackdropTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import { SkillCameraComponent } from '../../components/rendering/camera/SkillCameraComponent';
import { CameraShakeComponent } from '../../components/rendering/camera/CameraShakeComponent';
import { RenderComponent } from '../../components/rendering/render/RenderComponent';
import { MaterialComponent } from '../../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { DeathMarkComponent } from '../../components/state/DeathMarkComponent';
import { SoundEffectComponent } from '../../components/state/SoundEffectComponent';
import { StateComponent } from '../../components/state/StateComponent';
import { StatsComponent } from '../../components/state/StatsComponent';
import { WeaponComponent } from '../../components/weapon/WeaponComponent';
import { ComponentConstructor, EntityType, IComponent } from '../ecs/types';

export const EntityPoolList: EntityType[] = [
  'player',
  'enemy',
  'projectile',
  'weapon',
  'areaEffect',
  'damageText',
  'pickup',
  'effect',
  'other',
  'object',
  'obstacle',
  'light',
  'camera',
];

export const ComponentPoolList: ComponentConstructor<IComponent>[] = [
  RenderComponent,
  HealthComponent,
  AIComponent,
  ColliderComponent,
  RigidPropsComponent,
  BreakableComponent,
  ShardsComponent,
  ShatterComponent,
  SpatialGridComponent,
  PropEmitterComponent,
  WakeEmitterComponent,
  PhysicsComponent,
  TransformComponent,
  DamageComponent,
  LifecycleComponent,
  InputComponent,
  ExperienceComponent,
  StatsComponent,
  WeaponComponent,
  PickupComponent,
  DamageTextComponent,
  DeathMarkComponent,
  ChaseComponent,
  SoundEffectComponent,
  SpiralMovementComponent,
  StateComponent,
  AnimationComponent,
  ShapeComponent,
  LightSource3DComponent,
  LightFamilyDataComponent,
  LightGroupsComponent,
  Camera3DComponent,
  Mesh3DComponent,
  MeshRenderComponent,
  MaterialComponent,
  Transform3DComponent,
  CameraControlComponent,
  Input3DComponent,
  ActiveCameraTag,
  BackdropTag,
  PMXMeshComponent,
  EyesComponent,
  FacialComponent,
  FootIKComponent,
  StanceComponent,
  SkeletonComponent,
  SocketComponent,
  PoseSourceComponent,
  ClothComponent,
  ModeModelsComponent,
  ModelBoundsComponent,
  VisibilityParentComponent,
  SelectionMarkerComponent,
  ParticleRenderComponent,
  PropActionsComponent,
  WorldActionsComponent,
  InstanceRenderComponent,
  FactoryComponent,
  ParticleEffectComponent,
  ClipEffectsComponent,
  SkillEffectsComponent,
  SkillCameraComponent,
  CameraShakeComponent,
  UltimateShowComponent,
  SkillVisibilityComponent,
  SkillPartsComponent,
  AnimatorStateComponent,
  AnimCurvesComponent,
  AnimEventsComponent,
  RootMotionComponent,
  RootFrameComponent,
  AnimGraphComponent,
  SequenceComponent,
  CutsceneComponent,
  ParameterVisibilityComponent,
  ParameterToggleComponent,
  ClipFollowComponent,
  ClipVisibilityComponent,
  AnimatedMaterialComponent,
  EffectMeshComponent,
  EntityRenderVfxComponent,
  AfterImageGhostComponent,
  MoveIntentComponent,
  PlayerControlComponent,
  WanderComponent,
  FlinchComponent,
  CharacterMovementComponent,
  LocomotionAnimComponent,
  AttackComboComponent,
  CombatStatesComponent,
  CastEffectsComponent,
  MotionSourceComponent,
  EntityBlackboardComponent,
  SkillCastComponent,
  TimeDilationComponent,
  SkillMovesComponent,
  SkillSlotsComponent,
  SkillSpawnsComponent,
  SkillWeaponComponent,
  SpawnedHostComponent,
  ClipSoundsComponent,
  IdleTalkComponent,
  SoundEmitterComponent,
  SpeakerComponent,
  ForceFieldComponent,
  BlastComponent,
  ImpulseComponent,
  WindMotorComponent,
  HeatFieldComponent,
  AirFlowComponent,
  PhysicsZoneComponent,
  SimplePhysicsComponent,
  FieldSimulationComponent,
  AirWaveComponent,
  AirWaveViewComponent,
  WaveViewComponent,
  PropLauncherComponent,
  VortexViewComponent,
  VortexComponent,
  WaveComponent,
  AirWaveSettingsComponent,
  FieldWellViewComponent,
  ForceFieldViewComponent,
  StrikeTraceComponent,
  StateSkillsComponent,
  WeaponBladeComponent,
  StrikingLimbsComponent,
  SquadComponent,
  SquadFollowerComponent,
  SquadMemberComponent,
  WeatherComponent,
  PrecipitationFieldComponent,
  WeatherExposureComponent,
  WindComponent,
];
