// What the wardrobe's slots and the models its items come from are called on screen. The cook
// names a model by the game it is from and its folder there (`azur_109002`, `azur_body_04`); one
// cut from a character of the set by the character's folder (`hgrp_yvonne`); what a character wears
// of its own model is of the source `self`.

import { hgrpCharacterName, hgrpStage } from '../../stages/hgrp/characters';
import {
  HGRP_CHEST_SLOT,
  HGRP_FACE_SLOT,
  HGRP_HAIR_SLOT,
  type HGRPWardrobe,
} from '@hgrp/prefabs/dress';
import type { WardrobeEntry } from '@ecs/wardrobe/outfit';
import { layWardrobe, type WardrobeSlots } from '../workbench/wardrobeLayout';
import { type Locale, type Text, untranslated } from '../i18n/text';

const SLOTS: Readonly<Record<string, Text>> = {
  outfit: { en: 'Full outfit', zh: '整套' },
  body: { en: 'Body', zh: '身体' },
  face: { en: 'Face', zh: '脸' },
  hair: { en: 'Hair', zh: '头发' },
  headwear: { en: 'Headwear', zh: '头饰' },
  hood: { en: 'Hood', zh: '兜帽' },
  neckwear: { en: 'Neckwear', zh: '颈饰' },
  // Off, that of the clothes worn on it
  chest: { en: 'Chest', zh: '胸型' },
  // Off, the body's plain layer shows in their place
  undertop: { en: 'Underwear top', zh: '内衣' },
  underbottom: { en: 'Underwear bottom', zh: '内裤' },
  top: { en: 'Top', zh: '上衣' },
  outer: { en: 'Outerwear', zh: '外套' },
  sleeves: { en: 'Sleeves', zh: '袖子' },
  gloves: { en: 'Gloves', zh: '手套' },
  armAccessory: { en: 'Arm accessory', zh: '臂饰' },
  armGear: { en: 'Arm gear', zh: '臂部装备' },
  ring: { en: 'Ring', zh: '圆环' },
  dress: { en: 'Dress', zh: '连衣裙' },
  bottoms: { en: 'Trousers', zh: '裤子' },
  skirt: { en: 'Skirt', zh: '裙子' },
  belt: { en: 'Belt', zh: '腰带' },
  harness: { en: 'Harness', zh: '背带' },
  bag: { en: 'Bag', zh: '包' },
  cape: { en: 'Cape', zh: '披风' },
  wings: { en: 'Wings', zh: '翅膀' },
  ribbons: { en: 'Ribbons', zh: '飘带' },
  sideArmor: { en: 'Side armour', zh: '侧甲' },
  legwear: { en: 'Legwear', zh: '袜子' },
  chaps: { en: 'Chaps', zh: '裤腿' },
  legAccessory: { en: 'Leg accessory', zh: '腿饰' },
  legArmor: { en: 'Leg armour', zh: '腿甲' },
  shoes: { en: 'Shoes', zh: '鞋子' },
  feet: { en: 'Feet', zh: '脚' },
  hands: { en: 'Hands', zh: '手' },
  tail: { en: 'Tail', zh: '尾巴' },
  prop: { en: 'Prop', zh: '道具' },
};

const GAMES: Readonly<Record<string, Text>> = {
  azur: { en: 'Azur Promilia', zh: '蓝色星原' },
  wuwa: { en: 'Wuthering Waves', zh: '鸣潮' },
};

// The bodies several rigs share, each a source of its own
const SHARED_BODIES: Readonly<Record<string, Text>> = {
  body_girl: { en: 'Shared body (medium)', zh: '通用身体（中等）' },
  body_lady: { en: 'Shared body (tall)', zh: '通用身体（高个）' },
  body_girl_small: { en: 'Shared body (small)', zh: '通用身体（小个）' },
};

