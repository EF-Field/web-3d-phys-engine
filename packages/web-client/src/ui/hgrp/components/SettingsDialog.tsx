import { Dialog, IconButton } from '@radix-ui/themes';
import { Camera, Gauge, House, PersonStanding, Sliders, UserCog, Volume2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { PROP_RATES, type PropRate } from '@ecs/systems/physics/props/protocol';
import type { CAMERA_HANDLING_PARAMS } from '../../camera/handling';
import { PREFERENCES, type PreferenceGroup, resetPreferences, setPreference } from '../preferences';
import {
  hasHGRPCutsceneLevels,
  type HGRPSceneryId,
  openingHGRPScenery,
} from '../../../stages/hgrp/scenery';
import {
  INSPECTOR_TABS,
  resetClipCloth,
  loadSharedBodies,
  resetDisplayLayout,
  selectBodyPart,
  setCutsceneLevels,
  setFpsVisible,
  setInspectorTab,
  setOpeningScenery,
  setPhysicsRate,
  setSettingsOpen,
} from '../store';
import { DisplayFields } from '../../workbench/DisplayFields';
import { MobilePassTimes } from '../../workbench/mobile/MobileShell';
import { BorrowedClothSwitch, OwnClothSwitch } from './ClothFields';
import { ResetButton, SelectField, SwitchField } from '../../workbench/ControlFields';
import {
  byWardrobeGroup,
  wardrobeGroupName,
  wardrobeSlotName,
  wardrobeSourceName,
} from '../wardrobeNames';
import { usePreferences, useScenery, useText, useWorkbench } from './hooks';
import { useMessages } from './messages';
import { ParamFields } from '../../workbench/ParamFields';
import { sceneryName, sceneryOptions } from './sceneryName';

type SettingsGroupId =
  | 'display'
  | 'opening'
  | 'camera'
  | 'characters'
  | 'bodies'
  | 'sound'
  | 'inspector';

const GROUP_ICONS: Record<SettingsGroupId, ReactNode> = {
  display: <Gauge size={14} />,
  opening: <House size={14} />,
  camera: <Camera size={14} />,
  characters: <UserCog size={14} />,
  bodies: <PersonStanding size={14} />,
  sound: <Volume2 size={14} />,
  inspector: <Sliders size={14} />,
};

const GROUPS: readonly SettingsGroupId[] = [
  'display',
  'opening',
  'camera',
  'characters',
  'bodies',
  'sound',
  'inspector',
];
// A phone has no inspector to introduce
const COMPACT_GROUPS = GROUPS.filter((id) => id !== 'inspector');

/**
 * What the user has the workbench do on every visit, whatever the scene shows: quality and
 * performance, camera handling, how characters behave, how loud it is. What acts on the scene of the moment is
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
        <p className="hgrp-settings-intro">{group === 'inspector' ? t.inspectorIntro : t.intro}</p>
        {group === 'display' && <DisplaySettings compact={compact} />}
        {group === 'opening' && <OpeningSettings />}
        {group === 'camera' && <CameraSettings />}
        {group === 'characters' && <CharacterSettings />}
        {group === 'bodies' && <BodySettings />}
        {group === 'sound' && <SoundSettings />}
        {group === 'inspector' && <InspectorGuide />}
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

function ResetGroup({ onClick }: { onClick: () => void }) {
  const t = useMessages().settings;
  return (
    <div className="hgrp-settings-group">
      <ResetButton label={t.reset} onClick={onClick} />
    </div>
  );
}

function DisplaySettings({ compact }: { compact: boolean }) {
  const m = useMessages();
  const t = m.performance;
  const layout = useWorkbench((state) => state.layout);
  return (
    <>
      <SettingsSection title={m.settings.quality}>
        <DisplayFields fields={['pixelRatio']} />
        <p className="hgrp-settings-hint">{t.pixelRatioHint}</p>
      </SettingsSection>
      <SettingsSection title={m.settings.performance}>
        <SwitchField
          label={m.settings.performancePanel}
          checked={layout.fpsVisible}
          onCheckedChange={setFpsVisible}
        />
        {compact && layout.fpsVisible && <MobilePassTimes />}
        <DisplayFields fields={['frameCap', 'effects']} />
        <p className="hgrp-settings-hint">{t.effectsHint}</p>
        <SelectField
          label={t.physicsRate}
          value={String(layout.physicsRate)}
          options={PROP_RATES.map((option) => ({ value: String(option), label: t.hz(option) }))}
          onValueChange={(value) => setPhysicsRate(Number(value) as PropRate)}
        />
        <p className="hgrp-settings-hint">{t.physicsRateHint}</p>
        {hasHGRPCutsceneLevels() && (
          <>
            <SwitchField
              label={m.cutscene.levels}
              checked={layout.cutsceneLevels}
              onCheckedChange={setCutsceneLevels}
            />
            <p className="hgrp-settings-hint">{m.cutscene.levelsHint}</p>
          </>
        )}
        <PreferenceFields group="passes" labels={t.passFields} />
        <p className="hgrp-settings-hint">{t.depthPrepassHint}</p>
      </SettingsSection>
      <ResetGroup
        onClick={() => {
          resetDisplayLayout();
          resetPreferences('display');
          resetPreferences('image');
          resetPreferences('passes');
        }}
      />
    </>
  );
}

// The choice that leaves the opening set to the site: no set is named so
const SITE_SET = '-';

/** What the page shows when it is opened. */
function OpeningSettings() {
  const m = useMessages();
  const t = m.settings;
  const { sets } = m.scene;
  const chosen = useWorkbench((state) => state.layout.openingScenery);
  const scenes = useScenery((state) => state.scenes);
  const options = sceneryOptions(scenes, sets);
  const site = openingHGRPScenery();
  return (
    <SettingsSection title={t.openingScene}>
      <SelectField
        label={m.scene.set}
        // One the asset set no longer has leaves the page on the site's
        value={options.find(({ id }) => id === chosen)?.id ?? SITE_SET}
        options={[
          {
            value: SITE_SET,
            label: t.openingSite(site === 'none' ? sets.none : sceneryName(site, scenes, sets)),
          },
          ...options.map(({ id, label }) => ({ value: id, label })),
        ]}
        onValueChange={(value) =>
          setOpeningScenery(value === SITE_SET ? undefined : (value as HGRPSceneryId | 'none'))
        }
      />
      <p className="hgrp-settings-hint">{t.openingHint}</p>
    </SettingsSection>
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
      <ResetGroup onClick={() => resetPreferences('camera')} />
    </>
  );
}

// A body part's value for the body's own: no item is named so
const BODY_OWN = '-';

/** What the bodies that characters share are where a wearer has nothing on. */
function BodySettings() {
  const t = useMessages().settings;
  const tx = useText();
  const bodies = useWorkbench((state) => state.bodies);
  useEffect(() => void loadSharedBodies(), []);
  if (!bodies) return <p className="hgrp-settings-hint">{t.bodiesLoading}</p>;
  return (
    <>
      <p className="hgrp-settings-hint">{t.bodiesHint}</p>
      {bodies.map((body) => (
        <SettingsSection key={body.id} title={tx(wardrobeSourceName(body.id))}>
          {body.slots.length === 0 && <p className="hgrp-settings-hint">{t.noBodyParts}</p>}
          {body.slots.map(({ slot, part, items }) => (
            <SelectField
              key={slot}
              label={tx(wardrobeSlotName(slot))}
              value={part || BODY_OWN}
              options={[
                { value: BODY_OWN, label: t.bodyOwn },
                ...[...items]
                  .sort((a, b) => byWardrobeGroup(a.source, b.source))
                  .map(({ id, source }) => ({
                    value: id,
                    label: tx(wardrobeSourceName(source)),
                    group: tx(wardrobeGroupName(source)),
                  })),
              ]}
              onValueChange={(item) =>
                void selectBodyPart(body.id, slot, item === BODY_OWN ? '' : item)
              }
            />
          ))}
        </SettingsSection>
      ))}
    </>
  );
}

/** What each tab of the inspector is for; a row opens its tab. */
function InspectorGuide() {
  const m = useMessages();
  return (
    <div className="hgrp-inspector-guide">
      {INSPECTOR_TABS.map((id) => (
        <button
          key={id}
          type="button"
          className="hgrp-inspector-guide-row"
          onClick={() => {
            setSettingsOpen(false);
            setInspectorTab(id);
          }}
        >
          <span className="hgrp-inspector-guide-name">{m.inspector.tabs[id]}</span>
          <span>{m.inspector.about[id]}</span>
        </button>
      ))}
    </div>
  );
}

function SoundSettings() {
  const t = useMessages().settings;
  return (
    <>
      <SettingsSection title={t.volume}>
        <PreferenceFields group="sound" labels={t.volumes} />
      </SettingsSection>
      <ResetGroup onClick={() => resetPreferences('sound')} />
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
      <ResetGroup
        onClick={() => {
          resetClipCloth();
          resetPreferences('control');
        }}
      />
    </>
  );
}
