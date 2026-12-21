import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';
import ja from '../locales/ja.json';
import ko from '../locales/ko.json';
import pt from '../locales/pt.json';
import zhHans from '../locales/zh-hans.json';
import zhHant from '../locales/zh-hant.json';
import { FACTORY_LANE_PURPOSES, lanePurposeText } from './lane-purposes';

const translate = (key: string) => `T(${key})`;
const yaml = readFileSync(resolve(import.meta.dirname, '../../../../config/lanes.yaml'), 'utf8');
const anchors = readFileSync(
  resolve(import.meta.dirname, 'i18n/extraction-anchors.svelte'),
  'utf8',
);

describe('lanePurposeText', () => {
  it('translates the description of a factory lane', () => {
    expect(lanePurposeText('economy', 'Cheap and fast for simple tasks', translate)).toBe(
      'T(Cheap and fast for simple tasks)',
    );
  });

  it('leaves a custom description as written, even on a factory lane name', () => {
    expect(lanePurposeText('economy', 'Our own wording', translate)).toBe('Our own wording');
  });

  it('leaves the description of a custom lane as written, even if it equals a factory text', () => {
    expect(lanePurposeText('my-lane', 'Cheap and fast for simple tasks', translate)).toBe(
      'Cheap and fast for simple tasks',
    );
  });

  it('returns an empty text when the lane has no description', () => {
    expect(lanePurposeText('wan-video', undefined, translate)).toBe('');
    expect(lanePurposeText('wan-video', '', translate)).toBe('');
  });
});

describe('factory lane descriptions', () => {
  it('match every `purpose:` shipped in config/lanes.yaml', () => {
    const shipped = [
      ...yaml.matchAll(/^([\w.-]+):\s*\n(?:(?:  .*|\s*#.*)\n)*?  purpose: (.+)$/gm),
    ].map((m) => [m[1], m[2].trim()]);
    expect(shipped.length).toBeGreaterThan(20);
    expect(Object.fromEntries(shipped)).toEqual(FACTORY_LANE_PURPOSES);
  });

  const texts = [...new Set(Object.values(FACTORY_LANE_PURPOSES))];

  it.each(texts)('is anchored for the extractor: %s', (text) => {
    expect(anchors).toContain(`$t('${text}')`);
  });

  it.each(
    Object.entries({ 'zh-hans': zhHans, 'zh-hant': zhHant, ja, ko, es, pt }) as [
      string,
      Record<string, string>,
    ][],
  )('is translated in %s', (_locale, dict) => {
    for (const text of texts) {
      expect(en as Record<string, string>).toHaveProperty([text]);
      expect(dict[text], text).toBeTruthy();
      expect(dict[text], text).not.toBe(text);
    }
  });
});
