import { Button, Text } from '@radix-ui/themes';
import { RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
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
} from '../store';
import {
  ColorField,
  LazyAccordion,
  SectionDefinition,
  SelectField,
  SliderField,
  SwitchField,
} from './ControlFields';
import { hgrpGatedLayers } from '@hgrp/render/material/shadingState';
import { gameText } from '../../i18n/text';
import { CharacterLightFields, LightRigFields, lightRigBadge } from './LightRigFields';
import { ParamFields } from './ParamFields';
import { useMessages } from './messages';
import {
  type MaterialSection,
  MaterialList,
  OverrideActions,
  PlacementFields,
  SubjectBadge,
} from '../../workbench/CharacterFields';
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
  const m = useMessages();
  const t = m.character;
  const tx = useText();

  const materials = useMemo(() => collectHGRPMaterials(character.assetId), [character.assetId]);
  const pristine = useMemo(
    () => ensureCharacterBaseline(character, materials),
    [character, materials],
  );
  const gatedLayers = useMemo(() => hgrpGatedLayers(materials), [materials]);

  const tunableMaterials = materials.filter((material) => {
    const initial = hgrpMaterialTunables(material);
    return initial.floats.length > 0 || initial.colors.length > 0;
  });

  const materialSections: MaterialSection[] = tunableMaterials.map((material) => ({
    id: material.materialKey,
    name: material.materialName,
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
    ...(character.lights > 0
      ? [
          {
            id: `${character.assetId}:lights`,
            title: m.stage.characterLights,
            render: () => <CharacterLightFields character={character} />,
          },
        ]
      : []),
    {
      id: `${character.assetId}:transform`,
      title: t.placement,
      render: () => (
        <PlacementFields
          placement={{
            offset: [character.offset.x, character.offset.y, character.offset.z],
            rotation: [character.rotation.x, character.rotation.y, character.rotation.z],
            scale: character.scale,
          }}
          onChange={({ offset, rotation, scale }) => {
            if (offset) [character.offset.x, character.offset.y, character.offset.z] = offset;
            if (rotation) {
              [character.rotation.x, character.rotation.y, character.rotation.z] = rotation;
            }
            if (scale !== undefined) character.scale = scale;
            applyHGRPPlacement(character);
            bump();
          }}
          onReset={() => {
            resetHGRPPlacement(character);
            bump();
          }}
        >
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
        </PlacementFields>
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
          <OverrideActions
            onSave={() => {
              saveCharacterOverrides(character, materials);
              bump();
            }}
            onExport={() => exportCharacterOverrides(character, materials)}
            onImport={() => importCharacterOverrides(materials, bump)}
            onReset={() => {
              resetCharacterOverrides(character, materials, pristine);
              bump();
            }}
          />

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

          <MaterialList materials={materialSections} />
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
  const messages = useMessages();
  const t = messages.character;
  const tx = useText();
  const loadedCharacters = hgrpStage.characters.filter((c) => Boolean(c.entity));

  if (loadedCharacters.length === 0) {
    return <div className="hgrp-readout-pill">{t.none}</div>;
  }

  const characterSections: SectionDefinition[] = loadedCharacters.map((character) => {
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
  const sections: SectionDefinition[] = [
    {
      id: 'light-rig',
      title: messages.stage.lightRigShared,
      badge: lightRigBadge(),
      render: () => <LightRigFields />,
    },
    ...characterSections,
  ];

  return (
    <div className="hgrp-section-stack">
      {subjectName && <SubjectBadge name={tx(subjectName)} />}
      <LazyAccordion sections={sections} />
    </div>
  );
}
