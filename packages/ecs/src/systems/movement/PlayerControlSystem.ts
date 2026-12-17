import type { SkillKey } from '@animation/locomotion/graph';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SkillSlotsComponent } from '../../components/combat/SkillSlotsComponent';
import { Input3DComponent, type Input3DPress } from '../../components/interaction/Input3DComponent';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { LocomotionAnimComponent } from '../../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { skillMoveOf } from '../combat/skillMove';
import { firstPersonOf } from '../rendering/firstPerson';
import { TapOrHold } from './tapOrHold';

// From a stand, a direction key let go within this many seconds turns on the spot toward it
// instead of moving
const TAP_WINDOW = 0.15;
// Slower than this share of its walk a character stands: a turn on the spot drifts a little
// with its root motion
const STANDING_SHARE = 0.1;

/**
 * The player's keys as a move intent for the entities they control (PlayerControlComponent):
 * W/S along the active camera's view over the ground, A/D across it, a press of Ctrl to toggle
 * walking, Space to jump, a left click to attack (held with the cursor locked, attacking on),
 * E for the skill, Q for the ultimate and R for the combo skill. A press of Shift dodges (on
 * the move a dash); held, the move goes on as a sprint. From a stand, a tap of the direction keys turns the character on the spot toward
 * the tapped direction (MoveIntentComponent.face) and a hold moves it. While its graph holds
 * the player off (the start of a skill a key casts), the character is asked nothing
 * but, within a skill's move window (skillMoveOf), the way to move, and the keys whose skills
 * the cast allows then; a direction pressed in such a window moves the character without
 * cutting the skill short. Once a held state lets the player go, a direction still held asks
 * to move as a press would: it was pressed while the player was held off, or is held on through
 * the state's start, and either way asks to leave the state.
 * The keys arrive on the camera's Input3DComponent, where Input3DSystem writes them.
 */
export class PlayerControlSystem extends System {
  // Walking instead of running: a press of the walk key toggles it
  private walking = false;
  private readonly tapOrHold = new TapOrHold(TAP_WINDOW);

  constructor() {
    super('PlayerControlSystem', SystemPriorities.PLAYER_CONTROL, 'render');
  }

