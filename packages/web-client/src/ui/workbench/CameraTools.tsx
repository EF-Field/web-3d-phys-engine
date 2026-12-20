import { IconButton, Tooltip } from '@radix-ui/themes';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Focus,
  Lock,
  LockOpen,
  Minimize2,
  RotateCcw,
  ScanFace,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useMessages } from '../hgrp/components/messages';
import { ToggleIconButton } from '../hgrp/components/ToggleIconButton';
import { setUIHidden } from '../visibility';

export interface CameraToolsProps {
  // Folded, the tools leave one button that brings them back
  open: boolean;
  onOpenChange(open: boolean): void;
  onCollapseAll(): void;
  locked: boolean;
  onLockedChange(locked: boolean): void;
  firstPerson: boolean;
  canFirstPerson: boolean;
  onFirstPerson(): void;
  onFrame(): void;
  onFace(): void;
  onReset(): void;
  onScreenshot(): void;
}

/** The top line's tools over the picture: the camera and the screenshot, then the panels. */
export function CameraTools(props: CameraToolsProps) {
  const { open, onOpenChange, locked, firstPerson } = props;
  const t = useMessages().topBar;
  if (!open) {
    return (
      <div className="hgrp-topbar hgrp-glass-panel">
        <ToolButton hint={t.expand} onClick={() => onOpenChange(true)}>
          <ChevronDown size={14} />
        </ToolButton>
      </div>
    );
  }
  return (
    <div className="hgrp-topbar hgrp-glass-panel">
      <div className="hgrp-topbar-group">
        <ToolButton hint={t.frame} label={t.frameLabel} onClick={props.onFrame}>
          <Focus size={14} />
        </ToolButton>
        <ToolButton hint={t.face} label={t.faceLabel} onClick={props.onFace}>
          <ScanFace size={14} />
        </ToolButton>
        <Tooltip content={locked ? t.locked : t.lock}>
          <ToggleIconButton
            size="1"
            pressed={locked}
            onClick={() => props.onLockedChange(!locked)}
            aria-label={t.lockLabel}
          >
            {locked ? <Lock size={14} /> : <LockOpen size={14} />}
          </ToggleIconButton>
        </Tooltip>
        <Tooltip content={t.firstPerson}>
          <ToggleIconButton
            size="1"
            pressed={firstPerson}
            disabled={!props.canFirstPerson}
            onClick={props.onFirstPerson}
            aria-label={t.firstPersonLabel}
          >
            <Eye size={14} />
          </ToggleIconButton>
        </Tooltip>
        <ToolButton hint={t.resetCamera} label={t.resetCameraLabel} onClick={props.onReset}>
          <RotateCcw size={14} />
        </ToolButton>
        <ToolButton hint={t.screenshot} label={t.screenshotLabel} onClick={props.onScreenshot}>
          <Camera size={14} />
        </ToolButton>
      </div>

      <span className="hgrp-divider-v" />

      <div className="hgrp-topbar-group">
        <ToolButton hint={t.collapseAll} onClick={props.onCollapseAll}>
          <Minimize2 size={14} />
        </ToolButton>
        <ToolButton hint={t.hideAll} label={t.hideAllLabel} onClick={() => setUIHidden(true)}>
          <EyeOff size={14} />
        </ToolButton>
        <ToolButton hint={t.collapse} onClick={() => onOpenChange(false)}>
          <ChevronUp size={14} />
        </ToolButton>
      </div>
    </div>
  );
}

function ToolButton({
  hint,
  label = hint,
  onClick,
  children,
}: {
  hint: string;
  label?: string;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={hint}>
      <IconButton
        size="1"
        variant="ghost"
        color="gray"
        onClick={() => onClick()}
        aria-label={label}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
}
