// Every group owns a range of GROUP_SPAN values and its members step by SLOT_STEP inside it, so a
// system is inserted into a free value of its group (or a new group) without shifting any
// other system. A derived priority (`ANIMATION + 1`) must stay inside the gap it lands in.
const GROUP_SPAN = 1000;
const base = (group: number) => group * GROUP_SPAN;

const SystemGroup = {
  // Spatial systems (must be first)
  SPATIAL: 0,
  // Entity lifecycle, frame budget and input
  FRAME: 1,
  // Spawning and decisions: what moves where and what fires
  DECISION: 2,
  // Movement integration
  MOTION: 3,
  // Contacts and their consequences
  RESOLUTION: 4,
  // Fixed-step simulations
  SIMULATION: 5,
  // Logic systems PerformanceSystem moves behind every other logic system in critical mode
  DEFERRED: 6,

  // Rendering systems (must be last). Systems sharing a slot run in registration order, so
  // they must not depend on each other's output; a dependency gets its own slot.
  RENDER_GAMEPLAY: 10,
  // Turn input and squad state into intents and animation graph parameters
  CONTROL: 11,
  // Sample, move and pose the characters
  POSE: 12,
  // Skills and what clips and skills bring, placed on the composed pose
  SKILLS: 13,
  // Effects simulated on the frame's final transforms
  EFFECTS: 14,
  // Hand the frame's final state to GPU work
  GPU_HANDOFF: 16,
  PRESENT: 19,
} as const;