// The words of a folder's name; any other (a number) is shown as it is
const WORDS: Readonly<Record<string, Text>> = {
  body: { en: 'base body', zh: '素体' },
  // Bound to one character by its exporter
  fitted: { en: 'fitted', zh: '专配' },
  feet: { en: 'bare feet', zh: '裸足' },
  hands: { en: 'bare hands', zh: '裸手' },
  chest: { en: 'chest', zh: '胸型' },
  // Its face, its hair and what is worn in it, each on its own
  head: { en: 'head', zh: '头部' },
  // The builds of the wuwa bodies
  FemaleM: { en: 'medium', zh: '中等体型' },
  FemaleXL: { en: 'tall', zh: '高个体型' },
};

// What a wardrobe's lists are grouped by: the game a source is of, in the order listed
const GROUPS: readonly { of: (source: string) => boolean; label: Text }[] = [
  {
    of: (source) => source === SELF || source.startsWith('hgrp_'),
    label: { en: 'Arknights: Endfield', zh: '明日方舟：终末地' },
  },
  ...Object.entries(GAMES).map(([prefix, label]) => ({
    of: (source: string) => source.startsWith(`${prefix}_`),
    label,
  })),
  { of: (source) => source in SHARED_BODIES, label: { en: 'Shared bodies', zh: '通用身体' } },
  { of: () => true, label: { en: 'Other', zh: '其他' } },
];
const groupOf = (source: string) => GROUPS.findIndex(({ of }) => of(source));

export const wardrobeGroupName = (source: string): Text => GROUPS[groupOf(source)].label;

// Who an azur model is, by its number: a number not here is shown as it is
const AZUR_MODELS: Readonly<Record<string, Text>> = {
  '101003': { en: 'Han Youyou', zh: '寒悠悠' },
  '101010': { en: 'Tushan Xiaoyu', zh: '涂山小玉' },
  '101014': { en: 'Lan Xiangzi', zh: '兰香子' },
  '101019': { en: 'Tushan Xiaoyu, night dress', zh: '涂山小玉 睡裙' },
  '101029': { en: 'Tushan Xiaoyu, rabbit suit', zh: '涂山小玉 兔女郎' },
  '102001': { en: 'Lily', zh: '莉莉' },
  '103002': { en: 'Ruby', zh: '红宝石' },
  '107001': { en: 'Symphoria', zh: '西芙莉雅' },
  '107002': { en: 'Metsa', zh: '米砂' },
  '107004': { en: 'Metsa, night dress', zh: '米砂 睡裙' },
  '108001': { en: 'Terara', zh: '忒拉拉' },
  '108005': { en: 'Katalua', zh: '卡塔露' },
  '109001': { en: 'Morwyn', zh: '末音' },
  '109002': { en: 'Shalle', zh: '夏儿' },
  '111001': { en: 'Faridah', zh: '法丽达' },
  '112001': { en: 'Cathbelle', zh: '姬瑟贝露' },
  '112002': { en: 'Anais', zh: '艾妮丝' },
  '199001': { en: 'Starborn', zh: '星临者' },
  '199008': { en: 'Maple', zh: '枫糖' },
};

