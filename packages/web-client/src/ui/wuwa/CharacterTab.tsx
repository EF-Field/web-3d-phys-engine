import type { WuwaMaterialDescriptor } from '@wuwa/render/material/descriptor';
import { useState } from 'react';
import { useStore } from 'zustand';
import { type WuwaControls, wuwaStage } from '../../stages/wuwa';
import { wuwaCharacterName } from '../../stages/wuwa/manifest';
import {
  ColorField,
  LazyAccordion,
  NumberField,
  type SectionDefinition,
  SwitchField,
} from '../workbench/ControlFields';
import { useText } from '../hgrp/components/hooks';
import { useMessages } from '../hgrp/components/messages';
import {
  type CharacterPartGroup,
  type MaterialSection,
  MaterialList,
  OverrideActions,
  type Placement,
  PlacementFields,
  PartToggles,
  SubjectBadge,
} from '../workbench/CharacterFields';
import { MaterialSwaps } from './MaterialSwaps';
import { Wardrobe } from './Wardrobe';
import {
  countWuwaMaterialEdit,
  ensureWuwaBaseline,
  exportWuwaMaterials,
  importWuwaMaterials,
  resetWuwaMaterials,
  saveWuwaMaterials,
  wuwaDrawnMaterials,
  wuwaMaterialDiffers,
  wuwaMaterialEdits,
  wuwaMaterialTunables,
  wuwaOutlineTunables,
  type WuwaTunable,
} from './materials';

/** Where a character stands on stage, as the stage moves it. */
export interface WuwaPlacementSource {
  placement(id: string): Placement | undefined;
  setPlacement(id: string, change: Partial<Placement>): void;
  resetPlacement(id: string): void;
}

/** What the stage hands the character tab beyond its controls; absent, the section waits. */
export interface WuwaCharacterSlots {
  placement?: WuwaPlacementSource;
}

const TEXT = {
  wardrobe: { zh: '衣柜', en: 'Wardrobe' },
  swaps: { zh: '换材质', en: 'Material swaps' },
  placement: { zh: '摆放', en: 'Placement' },
  parts: { zh: '部件与挂件', en: 'Parts & attachments' },
  ownParts: { zh: '部件', en: 'Parts' },
  attachments: { zh: '挂件', en: 'Attachments' },
  required: { zh: '不可隐藏', en: 'always shown' },
  inHand: { zh: '武器拿在手上（关：收在背上）', en: 'Weapon in hand (off: sheathed)' },
  attachmentStatus: {
    idle: { zh: '未加载', en: 'not loaded' },
    loading: { zh: '加载中', en: 'loading' },
    failed: { zh: '加载失败', en: 'failed' },
  },
  // The semantic parts of a model cut into parts (preset.json `parts[].id`); any other id is
  // shown as it is
  partNames: {
    hair: { zh: '头发', en: 'Hair' },
    bangs: { zh: '刘海', en: 'Bangs' },
    hair_ornaments: { zh: '发饰', en: 'Hair ornaments' },
    headwear: { zh: '头饰 / 帽子', en: 'Headwear' },
    face: { zh: '脸', en: 'Face' },
    skin: { zh: '皮肤', en: 'Skin' },
    body: { zh: '身体', en: 'Body' },
    nails_up: { zh: '手指甲', en: 'Fingernails' },
    nails_down: { zh: '脚趾甲', en: 'Toenails' },
    undertop: { zh: '打底上衣', en: 'Undertop' },
    undershorts: { zh: '打底短裤', en: 'Undershorts' },
    top: { zh: '上衣', en: 'Top' },
    bottoms: { zh: '下装', en: 'Bottoms' },
    skirt: { zh: '裙子', en: 'Skirt' },
    underlayer: { zh: '内层', en: 'Underlayer' },
    sleeves: { zh: '袖子', en: 'Sleeves' },
    gloves: { zh: '手套', en: 'Gloves' },
    cape: { zh: '披风', en: 'Cape' },
    neckwear: { zh: '颈饰', en: 'Neckwear' },
    ribbons: { zh: '飘带', en: 'Ribbons' },
    accessories: { zh: '饰品', en: 'Accessories' },
    leg_accessory: { zh: '腿饰', en: 'Leg accessory' },
    stockings: { zh: '袜子', en: 'Stockings' },
    shoes: { zh: '鞋', en: 'Shoes' },
    mark: { zh: '声痕', en: 'Mark' },
  } as Record<string, { zh: string; en: string }>,
  none: { zh: '这个角色没有可显隐的部件', en: 'This character has nothing to show or hide' },
  pending: { zh: '舞台还没有接入', en: 'Not wired into the stage yet' },
  outline: { zh: '描边', en: 'Outline' },
};