export const SystemPriorities = {
  SPATIAL_GRID: base(SystemGroup.SPATIAL),

  // Core game systems
  LIFECYCLE: base(SystemGroup.FRAME) + 0, // Handle entity lifecycle
  PERFORMANCE: base(SystemGroup.FRAME) + 10, // Handle performance
  RECYCLE: base(SystemGroup.FRAME) + 20, // Recycle entities
  INPUT: base(SystemGroup.FRAME) + 30, // Input systems (early processing)

  // Core game systems
  SPAWN: base(SystemGroup.DECISION) + 0, // Spawn new entities
  AI: base(SystemGroup.DECISION) + 10, // AI decision making
  WEAPON: base(SystemGroup.DECISION) + 20, // Weapon firing
  CHASE: base(SystemGroup.DECISION) + 30, // Chase target
  FORCE_FIELD: base(SystemGroup.DECISION) + 40, // Force field

  PHYSICS: base(SystemGroup.MOTION) + 0, // Apply movement
  TRANSFORM: base(SystemGroup.MOTION) + 10, // Update transform
  BORDER: base(SystemGroup.MOTION) + 20, // Handle movement border

  COLLISION: base(SystemGroup.RESOLUTION) + 0, // Collision detection
  DAMAGE: base(SystemGroup.RESOLUTION) + 10, // Process damage
  DEATH: base(SystemGroup.RESOLUTION) + 20, // Process death
  PICKUP: base(SystemGroup.RESOLUTION) + 30, // Handle pickups

  FACTORY: base(SystemGroup.SIMULATION) + 0, // Step the factory simulations by whole ticks
  REACTION_WINDOW: base(SystemGroup.SIMULATION) + 4, // Move the reaction air's window to whom it follows
  REACTION_MOMENTUM: base(SystemGroup.SIMULATION) + 5, // Give the reaction air the momentum the scene's moves gave; hand its flow out as the scene's wind
  REACTION_PROPS: base(SystemGroup.SIMULATION) + 7, // Make the loose props heat reaches carriers of their own, and take back those that burnt away or cooled
  REACTION_HEAT: base(SystemGroup.SIMULATION) + 8, // Give the reactive bodies the heat laid where they lie
  REACTION: base(SystemGroup.SIMULATION) + 10, // Step the reactive bodies: heat, phase, reactions, states
  REACTION_ELECTRIC: base(SystemGroup.SIMULATION) + 20, // Move charge between the stepped bodies

  DEFERRED_AI: base(SystemGroup.DEFERRED) + 0,
  DEFERRED_WEAPON: base(SystemGroup.DEFERRED) + 10,
  DEFERRED_COLLISION: base(SystemGroup.DEFERRED) + 20,

  DAMAGE_TEXT: base(SystemGroup.RENDER_GAMEPLAY) + 0, // Render damage text
  STATE_EFFECT: base(SystemGroup.RENDER_GAMEPLAY) + 10, // Process state effects

  PLAYER_CONTROL: base(SystemGroup.CONTROL) + 0, // Turn the player's input into a move intent, relative to the camera
  FLINCH: base(SystemGroup.CONTROL) + 3, // Begin the flinches under the last frame's blows, which stop what wanders
  WANDER: base(SystemGroup.CONTROL) + 5, // Turn what wanders on its own into its move intent
  SQUAD_FOLLOW: base(SystemGroup.CONTROL) + 10, // Turn the squad leader's movement into its followers' move intents
  COMBAT_MODE: base(SystemGroup.CONTROL) + 20, // Tell the graphs what the skill keys cast
  LOCOMOTION_ANIM: base(SystemGroup.CONTROL) + 30, // Feed the characters' movement to the animation graphs' parameters
  CUTSCENE: base(SystemGroup.CONTROL) + 40, // Move the cutscene's time on, which its actors' timelines follow, and show and hide them
  CLIP_FOLLOW: base(SystemGroup.CONTROL) + 50, // Give what a character carries the clip and time that go with what the character plays, before either is sampled

  ANIMATION: base(SystemGroup.POSE) + 0, // Process animation: sample clips into the local pose
  COLLISION_WORLD: base(SystemGroup.POSE) + 5, // Bring the collision world up to the colliders' components (added, removed, enabled, moved)
  CHARACTER_MOVEMENT: base(SystemGroup.POSE) + 10, // Move characters from their intent and the root motion just played
  FACIAL: base(SystemGroup.POSE) + 20, // Layer the face (emotion, face clip, blink) on the sampled pose
  STANCE: base(SystemGroup.POSE) + 22, // Stand the skeletons in what they wear on their feet (feet turned, body lowered)
  FOOT_IK: base(SystemGroup.POSE) + 25, // Plant the feet on the ground under them (legs and pelvis of the local pose)
  SKELETON_POSE: base(SystemGroup.POSE) + 30, // Compose the local pose into world matrices and joint palettes

  SKILL_CAST: base(SystemGroup.SKILLS) + 0, // Report the skill the action just played casts (SkillCastComponent)
  TIME_DILATION: base(SystemGroup.SKILLS) + 1, // Start the time dilations the casts reach; resolve each host's time scale for what advances its clocks
  // The cameras are placed on the frame's final poses before anything is placed on them
  FOLLOW_CAMERA: base(SystemGroup.SKILLS) + 2, // Place follow cameras on their targets' final transforms
  COMBAT_STATES: base(SystemGroup.SKILLS) + 3, // Run the combat states on the casts reported: modes and key changes open and close, before visibility is decided
  SKILL_CAMERA: base(SystemGroup.SKILLS) + 4, // Let a followed character's skill camera take over (or blend back to) the follow camera's view
  SKILL_SPAWNS: base(SystemGroup.SKILLS) + 10, // Spawn, move and retire the entities the cast skill's timeline brings (they cast skills too)
  CAMERA_SHAKE: base(SystemGroup.SKILLS) + 12, // Shake the active camera's view with the impulses the casts set off, the camera placed
  CLIP_EFFECTS: base(SystemGroup.SKILLS) + 20, // Spawn what the playing clip brings, before the sockets place it
  SKILL_EFFECTS: base(SystemGroup.SKILLS) + 30, // Spawn and place what the cast skill's timeline brings
  // Decide state from what the clips wrote this frame (parameters): visibility, toggles
  PARAMETER_VISIBILITY: base(SystemGroup.SKILLS) + 40, // Show and hide the model parts the animation parameters drive (instance visibility)
  SKILL_PARTS: base(SystemGroup.SKILLS) + 50, // Show and hide the model parts the cast's windows switch (instance visibility); after the parameters', so a window wins where both switch a part
  PARAMETER_TOGGLE: base(SystemGroup.SKILLS) + 60, // Show and hide the props the clip's parameters put out and away (their visibility)
  CLIP_VISIBILITY: base(SystemGroup.SKILLS) + 70, // Show and hide what the drivers' clips bring out, after the toggles their drivers may be
  WEATHER_EXPOSURE: base(SystemGroup.SKILLS) + 80, // Wet and dry what the weather reaches
  SOCKETS: base(SystemGroup.SKILLS) + 100, // Place carried entities on their host's composed pose
  WAVES: base(SystemGroup.SKILLS) + 110, // Run the waves on through the ground and the air, throw what rests where a ground wave's front passes, remove those run past their reach; before this frame's impacts set new ones off
  CAST_EFFECTS: base(SystemGroup.SKILLS) + 120, // Lay what the casts do to the world (blasts, impulses, fields, heat) where they center, entities of their own
  VORTICES: base(SystemGroup.SKILLS) + 130, // Age the vortices the blades shed, carry them on the air, remove those gone still; before this frame's loops are shed
  MOTION_EFFECTS: base(SystemGroup.SKILLS) + 140, // Deal what the bodies and blades do to the world (sweeps, the walk's wake) from the frame's final poses
  AIR_WAVES: base(SystemGroup.SKILLS) + 150, // Move the air waves the sweeps threw: slow and widen them, turn them off the ground, hand the air what they lose
  BURSTS: base(SystemGroup.SKILLS) + 160, // Set off the blasts and impulses laid this frame, whatever laid them, and remove them
  SHATTER: base(SystemGroup.SKILLS) + 170, // Break the bodies a blow of this frame was too hard for into loose props, before the props' changes go to the simulation; after the bursts, whose blows it takes
  PROP_ACTIONS: base(SystemGroup.SKILLS) + 180, // Gather what acts on the loose props from the frame's final poses: the wakes' air and what the casts do
  PROP_WORLD: base(SystemGroup.SKILLS) + 190, // Send the frame's prop changes and actions to the prop simulation; draw its latest result
  STRIKE_VIEW: base(SystemGroup.SKILLS) + 200, // Leave the volumes the strikes act on the props with drawn in the world, fading, when asked to
  PROP_EMITTERS: base(SystemGroup.SKILLS) + 210, // Let the weather's props fall (leaves) at the rate the prop simulation just moved on
  FIELD_WELL_VIEW: base(SystemGroup.SKILLS) + 220, // Show where the force fields bring things to rest and how calm it is there, when asked to
  FORCE_FIELD_VIEW: base(SystemGroup.SKILLS) + 230, // Show the sources of the force fields, when asked to
  WAVE_VIEW: base(SystemGroup.SKILLS) + 240, // Show the waves' fronts where they have run to, when asked to
  PROP_LAUNCHERS: base(SystemGroup.SKILLS) + 250, // Throw the launchers' props at the controlled character at the rate the prop simulation just moved on
  VORTEX_VIEW: base(SystemGroup.SKILLS) + 260, // Show the vortices the blades shed where their air turns now, when asked to
  AIR_WAVE_VIEW: base(SystemGroup.SKILLS) + 270, // Show the air waves where they are now, when asked to

  PARTICLES: base(SystemGroup.EFFECTS) + 0, // Simulate particle effects on the frame's final transforms (sockets placed)
  EFFECT_WIND: base(SystemGroup.EFFECTS) + 5, // Run the playing effects' wind motors as winds of the world, where their clips pose them
  EFFECT_MESH: base(SystemGroup.EFFECTS) + 10, // Place and show effect mesh renderers from the frame's simulated effects
  ENTITY_VFX: base(SystemGroup.EFFECTS) + 20, // Evaluate entity render VFX on the frame's final transforms
  LIGHT_GROUPS: base(SystemGroup.EFFECTS) + 30, // Step light group cross-fades into the member lights' weights
  PRECIPITATION_FIELDS: base(SystemGroup.EFFECTS) + 40, // Show as much of the precipitation fields as the weather asks, on its wind
  FLAME_VIEW: base(SystemGroup.EFFECTS) + 45, // Draw the flames standing over the burning props, a volume a fire
  SELECTION_MARKER: base(SystemGroup.EFFECTS) + 50, // Lay the bounds outlines over their targets' bounds as the frame left them

  CLIP_SOUNDS: base(SystemGroup.EFFECTS) + 54, // Ask for the sounds the clips named this frame
  IDLE_TALK: base(SystemGroup.EFFECTS) + 56, // Have those nothing is asked of say something
  SPEECH: base(SystemGroup.EFFECTS) + 60, // Have the speakers answer what their casts and clips give them to say something at
  SOUNDS: base(SystemGroup.EFFECTS) + 70, // Post the sounds the frame asked for where what makes them ended up, heard from the camera; stop those their casts let go of

  CLOTH: base(SystemGroup.GPU_HANDOFF) + 0, // Hand the bone cloth the frame's final pose and transform (simulated on the GPU)
  FACTORY_RENDER: base(SystemGroup.GPU_HANDOFF) + 10, // Turn the factories' layouts and belt items into instance batches

  RENDER: base(SystemGroup.PRESENT), // Final rendering
} as const;

export type SystemPriority = (typeof SystemPriorities)[keyof typeof SystemPriorities];

/**
 * System invoke time gaps in milliseconds
 */
export const SystemInvokeTimeGaps = {
  AI: 500,
  PICKUP: 50,
};
