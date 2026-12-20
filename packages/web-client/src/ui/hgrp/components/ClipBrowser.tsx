import { Select } from '@radix-ui/themes';
import { useMemo, useState } from 'react';
import { WorkbenchClip } from '../store';
import { ClipBrowser as Browser } from '../../workbench/ClipBrowser';
import { useMessages } from './messages';
import { useLocale, useText, useWorkbench } from './hooks';

const OWN = 'own';
const ALL = 'all';

interface ClipBrowserProps {
  clips: readonly WorkbenchClip[];
  // The subject's name as the list shows it
  subjectName: string;
  currentClip: string;
  onSelect: (name: string) => void;
}

/**
 * The clip picker: the pool narrowed by where the clips come from (this character, a shared
 * body-type set, another character, everything), then by what they are for (clipCategories),
 * then by a search; the list is grouped by the finer kind within each category.
 */
export function ClipBrowser({ clips, subjectName, currentClip, onSelect }: ClipBrowserProps) {
  const t = useMessages().clips;
  const locale = useLocale();

  const sources = useMemo(() => {
    const folders = [...new Set(clips.filter((clip) => !clip.own).map((clip) => clip.folder))];
    return {
      bodyTypes: folders.filter((folder) => folder.startsWith('_common/')).sort(),
      characters: folders.filter((folder) => !folder.startsWith('_common/')).sort(),
    };
  }, [clips]);

  const current = clips.find((clip) => clip.name === currentClip);
  const [source, setSource] = useState<string>(current && !current.own ? current.folder : OWN);

  const inSource = useMemo(
    () =>
      clips.filter((clip) =>
        source === ALL ? true : source === OWN ? clip.own : clip.folder === source,
      ),
    [clips, source],
  );

  const characters = useWorkbench((state) => state.characters);
  const tx = useText();
  // A source folder as the user knows it: a character by its name, a body type by what it is
  const folderLabel = (folder: string): string => {
    if (folder.startsWith('_common/')) {
      const type = folder.slice('_common/'.length);
      return t.bodyTypes[type] ?? type;
    }
    const character = characters.find((entry) => entry.label === folder);
    return character ? tx(character.name) : folder;
  };
  const sourceLabel =
    source === OWN ? subjectName : source === ALL ? t.everyCharacterSource : folderLabel(source);

  return (
    <Browser
      clips={inSource}
      currentClip={currentClip}
      onSelect={onSelect}
      placeholder={t.search(sourceLabel)}
      source={
        <Select.Root size="1" value={source} onValueChange={setSource}>
          <Select.Trigger className="hgrp-clip-browser-source" aria-label={t.sourceLabel} />
          <Select.Content position="popper" className="hgrp-clip-browser-source-menu">
            <Select.Item value={OWN}>{subjectName}</Select.Item>
            <Select.Item value={ALL}>{t.everyCharacter}</Select.Item>
            {sources.bodyTypes.length > 0 && (
              <Select.Group>
                <Select.Label>{t.sharedBodyType}</Select.Label>
                {sources.bodyTypes.map((folder) => (
                  <Select.Item key={folder} value={folder}>
                    {folderLabel(folder)}
                  </Select.Item>
                ))}
              </Select.Group>
            )}
            {sources.characters.length > 0 && (
              <Select.Group>
                <Select.Label>{t.otherCharacters}</Select.Label>
                {[...sources.characters]
                  .sort((a, b) => folderLabel(a).localeCompare(folderLabel(b), locale))
                  .map((folder) => (
                    <Select.Item key={folder} value={folder}>
                      {folderLabel(folder)}
                    </Select.Item>
                  ))}
              </Select.Group>
            )}
          </Select.Content>
        </Select.Root>
      }
      prefix={(clip) =>
        source === ALL &&
        !clip.own && <span className="hgrp-clip-browser-folder">{folderLabel(clip.folder)}</span>
      }
      badges={(clip) =>
        clip.bodyStill ? (
          <span className="hgrp-cmdk-badge warn" title={t.noAvatarHint}>
            {t.noAvatar}
          </span>
        ) : (
          clip.humanoid && <span className="hgrp-cmdk-badge muted">{t.humanoid}</span>
        )
      }
    />
  );
}
