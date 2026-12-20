import type { Locale } from '../i18n/text';

// The locales a page language reads, the first a line has taken
const READS: Record<Locale, readonly string[]> = {
  en: ['en-US', 'en-GB', 'en'],
  zh: ['zh-CN', 'zh-Hans', 'zh', 'zh-TW'],
};

/** A cutscene's words in the page's language, else in the first language it has them in. */
export function wordsIn(words: Record<string, string> | undefined, locale: Locale): string {
  if (!words) return '';
  for (const name of READS[locale]) {
    if (words[name]) return words[name];
  }
  return Object.values(words).find((text) => text !== '') ?? '';
}
