import type { SkillKey } from '@animation/locomotion/graph';

// What a character's ultimate leaves behind once cast: the state its behaviour branches into
// for a while. The skill data holds what the state replaces (the modes, the timelines' slot
// changes and listeners) but not which ultimate opens which state, how long it lasts, or which
// instant skill a listener hears: those links live in data the asset set does not carry, so
// they are written here per character, by its template id.

export interface HGRPUltimateState {
  // The mode (the character's `modes`) the ultimate opens and its seconds; a mode without a
  // known length stays closed. For a mode the data opens and closes itself (a buff of no end
  // switches it), the seconds cap each opening. `keys` maps keys while it is on beyond the
  // mode's own mapping (a variant the data selects by a condition it does not carry); a buff of
  // `pausedBy` stops its clock for the length of the action creating the buff (the buff's own
  // length is not in the data). The ultimate key pressed again ends the mode its ultimate
  // opened: it casts `exit`, the skill the character leaves the mode with, or without one just
  // closes it
  mode?: {
    id: string;
    seconds?: number;
    exit?: string;
    keys?: Partial<Record<SkillKey, string>>;
    pausedBy?: readonly string[];
  };
  // Keys the ultimate maps to another skill, for the seconds the ultimate's blackboard entry
  // `seconds` holds
  keys?: { key: SkillKey; skill: string; seconds: { blackboard: string } }[];
  // The instant skills (none to play) whose cast the listeners of a skill's timeline hear, by
  // the buffs those listeners check for
  signals?: Readonly<Record<string, readonly string[]>>;
}

export const HGRP_ULTIMATE_STATES: Readonly<Record<string, HGRPUltimateState>> = {
  // Provisional: the buff that opens the mode has no limited lifetime in the data. The skill key
  // casts its variant while the mode is on, which pauses the mode
  chr_0016_laevat: {
    mode: {
      id: 'ult',
      seconds: 30,
      keys: { skill: 'chr_0016_laevat_normal_skill_during_ult' },
      pausedBy: ['buff_chr_0016_laevat_pause_ult'],
    },
  },
  // The ultimate's own blackboard `duration`, which the buff opening the mode takes
  chr_0017_yvonne: { mode: { id: 'ult', seconds: 12 } },
  chr_0027_tangtang: { mode: { id: 'ult', seconds: 15 } },
  // The user's cap (2026-12-07): the mode's buff has no end of its own; the finishing skills
  // still end it earlier
  chr_0034_typhoea: {
    mode: { id: 'floating', seconds: 30, exit: 'chr_0034_typhoea_normal_skill_floating_end' },
  },
  // Provisional: the data's 10 s is extended by every attack in the mode, by an amount it does
  // not hold. What puts the skill keys' variants on the keys is not in the data either
  chr_0030_zhuangfy: {
    mode: {
      id: 'UltMode',
      seconds: 30,
      exit: 'chr_0030_zhuangfy_ultimate_skill_end',
      keys: {
        skill: 'chr_0030_zhuangfy_normal_skill_ult',
        comboSkill: 'chr_0030_zhuangfy_combo_skill_ult',
      },
    },
  },
  // While the field the ultimate raises lives, the ultimate key casts the finisher, which maps
  // the key back
  chr_0032_lizhiyan: {
    keys: [
      {
        key: 'ultimate',
        skill: 'chr_0032_lizhiyan_ultimate_skill2',
        seconds: { blackboard: 'duration_aura' },
      },
    ],
  },
  // The skill key's end skill ends the ultimate's loop early, and the skill's own channel
  chr_0035_liino: {
    signals: {
      chr_0035_liino_normal_skill_end: [
        'buff_chr_0035_liino_ultskill_end',
        'buff_chr_0035_liino_normalskill_end',
      ],
    },
  },
};
