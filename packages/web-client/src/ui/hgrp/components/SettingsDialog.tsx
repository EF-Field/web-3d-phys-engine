import { Button, Dialog, IconButton } from '@radix-ui/themes';
import { Bug, Camera, Gauge, Monitor, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { HGRP_PASS_PARAMS } from '@hgrp/render/settings';
import { PROP_RATES, type PropRate } from '@ecs/systems/physics/props/protocol';
import { setLocale } from '../../i18n/locale';
import { LOCALES, type Locale } from '../../i18n/text';
import {
  FRAME_CAPS,
  type FrameCap,
  getStageDebugOptions,
  PIXEL_RATIOS,
  type PixelRatio,
  setAboutOpen,
  setFpsVisible,
  setFrameCap,
  setPhysicsRate,
  setPixelRatio,
  setSettingsOpen,
  setShortcutsOpen,
} from '../store';
import { CameraSettings } from './CameraSettings';
import { SelectField, SwitchField } from './ControlFields';
import { DebugViewFields } from './DebugViewFields';
import { useLocale, useWorkbench } from './hooks';
import { useMessages } from './messages';
import { ParamFields } from './ParamFields';

type SettingsGroupId = 'display' | 'camera' | 'interface' | 'debug';

const GROUP_ICONS: Record<SettingsGroupId, ReactNode> = {
  display: <Gauge size={14} />,
  camera: <Camera size={14} />,
  interface: <Monitor size={14} />,
  debug: <Bug size={14} />,
};

const GROUPS: readonly SettingsGroupId[] = ['display', 'camera', 'interface', 'debug'];
// A phone has no keyboard and no use for the shading debug views
const COMPACT_GROUPS: readonly SettingsGroupId[] = ['display', 'camera', 'interface'];

/**
 * How the workbench draws and answers, apart from what the scene shows: quality and
 * performance, camera handling, the interface, the debug views.
 */
export function SettingsDialog() {
  const open = useWorkbench((state) => state.settingsOpen);
  const t = useMessages().settings;
  return (
    <Dialog.Root open={open} onOpenChange={setSettingsOpen}>
      <Dialog.Content className="hgrp-settings" maxWidth="640px" aria-describedby={undefined}>
        <div className="hgrp-settings-header">
          <Dialog.Title size="3" mb="0">
            {t.title}
          </Dialog.Title>
          <Dialog.Close>
            <IconButton size="1" variant="ghost" color="gray" aria-label={t.close}>
              <X size={14} />
            </IconButton>
          </Dialog.Close>
        </div>
        <SettingsBody />
      </Dialog.Content>
    </Dialog.Root>
  );
}

/**
 * The groups and the chosen group's fields. The dialog lays them side by side; `compact` (a
 * phone's sheet) puts the groups in a row above.
 */
export function SettingsBody({ compact = false }: { compact?: boolean }) {
  const [group, setGroup] = useState<SettingsGroupId>('display');
  const t = useMessages().settings;
  return (
    <div className={`hgrp-settings-body${compact ? ' hgrp-settings-body--compact' : ''}`}>
      <nav className="hgrp-settings-nav" aria-label={t.title}>
        {(compact ? COMPACT_GROUPS : GROUPS).map((id) => (
          <button
            key={id}
            type="button"
            className={`hgrp-settings-nav-item${id === group ? ' is-active' : ''}`}
            onClick={() => setGroup(id)}
          >
            {GROUP_ICONS[id]}
            <span>{t.groups[id]}</span>
          </button>
        ))}
      </nav>
      <div className="hgrp-settings-content">
        {group === 'display' && <DisplaySettings />}
        {group === 'camera' && <CameraSettings />}
        {group === 'interface' && <InterfaceSettings compact={compact} />}
        {group === 'debug' && (
          <section className="hgrp-settings-group">
            <DebugViewFields />
          </section>
        )}
      </div>
    </div>
  );
}

function DisplaySettings() {
  const m = useMessages();
  const t = m.performance;
  const layout = useWorkbench((state) => state.layout);
  const [, setTick] = useState(0);
  const { hgrpRenderSettings } = getStageDebugOptions();
  const ratioLabel = (option: PixelRatio) =>
    option === 0 ? t.pixelRatioDevice(window.devicePixelRatio || 1) : `${option}×`;
  const capLabel = (option: FrameCap) => (option === 0 ? t.capDisplayHint : `${option} FPS`);
  return (
    <>
      <section className="hgrp-settings-group">
        <h3 className="hgrp-settings-group-title">{m.settings.quality}</h3>
        <div className="hgrp-field-list">
          <SelectField
            label={t.pixelRatio}
            value={String(layout.pixelRatio)}
            options={PIXEL_RATIOS.map((option) => ({
              value: String(option),
              label: ratioLabel(option),
            }))}
            onValueChange={(value) => setPixelRatio(Number(value) as PixelRatio)}
          />
          <p className="hgrp-settings-hint">{t.pixelRatioHint}</p>
          <SelectField
            label={t.cap}
            value={String(layout.frameCap)}
            options={FRAME_CAPS.map((option) => ({
              value: String(option),
              label: capLabel(option),
            }))}
            onValueChange={(value) => setFrameCap(Number(value) as FrameCap)}
          />
          <SelectField
            label={t.physicsRate}
            value={String(layout.physicsRate)}
            options={PROP_RATES.map((option) => ({ value: String(option), label: t.hz(option) }))}
            onValueChange={(value) => setPhysicsRate(Number(value) as PropRate)}
          />
          <p className="hgrp-settings-hint">{t.physicsRateHint}</p>
          <ParamFields
            schema={HGRP_PASS_PARAMS}
            values={hgrpRenderSettings}
            labels={t.passFields}
            onChange={(name, value) => {
              Object.assign(hgrpRenderSettings, { [name]: value });
              setTick((n) => n + 1);
            }}
          />
          <p className="hgrp-settings-hint">{t.depthPrepassHint}</p>
        </div>
      </section>
      <section className="hgrp-settings-group">
        <h3 className="hgrp-settings-group-title">{m.settings.readouts}</h3>
        <div className="hgrp-field-list">
          <SwitchField
            label={m.settings.performancePanel}
            checked={layout.fpsVisible}
            onCheckedChange={setFpsVisible}
          />
        </div>
      </section>
    </>
  );
}

function InterfaceSettings({ compact }: { compact: boolean }) {
  const m = useMessages();
  const locale = useLocale();
  return (
    <section className="hgrp-settings-group">
      <div className="hgrp-field-list">
        <SelectField
          label={m.common.language}
          value={locale}
          options={LOCALES.map(({ id, label }) => ({ value: id, label }))}
          onValueChange={(value) => setLocale(value as Locale)}
        />
        <div className="hgrp-action-grid">
          {!compact && (
            <Button
              size="1"
              variant="soft"
              onClick={() => {
                setSettingsOpen(false);
                setShortcutsOpen(true);
              }}
            >
              {m.corner.shortcutsLabel}
            </Button>
          )}
          <Button
            size="1"
            variant="soft"
            onClick={() => {
              setSettingsOpen(false);
              setAboutOpen(true);
            }}
          >
            {m.corner.aboutLabel}
          </Button>
        </div>
      </div>
    </section>
  );
}
