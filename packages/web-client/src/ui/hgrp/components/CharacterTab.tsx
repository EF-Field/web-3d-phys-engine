import { Badge, Button, Text, TextField } from '@radix-ui/themes';
import { Download, RotateCcw, Save, Search, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  hgrpCharacterName,
  hgrpContent,
  HGRPStageCharacter,
} from '../../../stages/hgrp/characters';
import {
  resetCharacterPhysics,
  setCharacterGain,
  setCharacterPhysique,
} from '../../../stages/hgrp/physics';
import { EntityBlackboardComponent } from '@ecs/components/combat/EntityBlackboardComponent';
import { resolveGLTFModel } from '@ecs/systems/animation/skeletonModel';
import { hgrpHasPotentialEffects } from '@hgrp/prefabs/displayEffects';
import { hgrpWeaponsFor } from '@hgrp/prefabs/weapon';
import {
  HGRP_GAIN_PARAMS,
  HGRP_PHYSIQUE_PARAMS,
  type HGRPGain,
  hgrpGain,
  type HGRPPhysique,
  hgrpPhysique,
} from '@hgrp/physique/physique';
import {
  applyHGRPPlacement,
  collectHGRPMaterials,
  ensureCharacterBaseline,
  exportCharacterOverrides,
  hasMaterialOverrides,
  hgrpMaterialTunables,
  hgrpRefreshPermutation,
  hgrpStage,
  importCharacterOverrides,
  notifyInspectorChange,
  resetCharacterOverrides,
  resetHGRPPlacement,
  saveCharacterOverrides,
  selectCharacterWeapon,
  setCharacterMaxPotential,
  setCharacterWeaponRefined,
  setHGRPWeaponVisible,
  setBorrowedClipCloth,
  setOwnClipCloth,
} from '../store';
import {
  ColorField,
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
  Vec3Field,
} from './ControlFields';
import { hgrpGatedLayers } from '@hgrp/render/material/shadingState';
import { gameText } from '../../i18n/text';
import { ParamFields } from './ParamFields';
import { useMessages } from './messages';
import { useText, useWorkbench } from './hooks';

// The character blackboard values the user switches, where a character holds them: values its
// skills branch on that come from stats the asset set does not carry
const BLACKBOARD_SWITCHES = { EntityBB_wisd_greater_will: 'wisdGreaterWill' } as const;

interface CharacterInspectorProps {
  character: HGRPStageCharacter;
}

