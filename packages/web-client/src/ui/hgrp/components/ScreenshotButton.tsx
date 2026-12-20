import { IconButton, Tooltip } from '@radix-ui/themes';
import { Camera } from 'lucide-react';
import { hgrpCutsceneTime } from '../../../stages/hgrp/cutscene';
import { captureScreenshot } from '../store';
import { useCutscenes } from './hooks';
import { useMessages } from './messages';

/** The bottom-right corner while a cutscene has the stage: a screenshot of the picture. */
export function ScreenshotButton() {
  const t = useMessages().topBar;
  const id = useCutscenes((state) => state.shown?.row.id);
  if (!id) return null;
  return (
    <div className="hgrp-bottom-corner hgrp-corner-pill hgrp-glass-panel">
      <Tooltip content={t.screenshot}>
        <IconButton
          size="1"
          variant="ghost"
          color="gray"
          onClick={() => void captureScreenshot({ of: `${id}-${hgrpCutsceneTime().toFixed(2)}s` })}
          aria-label={t.screenshotLabel}
        >
          <Camera size={16} />
        </IconButton>
      </Tooltip>
    </div>
  );
}
