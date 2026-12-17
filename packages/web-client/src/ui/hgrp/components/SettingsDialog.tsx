import { Button, Dialog, IconButton } from '@radix-ui/themes';
import { Camera, Gauge, RotateCcw, UserCog, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { PROP_RATES, type PropRate } from '@ecs/systems/physics/props/protocol';
import type { CAMERA_HANDLING_PARAMS } from '../../camera/handling';
import { PREFERENCES, type PreferenceGroup, resetPreferences, setPreference } from '../preferences';
import {
  FRAME_CAPS,
  type FrameCap,
  PIXEL_RATIOS,
  type PixelRatio,
  resetClipCloth,
  resetDisplayLayout,
  setFpsVisible,
  setFrameCap,
  setPhysicsRate,
  setPixelRatio,
  setSettingsOpen,
} from '../store';
import { BorrowedClothSwitch, OwnClothSwitch } from './ClothFields';
import { SelectField, SwitchField } from './ControlFields';
import { usePreferences, useWorkbench } from './hooks';
import { useMessages } from './messages';
import { ParamFields } from './ParamFields';

type SettingsGroupId = 'display' | 'camera' | 'characters';

const GROUP_ICONS: Record<SettingsGroupId, ReactNode> = {
  display: <Gauge size={14} />,
  camera: <Camera size={14} />,
  characters: <UserCog size={14} />,
};

const GROUPS: readonly SettingsGroupId[] = ['display', 'camera', 'characters'];

/**
 * What the user has the workbench do on every visit, whatever the scene shows: quality and
 * performance, camera handling, how characters behave. What acts on the scene of the moment is
 * the inspector's.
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
        {GROUPS.map((id) => (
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
        <p className="hgrp-settings-intro">{t.intro}</p>
        {group === 'display' && <DisplaySettings />}
        {group === 'camera' && <CameraSettings />}
        {group === 'characters' && <CharacterSettings />}
      </div>
    </div>
  );
}

interface PreferenceFieldsProps {
  group: PreferenceGroup;
  labels: Readonly<Record<string, unknown>>;
  optionLabels?: Readonly<Record<string, string>>;
  fields?: readonly string[];
}

/** The controls of one group of preferences, or of the `fields` of it named. */
function PreferenceFields({ group, ...fields }: PreferenceFieldsProps) {
  const values = usePreferences((state) => state[group]);
  return (
    <ParamFields
      schema={PREFERENCES[group]}
      values={values}
      onChange={(name, value) => setPreference(group, name, value)}
      {...fields}
    />
  );
}

function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="hgrp-settings-group">
      <h3 className="hgrp-settings-group-title">{title}</h3>
      <div className="hgrp-field-list">{children}</div>
    </section>
  );
}

function ResetButton({ onClick }: { onClick: () => void }) {
  const t = useMessages().settings;
  return (
    <div className="hgrp-settings-group">
      <Button size="1" variant="soft" color="gray" onClick={onClick}>
        <RotateCcw size={12} />
        {t.reset}
      </Button>
    </div>
  );
}

const SHARPEN_FIELDS = ['sharpenAmount', 'sharpenRadius', 'sharpenThreshold', 'sharpenTaps'];

function DisplaySettings() {
  const m = useMessages();
  const t = m.performance;
  const layout = useWorkbench((state) => state.layout);
  const image = usePreferences((state) => state.image);
  const ratioLabel = (option: PixelRatio) =>
    option === 0 ? t.pixelRatioDevice(window.devicePixelRatio || 1) : `${option}×`;
  const capLabel = (option: FrameCap) => (option === 0 ? t.capDisplayHint : `${option} FPS`);
  return (
    <>
      <SettingsSection title={m.settings.quality}>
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
        <PreferenceFields
          group="image"
          labels={m.stage}
          optionLabels={{ ...m.settings.antiAliasing, ...m.stage.sharpenTapOptions }}
          // What tunes a filter shows while the filter is on
          fields={[
            'antiAliasing',
            ...(image.antiAliasing.startsWith('taa') ? ['taaBlend'] : []),
            'sharpen',
            ...(image.sharpen ? SHARPEN_FIELDS : []),
          ]}
        />
      </SettingsSection>
      <SettingsSection title={m.settings.performance}>
        <SwitchField
          label={m.settings.performancePanel}
          checked={layout.fpsVisible}
          onCheckedChange={setFpsVisible}
        />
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
        <PreferenceFields group="passes" labels={t.passFields} />
        <p className="hgrp-settings-hint">{t.depthPrepassHint}</p>
      </SettingsSection>
      <ResetButton
        onClick={() => {
          resetDisplayLayout();
          resetPreferences('image');
          resetPreferences('passes');
        }}
      />
    </>
  );
}

function CameraSettings() {
  const m = useMessages();
  const section = (title: string, fields: readonly (keyof typeof CAMERA_HANDLING_PARAMS)[]) => (
    <SettingsSection title={title}>
      <PreferenceFields group="camera" labels={m.camera} fields={fields} />
    </SettingsSection>
  );
  return (
    <>
      {section(m.settings.sensitivity, [
        'rotationSensitivity',
        'zoomSensitivity',
        'panSensitivity',
        'moveSpeed',
      ])}
      {section(m.settings.gestures, ['enableRotation', 'enableZoom', 'enablePan'])}
      {section(m.settings.limits, ['minDistance', 'maxDistance', 'near', 'far'])}
      <ResetButton onClick={() => resetPreferences('camera')} />
    </>
  );
}

function CharacterSettings() {
  const m = useMessages();
  return (
    <>
      <SettingsSection title={m.settings.cloth}>
        <OwnClothSwitch />
        <BorrowedClothSwitch />
        <p className="hgrp-settings-hint">{m.character.clothHint}</p>
      </SettingsSection>
      <SettingsSection title={m.settings.control}>
        <PreferenceFields group="control" labels={m.camera} />
      </SettingsSection>
      <ResetButton
        onClick={() => {
          resetClipCloth();
          resetPreferences('control');
        }}
      />
    </>
  );
}