// Who a wuwa model is, by its folder's name for it: pinyin, or what the character was called before
// the game's release. One not here is shown as it is
const WUWA_MODELS: Readonly<Record<string, Text>> = {
  Aimisi: { en: 'Aemeath', zh: '爱弥斯' },
  Anna: { en: 'Anna', zh: '安娜' },
  Aogusita: { en: 'Augusta', zh: '奥古斯塔' },
  BaiLian: { en: 'Baizhi', zh: '白芷' },
  Calbrena: { en: 'Galbrena', zh: '嘉贝莉娜' },
  ChangLi: { en: 'Changli', zh: '长离' },
  Chun: { en: 'Camellya', zh: '椿' },
  Fuluoluo: { en: 'Phrolova', zh: '弗洛洛' },
  FuluoluoLifu: { en: 'Phrolova, formal dress', zh: '弗洛洛 礼服' },
  Jianxin: { en: 'Jianxin', zh: '鉴心' },
  Jinxi: { en: 'Jinhsi', zh: '今汐' },
  Kanteleila: { en: 'Cantarella', zh: '坎特蕾拉' },
  Linnaea: { en: 'Lynae', zh: '琳奈' },
  Linnai: { en: 'Lynae', zh: '琳奈' },
  Lucy: { en: 'Lucy', zh: '露西' },
  Luosela: { en: 'Lucilla', zh: '洛瑟菈' },
  Lupa: { en: 'Lupa', zh: '露帕' },
  Maxiaofang: { en: 'Chixia', zh: '炽霞' },
  PlayerFemale: { en: 'Rover (female)', zh: '女漂泊者' },
  QianXia: { en: 'Chisa', zh: '千咲' },
  Qingxiao: { en: 'Qingxiao', zh: '清宵' },
  Sanhua: { en: 'Sanhua', zh: '散华' },
  ShenXin: { en: 'Hsin, transformed', zh: '心 变身' },
  Shouanren: { en: 'Shorekeeper', zh: '守岸人' },
  Suisui: { en: 'Suisui', zh: '穗穗' },
  Taidaonv: { en: 'Hiyuki', zh: '绯雪' },
  Taohua: { en: 'Taoqi', zh: '桃祈' },
  Xiakong: { en: 'Ciaccona', zh: '夏空' },
  Xin: { en: 'Hsin', zh: '心' },
  Xuanling: { en: 'Yangyang: Xuanling', zh: '秧秧·玄翎' },
  Yangyang: { en: 'Yangyang', zh: '秧秧' },
  Yangyangwumao: { en: 'Yangyang, no hat', zh: '秧秧 无帽' },
  Yinlin: { en: 'Yinlin', zh: '吟霖' },
  Younuo: { en: 'Iuno', zh: '尤诺' },
  Zanni: { en: 'Zani', zh: '赞妮' },
  Zhezhi: { en: 'Zhezhi', zh: '折枝' },
};

const SELF = 'self';
const OWN: Text = { en: 'Own', zh: '自己的' };
const OWN_CHEST: Text = { en: 'Own chest', zh: '自己的胸型' };

/** The slots that are no clothes: changing or taking off the clothes leaves what they hold. */
export const WARDROBE_HEAD_SLOTS: readonly string[] = [
  HGRP_FACE_SLOT,
  HGRP_HAIR_SLOT,
  HGRP_CHEST_SLOT,
];

/**
 * The wardrobe as it is picked from by source.
 * What the character wears of its own model belongs with its own clothes, which are cut from that
 * model. Its own chest stays apart: worn with the clothes it would no longer give way to the next
 * ones'. The sources are in the order of their groups.
 */
export function wardrobeBySource({ sources, catalog, ownSource }: HGRPWardrobe): {
  sources: { id: string }[];
  catalog: readonly WardrobeEntry[];
} {
  return {
    sources: sources.map(({ id }) => ({ id })).sort((a, b) => byWardrobeGroup(a.id, b.id)),
    catalog: catalog.map((entry) =>
      entry.source === SELF && entry.slot !== HGRP_CHEST_SLOT
        ? { ...entry, source: ownSource }
        : entry,
    ),
  };
}

/** The slots worn under the clothes: an outfit with none of its own goes over what is worn. */
export const WARDROBE_UNDER_SLOTS: readonly string[] = ['undertop', 'underbottom'];

// The word after the game of a source that is a piece of a body, not a set of clothes
const PIECES = ['body', 'feet', 'hands', 'fitted', 'head', 'chest'];

/** Whether a source is a character's body and clothes in one piece. */
export const isWardrobeWholeBody = (source: string) => WHOLE_BODY.test(source);

/** Whether everything of a source together is an outfit to change into. */
export const isWardrobeOutfit = (source: string) =>
  WHOLE_BODY.test(source) || (!(source in SHARED_BODIES) && !PIECES.includes(source.split('_')[1]));

/**
 * Whether the clothes are worn on a base body of the character's own build. A build the set has
 * none for (the men) is dressed on another game's, which is a woman's.
 */
export const hasWardrobeBody = ({ bodyId }: HGRPWardrobe) =>
  bodyId !== undefined && bodyId in SHARED_BODIES;

/** Sources in the order of their groups, as a grouped list takes them. */
export const byWardrobeGroup = (a: string, b: string) => groupOf(a) - groupOf(b);

