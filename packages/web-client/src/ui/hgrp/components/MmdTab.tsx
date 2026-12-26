import { Button } from '@radix-ui/themes';
import { Clapperboard, FileUp } from 'lucide-react';
import { useRef, useState } from 'react';
import type { HGRPMmdBakeSettings, HGRPMmdMotion } from '@hgrp/prefabs/mmdMotion';
import { openEditor } from '../editor';
import { playSubjectMmdMotion } from '../store';
import {
  LazyAccordion,
  SectionDefinition,
  SliderField,
  SwitchField,
} from '../../workbench/ControlFields';
import { useEditor, useWorkbench } from './hooks';
import { useMessages } from './messages';

// The last load outlives the tab, which unmounts whenever another tab is shown; its file is kept
// to bake again when a setting changes
let lastMotion: { file: File; motion: HGRPMmdMotion } | undefined;

// Soft IK's softness when on (share of the leg's length)
const SOFT_IK = 0.02;

export function MmdTab() {
  const subjectName = useWorkbench((state) => state.subjectName);
  const editing = useEditor((state) => state.open);
  const [motion, setMotion] = useState(lastMotion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [smoothing, setSmoothing] = useState(motion?.motion.settings.smoothing ?? 0);
  const input = useRef<HTMLInputElement>(null);
  const t = useMessages().mmd;

  const load = async (file: File | undefined, settings?: HGRPMmdBakeSettings) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      lastMotion = { file, motion: await playSubjectMmdMotion(file, settings) };
      setMotion(lastMotion);
      setSmoothing(lastMotion.motion.settings.smoothing);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const sections: SectionDefinition[] = [
    {
      id: 'motion',
      title: t.motion,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <div className="hgrp-readout-pill">{subjectName ? t.hint : t.noSubject}</div>
          <div className="hgrp-action-grid">
            <Button
              size="1"
              variant="soft"
              disabled={!subjectName || busy || editing}
              onClick={() => input.current?.click()}
            >
              <FileUp size={12} />
              {busy ? t.loading : t.loadVmd}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="gray"
              disabled={!subjectName || editing}
              title={t.editorHint}
              onClick={() => void openEditor()}
            >
              <Clapperboard size={12} />
              {t.openEditor}
            </Button>
          </div>
          <input
            ref={input}
            type="file"
            accept=".vmd"
            hidden
            onChange={(event) => {
              void load(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          {motion && (
            <>
              <div className="hgrp-readout-pill">{t.playing(motion.file.name)}</div>
              <div className="hgrp-readout-pill">
                {t.stats(
                  motion.motion.duration.toFixed(2),
                  motion.motion.frames,
                  motion.motion.bakeMs.toFixed(0),
                )}
              </div>
              {motion.motion.unplayed.length > 0 && (
                <div className="hgrp-readout-pill" title={motion.motion.unplayed.join(' ')}>
                  {t.unplayed(motion.motion.unplayed.length)}
                </div>
              )}
            </>
          )}
          {error && <div className="hgrp-readout-pill">{error}</div>}
        </div>
      ),
    },
    {
      id: 'fit',
      title: t.fit,
      defaultOpen: true,
      render: () => {
        if (!motion) return <div className="hgrp-readout-pill">{t.fitEmpty}</div>;
        const settings = motion.motion.settings;
        const rebake = (next: Partial<HGRPMmdBakeSettings>) =>
          void load(motion.file, { ...settings, ...next });
        return (
          <div className="hgrp-field-list">
            <SwitchField
              label={t.softIk}
              checked={settings.softIk > 0}
              onCheckedChange={(on) => rebake({ softIk: on ? SOFT_IK : 0 })}
            />
            <SliderField
              label={t.smoothing}
              value={smoothing}
              min={0}
              max={3}
              step={0.5}
              onChange={setSmoothing}
              onCommit={(value) => rebake({ smoothing: value })}
            />
            <div className="hgrp-readout-pill">{t.fitHint}</div>
            <div
              className="hgrp-readout-pill"
              title={motion.motion.jumps.map((jump) => `${jump.frame}: ${jump.bone}`).join('\n')}
            >
              {motion.motion.jumps.length > 0
                ? t.jumps(motion.motion.jumps.map((jump) => jump.frame).join(', '))
                : t.noJumps}
            </div>
          </div>
        );
      },
    },
  ];

  return (
    <div className="hgrp-section-stack">
      <LazyAccordion sections={sections} />
    </div>
  );
}
