import { World } from '@ecs/core/ecs/World';
import { Button } from '@radix-ui/themes';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { DEFAULT_SPAWN_CONFIG, SpawnableType, spawnEntity } from '../game/entityFactory';
import type { DebugTab } from './debugPanel';
import {
  ColorField,
  floatToHex,
  hexToRgb,
  SelectField,
  SliderField,
} from './hgrp/components/ControlFields';

const TYPES: SpawnableType[] = ['cube', 'sphere', 'cylinder', 'cone', 'torus', 'capsule'];

// The tab unmounts whenever it goes off screen, so what the user dialled in lives here
const config = { ...DEFAULT_SPAWN_CONFIG };

export function createSpawnTab(world: World): DebugTab {
  return { id: 'spawn', label: 'Create', render: () => <SpawnFields world={world} /> };
}

function SpawnFields({ world }: { world: World }) {
  const [, setTick] = useState(0);
  const set = <K extends keyof typeof config>(key: K, value: (typeof config)[K]) => {
    config[key] = value;
    setTick((n) => n + 1);
  };
  return (
    <div className="hgrp-field-list">
      <SelectField
        label="type"
        value={config.type}
        options={TYPES.map((type) => ({ value: type, label: type }))}
        onValueChange={(value) => set('type', value as SpawnableType)}
      />
      <ColorField
        label="color"
        value={hexToRgb(config.color)}
        onChange={(rgb) => set('color', floatToHex(rgb))}
      />
      <SliderField
        label="scale"
        value={config.scale}
        min={0.1}
        max={5}
        step={0.1}
        onChange={(value) => set('scale', value)}
      />
      <SliderField
        label="metallic"
        value={config.metallic}
        min={0}
        max={1}
        step={0.05}
        onChange={(value) => set('metallic', value)}
      />
      <SliderField
        label="roughness"
        value={config.roughness}
        min={0}
        max={1}
        step={0.05}
        onChange={(value) => set('roughness', value)}
      />
      <Button size="1" variant="soft" onClick={() => spawnEntity(world, { ...config })}>
        <Plus size={12} />
        Spawn
      </Button>
    </div>
  );
}
