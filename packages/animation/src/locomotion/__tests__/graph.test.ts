import { describe, expect, it } from 'vitest';
import { compileAnimGraph } from '../../graph/program';
import {
  ACTION_STATES,
  JUMP_PARAM,
  KEY_CAST_PARAMS,
  locomotionGraph,
  MODE_PARAM,
  MODE_STATES,
  type LocomotionSet,
} from '../graph';

const SPEEDS = { walk: 1.5, run: 4, sprint: 6 };

const least: LocomotionSet = {
  idle: 'idle',
  cycles: { walk: 'walk', run: 'run', sprint: 'sprint' },
  starts: {
    walk: [{ clip: 'walk_start', turn: 0 }],
    run: [{ clip: 'run_start', turn: 0 }],
    sprint: [{ clip: 'sprint_start', turn: 0 }],
  },
  stops: { walk: ['walk_stop'], run: [], sprint: [] },
  turns: [],
  pivots: {},
  jumps: { starts: {}, falls: {}, lands: {} },
};

const full: LocomotionSet = {
  ...least,
  starts: {
    ...least.starts,
    walk: [
      { clip: 'walk_start_0', turn: 0 },
      { clip: 'walk_start_90', turn: Math.PI / 2 },
    ],
  },
  stops: { walk: ['walk_stop_l', 'walk_stop_r'], run: ['run_stop_l'], sprint: [] },
  turns: [
    { clip: 'turn_r_90', at: -Math.PI / 2 },
    { clip: 'turn_l_0', at: 0 },
    { clip: 'turn_l_90', at: Math.PI / 2 },
  ],
  pivots: { walk: { l: 'walk_pivot_l', r: 'walk_pivot_r' }, sprint: { l: 'sprint_pivot_l' } },
  jumps: {
    starts: { idle: { l: { clip: 'idle_jump_l', foot: 1 }, r: { clip: 'idle_jump_r', foot: -1 } } },
    falls: { l: 'fall_l', r: 'fall_r' },
    lands: {
      idle: { l: { clip: 'idle_land_l', foot: 1 } },
      run: { r: { clip: 'run_land_r', foot: -1 } },
    },
  },
};

const stateNames = (set: LocomotionSet) => {
  const { graph } = locomotionGraph('test', set, SPEEDS);
  if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
  return Object.keys(graph.root.states);
};