function CharacterInspector({ character }: CharacterInspectorProps) {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const [materialFilter, setMaterialFilter] = useState('');
  const m = useMessages();
  const t = m.character;
  const tx = useText();

  const materials = useMemo(() => collectHGRPMaterials(character.assetId), [character.assetId]);
  const pristine = useMemo(
    () => ensureCharacterBaseline(character, materials),
    [character, materials],
  );
  const gatedLayers = useMemo(() => hgrpGatedLayers(materials), [materials]);

  const normalizedFilter = materialFilter.trim().toLowerCase();
  const visibleMaterials = materials.filter((material) => {
    const initial = hgrpMaterialTunables(material);
    if (initial.floats.length === 0 && initial.colors.length === 0) return false;
    if (!normalizedFilter) return true;
    return material.materialName.toLowerCase().includes(normalizedFilter);
  });

  const materialSections: SectionDefinition[] = visibleMaterials.map((material) => ({
    id: material.materialKey,
    title: `${material.materialName} · ${material.variant.replace('CharacterNPR', 'NPR')}`,
    render: () => {
      const { floats: allFloats, colors: colorDefs } = hgrpMaterialTunables(material);
      const gateDefs = allFloats.filter((def) => def.gate);
      const floatDefs = allFloats.filter((def) => !def.gate);

      return (
        <div className="hgrp-field-list">
          {gateDefs.map((def) => {
            const checked = (material.floats[def.key] ?? def.default) >= 0.5;
            return (
              <SwitchField
                key={def.key}
                label={def.key.slice(1)}
                checked={checked}
                onCheckedChange={(next) => {
                  material.floats[def.key] = next ? 1 : 0;
                  hgrpRefreshPermutation(material);
                  bump();
                }}
              />
            );
          })}

          {floatDefs.map((def) => (
            <SliderField
              key={def.key}
              label={def.key.slice(1)}
              value={material.floats[def.key] ?? def.default}
              min={def.min}
              max={def.max}
              step={def.step}
              onChange={(next) => {
                material.floats[def.key] = next;
                bump();
              }}
            />
          ))}

          {colorDefs.map((def) => (
            <ColorField
              key={def.key}
              label={def.key.slice(1)}
              value={material.colors[def.key] ?? def.default}
              hasAlpha
              onChange={(next) => {
                material.colors[def.key] = [next[0], next[1], next[2], next[3] ?? 1];
                bump();
              }}
            />
          ))}
        </div>
      );
    },
  }));

  const subSections: SectionDefinition[] = [
    {
      id: `${character.assetId}:transform`,
      title: t.placement,
      render: () => (
        <div className="hgrp-field-list">
          {character.weapon && (
            <SwitchField
              label={t.showWeapon}
              checked={character.weaponVisible}
              onCheckedChange={(next) => {
                setHGRPWeaponVisible(character, next);
                notifyInspectorChange();
                bump();
              }}
            />
          )}
          {character.weapon && (
            <SelectField
              label={t.weapon(character.weapon.type)}
              value={character.weapon.id ?? ''}
              options={hgrpWeaponsFor(hgrpContent(), character).map((weapon) => {
                const name = `${'★'.repeat(weapon.rarity)} ${tx(gameText(weapon.name))}`;
                return {
                  value: weapon.id,
                  label:
                    weapon.id === character.weapon?.signatureId
                      ? t.signature(name)
                      : weapon.id === character.weapon?.defaultId
                        ? t.defaultWeapon(name)
                        : name,
                };
              })}
              onValueChange={(next) => {
                void selectCharacterWeapon(character, next).then(bump);
              }}
            />
          )}
          {Object.entries(BLACKBOARD_SWITCHES).map(([key, label]) => {
            const board = character.entity?.tryGetComponent(EntityBlackboardComponent);
            const value = board?.values.get(key);
            if (!board || value === undefined) return null;
            return (
              <SwitchField
                key={key}
                label={t[label]}
                checked={value >= 0.5}
                onCheckedChange={(next) => {
                  board.values.set(key, next ? 1 : 0);
                  bump();
                }}
              />
            );
          })}
          {character.weapon &&
            hgrpContent().weapons.find((weapon) => weapon.id === character.weapon?.id)?.refined && (
              <SwitchField
                label={t.maxRefinement}
                checked={character.weapon.refined}
                onCheckedChange={(next) => {
                  void setCharacterWeaponRefined(character, next).then(bump);
                }}
              />
            )}
          <Vec3Field
            label={t.offset}
            value={[character.offset.x, character.offset.y, character.offset.z]}
            step={0.05}
            onChange={([x, y, z]) => {
              character.offset.x = x;
              character.offset.y = y;
              character.offset.z = z;
              applyHGRPPlacement(character);
              bump();
            }}
          />
          <Vec3Field
            label={t.rotation}
            value={[character.rotation.x, character.rotation.y, character.rotation.z]}
            min={-180}
            max={180}
            step={1}
            onChange={([x, y, z]) => {
              character.rotation.x = x;
              character.rotation.y = y;
              character.rotation.z = z;
              applyHGRPPlacement(character);
              bump();
            }}
          />
          <SliderField
            label={t.scale}
            value={character.scale}
            min={0.1}
            max={10}
            step={0.05}
            onChange={(next) => {
              character.scale = next;
              applyHGRPPlacement(character);
              bump();
            }}
          />
          <div className="hgrp-action-grid">
            <Button
              size="1"
              variant="soft"
              color="gray"
              onClick={() => {
                resetHGRPPlacement(character);
                bump();
              }}
            >
              <RotateCcw size={12} />
              {t.resetPlacement}
            </Button>
          </div>
        </div>
      ),
    },
    {
      id: `${character.assetId}:physics`,
      title: t.physics,
      badge:
        Object.keys(character.physiqueOverrides).length +
          Object.keys(character.gainOverrides).length >
        0
          ? t.overrides
          : undefined,
      render: () => (
        <div className="hgrp-section-stack">
          {character.entity && resolveGLTFModel(character.entity)?.cloth && (
            <>
              <OwnClothSwitch />
              <ClothSwitch />
            </>
          )}
          <Text size="1" color="gray">
            {t.physique}
          </Text>
          <div className="hgrp-field-list">
            <ParamFields
              schema={HGRP_PHYSIQUE_PARAMS}
              values={hgrpPhysique(character)}
              labels={t.physiqueFields}
              onChange={(name, value) => {
                setCharacterPhysique(character, name as keyof HGRPPhysique, value as number);
                bump();
              }}
            />
          </div>
          <Text size="1" color="gray">
            {t.gain}
          </Text>
          <div className="hgrp-field-list">
            <ParamFields
              schema={HGRP_GAIN_PARAMS}
              values={hgrpGain(character)}
              labels={t.gainFields}
              onChange={(name, value) => {
                setCharacterGain(character, name as keyof HGRPGain, value as number);
                bump();
              }}
            />
          </div>
          <Button
            size="1"
            variant="soft"
            color="gray"
            onClick={() => {
              resetCharacterPhysics(character);
              bump();
            }}
          >
            <RotateCcw size={12} />
            {t.resetPhysics}
          </Button>
        </div>
      ),
    },
  ];

  if (materials.length > 0) {
    subSections.push({
      id: `${character.assetId}:materials`,
      title: t.materials(materials.length),
      badge: hasMaterialOverrides(pristine, materials) ? t.overrides : undefined,
      defaultOpen: true,
      render: () => (
        <div className="hgrp-section-stack">
          <div className="hgrp-action-grid">
            <Button
              size="1"
              variant="soft"
              onClick={() => {
                saveCharacterOverrides(character, materials);
                bump();
              }}
            >
              <Save size={12} />
              {m.common.save}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="gray"
              onClick={() => exportCharacterOverrides(character, materials)}
            >
              <Download size={12} />
              {m.common.export}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="gray"
              onClick={() => importCharacterOverrides(materials, bump)}
            >
              <Upload size={12} />
              {m.common.import}
            </Button>
            <Button
              size="1"
              variant="soft"
              color="red"
              onClick={() => {
                resetCharacterOverrides(character, materials, pristine);
                bump();
              }}
            >
              <RotateCcw size={12} />
              {m.common.reset}
            </Button>
          </div>

          {(gatedLayers.some(([flag]) => flag === 'maxPotential') ||
            hgrpHasPotentialEffects(character)) && (
            <SwitchField
              label={t.maxPotential}
              checked={character.maxPotential}
              onCheckedChange={(next) => {
                void setCharacterMaxPotential(character, next).then(bump);
              }}
            />
          )}
          {gatedLayers
            .filter(([flag]) => flag !== 'maxPotential')
            .map(([flag, layers]) => (
              <SwitchField
                key={flag}
                label={t.layer(flag)}
                checked={layers.every((layer) => layer.enabled)}
                onCheckedChange={(next) => {
                  for (const layer of layers) layer.enabled = next;
                  bump();
                }}
              />
            ))}

          <TextField.Root
            size="1"
            placeholder={t.filterMaterials}
            value={materialFilter}
            onChange={(event) => setMaterialFilter(event.target.value)}
          >
            <TextField.Slot>
              <Search size={12} />
            </TextField.Slot>
          </TextField.Root>

          <LazyAccordion sections={materialSections} />
        </div>
      ),
    });
  }

  return <LazyAccordion sections={subSections} />;
}

