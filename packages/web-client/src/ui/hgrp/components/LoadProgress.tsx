import type { HGRPControlLoad } from '../../../stages/hgrp/control';
import { WorkbenchLoad } from '../store';
import { type Messages, useMessages } from './messages';
import { useScenery, useText, useWorkbench } from './hooks';
import { sceneryName } from './sceneryName';
import {
  BootCard,
  LoadCard,
  LoadDetail,
  LoadStack,
  loadFraction,
  loadPhaseText,
  SetLoadCard,
  WardrobeLoadCards,
} from '../../workbench/LoadProgress';

export function useLoads(): readonly WorkbenchLoad[] {
  return useWorkbench((state) => state.loads);
}

function controlLoadText(
  { clips, effects, compiling, ready }: HGRPControlLoad,
  t: Messages['load'],
): string {
  if (ready) return t.controlReady;
  if (compiling) return t.controlCompiling(effects.total);
  return t.controlProgress(clips.done, clips.total, effects.done, effects.total);
}

// Entering control mode: every squad member's clips and skill effects load, then the effects'
// pipelines compile. The bar counts what has arrived; once only compiling is left it sweeps.
function ControlLoadToast({ members }: { members: readonly HGRPControlLoad[] }) {
  const t = useMessages().load;
  const tx = useText();
  const total = members.reduce((sum, m) => sum + m.clips.total + m.effects.total, 0);
  const done = members.reduce((sum, m) => sum + m.clips.done + m.effects.done, 0);
  const arriving = total > 0 && done < total;
  const value = arriving ? done / total : undefined;
  return (
    <LoadCard
      label={t.enteringControl}
      value={value}
      details={
        // One record per squad slot, in slot order
        members.map((member, slot) => (
          <LoadDetail key={slot}>
            {tx(member.name)} · {controlLoadText(member, t)}
          </LoadDetail>
        ))
      }
    />
  );
}

function SceneryLoadCard() {
  const loading = useScenery((state) => state.loading);
  const progress = useScenery((state) => state.progress);
  const scenes = useScenery((state) => state.scenes);
  const { sets } = useMessages().scene;
  if (!loading) return null;
  return <SetLoadCard name={sceneryName(loading, scenes, sets)} progress={progress} />;
}

export function LoadToast() {
  const loads = useLoads();
  const control = useWorkbench((state) => state.controlLoad);
  const characters = useWorkbench((state) => state.characters);
  const t = useMessages().load;
  const tx = useText();
  return (
    <LoadStack>
      <BootCard />
      <SceneryLoadCard />
      {control && <ControlLoadToast members={control} />}
      {loads.map(({ assetId, name, progress }) => (
        <LoadCard
          key={assetId}
          label={t.loading(tx(name))}
          value={loadFraction(progress)}
          details={<LoadDetail>{loadPhaseText(progress, t)}</LoadDetail>}
        />
      ))}
      <WardrobeLoadCards
        nameOf={(id) => {
          const character = characters.find(({ assetId }) => assetId === id);
          return character ? tx(character.name) : id;
        }}
      />
    </LoadStack>
  );
}
