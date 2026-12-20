import '@radix-ui/themes/styles.css';
import { IconButton, Tabs, Theme } from '@radix-ui/themes';
import { Bug, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import './debug/debug.css';
import { draggable } from './draggable';
import './hgrp/styles/controls.css';
import './hgrp/styles/tokens.css';
import './hgrp/styles/workbench.css';
import { registerShortcut } from './shortcuts';

// Tabs contributed to the single debug panel (toggled with P). A stage registers whatever
// belongs to it, so nothing renders for content the running stage may not even have loaded.
//
// Only the visible tab is rendered, and only while the panel is open: a tab's component mounts
// when it is shown and unmounts when it is left. What must outlive that (values the user dialled
// in) lives in module scope, never in the component; live readouts re-render with useFrameTick,
// which stops with the unmount.
export interface DebugTab {
  id: string;
  label: string;
  render: () => ReactNode;
}

// Registering the first tab is what brings the panel into existence: the shell has no content
// of its own, and whoever owns content (a stage) is the only one who knows it exists. Ordering
// therefore cannot go wrong — there is no "registered too late to be picked up" window.
export function registerDebugTab(tab: DebugTab): void {
  if (!mounted) mountDebugPanel();
  const existing = tabs.findIndex((entry) => entry.id === tab.id);
  tabs = existing >= 0 ? tabs.map((entry, i) => (i === existing ? tab : entry)) : [...tabs, tab];
  notify();
}

let tabs: readonly DebugTab[] = [];
const listeners = new Set<() => void>();
let mounted = false;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// What the user arranged, kept across reloads: whether the panel was open, which tab, and
// where it was dragged to
const STORAGE_KEY = 'debug-panel';

interface PanelMemory {
  visible: boolean;
  tab: string;
  left?: number;
  top?: number;
}

function readMemory(): PanelMemory {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as PanelMemory;
  } catch {
    // unreadable storage: start from the defaults
  }
  return { visible: false, tab: '' };
}

const memory = readMemory();

function remember(changes: Partial<PanelMemory>): void {
  Object.assign(memory, changes);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
  } catch {
    // storage unavailable: the arrangement lasts the session
  }
}

let toggle: () => void = () => {};

function mountDebugPanel(): void {
  mounted = true;
  const host = document.createElement('div');
  host.id = 'debug-panel-root';
  document.body.appendChild(host);
  createRoot(host).render(
    <Theme appearance="dark" accentColor="amber" hasBackground={false}>
      <DebugPanel />
    </Theme>,
  );
  registerShortcut({
    code: 'KeyP',
    key: 'P',
    group: 'general',
    description: { en: 'Open or close the debug panel', zh: '打开或关闭调试面板' },
    handler: () => toggle(),
  });
}

function DebugPanel() {
  const registered = useSyncExternalStore(subscribe, () => tabs);
  const [visible, setVisible] = useState(memory.visible);
  const [tabId, setTabId] = useState(memory.tab);

  useEffect(() => {
    toggle = () =>
      setVisible((shown) => {
        remember({ visible: !shown });
        return !shown;
      });
  }, []);

  if (!visible) {
    return (
      <IconButton
        className="debug-panel-opener"
        variant="soft"
        title="Press P to open the debug panel"
        onClick={() => toggle()}
      >
        <Bug size={16} />
      </IconButton>
    );
  }

  // The remembered tab wins when it turns up; until then the first registered one shows
  const active = registered.find((tab) => tab.id === tabId) ?? registered[0];
  return (
    <FloatingPanel
      title="Debug"
      position={{ left: memory.left, top: memory.top }}
      onDrop={(left, top) => remember({ left, top })}
      onClose={() => toggle()}
    >
      {/* The workbench inspector's tabs: only the active tab's content is rendered */}
      <Tabs.Root
        className="hgrp-inspector-tabs"
        value={active?.id ?? ''}
        onValueChange={(id) => {
          setTabId(id);
          remember({ tab: id });
        }}
      >
        <Tabs.List size="1" className="hgrp-inspector-tablist">
          {registered.map((tab) => (
            <Tabs.Trigger key={tab.id} value={tab.id}>
              {tab.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="hgrp-inspector-scroll">
          {active && <TabContent key={active.id} tab={active} />}
        </div>
      </Tabs.Root>
    </FloatingPanel>
  );
}

function TabContent({ tab }: { tab: DebugTab }) {
  return <>{tab.render()}</>;
}

interface FloatingPanelProps {
  title: string;
  className?: string;
  position?: { left?: number; top?: number };
  onDrop?: (left: number, top: number) => void;
  onClose?: () => void;
  children: ReactNode;
}

/** A panel over the viewport, dragged by its header. */
export function FloatingPanel({
  title,
  className,
  position,
  onDrop,
  onClose,
  children,
}: FloatingPanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const { left, top } = position ?? {};
    if (left !== undefined && top !== undefined) {
      node.style.left = `${Math.max(0, Math.min(left, window.innerWidth - 60))}px`;
      node.style.top = `${Math.max(0, Math.min(top, window.innerHeight - 40))}px`;
      node.style.right = 'auto';
    }
    const drag = draggable(node, { handle: '.hgrp-panel-header', onDrop });
    return () => drag.destroy();
    // Placed once, where it was left; a drag moves it from there
  }, []);
  return (
    <div ref={ref} className={`debug-panel hgrp-glass-panel${className ? ` ${className}` : ''}`}>
      <div className="hgrp-panel-header">
        <span className="hgrp-panel-title">{title}</span>
        {onClose && (
          <IconButton size="1" variant="ghost" color="gray" aria-label="Close" onClick={onClose}>
            <X size={14} />
          </IconButton>
        )}
      </div>
      {children}
    </div>
  );
}