export const wardrobeSlotName = (slot: string): Text => SLOTS[slot] ?? untranslated(slot);

const EMPTY: Readonly<Record<string, Text>> = {
  [HGRP_CHEST_SLOT]: { en: 'Automatic, as the clothes', zh: '自动，跟随衣服' },
};

/** What a slot shows while empty, where that is not that nothing is worn. */
export const wardrobeEmptyName = (slot: string): Text | undefined => EMPTY[slot];

// Where each slot is listed, in order
const LAYOUT: WardrobeSlots = {
  whole: ['outfit', 'body'],
  head: ['face', 'hair', 'headwear', 'hood', 'neckwear'],
  upper: ['chest', 'undertop', 'top', 'dress', 'outer'],
  arms: ['sleeves', 'gloves', 'armAccessory', 'armGear', 'ring', 'hands'],
  lower: [
    ...['underbottom', 'bottoms', 'skirt', 'legwear', 'chaps', 'legAccessory', 'legArmor'],
    ...['shoes', 'feet'],
  ],
  extras: ['belt', 'sideArmor', 'harness', 'bag', 'cape', 'wings', 'ribbons', 'tail', 'prop'],
};

/** The slots named, in the sections they are listed in. */
export const wardrobeSlots = (slots: Iterable<string>) => layWardrobe(LAYOUT, slots);

// A character's complete body in its clothes, by the character's number or model
// (`azur_body_101010`, `wuwa_body_R2T1SanhuaMd10011`); a game's base bodies go by build
// (`azur_body_04`)
const WHOLE_BODY = /^(?:azur_body_\d{6}|wuwa_body_(?:R\d|NH)T\d.+)$/;
const DRESSED_BODY: Text = { en: 'whole body', zh: '整身' };

// A look a wuwa character is sold besides its own
const COSTUME_LOOK: Text = { en: 'costume', zh: '时装' };

// A wuwa model's folder (`R2T1SanhuaMd10011`, of a piece of it `LinnaiMd10011`): its character, and
// in the number which look of theirs it is, the first their own
function wuwaModelName(word: string): Text | undefined {
  const [, model, look] = /^(?:(?:R\d|NH)T\d)?(.+?)(?:Md(\d)\d*)?$/.exec(word) ?? [];
  const name = WUWA_MODELS[model] ?? (look ? untranslated(model) : undefined);
  if (!name || look === undefined || look === '1') return name;
  return { en: `${name.en}, ${COSTUME_LOOK.en}`, zh: `${name.zh} ${COSTUME_LOOK.zh}` };
}

/** What an item is listed by: its source, and of a chest how far it stands out besides. */
export function wardrobeItemName({ chests }: HGRPWardrobe, id: string, source: string): Text {
  if (source === SELF && chests.has(id)) return OWN_CHEST;
  const name = wardrobeSourceName(source);
  const depth = chests.get(id)?.depth;
  if (depth === undefined) return name;
  const size = `${Math.round(depth * 1000)} mm`;
  return { en: `${name.en} · ${size}`, zh: `${name.zh} · ${size}` };
}

/** What a source is called under the heading of its group, which says the game it is of. */
export function wardrobeSourceName(source: string): Text {
  if (source === SELF) return OWN;
  const shared = SHARED_BODIES[source];
  if (shared) return shared;
  const [prefix, ...words] = source.split('_');
  if (prefix === 'hgrp') {
    const folder = words.join('_');
    const character = hgrpStage.characters.find(({ label }) => label === folder);
    return character ? hgrpCharacterName(character) : untranslated(folder);
  }
  if (!(prefix in GAMES)) return untranslated(source);
  const said = (word: string) =>
    word === 'body' && WHOLE_BODY.test(source) ? DRESSED_BODY : WORDS[word];
  const modelOf = (word: string) => (prefix === 'wuwa' ? wuwaModelName(word) : AZUR_MODELS[word]);
  const name = (locale: Locale) =>
    words.map((word) => (said(word) ?? modelOf(word))?.[locale] ?? word).join(' ');
  return { en: name('en'), zh: name('zh') };
}
