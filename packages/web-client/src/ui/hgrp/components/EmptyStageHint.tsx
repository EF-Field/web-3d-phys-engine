import { Button } from '@radix-ui/themes';
import { Clapperboard } from 'lucide-react';
import { EmptyStageHint as Hint } from '../../workbench/EmptyStageHint';
import { openRoster } from '../store';
import { useMessages } from './messages';
import { useCutscenes, useWorkbench } from './hooks';

export function EmptyStageHint() {
  const staged = useWorkbench((state) =>
    state.characters.some((character) => character.onStage || character.loading),
  );
  const rosterOpen = useWorkbench((state) => state.layout.rosterOpen);
  const choosingCutscene = useWorkbench(
    ({ layout }) => layout.rosterOpen && layout.rosterTab === 'cutscenes',
  );
  const hasCutscenes = useCutscenes((state) => state.list.length > 0);
  const t = useMessages().emptyStage;
  if (staged || choosingCutscene) {
    return null;
  }
  return (
    <Hint
      rosterOpen={rosterOpen}
      onOpenRoster={() => openRoster('characters')}
      extra={
        hasCutscenes && (
          <Button size="2" variant="soft" color="gray" onClick={() => openRoster('cutscenes')}>
            <Clapperboard size={14} /> {t.openCutscenes}
          </Button>
        )
      }
    />
  );
}