interface CharacterTabProps {
  controls: WuwaControls;
  slots?: WuwaCharacterSlots;
}

/** Every character on stage: its looks, where it stands, its parts, its materials. */
export function CharacterTab({ controls, slots = {} }: CharacterTabProps) {
  const onStage = useStore(wuwaStage, (s) => s.onStage);
  const focused = useStore(wuwaStage, (s) => s.focused);
  const characters = useStore(wuwaStage, (s) => s.characters);
  // Subscribed for re-renders only: the tab reads the stage and the materials directly
  useStore(wuwaStage, (s) => s.swaps);
  useStore(wuwaMaterialEdits, (s) => s.edits);
  const m = useMessages();
  const t = m.character;
  if (onStage.length === 0) return <div className="hgrp-readout-pill">{t.none}</div>;
  const nameOf = (id: string) => {
    const entry = characters.find((character) => character.id === id);
    return entry ? wuwaCharacterName(entry) : id;
  };

  const sections: SectionDefinition[] = onStage.map((id) => {
    const materials = wuwaDrawnMaterials(controls.world, id);
    ensureWuwaBaseline(id, materials);
    const modified = materials.some(wuwaMaterialDiffers);
    return {
      id,
      title: nameOf(id),
      badge: modified ? t.overrides : id === focused ? t.focused : undefined,
      defaultOpen: id === focused || onStage.length === 1,
      render: () => (
        <CharacterInspector id={id} controls={controls} slots={slots} materials={materials} />
      ),
    };
  });

  return (
    <div className="hgrp-section-stack">
      {focused && <SubjectBadge name={nameOf(focused)} />}
      <LazyAccordion sections={sections} />
    </div>
  );
}

interface CharacterInspectorProps {
  id: string;
  controls: WuwaControls;
  slots: WuwaCharacterSlots;
  materials: readonly WuwaMaterialDescriptor[];
}

