import { useState } from 'react';
import { EntityInspector } from '../../inspector/EntityInspector';
import { getStageDebugOptions } from '../store';
import { getWorkbenchWorld } from '../../workbench/world';
import { LazyAccordion, SectionDefinition } from '../../workbench/ControlFields';
import { DebugViewFields } from './DebugViewFields';
import { useMessages } from './messages';

/** What a developer looks into: the shading's debug views and the world's entities. */
export function DebugTab() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const m = useMessages();
  const t = m.stage;
  const { sceneSettings } = getStageDebugOptions();
  const world = getWorkbenchWorld();
  const sections: SectionDefinition[] = [
    {
      id: 'debug-view',
      title: t.debugView,
      defaultOpen: true,
      badge:
        sceneSettings.debugView.view !== 'off' ||
        sceneSettings.debugView.slot >= 0 ||
        sceneSettings.debugView.term !== 0
          ? t.active
          : undefined,
      render: () => <DebugViewFields onChange={bump} />,
    },
    {
      id: 'entities',
      title: m.scene.entities,
      render: () => world && <EntityInspector world={world} text={m.scene} />,
    },
  ];

  return <LazyAccordion sections={sections} />;
}
