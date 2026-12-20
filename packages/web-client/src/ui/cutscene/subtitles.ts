import type { CutsceneLine } from '@animation/cutscene/types';
import { getLocale, localeStore } from '../i18n/locale';
import { wordsIn } from './lineText';
import './subtitles.css';

export interface Subtitles {
  /** Shows the line spoken now (`lineAt`), or none; called every frame, it works on a change. */
  show(line: CutsceneLine | undefined): void;
  dispose(): void;
}

/**
 * A cutscene's subtitles over the picture. They belong to the film and not to the workbench: a
 * root of their own, which hiding the panels (H) leaves on screen.
 */
export function mountSubtitles(): Subtitles {
  const root = document.createElement('div');
  root.id = 'cutscene-subtitles-root';
  root.hidden = true;
  const speaker = document.createElement('div');
  speaker.className = 'cutscene-subtitle-speaker';
  const words = document.createElement('div');
  words.className = 'cutscene-subtitle-text';
  root.append(speaker, words);
  document.body.appendChild(root);

  let shown: CutsceneLine | undefined;
  const write = () => {
    root.hidden = shown === undefined;
    speaker.textContent = wordsIn(shown?.speaker, getLocale());
    words.textContent = wordsIn(shown?.text, getLocale());
  };
  const stopLocale = localeStore.subscribe(write);

  return {
    show(line) {
      if (line === shown) return;
      shown = line;
      write();
    },
    dispose() {
      stopLocale();
      root.remove();
    },
  };
}
