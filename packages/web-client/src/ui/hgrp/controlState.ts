import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import type { AnimParamType } from '@animation/graph/graph';
import type { HGRPClipSource } from '@hgrp/assets/sources';
import { hgrpControlled, onHGRPControlChange } from '../../stages/hgrp/control';
import { frameSampleStore } from './frameSample';
import { isFirstPerson } from './store';

/** The controlled character's locomotion state machine as it plays this frame. */
export interface ControlStateView {
  states: readonly string[];
  current: string;
  // Seconds the current state has played
  elapsed: number;
  // The crossfade into the current state (see AnimMachineView.fading)
  fading: { from: string | undefined; progress: number } | undefined;
  // The clip the current state plays (its heaviest), by its label in the clip index
  clip: string | undefined;
  clipTime: number;
  // The clip played by hand over the locomotion, by its label
  played: string | undefined;
  // The camera sees from the character's eyes
  firstPerson: boolean;
  params: readonly { name: string; type: AnimParamType; value: number }[];
}

// A pool's labels by clip name, built once per pool: the view is read every frame
const labelsByPool = new WeakMap<readonly HGRPClipSource[], Map<string, string>>();
function clipLabels(pool: readonly HGRPClipSource[]): Map<string, string> {
  let labels = labelsByPool.get(pool);
  if (!labels) {
    labels = new Map(pool.map((clip) => [clip.name, clip.browse.label]));
    labelsByPool.set(pool, labels);
  }
  return labels;
}

function read(): ControlStateView | undefined {
  const controlled = hgrpControlled();
  const anim = controlled?.character.entity?.tryGetComponent(AnimGraphComponent);
  const machine = anim?.graph?.machine;
  if (!controlled || !anim?.graph || !machine) return undefined;
  const graph = anim.graph;
  const clipName = anim.current?.clip.name;
  return {
    states: machine.states,
    current: machine.current,
    elapsed: machine.elapsed,
    fading: machine.fading,
    clip: clipName && clipLabels(controlled.character.source.clips).get(clipName),
    clipTime: anim.current?.time ?? 0,
    played:
      anim.over &&
      anim.pick &&
      (clipLabels(controlled.character.source.clips).get(anim.pick.clip) ?? anim.pick.clip),
    firstPerson: isFirstPerson(),
    params: [...graph.program.params].map(([name, { type }]) => ({
      name,
      type,
      value: graph.get(name),
    })),
  };
}

// Ten samples a second: the panel is read by eye. The controlled character's components come
// and go as control changes hands, between samples
export const controlState = frameSampleStore(read, {
  intervalMs: 100,
  wakeOn: onHGRPControlChange,
});