export function CharacterTab() {
  const subjectId = useWorkbench((state) => state.subjectId);
  const subjectName = useWorkbench((state) => state.subjectName);
  // Subscribed for re-renders only: the tab reads the stage and the materials directly
  useWorkbench((state) => state.characters);
  useWorkbench((state) => state.materialEdits);
  const t = useMessages().character;
  const tx = useText();
  const loadedCharacters = hgrpStage.characters.filter((c) => Boolean(c.entity));

  if (loadedCharacters.length === 0) {
    return <div className="hgrp-readout-pill">{t.none}</div>;
  }

  const sections: SectionDefinition[] = loadedCharacters.map((character) => {
    const materials = collectHGRPMaterials(character.assetId);
    const pristine = ensureCharacterBaseline(character, materials);
    const modified = hasMaterialOverrides(pristine, materials);
    const isFocused = character.assetId === subjectId;
    return {
      id: character.assetId,
      title: tx(hgrpCharacterName(character)),
      badge: modified ? t.overrides : isFocused ? t.focused : undefined,
      defaultOpen: isFocused || loadedCharacters.length === 1,
      render: () => <CharacterInspector character={character} />,
    };
  });

  return (
    <div className="hgrp-section-stack">
      {subjectName && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="hgrp-field-label-muted">{t.activeSubject}</span>
          <Badge size="1" color="amber" variant="soft">
            {tx(subjectName)}
          </Badge>
        </div>
      )}
      <LazyAccordion sections={sections} />
    </div>
  );
}

function OwnClothSwitch() {
  const on = useWorkbench((state) => state.layout.clothOwnClips);
  const t = useMessages().character;
  return <SwitchField label={t.ownCloth} checked={on} onCheckedChange={setOwnClipCloth} />;
}

export function ClothSwitch({ hint = true }: { hint?: boolean }) {
  const on = useWorkbench((state) => state.layout.clothBorrowedClips);
  const t = useMessages().character;
  return (
    <>
      <SwitchField label={t.cloth} checked={on} onCheckedChange={setBorrowedClipCloth} />
      {hint && (
        <Text size="1" color="gray">
          {t.clothHint}
        </Text>
      )}
    </>
  );
}