function CharacterInspector({ id, controls, slots, materials }: CharacterInspectorProps) {
  const m = useMessages();
  const t = m.character;
  const tx = useText();
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const pending = <div className="hgrp-readout-pill">{tx(TEXT.pending)}</div>;
  const placement = slots.placement?.placement(id);
  const partRows = useStore(wuwaStage, (s) => s.parts[id]);
  const attachmentRows = useStore(wuwaStage, (s) => s.attachments[id]);
  const partName = (part: string) => (TEXT.partNames[part] ? tx(TEXT.partNames[part]) : part);
  const partGroups: CharacterPartGroup[] = [
    {
      id: 'parts',
      title: tx(TEXT.ownParts),
      parts: (partRows ?? []).map((row) => ({
        id: row.id,
        label: row.hideable ? partName(row.id) : `${partName(row.id)} (${tx(TEXT.required)})`,
        visible: row.visible,
        locked: !row.hideable,
      })),
    },
    {
      id: 'attachments',
      title: tx(TEXT.attachments),
      parts: (attachmentRows ?? []).map((row) => ({
        id: row.id,
        label:
          row.status === 'ready'
            ? `${row.mesh} · ${row.kind}`
            : `${row.mesh} · ${row.kind} (${tx(TEXT.attachmentStatus[row.status])})`,
        visible: row.visible,
        locked: row.status === 'loading',
      })),
    },
    {
      id: 'inHand',
      title: tx(TEXT.inHand),
      parts: (attachmentRows ?? []).flatMap((row) =>
        row.sheathed === undefined
          ? []
          : [{ id: row.id, label: row.mesh, visible: !row.sheathed, locked: !row.visible }],
      ),
    },
  ].filter((group) => group.parts.length > 0);

  const materialSections: MaterialSection[] = materials.map((material) => ({
    id: material.materialKey,
    name: material.materialName,
    title: `${material.materialName} · ${material.variant}`,
    badge: wuwaMaterialDiffers(material) ? t.overrides : undefined,
    render: () => <MaterialFields material={material} />,
  }));

  const dressed = useStore(wuwaStage, (s) => id in s.wardrobes);
  const sections: SectionDefinition[] = [
    ...(dressed
      ? [
          {
            id: `${id}:wardrobe`,
            title: tx(TEXT.wardrobe),
            defaultOpen: true,
            render: () => <Wardrobe id={id} controls={controls} slotName={partName} />,
          },
        ]
      : []),
    {
      id: `${id}:swaps`,
      title: tx(TEXT.swaps),
      render: () => <MaterialSwaps id={id} controls={controls} />,
    },
    {
      id: `${id}:placement`,
      title: tx(TEXT.placement),
      render: () =>
        placement && slots.placement ? (
          <PlacementFields
            placement={placement}
            onChange={(change) => {
              slots.placement?.setPlacement(id, change);
              bump();
            }}
            onReset={() => {
              slots.placement?.resetPlacement(id);
              bump();
            }}
          />
        ) : (
          pending
        ),
    },
    {
      id: `${id}:parts`,
      title: tx(TEXT.parts),
      render: () =>
        partGroups.length > 0 ? (
          <PartToggles
            groups={partGroups}
            onToggle={(group, part, visible) => {
              if (group === 'parts') controls.setPartVisible(id, part, visible);
              else if (group === 'inHand') controls.setAttachmentSheathed(id, part, !visible);
              else controls.setAttachmentVisible(id, part, visible);
            }}
          />
        ) : (
          <div className="hgrp-readout-pill">{tx(TEXT.none)}</div>
        ),
    },
  ];
  if (materials.length > 0) {
    sections.push({
      id: `${id}:materials`,
      title: t.materials(materials.length),
      badge: materials.some(wuwaMaterialDiffers) ? t.overrides : undefined,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-section-stack">
          <OverrideActions
            onSave={() => saveWuwaMaterials(id, materials)}
            onExport={() => exportWuwaMaterials(id, materials)}
            onImport={() => importWuwaMaterials(materials)}
            onReset={() => resetWuwaMaterials(id, materials)}
          />
          <MaterialList materials={materialSections} />
        </div>
      ),
    });
  }
  return <LazyAccordion sections={sections} />;
}

function MaterialFields({ material }: { material: WuwaMaterialDescriptor }) {
  const tx = useText();
  const outline = material.outline;
  const outlineTunables = wuwaOutlineTunables(material);
  return (
    <div className="hgrp-section-stack">
      <TunableFields tunables={wuwaMaterialTunables(material)} values={material.params} />
      {outline && outlineTunables.length > 0 && (
        <>
          <span className="hgrp-field-label-muted">
            {tx(TEXT.outline)} · {outline.materialName}
          </span>
          <TunableFields tunables={outlineTunables} values={outline.params} />
        </>
      )}
    </div>
  );
}

interface TunableFieldsProps {
  tunables: readonly WuwaTunable[];
  // The block's values, written in place: the binder packs them on the next frame
  values: Record<string, number | readonly number[]>;
}

function TunableFields({ tunables, values }: TunableFieldsProps) {
  const set = (field: string, value: number | readonly number[]) => {
    values[field] = value;
    countWuwaMaterialEdit();
  };
  return (
    <div className="hgrp-field-list">
      {tunables.map(({ field, label, kind }) => {
        const value = values[field];
        switch (kind) {
          case 'switch':
            return (
              <SwitchField
                key={field}
                label={label}
                checked={(value as number) >= 0.5}
                onCheckedChange={(next) => set(field, next ? 1 : 0)}
              />
            );
          case 'scalar':
            return (
              <NumberField
                key={field}
                label={label}
                value={value as number}
                onChange={(next) => set(field, next)}
              />
            );
          case 'color': {
            const color = value as readonly number[];
            return (
              <ColorField
                key={field}
                label={label}
                value={color}
                hasAlpha
                onChange={(next) => set(field, [next[0], next[1], next[2], next[3] ?? 1])}
              />
            );
          }
        }
      })}
    </div>
  );
}
