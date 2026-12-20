# The battle contract (`battle.json`, schema 13)

What a character does in the world: its skills and their timelines, what they spawn, where its
effects mount, how it moves. The engine reads it from one file per character,
`<character>/battle.json` in the asset set (manifest kind `battle`). The file is the engine's
own vocabulary, not a copy of any source format: whatever produces it translates into the terms
below, and the readers (`src/readers/`) act on nothing else.

The types in `src/formats/battle.ts` are the authoritative definition, field by field. This page
is the overview a producer needs to read them: the rules every field follows, the sections of the
file and what each is for.

## Version

`schemaVersion` must equal `HGRP_BATTLE_SCHEMA` (13). `HGRPAssetSet` refuses a file of any other
version with an error naming the file, so a set built for an older engine fails at load instead
of being half-read. A change to the contract that a reader would read differently bumps the
number; producer and engine move together.

## Rules every field follows

- **Typed, no passthrough.** Every field has one type. Nothing is copied through for the engine
  to interpret later; a value the readers do not act on is left out.
- **Enums are names**, lower camel case (`sourceToTarget`), never numbers.
- **Engine frame.** Positions are `[x, y, z]`, rotations `[x, y, z, w]` quaternions, both in the
  engine's frame (`src/frames.ts`: the source's x axis mirrored). Matrices are column-major 4×4.
  Lengths are metres.
- **Time.** A timeline position is an integer frame of the skill's own clock
  (`HGRPSkill.frameRate`); the readers turn frames into seconds. A duration the data states in
  seconds stays in seconds.
- **Values that may be looked up.** A number a skill may instead take from its blackboard is an
  `HGRPValue`: either the number or `{ key }`, the blackboard entry holding it.
- **Curves** are key lists (`formats/curve.ts`); `weighted: true` marks keys whose tangent
  weights the engine does not evaluate.
- **What the engine does not model stays visible.** Where leaving something out would change
  what an action does, the field that says so stays (a flag, a name, an `other` variant), and the
  reader skips the action and counts the reason. Silently dropping it would make the action look
  supported when it is not.

## Sections

| Field | What it holds |
| --- | --- |
| `templateId` | the character's key for the gameplay settings shared by every character |
| `clipSet` | the `_common/<set>` locomotion clip set of its body type |
| `movement` | its gait speed multipliers and its collision body; null without |
| `mountSockets` | the named mount points placed on the converted model: a glb node path and the transform from that node to the point; points the model lacks are listed in `unplaced` with the reason |
| `bundle` | the skills its commands start from: attacks, skill, combo skill, ultimate, dodge, the plunging attack, every skill it holds |
| `modes` | modes that remap its attacks, commands, model and stand / dash clips while they are on |
| `modeBuffs` | the buffs that switch modes while they last |
| `modelParts` | the mesh groups of the model, by group id: the nodes of each in the converted model |
| `partBuffs` | the buffs that show or hide mesh groups while they are on: the groups, the effects played for as long (what the groups appear and leave in), the buff's own length and the buffs it creates as it finishes |
| `entityBlackboard` | the entity blackboard's defaults |
| `skills` | each skill: frame rate, length, the frame up to which it cannot be interrupted, its blackboard, where an untargeted cast aims, and its timeline actions |
| `montages` | the clips the animation actions play: one clip, or a start / loop / end sequence; each names its clip, its clip folder, its length, whether it loops and whether it is humanoid |
| `abilityEntities` | the entities skills spawn: lifetime, how they move, what they follow, whether they have a model, their tags |
| `projectiles` | projectile templates: their motion (straight, parabola, Bezier, speed curves), when they finish, and the effects at each stage of a flight |
| `cameras` | each skill camera's clip and its cooked track, a path in the character folder (`cameras/*.json`, manifest kind `skillCamera`) |
| `cameraSignals` | the shake signals camera impulses name: fixed curves or noise octaves |

## Timeline actions

A skill's `actions` are sorted by start frame. Each has `start` and `end` frames and a `kind`:

- **animation and the body**: `animation` (a montage), `animatorParam`, `receiveMoveInput`,
  `ultimateShow`, `showHide` (the target's model, effects or a mesh group of its model shown or
  hidden for the action's window), `timeDilation` and `hitStop` (time slowed or frozen for the
  world or for the entities they name, by a curve over their duration)
- **flow of the cast**: `comboCache`, `allowNext`, `canInterrupt`, `changeSkill`, `branch`,
  `jump`, `listen`, `finishOwner`
- **weapons**: `weaponVisible`, `weaponAnimation`, `weaponMount`
- **effects and the world**: `effect`, `spawn`, `projectile`, `damage` (with the damage type of
  each damage it deals, whom it hits and the sounds of the hit), `createBuff`,
  `finishBuff`, `findTarget`, `convertTarget`, `setValue`
- **volumes that act on what they reach**: `aura` (a hit volume about a root it follows for the
  action's window, and the actions each target it reaches takes: a dash that strikes all it passes)
- **what a hit does to its targets**: `airborne`, `launchUpward`, `blowOff`, `crush`, `knockDown`, `takeDown`, `pushBack`,
  `pull` (who it reaches and how far, how high, how long)
- **sound**: `sound` (a sound event and how it ends with its action), `voice` (a trigger the caster
  may say a line at)
- **camera**: `camera`, `cameraImpulse`
- `custom` / `other`: present in the data, not modelled; kept by name so the readers report them

An action that only runs on the main character's branch carries `mainCharacterBranch: true`.

Actions refer to entities through **targets** (`HGRPTarget`): the caster (`owner`), the
character at the root of the spawn chain (`source`), the main character, the cast's input
target, targets kept under a context key, or a **search** made on the spot (a center, a finder,
validators and a direction; a hit-box finder carries its hit volumes, `HGRPHitShape`: box,
cylinder or sector, sphere, placed on the caster or on a mount point such as the right-hand
weapon). Branches, jumps and listeners are gated by **conditions**
(`HGRPCondition`: entity counts, value comparisons, distance, buff stacks, …). **Effects**
(`HGRPEffect`) name the effect and whether it is a VFX prefab or an entity effect, its mount
(`HGRPMountRef`: a mount point of the host, or of a weapon it carries), how it is placed, turned
and scaled from there, and how it is released when the action ends.

## Sounds

Sound events are named here and described in `sounds.json` beside (`src/formats/sounds.ts`, manifest
kind `sounds`): what each event plays, stops or sets, as a tree of files, layers, picks and
switches (ecs `src/audio/events.ts`), and the lines of the character by trigger, each with the rule
it is let through by. `ambient` names the events heard outside a skill (what the clips post: steps,
cloth, voices; and the idle talk), and `idle` says when the character speaks up by itself and which
talks with others it opens. A file is `audio/<file>.ogg` beside, or, where its name holds a folder, a
path from the set's root (`_common/audio/`, what characters share; kind `sound`). Both are optional: a character
without them is silent.

## Producing a set

Write one `battle.json` per character folder, conforming to `src/formats/battle.ts` at the
version above, and list it in the asset manifest. The quickest check that a file reads is to
load the character on the HGRP stage: a wrong version fails at load, and every action a reader
leaves out is counted by reason in the console.
