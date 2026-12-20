import { IconButton, Tooltip } from '@radix-ui/themes';
import { X } from 'lucide-react';
import { closeCutscene } from '../cutscene';
import { useMessages } from './messages';

/** The top-right corner while a cutscene has the stage, or is being loaded to take it: out of it. */
export function CutsceneClose() {
  const t = useMessages().cutscene;
  return (
    <div className="hgrp-site-corner hgrp-corner-pill hgrp-glass-panel">
      <Tooltip content={t.skip}>
        <IconButton
          size="2"
          variant="ghost"
          color="gray"
          onClick={closeCutscene}
          aria-label={t.skip}
        >
          <X size={18} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
