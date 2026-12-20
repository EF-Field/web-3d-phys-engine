import { describe, expect, it } from 'vitest';
import { wordsIn } from '../lineText';

describe('wordsIn', () => {
  const line = { 'ja-JP': 'はい', 'zh-CN': '好', 'en-US': 'Yes' };

  it('reads the page’s language', () => {
    expect(wordsIn(line, 'zh')).toBe('好');
    expect(wordsIn(line, 'en')).toBe('Yes');
  });

  it('falls back to a language the line has, skipping empty ones', () => {
    expect(wordsIn({ 'en-US': '', 'ja-JP': 'はい' }, 'en')).toBe('はい');
  });

  it('is empty where nothing is said', () => {
    expect(wordsIn(undefined, 'zh')).toBe('');
  });
});
