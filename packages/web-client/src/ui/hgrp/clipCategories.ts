// What a clip is for, as the clip index describes it (formats/clips.ts HGRPClipBrowse): the
// clip pool holds thousands of clips per stage, so the picker sorts them by category and group
// instead of by file.

import type { HGRPClipBrowse, HGRPClipCategory } from '@hgrp/formats/clips';
import type { Text } from '../i18n/text';

export type ClipCategoryId = HGRPClipCategory;

export const CLIP_CATEGORIES: readonly { id: ClipCategoryId; label: Text }[] = [
  { id: 'info', label: { en: 'Character Info', zh: '角色信息' } },
  { id: 'battle', label: { en: 'Battle', zh: '战斗' } },
  { id: 'movement', label: { en: 'Movement', zh: '移动' } },
  { id: 'interaction', label: { en: 'Interaction', zh: '交互' } },
  { id: 'performance', label: { en: 'Performances', zh: '表演' } },
  { id: 'pose', label: { en: 'Reference poses', zh: '参考姿势' } },
  { id: 'other', label: { en: 'Other', zh: '其他' } },
];

export interface ClipCategory {
  category: ClipCategoryId;
  // A finer group within the category (the Character Info page, the kind of battle move)
  group: Text;
  // What tells clips apart in a list that already says whose they are
  label: string;
}

const OTHER: Text = { en: 'Other', zh: '其他' };

const GROUPS: Readonly<Record<string, Text>> = {
  // Character Info's pages
  relax: { en: 'Relax', zh: '休闲' },
  weapon: { en: 'Weapon', zh: '武器' },
  equipment: { en: 'Equipment', zh: '装备' },
  skills: { en: 'Skills', zh: '技能' },
  upgrade: { en: 'Upgrade', zh: '升级' },
  overview: { en: 'Overview', zh: '总览' },
  team: { en: 'Team', zh: '编队' },
  gacha: { en: 'Gacha', zh: '寻访' },
  // Battle moves
  hit: { en: 'Hit & knockdown', zh: '受击与倒地' },
  dodge: { en: 'Dodge', zh: '闪避' },
  ultimate: { en: 'Ultimate', zh: '终结技' },
  attacks: { en: 'Attacks', zh: '攻击' },
  stance: { en: 'Stance & transitions', zh: '架势与过渡' },
  // Movement
  idle: { en: 'Idle', zh: '待机' },
  walk: { en: 'Walk', zh: '走' },
  run: { en: 'Run', zh: '跑' },
  sprint: { en: 'Sprint', zh: '疾跑' },
  fall: { en: 'Fall', zh: '下落' },
  // Interaction
  interaction: { en: 'Interaction', zh: '交互' },
  // Performances
  states: { en: 'States', zh: '状态' },
  single: { en: 'Single actions', zh: '单次动作' },
  battle: { en: 'Battle', zh: '战斗' },
  movement: { en: 'Movement', zh: '移动' },
  // Reference poses
  tPose: { en: 'T-pose', zh: 'T 姿势' },
  // Character Info pages and kinds only the wuwa set has
  attributes: { en: 'Attributes', zh: '属性' },
  resonance: { en: 'Resonance', zh: '共鸣' },
  echo: { en: 'Echo', zh: '声骸' },
  common: { en: 'Common', zh: '通用' },
  roguelike: { en: 'Roguelike', zh: '肉鸽' },
  outfit: { en: 'Outfit', zh: '服装' },
  layer: { en: 'Layer', zh: '叠加层' },
  other: OTHER,
};

/** A clip's place in the picker. */
export function clipCategory(browse: HGRPClipBrowse): ClipCategory {
  return { category: browse.category, group: GROUPS[browse.group] ?? OTHER, label: browse.label };
}