describe('locomotionGraph', () => {
  it('builds a stand, the cycles, the starts and the stops from the least set', () => {
    const { graph, jumps, turns } = locomotionGraph('test', least, SPEEDS);
    expect(jumps).toBe(false);
    expect(turns).toBe(false);
    expect(stateNames(least).sort()).toEqual(
      ['idle', 'move', 'start_walk_0', 'start_run_0', 'start_sprint_0', 'stop_walk'].sort(),
    );
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  it('strafes out of every locomotion state, where the set has the steps', () => {
    const strafe = { left: 'l', right: 'r', back: 'b', rate: 2 };
    const { graph } = locomotionGraph('test', { ...full, strafe }, SPEEDS);
    expect(() => compileAnimGraph(graph)).not.toThrow();
    if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
    const into = graph.root.transitions.filter(({ to }) => to === 'strafe').map(({ from }) => from);
    expect(into).toEqual(expect.arrayContaining(['idle', 'move', 'turn_a', 'stop_run']));
    expect(stateNames(full)).not.toContain('strafe');
  });

  it('adds the turns, pivots and jumps a set has, and compiles', () => {
    const { graph, jumps, turns } = locomotionGraph('test', full, SPEEDS);
    expect(jumps).toBe(true);
    expect(turns).toBe(true);
    expect(stateNames(full)).toEqual(
      expect.arrayContaining([
        'turn_a',
        'turn_b',
        'stop_run',
        'pivot_walk_l',
        'pivot_walk_r',
        'pivot_sprint_l',
        'jump_idle_l',
        'jump_idle_r',
        'fall_l',
        'fall_r',
        'land_idle_l',
        'land_run_r',
      ]),
    );
    expect(stateNames(full)).not.toContain('pivot_sprint_r');
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  const withActions = {
    ...full,
    actions: {
      skills: {
        attack_1: [{ clip: 'hit_1' }],
        attack_2: [{ clip: 'hit_2' }],
        skill: [
          { clip: 'skill_clip', to: 0.5 },
          { clip: 'skill_end', speed: 0.5, blend: 0.1 },
          { clip: 'skill_clip', from: 0.4, to: 0.9 },
        ],
        ultimate: [{ clip: 'ult' }],
        ultimate_2nd: [{ clip: 'ult_2nd' }],
        combo_skill: [
          { clip: 'combo_skill', to: 0.2 },
          { clip: 'combo_skill', from: 0.2 },
        ],
      },
      combo: ['attack_1', 'attack_2'],
      keys: {
        skill: ['skill'],
        ultimate: ['ultimate', 'ultimate_2nd'],
        comboSkill: ['combo_skill'],
      },
      jumps: [{ skill: 'skill', from: [0, 1], to: 2, at: 0.6 }],
      dodge: { forward: 'df', back: 'db' },
      dash: { l: { clip: 'dash_l', foot: -1 }, r: { clip: 'dash_r', foot: 1 } },
    },
  };
  const actionGraph = () => {
    const { graph, actions, combo, continues } = locomotionGraph('test', withActions, SPEEDS);
    if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
    const { transitions } = graph.root;
    return {
      graph,
      actions,
      combo,
      continues,
      states: graph.root.states,
      from: (state: string) => transitions.filter((t) => t.from === state),
      into: (state: string) => transitions.filter((t) => t.to === state).map((t) => t.from),
    };
  };
  const released = { curve: 'BlockTransition', op: '<', value: 0.5 };

  it('falls without a jump from the locomotion only, and lands once down', () => {
    const { from, into } = actionGraph();
    const falling = { param: 'falling', op: '==', value: true };
    const falls = from('idle').filter((t) => t.to === 'fall_l');
    expect(falls.map((t) => t.when)).toEqual([[falling]]);
    expect(into('fall_l')).toEqual(expect.arrayContaining(['idle', 'move', 'land_idle_l']));
    // An action plays on through a fall; a jump still cuts it
    for (const action of ['skill', 'skill_2', 'attack_1', 'dash_l']) {
      expect(into('fall_l')).not.toContain(action);
      expect(from(action).some((t) => t.to.startsWith('jump_'))).toBe(true);
    }
    for (const t of from('fall_l').filter((t) => t.to.startsWith('land_'))) {
      expect(t.when).toContainEqual({ param: 'falling', op: '==', value: false });
    }
  });

  it('enters the attack segment the combo names, and the skill, from the ground', () => {
    const { graph, actions, combo, from, into } = actionGraph();
    expect(actions).toBe(true);
    expect(combo).toEqual([['attack_1'], ['attack_2']]);
    for (const [i, [state]] of combo.entries()) {
      // A skill is cut short by an attack as the locomotion is (how long it holds the player off
      // is the caller's)
      const sources = ['idle', 'move', 'land_idle_l', 'dodge_back', 'dash_l', 'skill', 'skill_2'];
      expect(into(state)).toEqual(expect.arrayContaining(sources));
      expect(into(state)).not.toContain('jump_idle_l');
      expect(into(state)).not.toContain('fall_l');
      for (const t of from('idle').filter((t) => t.to === state)) {
        expect(t.when).toContainEqual({ param: 'combo', op: '==', value: i });
      }
    }
    // A segment is cut short by another once the combo lets it, never re-entered from itself
    expect(into('attack_1')).toContain('attack_2');
    const open = { param: 'comboOpen', op: '==', value: true };
    expect(from('attack_2').find((t) => t.to === 'attack_1')?.when).toContainEqual(open);
    expect(from('idle').find((t) => t.to === 'attack_1')?.when).not.toContainEqual(open);
    expect(from('dash_l').find((t) => t.to === 'attack_1')?.when).not.toContainEqual(open);
    expect(from('skill').find((t) => t.to === 'attack_1')?.when).not.toContainEqual(open);
    expect(into('attack_1')).not.toContain('attack_1');
    expect(into('attack_2')).toContain('attack_1');
    expect(into('skill')).toEqual(expect.arrayContaining(['idle', 'attack_1', 'attack_2']));
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  it('cuts an attack short by anything asked, and lets it end into the cycle or the stand', () => {
    const { from } = actionGraph();
    const out = from('attack_1');
    const to = out.map((t) => t.to);
    for (const target of ['attack_2', 'skill', 'dodge_forward', 'dodge_back', 'jump_idle_l']) {
      const cut = out.find((t) => t.to === target);
      expect(cut, target).toBeDefined();
      expect(cut!.exitTime, target).toBeUndefined();
    }
    // A direction pressed during it moves on at once; held from before, it waits for the end
    const steer = out.find((t) => t.to === 'move' && t.exitTime === undefined);
    expect(steer?.when).toContainEqual({ param: 'steer', op: '==', value: true });
    expect(out.find((t) => t.to === 'move' && t.exitTime === 1)).toBeDefined();
    expect(to.indexOf('dodge_back')).toBeLessThan(to.indexOf('attack_2'));
    // An attack is a stand: the dash is the locomotion's
    expect(to).not.toContain('dash_l');
  });

  it('moves on out of an action through a start when its pace is slow, else into the cycle', () => {
    const { from } = actionGraph();
    const slow = { param: 'pace', op: '<', value: SPEEDS.walk / 2 };
    const steer = { param: 'steer', op: '==', value: true };
    for (const action of ['attack_1', 'skill']) {
      const out = from(action);
      const cut = out.filter(
        (t) => t.exitTime === undefined && t.when?.some((c) => 'param' in c && c.param === 'steer'),
      );
      // Every start of every gait, ahead of the cycle, which takes the cut only at pace
      expect(cut.map((t) => t.to)).toEqual(
        expect.arrayContaining(['start_walk_0', 'start_run_0', 'start_sprint_0', 'move']),
      );
      expect(cut.at(-1)?.to).toBe('move');
      for (const t of cut.slice(0, -1)) {
        expect(t.when).toEqual(expect.arrayContaining([slow, steer]));
        expect(t.inertial).toBe(true);
      }
    }
    const end = from('attack_1').filter((t) => t.exitTime === 1 && t.to !== 'idle');
    expect(end.map((t) => t.to).at(-1)).toBe('move');
    expect(end.slice(0, -1).every((t) => t.to.startsWith('start_'))).toBe(true);
  });

  it('plays an action’s parts in turn, each cut short by a direction, the last ending it', () => {
    const { from, states, continues } = actionGraph();
    expect(continues).toMatchObject({ skill_2: 'skill', skill_3: 'skill' });
    expect(states.skill_2).toEqual({ kind: 'clip', clip: 'skill_end', loop: false, speed: 0.5 });
    expect(from('skill').find((t) => t.to === 'skill_2')).toMatchObject({
      exitTime: 0.5,
      offset: 0,
      duration: 0.1,
    });
    expect(from('skill_2').find((t) => t.to === 'skill_3')).toMatchObject({
      exitTime: 1,
      offset: 0.4,
      duration: 0,
    });
    for (const part of ['skill', 'skill_2', 'skill_3']) {
      const steer = from(part).find((t) => t.to === 'move' && t.exitTime === undefined);
      expect(steer?.when, part).toContainEqual({ param: 'steer', op: '==', value: true });
    }
    expect(from('skill_2').some((t) => t.to === 'idle')).toBe(false);
    expect(from('skill_3').find((t) => t.to === 'idle')?.exitTime).toBe(0.9);
    // Only the action's first state is entered from elsewhere
    expect(from('idle').some((t) => t.to === 'skill_2')).toBe(false);
  });

  it('enters the ultimate from the ground, and lets it and the skill cut each other short', () => {
    const { from, into } = actionGraph();
    expect(into('ultimate')).toEqual(
      expect.arrayContaining(['idle', 'move', 'attack_1', 'skill', 'skill_2', 'dodge_back']),
    );
    const to = from('ultimate').map((t) => t.to);
    expect(to).toEqual(expect.arrayContaining(['move', 'idle', 'dodge_back', 'jump_idle_l']));
    expect(into('skill')).toContain('ultimate');
  });

  it('enters the combo skill from the ground and the other skills, its parts in turn', () => {
    const { from, into, continues } = actionGraph();
    expect(into('combo_skill')).toEqual(
      expect.arrayContaining(['idle', 'move', 'attack_1', 'skill', 'ultimate', 'dodge_back']),
    );
    expect(continues.combo_skill_2).toBe('combo_skill');
    expect(from('combo_skill').find((t) => t.to === 'combo_skill_2')?.offset).toBe(0.2);
    expect(into('ultimate')).toContain('combo_skill_2');
  });

  it('dashes off the foot the locomotion stands on, and enters actions out of a dodge once it stops blocking', () => {
    const { from } = actionGraph();
    const dashes = from('move').filter((t) => t.to.startsWith('dash_'));
    expect(dashes.map((t) => t.to)).toEqual(['dash_l', 'dash_r', 'dash_l']);
    expect(dashes[0].when).toContainEqual({ curve: 'SG_FootMark', op: '<', value: 0 });
    expect(dashes[1].when).toContainEqual({ curve: 'SG_FootMark', op: '>', value: 0 });
    expect(from('move').map((t) => t.to)).not.toContain('dodge_forward');
    for (const dodge of ['dash_l', 'dodge_back']) {
      const out = from(dodge).filter((t) => t.to === 'attack_1' || t.to.startsWith('dodge_'));
      expect(out.length).toBeGreaterThan(0);
      for (const t of out) expect(t.when).toContainEqual(released);
    }
  });

  it('enters the skill a key casts by its cast parameter, never the same skill from itself', () => {
    const { from, into } = actionGraph();
    const first = from('idle').find((t) => t.to === 'ultimate');
    const second = from('idle').find((t) => t.to === 'ultimate_2nd');
    expect(first?.when).toContainEqual({ param: KEY_CAST_PARAMS.ultimate, op: '==', value: 0 });
    expect(second?.when).toContainEqual({ param: KEY_CAST_PARAMS.ultimate, op: '==', value: 1 });
    // The finisher cuts the ultimate short, but neither re-enters itself
    expect(into('ultimate_2nd')).toContain('ultimate');
    expect(into('ultimate')).toContain('ultimate_2nd');
    expect(into('ultimate')).not.toContain('ultimate');
  });

  it('jumps along a skill’s parts on a signal, into a copy of the part played on from there', () => {
    const { from, states, continues } = actionGraph();
    const jumped = ACTION_STATES.jumped('skill', 2);
    for (const part of ['skill', 'skill_2']) {
      expect(from(part).find((t) => t.to === jumped)).toMatchObject({
        when: [{ param: JUMP_PARAM, op: '==', value: 1 }],
        offset: 0.6,
      });
    }
    expect(from('skill_3').some((t) => t.to === jumped)).toBe(false);
    expect(states[jumped]).toEqual(states.skill_3);
    expect(continues[jumped]).toBe('skill');
    expect(from(jumped).find((t) => t.to === 'idle')?.exitTime).toBe(0.9);
  });

  it('plunges on an attack asked in the air, falls in its loop from high up, and ends on landing', () => {
    const set = {
      ...withActions,
      actions: {
        ...withActions.actions,
        skills: { ...withActions.actions.skills, plunge_end: [{ clip: 'plunge_end' }] },
        plunge: {
          skill: 'plunge',
          parts: [{ clip: 'plunge_start' }, { clip: 'plunge_loop', loop: true }],
          end: 'plunge_end',
        },
      },
    };
    const { graph, casts, continues } = locomotionGraph('test', set, SPEEDS);
    if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
    const { transitions, states } = graph.root;
    const into = (state: string) => transitions.filter((t) => t.to === state).map((t) => t.from);
    expect(into('plunge')).toEqual(expect.arrayContaining(['jump_idle_l', 'fall_l', 'fall_r']));
    expect(into('plunge')).not.toContain('idle');
    expect(into('plunge_end')).toEqual(expect.arrayContaining(['plunge', 'plunge_2']));
    const landing = transitions.find((t) => t.from === 'plunge_2' && t.to === 'plunge_end');
    expect(landing?.when).toEqual([
      { param: 'jumping', op: '==', value: false },
      { param: 'falling', op: '==', value: false },
    ]);
    // The loop plays on: it leaves only on landing
    expect(transitions.filter((t) => t.from === 'plunge_2').map((t) => t.to)).toEqual([
      'plunge_end',
    ]);
    expect(states.plunge_2).toMatchObject({ clip: 'plunge_loop', loop: true });
    // The fall's loop follows the start only from high up; from lower the start holds
    const toLoop = transitions.find((t) => t.from === 'plunge' && t.to === 'plunge_2');
    expect(toLoop).toMatchObject({ exitTime: 1, when: [{ param: 'high', op: '==', value: true }] });
    expect(casts.plunge).toEqual(['plunge', 'plunge_2']);
    expect(continues.plunge_2).toBe('plunge');
    // A ground action is not entered from the plunge
    expect(transitions.some((t) => t.from === 'plunge' && t.to === 'skill')).toBe(false);
    // Its landing is a finisher: no attack follows it, while a dodge or a skill still cuts it
    const fromLanding = transitions.filter((t) => t.from === 'plunge_end').map((t) => t.to);
    expect(fromLanding).not.toContain('attack_1');
    expect(fromLanding).toEqual(expect.arrayContaining(['skill', 'dodge_forward', 'idle']));
    expect(transitions.some((t) => t.from === 'skill' && t.to === 'attack_1')).toBe(true);
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  it('gives way to a mode’s stand while it is on, and dodges its way there before the set’s', () => {
    const set: LocomotionSet = {
      ...withActions,
      modes: [{ id: 'float', stand: 'float_loop', dodge: { forward: 'float_f', back: 'float_b' } }],
    };
    const { graph } = locomotionGraph('test', set, SPEEDS);
    if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
    const { transitions } = graph.root;
    const from = (state: string) => transitions.filter((t) => t.from === state);
    const on = { param: MODE_PARAM('float'), op: '==', value: true };
    const stand = MODE_STATES.stand('float');
    expect(graph.params?.[MODE_PARAM('float')]).toEqual({ type: 'bool' });
    for (const state of ['idle', 'move', 'stop_walk']) {
      const into = from(state).find((t) => t.to === stand);
      expect(into?.when).toEqual([on]);
    }
    expect(from(stand).find((t) => t.to === 'idle')?.when).toEqual([{ ...on, value: false }]);
    // The mode's dodges come before the set's, from its stand as from the actions
    for (const state of [stand, 'attack_1']) {
      const dodges = from(state).filter((t) => t.to.includes('dodge') || t.to.startsWith('dash_'));
      expect(dodges.slice(0, 2).map((t) => t.to)).toEqual([
        MODE_STATES.dodge('float', 'back'),
        MODE_STATES.dodge('float', 'forward'),
      ]);
      expect(dodges[0].when).toContainEqual(on);
    }
    expect(from(MODE_STATES.dodge('float', 'forward')).map((t) => t.to)).toContain(stand);
    // No jump takes off from the mode's states
    expect(from(stand).some((t) => t.to.startsWith('jump_'))).toBe(false);
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  it('leans each gait’s cycle into a turn through the set’s leans, in step with the others', () => {
    const { graph } = locomotionGraph(
      'test',
      { ...least, leans: { run: { l: 'run_l', r: 'run_r' }, sprint: { l: 'sprint_l' } } },
      SPEEDS,
    );
    if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
    const move = graph.root.states.move;
    if (move.kind !== 'blend1d') throw new Error('move is not a blend');
    const [, walk, run, sprint] = move.children.map((child) => child.node);
    expect(walk).toEqual({ kind: 'clip', clip: 'walk' });
    expect(run).toEqual({
      kind: 'blend1d',
      param: 'lean',
      children: [
        { at: -1, node: { kind: 'clip', clip: 'run_r' } },
        { at: 0, node: { kind: 'clip', clip: 'run' } },
        { at: 1, node: { kind: 'clip', clip: 'run_l' } },
      ],
    });
    // A gait leaning to one side only stays upright
    expect(sprint).toEqual({ kind: 'clip', clip: 'sprint' });
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  it('slows into a slower gait asked through the set’s slowdowns, in step', () => {
    const set: LocomotionSet = {
      ...full,
      slowdowns: { sprint: ['sprint_to_run_l', 'sprint_to_run_r'], run: ['run_to_walk_l'] },
    };
    const { graph } = locomotionGraph('test', set, SPEEDS);
    if (graph.root.kind !== 'stateMachine') throw new Error('not a state machine');
    const { states, transitions } = graph.root;
    expect(states.slow_sprint).toEqual({
      kind: 'select',
      children: [
        { kind: 'clip', clip: 'sprint_to_run_l', loop: false },
        { kind: 'clip', clip: 'sprint_to_run_r', loop: false },
      ],
    });
    const into = transitions.find((t) => t.from === 'move' && t.to === 'slow_sprint');
    expect(into?.sync).toBe('SG_TimeRef');
    expect(into?.when).toEqual(
      expect.arrayContaining([
        { param: 'gait', op: '<', value: 3 },
        { param: 'slowing', op: '==', value: true },
        { param: 'speed', op: '>=', value: (SPEEDS.run + SPEEDS.sprint) / 2 },
      ]),
    );
    const out = transitions.filter((t) => t.from === 'slow_run');
    // Let go, it stops in the walk; asked the run again, it goes back into the cycle at once
    expect(out.find((t) => t.to === 'stop_walk')).toBeDefined();
    expect(out.find((t) => t.to === 'move' && t.exitTime === undefined)?.when).toContainEqual({
      param: 'gait',
      op: '>=',
      value: 2,
    });
    expect(out.find((t) => t.to === 'move' && t.exitTime !== undefined)?.sync).toBe('SG_TimeRef');
    expect(() => compileAnimGraph(graph)).not.toThrow();
  });

  it('refuses a gait with no start, or a walk with no stop', () => {
    expect(() =>
      locomotionGraph('test', { ...least, starts: { ...least.starts, run: [] } }, SPEEDS),
    ).toThrow(/no run start/);
    expect(() =>
      locomotionGraph('test', { ...least, stops: { walk: [], run: [], sprint: [] } }, SPEEDS),
    ).toThrow(/no walk stop/);
  });
});
