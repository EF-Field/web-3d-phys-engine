import { Button, Dialog, Flex, TextField } from '@radix-ui/themes';
import { Download, Save, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import {
  deleteSavedLook,
  exportCurrentLook,
  resetLookSection,
  getStageDebugOptions,
  importLookFile,
  saveCurrentLook,
  selectLookPreset,
} from '../store';
import {
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
} from '../../workbench/ControlFields';
import { useMessages } from './messages';
import { useText, useWorkbench } from './hooks';
import { createHGRPRenderSettings } from '@hgrp/render/settings';
import {
  BloomFields,
  ImageFilterFields,
  LightingFields,
  PostFields,
} from '../../workbench/sceneFields';

/** The picture: the look presets, and the light and the post chain a look is made of. */
export function StageTab() {
  const looks = useWorkbench((state) => state.looks);
  const activeLookId = useWorkbench((state) => state.activeLookId);
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const m = useMessages();
  const t = m.stage;
  const tx = useText();
  const [lookName, setLookName] = useState(t.defaultLookName);

  const { hgrpRenderSettings } = getStageDebugOptions();
  const currentLook = looks.find((entry) => entry.id === activeLookId);
  const canDelete = Boolean(currentLook && !currentLook.builtin);

  const sections: SectionDefinition[] = [
    {
      id: 'look',
      title: t.looks,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-field-list">
          <SelectField
            label={t.preset}
            value={activeLookId}
            options={looks.map((preset) => ({
              value: preset.id,
              label: preset.builtin ? tx(preset.label) : m.common.savedLook(tx(preset.label)),
            }))}
            onValueChange={(id) => {
              selectLookPreset(id);
              bump();
            }}
          />
          <div className="hgrp-action-grid">
            <Button size="1" variant="soft" onClick={() => setSaveDialogOpen(true)}>
              <Save size={12} />
              {m.common.saveAs}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="red"
              disabled={!canDelete}
              onClick={() => {
                if (!currentLook) return;
                deleteSavedLook(currentLook.id);
                bump();
              }}
            >
              <Trash2 size={12} />
              {m.common.delete}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={exportCurrentLook}>
              <Download size={12} />
              {m.common.export}
            </Button>
            <Button size="1" variant="soft" color="gray" onClick={importLookFile}>
              <Upload size={12} />
              {m.common.import}
            </Button>
          </div>
        </div>
      ),
    },
    {
      id: 'lighting',
      title: t.lighting,
      defaultOpen: true,
      render: () => (
        <LightingFields
          onChange={bump}
          onReset={() => {
            resetLookSection('lighting');
            // No look holds it: the family's own default
            hgrpRenderSettings.hairOverBrowOpacity = createHGRPRenderSettings().hairOverBrowOpacity;
            bump();
          }}
        >
          <SliderField
            label={t.bangsOverBrows}
            value={hgrpRenderSettings.hairOverBrowOpacity}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => {
              hgrpRenderSettings.hairOverBrowOpacity = v;
              bump();
            }}
          />
        </LightingFields>
      ),
    },
    {
      id: 'post',
      title: t.post,
      render: () => (
        <PostFields
          onChange={bump}
          onReset={() => {
            resetLookSection('grading');
            bump();
          }}
        />
      ),
    },
    {
      // Preferences, not parts of the look: they stay as the looks change
      id: 'image-filters',
      title: t.imageFilters,
      render: () => <ImageFilterFields />,
    },
    {
      id: 'bloom',
      title: t.bloom,
      render: () => (
        <BloomFields
          onChange={bump}
          onReset={() => {
            resetLookSection('bloom');
            bump();
          }}
        />
      ),
    },
  ];

  return (
    <div className="hgrp-section-stack">
      <LazyAccordion sections={sections} />

      <Dialog.Root open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <Dialog.Content maxWidth="360px">
          <Dialog.Title>{t.saveLook}</Dialog.Title>
          <Dialog.Description size="2" mb="3">
            {t.saveLookDescription}
          </Dialog.Description>
          <TextField.Root
            value={lookName}
            placeholder={t.lookName}
            onChange={(event) => setLookName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && lookName.trim()) {
                saveCurrentLook(lookName);
                setSaveDialogOpen(false);
              }
            }}
          />
          <Flex gap="2" mt="4" justify="end">
            <Dialog.Close>
              <Button variant="soft" color="gray">
                {m.common.cancel}
              </Button>
            </Dialog.Close>
            <Button
              onClick={() => {
                saveCurrentLook(lookName);
                setSaveDialogOpen(false);
              }}
            >
              {m.common.save}
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </div>
  );
}
