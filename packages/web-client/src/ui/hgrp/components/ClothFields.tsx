import { setBorrowedClipCloth, setOwnClipCloth } from '../store';
import { SwitchField } from './ControlFields';
import { useWorkbench } from './hooks';
import { useMessages } from './messages';

/** Whether the bone cloth is simulated under a character's own clips. */
export function OwnClothSwitch() {
  const on = useWorkbench((state) => state.layout.clothOwnClips);
  const t = useMessages().character;
  return <SwitchField label={t.ownCloth} checked={on} onCheckedChange={setOwnClipCloth} />;
}

/** Whether it is under clips from other characters and motion files. */
export function BorrowedClothSwitch() {
  const on = useWorkbench((state) => state.layout.clothBorrowedClips);
  const t = useMessages().character;
  return <SwitchField label={t.cloth} checked={on} onCheckedChange={setBorrowedClipCloth} />;
}
