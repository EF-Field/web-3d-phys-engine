import { describe, expect, it } from 'vitest';
import type { WuwaAttachment, WuwaFixedProp, WuwaPreset } from '../../formats/preset';
import type { WuwaClipFile } from '../clips';
import { wuwaCarried, wuwaClipProps, wuwaShownAtRest } from '../fixedProps';

const ANIMS = 'Client/Content/Aki/Character/Role/FemaleXL/Zanni/CommonAnim';

const attachment = (id: string, kind: WuwaAttachment['kind']): WuwaAttachment => ({
  id,
  kind,
  mesh: id,
  model: `_attachments/${id}/${id}.glb`,
  preset: `_attachments/${id}/preset.json`,
  skinned: false,
  bone: 'WeaponProp02',
  shown: false,
});

const fixedProp = (id: string, fields: Partial<WuwaFixedProp>): WuwaFixedProp => ({
  ...attachment(id, 'prop'),
  by: 'component',
  battle: true,
  battleAnims: [],
  otherAnims: [],
  ...fields,
});

const presetOf = (fields: Partial<WuwaPreset>): WuwaPreset => ({
  schemaVersion: 2,
  character: 'Test',
  sections: [],
  materials: {},
  ...fields,
});

const row = (name: string, source?: string): WuwaClipFile => ({
  name,
  file: `${name}.glb`,
  source,
});

describe('wuwaCarried', () => {
  it('takes a component in both lists once, as the fixed prop', () => {
    const sword = fixedProp('OtherCase6', {});
    const carried = wuwaCarried(
      presetOf({
        attachments: [attachment('weapon0', 'weapon'), attachment('OtherCase6', 'prop')],
        fixedProps: [sword],
      }),
    );
    expect(carried.map((entry) => entry.id)).toEqual(['weapon0', 'OtherCase6']);
    expect(carried[1]).toBe(sword);
  });

  it('carries an effect once for each time one clip spawns it', () => {
    const plays = [
      { clip: 'Stand2', start: 0 },
      { clip: 'Stand2', start: 0, ownAnim: 'Other' },
      { clip: 'Attack', start: 1 },
    ];
    const carried = wuwaCarried(
      presetOf({ fixedProps: [fixedProp('Funnel', { by: 'effect', plays })] }),
    );
    expect(carried).toMatchObject([
      { id: 'Funnel', plays: [plays[0], plays[2]] },
      { id: 'Funnel#2', plays: [plays[1]] },
    ]);
  });

  it('is the attachments of a preset cooked without fixed props', () => {
    const weapon = attachment('weapon0', 'weapon');
    expect(wuwaCarried(presetOf({ attachments: [weapon] }))).toEqual([weapon]);
    expect(wuwaCarried(presetOf({}))).toEqual([]);
  });
});

describe('wuwaClipProps', () => {
  const rows = [
    row('AM_Attack01', `${ANIMS}/AM_Attack01.uasset`),
    row('AM_AirAttack_End', `${ANIMS}/AM_AirAttack_End.uasset`),
    { ...row('Stand2', `${ANIMS}/Stand2.uasset`), duration: 4, fps: 30 },
    row('Old'),
  ];

  it('names the clips that show a component prop and hide the weapon', () => {
    const { shownIn, weaponHiddenIn } = wuwaClipProps(
      presetOf({
        fixedProps: [
          fixedProp('OtherCase6', {
            battleAnims: [
              { anim: `${ANIMS}/AM_Attack01`, hidesEquippedWeapon: true },
              { anim: `${ANIMS}/AM_AirAttack_End`, hidesEquippedWeapon: false },
              { anim: `${ANIMS}/AM_NotCooked`, hidesEquippedWeapon: true },
            ],
            otherAnims: [`${ANIMS}/Stand2`],
          }),
        ],
      }),
      rows,
    );
    expect(shownIn.get('OtherCase6')).toEqual([
      { clip: 'AM_Attack01' },
      { clip: 'AM_AirAttack_End' },
      { clip: 'Stand2' },
    ]);
    expect(weaponHiddenIn).toEqual([{ clip: 'AM_Attack01' }]);
  });

  it('matches by the whole path, not the clip name', () => {
    const { shownIn } = wuwaClipProps(
      presetOf({
        fixedProps: [fixedProp('OtherCase6', { otherAnims: [`${ANIMS}/UiAnim/Stand2`] })],
      }),
      rows,
    );
    expect(shownIn.get('OtherCase6')).toEqual([]);
  });

  it('shows an effect prop through its plays, to the clip end where they meet', () => {
    const { shownIn, weaponHiddenIn } = wuwaClipProps(
      presetOf({
        fixedProps: [
          fixedProp('Arrow', {
            by: 'effect',
            plays: [
              { clip: 'Stand2', start: 0.5, duration: 1 },
              { clip: 'Stand2', start: 2, duration: 1.99 },
              { clip: 'NotCooked', start: 0 },
            ],
            battleAnims: [{ anim: `${ANIMS}/AM_Attack01`, hidesEquippedWeapon: true }],
          }),
        ],
      }),
      rows,
    );
    expect(shownIn.get('Arrow')).toEqual([{ clip: 'Stand2', start: 0.5, end: 1.5 }]);
    expect(shownIn.get('Arrow#2')).toEqual([{ clip: 'Stand2', start: 2 }]);
    expect(weaponHiddenIn).toEqual([{ clip: 'AM_Attack01' }]);
  });
});

describe('wuwaShownAtRest', () => {
  it("leaves off what another of the character's blueprints shows", () => {
    expect(wuwaShownAtRest({ ...fixedProp('OtherCase1', {}), shown: true })).toBe(true);
    const other = { ...fixedProp('OtherCase1:Shield@Bip001LForearm', {}), shown: true };
    expect(wuwaShownAtRest(other)).toBe(false);
  });
});
