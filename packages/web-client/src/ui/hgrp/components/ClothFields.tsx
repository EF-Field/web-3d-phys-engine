import { type HGRPClothClips, hgrpClothInherited } from '@hgrp/prefabs/character';
import type { HGRPStageCharacter } from '../../../stages/hgrp/characters';
import { setCharacterCloth } from '../../../stages/hgrp/physics';
import { setBorrowedClipCloth, setOwnClipCloth, type WorkbenchState } from '../store';
import { SelectField, SwitchField } from '../../workbench/ControlFields';
import { useWorkbench } from './hooks';
import { useMessages } from './messages';

// What a switch the user has not set stands at: as the character looked at has it
const byDefault = ({ characters, subjectId }: WorkbenchState) =>
  characters.find(({ assetId }) => assetId === subjectId)?.clothByDefault ?? false;

/** Whether the bone cloth is simulated under a character's own clips. */
export function OwnClothSwitch() {
  const on = useWorkbench((state) => state.layout.ownClipsCloth ?? byDefault(state));
  const t = useMessages().character;
  return <SwitchField label={t.ownCloth} checked={on} onCheckedChange={setOwnClipCloth} />;
}

/** Whether it is under clips from other characters and motion files. */
export function BorrowedClothSwitch() {
  const on = useWorkbench((state) => state.layout.borrowedClipsCloth ?? byDefault(state));
  const t = useMessages().character;
  return <SwitchField label={t.cloth} checked={on} onCheckedChange={setBorrowedClipCloth} />;
}

// A choice's value for what is set for every character
const INHERITED = 'inherited';

/** Whether one character's cloth is simulated, over what is set for every character. */
export function CharacterClothFields({
  character,
  onChange,
}: {
  character: HGRPStageCharacter;
  onChange: () => void;
}) {
  // What the character inherits changes with these
  useWorkbench((state) => state.layout);
  useWorkbench((state) => state.characters);
  const t = useMessages().character;
  const field = (clips: HGRPClothClips, label: string) => {
    const set = character.clothOverrides[clips];
    return (
      <SelectField
        label={label}
        hint={t.clothOverrideHint}
        value={set === undefined ? INHERITED : set ? 'on' : 'off'}
        options={[
          { value: INHERITED, label: t.clothInherited(hgrpClothInherited(character, clips)) },
          { value: 'on', label: t.clothOn },
          { value: 'off', label: t.clothOff },
        ]}
        onValueChange={(value) => {
          setCharacterCloth(character, clips, value === INHERITED ? undefined : value === 'on');
          onChange();
        }}
      />
    );
  };
  return (
    <>
      {field('own', t.ownClips)}
      {field('borrowed', t.borrowedClips)}
    </>
  );
}
