import { describe, expect, it } from 'vitest';
import { groupLanes, laneGroupOf, type LaneGroupId } from './lane-groups';

describe('laneGroupOf', () => {
  it.each<[string, LaneGroupId]>([
    ['economy', 'general'],
    ['balanced', 'general'],
    ['premium', 'general'],
    ['coding', 'general'],
    ['json', 'general'],
    ['tool_use', 'general'],
    ['vision', 'general'],
    ['gpt-image', 'specialized'],
    ['gemini-image', 'specialized'],
    ['qwen-image', 'specialized'],
    ['minimax-image', 'specialized'],
    ['grok-imagine-video', 'specialized'],
    ['grok-imagine-video-1.5-preview', 'specialized'],
    ['wan-video', 'specialized'],
    ['seedance-video-flash', 'specialized'],
    ['seedream-pro', 'specialized'],
    ['seed3d', 'specialized'],
    ['bailian-speech', 'specialized'],
    ['doubao-speech', 'specialized'],
    ['transcription-file', 'specialized'],
    ['transcription-fun-asr', 'specialized'],
    ['doubao-transcription-file', 'specialized'],
    ['jev-decision', 'specialized'],
    ['claude-sonnet', 'vendor'],
    ['claude-fable', 'vendor'],
    ['gpt-astra', 'vendor'],
    ['gpt-luna', 'vendor'],
    ['gemini-flash', 'vendor'],
    ['gemini-pro', 'vendor'],
    ['grok', 'vendor'],
    ['grok-fast', 'vendor'],
    ['minimax-text', 'vendor'],
    ['qwen-max', 'vendor'],
    ['deepseek-v4', 'vendor'],
    ['my-team-lane', 'other'],
    ['staging', 'other'],
  ])('%s -> %s', (name, group) => {
    expect(laneGroupOf(name)).toBe(group);
  });

  it('puts a media capability ahead of the vendor prefix', () => {
    expect(laneGroupOf('claude-image')).toBe('specialized');
    expect(laneGroupOf('gemini-speech')).toBe('specialized');
  });

  it('is case-insensitive', () => {
    expect(laneGroupOf('Claude-Opus')).toBe('vendor');
    expect(laneGroupOf('Economy')).toBe('general');
  });

  it('does not treat a word that merely contains a vendor name as that vendor', () => {
    expect(laneGroupOf('gptx-fast')).toBe('other');
    expect(laneGroupOf('myclaude')).toBe('other');
  });
});

describe('groupLanes', () => {
  const lane = (name: string) => ({ name });

  it('returns the groups in a fixed order and drops empty ones', () => {
    const groups = groupLanes([
      lane('claude-opus'),
      lane('economy'),
      lane('custom'),
      lane('gpt-image'),
    ]);
    expect(groups.map((g) => g.id)).toEqual(['general', 'specialized', 'vendor', 'other']);
    expect(groupLanes([lane('economy')]).map((g) => g.id)).toEqual(['general']);
  });

  it('keeps the original order inside a group and loses no lane', () => {
    const input = ['premium', 'claude-opus', 'economy', 'grok', 'balanced', 'claude-haiku'].map(
      lane,
    );
    const groups = groupLanes(input);
    expect(groups.find((g) => g.id === 'general')?.lanes.map((l) => l.name)).toEqual([
      'premium',
      'economy',
      'balanced',
    ]);
    expect(groups.find((g) => g.id === 'vendor')?.lanes.map((l) => l.name)).toEqual([
      'claude-opus',
      'grok',
      'claude-haiku',
    ]);
    expect(groups.flatMap((g) => g.lanes)).toHaveLength(input.length);
  });

  it('is empty for no lanes', () => {
    expect(groupLanes([])).toEqual([]);
  });
});
