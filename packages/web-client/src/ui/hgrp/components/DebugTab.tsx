import { useEffect, useRef, useState } from 'react';
import { getStageDebugOptions, getWorkbenchWorld } from '../store';
import { LazyAccordion, SectionDefinition } from './ControlFields';
import { DebugViewFields } from './DebugViewFields';
import { useMessages } from './messages';

function EmbeddedEntityTab() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const world = getWorkbenchWorld();
    const container = hostRef.current;
    if (!world || !container) return;
    // The tweakpane-based tab loads on first expand, so the workbench bundle carries none of
    // tweakpane until someone opens this section
    let disposed = false;
    let dispose = () => {};
    let frame = 0;
    void import('../../entityTab').then(({ createEntityTab }) => {
      const tab = createEntityTab(world);
      if (disposed) return;
      // The section is mounted only while expanded, so its lifetime is the "visible" window
      // the DebugTab contract asks the host to drive ticks in
      const ticks: (() => void)[] = [];
      dispose = tab.mount(container, (tick) => ticks.push(tick));
      if (ticks.length > 0) {
        frame = requestAnimationFrame(function drive() {
          for (const tick of ticks) tick();
          frame = requestAnimationFrame(drive);
        });
      }
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      dispose();
      container.replaceChildren();
    };
  }, []);

  return <div ref={hostRef} className="hgrp-tweakpane-host" />;
}

/** What a developer looks into: the shading's debug views and the world's entities. */
export function DebugTab() {
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const m = useMessages();
  const t = m.stage;
  const { sceneSettings } = getStageDebugOptions();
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
      render: () => <EmbeddedEntityTab />,
    },
  ];

  return <LazyAccordion sections={sections} />;
}
