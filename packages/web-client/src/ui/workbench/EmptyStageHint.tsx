import { Button } from '@radix-ui/themes';
import { ArrowLeft, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMessages } from '../hgrp/components/messages';
import { useBooting } from './LoadProgress';

// The stage opens empty; until a character is on stage (or on its way), the middle of the
// screen says where they come from. It blocks nothing: the roster it points at stays usable.
export function EmptyStageHint({
  rosterOpen,
  onOpenRoster,
  extra,
}: {
  rosterOpen: boolean;
  onOpenRoster(): void;
  // Under the roster button (another way onto the stage)
  extra?: ReactNode;
}) {
  const t = useMessages().emptyStage;
  if (useBooting()) return null;
  return (
    <div className="hgrp-empty-stage" role="status">
      <div className="hgrp-empty-stage-card hgrp-glass-panel">
        <Users size={22} />
        <div className="hgrp-empty-stage-title">{t.title}</div>
        <div className="hgrp-empty-stage-text">
          {rosterOpen ? (
            <>
              <ArrowLeft size={12} /> {t.rosterOpen}
            </>
          ) : (
            t.rosterClosed
          )}
        </div>
        {!rosterOpen && (
          <Button size="2" variant="soft" onClick={onOpenRoster}>
            <Users size={14} /> {t.openRoster}
          </Button>
        )}
        {extra}
      </div>
    </div>
  );
}
