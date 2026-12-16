import '@radix-ui/themes/styles.css';
import { createRoot } from 'react-dom/client';
import type { ReactionControls } from '../../stages/reactionScenario';
import '../hgrp/styles/controls.css';
import '../hgrp/styles/tokens.css';
import { registerShortcut } from '../shortcuts';
import { installUIVisibility } from '../visibility';
import { ReactionApp } from './ReactionApp';
import './reaction.css';

export function mountReactionUI(controls: ReactionControls): () => void {
  installUIVisibility();
  const host = document.createElement('div');
  host.id = 'reaction-ui-root';
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(<ReactionApp controls={controls} />);
  const offPanel = registerShortcut({
    code: 'KeyP',
    key: 'P',
    group: 'general',
    description: { en: 'Open or close the experiment panel', zh: '打开或关闭实验面板' },
    handler: controls.togglePanel,
  });
  return () => {
    offPanel();
    root.unmount();
    host.remove();
  };
}
