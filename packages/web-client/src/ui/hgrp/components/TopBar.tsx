import { ToggleIconButton } from './ToggleIconButton';
import { Badge, IconButton, Select, Tooltip } from '@radix-ui/themes';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Compass,
  Eye,
  EyeOff,
  Focus,
  Lock,
  LockOpen,
  Minimize2,
  RotateCcw,
  ScanFace,
  Sun,
} from 'lucide-react';
import { useState } from 'react';
import {
  applyCameraView,
  captureScreenshot,
  collapseAllPanels,
  faceCameraSubject,
  frameCameraSubject,
  setCameraLocked,
  hideWorkbenchUI,
  resetCameraView,
  selectLookPreset,
  setTopBarOpen,
  toggleFirstPerson,
} from '../store';
import { CAMERA_VIEW_PRESETS } from '../../camera/views';
import { useMessages } from './messages';
import { useFirstPerson, useText, useWorkbench } from './hooks';

export function TopBar() {
  const [viewKey, setViewKey] = useState<string>('');
  const open = useWorkbench((state) => state.layout.topBarOpen);
  const subjectName = useWorkbench((state) => state.subjectName);
  const hasSubject = useWorkbench((state) => state.subjectLabel !== '');
  const looks = useWorkbench((state) => state.looks);
  const activeLookId = useWorkbench((state) => state.activeLookId);
  const cameraLocked = useWorkbench((state) => state.cameraLocked);
  const firstPerson = useFirstPerson();
  const m = useMessages();
  const t = m.topBar;
  const tx = useText();

  if (!open) {
    return (
      <div className="hgrp-topbar-wrap">
        <Tooltip content={t.expand}>
          <button
            type="button"
            className="hgrp-topbar-collapsed hgrp-glass-panel"
            onClick={() => setTopBarOpen(true)}
            aria-label={t.expand}
          >
            <span className="hgrp-brand-dot" />
            <span className="hgrp-brand">{subjectName ? tx(subjectName) : 'HGRP'}</span>
            <ChevronDown size={13} style={{ opacity: 0.7 }} />
          </button>
        </Tooltip>
      </div>
    );
  }

  return (
    <header className="hgrp-topbar-wrap">
      <div className="hgrp-topbar hgrp-glass-panel">
        <div className="hgrp-topbar-group">
          <span className="hgrp-brand-dot" />
          <Badge size="1" color={hasSubject ? 'amber' : 'gray'} variant="soft">
            {subjectName ? tx(subjectName) : t.stage}
          </Badge>
        </div>

        <span className="hgrp-divider-v" />

        <div className="hgrp-topbar-group">
          <Tooltip content={t.lookPreset}>
            <span className="hgrp-select-prefix">
              <Sun size={13} />
            </span>
          </Tooltip>
          <Select.Root size="1" value={activeLookId} onValueChange={selectLookPreset}>
            <Select.Trigger variant="ghost" />
            <Select.Content position="popper">
              {looks.map((look) => (
                <Select.Item key={look.id} value={look.id}>
                  {look.builtin ? tx(look.label) : m.common.savedLook(tx(look.label))}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </div>

        <div className="hgrp-topbar-group">
          <Tooltip content={t.viewPreset}>
            <span className="hgrp-select-prefix">
              <Compass size={13} />
            </span>
          </Tooltip>
          <Select.Root
            size="1"
            value={viewKey}
            onValueChange={(value) => {
              applyCameraView(value);
              setViewKey('');
            }}
          >
            <Select.Trigger variant="ghost" placeholder={t.viewPlaceholder} />
            <Select.Content position="popper">
              {CAMERA_VIEW_PRESETS.map((view) => (
                <Select.Item key={view.id} value={view.id}>
                  {view.key ? `${tx(view.label)} (${view.key})` : tx(view.label)}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </div>

        <span className="hgrp-divider-v" />

        <div className="hgrp-topbar-group">
          <Tooltip content={t.frame}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={frameCameraSubject}
              aria-label={t.frameLabel}
            >
              <Focus size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t.face}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={faceCameraSubject}
              aria-label={t.faceLabel}
            >
              <ScanFace size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content={cameraLocked ? t.locked : t.lock}>
            <ToggleIconButton
              size="1"
              pressed={cameraLocked}
              onClick={() => setCameraLocked(!cameraLocked)}
              aria-label={t.lockLabel}
            >
              {cameraLocked ? <Lock size={14} /> : <LockOpen size={14} />}
            </ToggleIconButton>
          </Tooltip>
          <Tooltip content={t.firstPerson}>
            <ToggleIconButton
              size="1"
              pressed={firstPerson}
              disabled={!hasSubject}
              onClick={toggleFirstPerson}
              aria-label={t.firstPersonLabel}
            >
              <Eye size={14} />
            </ToggleIconButton>
          </Tooltip>
          <Tooltip content={t.resetCamera}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={resetCameraView}
              aria-label={t.resetCameraLabel}
            >
              <RotateCcw size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t.screenshot}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={() => captureScreenshot()}
              aria-label={t.screenshotLabel}
            >
              <Camera size={14} />
            </IconButton>
          </Tooltip>
        </div>

        <span className="hgrp-divider-v" />

        <div className="hgrp-topbar-group">
          <Tooltip content={t.collapseAll}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={collapseAllPanels}
              aria-label={t.collapseAll}
            >
              <Minimize2 size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t.hideAll}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={hideWorkbenchUI}
              aria-label={t.hideAllLabel}
            >
              <EyeOff size={14} />
            </IconButton>
          </Tooltip>
          <Tooltip content={t.collapse}>
            <IconButton
              size="1"
              variant="ghost"
              color="gray"
              onClick={() => setTopBarOpen(false)}
              aria-label={t.collapse}
            >
              <ChevronUp size={14} />
            </IconButton>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