  update(deltaTime: number): void {
    const [camera] = this.world.getEntitiesWithComponents([
      ActiveCameraTag,
      Camera3DComponent,
      Transform3DComponent,
      Input3DComponent,
    ]);
    const keys = camera?.tryGetComponent(Input3DComponent);
    // Jump, skill, dodge and attack are asked on a press, not while held: presses come from
    // the events, so one let go between two frames still counts. They are taken every frame,
    // controlled or not, so none made before a character is taken over acts on it.
    const presses = keys?.takePresses();
    const pressed = (press: Input3DPress) => presses?.has(press) ?? false;
    const controlled = this.world.getEntitiesWithComponents([
      PlayerControlComponent,
      MoveIntentComponent,
    ]);
    if (controlled.length === 0) return;
    const input = keys?.getState();

    let x = 0;
    let z = 0;
    if (camera && input) {
      const eye = camera.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
      const view = camera.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
      const position = eye.getPosition();
      const target = view.getTarget();
      // The view direction over the ground, and its right
      let fx = target[0] - position[0];
      let fz = target[2] - position[2];
      const length = Math.hypot(fx, fz);
      if (length > 0) {
        fx /= length;
        fz /= length;
        const forward = Number(input.forward) - Number(input.backward);
        const right = Number(input.right) - Number(input.left);
        x = fx * forward - fz * right;
        z = fz * forward + fx * right;
        const magnitude = Math.hypot(x, z);
        if (magnitude > 0) {
          x /= magnitude;
          z /= magnitude;
        }
      }
    }
    // In first person the eyes are held on where the view looks. By the follow camera's own yaw: a skill's
    // lens may have the view
    const control = camera?.tryGetComponent(CameraControlComponent);
    const look =
      control && firstPersonOf(this.world, control) ? control.getFollowState()?.yaw : undefined;
    const steer = (['forward', 'backward', 'left', 'right'] as const).some(pressed);
    const dodge = pressed('sprint');
    if (pressed('walk')) this.walking = !this.walking;
    const gait = input?.sprint ? 'sprint' : this.walking ? 'walk' : 'run';
    const jump = pressed('up');
    const skill = pressed('skill');
    const ultimate = pressed('ultimate');
    const comboSkill = pressed('comboSkill');
    // The left button held with the cursor locked attacks on: each attack asked is taken where
    // the segment under way lets the next cut it short (AttackComboComponent.open), as a press
    // made during the segment is
    const attack = pressed('click') || (!!input?.isMouseLocked && input.mouseButtons.has(0));
    // The player's one character decides whether it stands: the first controlled one
    const movement = controlled[0].tryGetComponent(CharacterMovementComponent);
    const standing =
      !movement ||
      (Math.abs(movement.speed) < STANDING_SHARE * movement.tuning.gaitSpeeds.walk &&
        !movement.jumping);
    const stepped = this.tapOrHold.update([x, z], standing, deltaTime);
    // In first person the mouse turns the body, so a tap of a direction is a short step
    const { move, tap } = look === undefined ? stepped : { move: [x, z], tap: undefined };
    for (const entity of controlled) {
      const intent = entity.getComponent<MoveIntentComponent>(MoveIntentComponent.componentName);
      const skillMove = skillMoveOf(entity) !== undefined;
      const hold = holdOf(entity);
      intent.aim[0] = look === undefined ? 0 : -Math.sin(look);
      intent.aim[1] = look === undefined ? 0 : -Math.cos(look);
      if (hold === 'on') {
        const lets = keysLetIn(entity);
        intent.direction[0] = skillMove ? move[0] : 0;
        intent.direction[1] = skillMove ? move[1] : 0;
        intent.jump = false;
        intent.attack = false;
        intent.skill = skill && lets('skill');
        intent.ultimate = ultimate && lets('ultimate');
        intent.comboSkill = comboSkill && lets('comboSkill');
        intent.dodge = false;
        intent.steer = false;
        continue;
      }
      intent.direction[0] = move[0];
      intent.direction[1] = move[1];
      intent.gait = gait;
      intent.jump = jump;
      intent.attack = attack;
      intent.skill = skill;
      intent.ultimate = ultimate;
      intent.comboSkill = comboSkill;
      intent.dodge = dodge;
      const held = hold === 'over' && (move[0] !== 0 || move[1] !== 0);
      intent.steer = (steer || held) && !skillMove;
      // A tap sets the way to face; moving off drops it, the move's own direction leads
      if (tap) {
        intent.face[0] = tap[0];
        intent.face[1] = tap[1];
      } else if (move[0] !== 0 || move[1] !== 0) {
        intent.face[0] = 0;
        intent.face[1] = 0;
      } else if (look !== undefined) {
        intent.face[0] = intent.aim[0];
        intent.face[1] = intent.aim[1];
      }
    }
  }
}

// Whether the cast holding the player off lets a key in: the skill the key casts now is one
// the cast allows at this point of its timeline (SkillSlotsComponent.allows)
function keysLetIn(entity: Entity): (key: SkillKey) => boolean {
  const slots = entity.tryGetComponent(SkillSlotsComponent);
  const cast = entity.tryGetComponent(SkillCastComponent);
  const skill = cast?.skill;
  if (!slots || skill === undefined) return () => false;
  return (key) => slots.lets(skill, cast!.elapsed, key);
}

// Whether the character's graph plays a state that holds the player off for its first seconds
// (LocomotionAnimComponent.holds), and whether those are `on` or `over`
function holdOf(entity: Entity): 'on' | 'over' | undefined {
  const machine = entity.tryGetComponent(AnimGraphComponent)?.graph?.machine;
  if (!machine) return undefined;
  const hold = entity.tryGetComponent(LocomotionAnimComponent)?.holds[machine.current];
  if (hold === undefined) return undefined;
  return machine.elapsed < hold ? 'on' : 'over';
}
