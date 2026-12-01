import { afterEach, describe, expect, it } from 'vitest';
import { beautyAnswer, readCosmeticsHistory, writeCosmeticsHistory } from '../src/utils/cosmeticsHistory.js';

const key = 'ai-agent.cosmetics.history.v1';
afterEach(() => sessionStorage.clear());

describe('cosmetics history compatibility', () => {
  it('removes only known plain rank markers from a legacy answer', () => {
    const sources = [{ rank: 1 }, { rank: 2 }];
    const preserved = ['0.5% 与 [0.5, 1]。', '[01] [8]', '`剂量[1]`', '[1](https://example.com)',
      '![2](/example)', '\\[1]', '```\n[2]\n```', '    [1]'].join('\n');
    expect(beautyAnswer({ answer: '说明。[1][2]\n' + preserved, sources })).toBe('说明。\n' + preserved);
    expect(beautyAnswer({ answer: '参见 [1]。\n\n[1]: https://example.com', sources }))
      .toBe('参见 [1]。\n\n[1]: https://example.com');
    expect(beautyAnswer({ answer: '序号 [1] 和 [2]。' })).toBe('序号 [1] 和 [2]。');
  });

  it('migrates legacy text in order and saves only question and answer', () => {
    sessionStorage.setItem(key, JSON.stringify([
      { question: '乙？', answer: 'B [3]', sources: [] },
      null,
      { question: '甲？', answer: 'A。[1]', sources: [{ rank: 1, path: 'a.md', text: '原文' }] },
    ]));
    const expected = [
      { role: 'user', content: '甲？' }, { role: 'assistant', content: 'A。' },
      { role: 'user', content: '乙？' }, { role: 'assistant', content: 'B [3]' },
      { type: 'history-only' },
    ];
    expect(readCosmeticsHistory()).toMatchObject({ conversationId: null, messages: expected, storageError: false });
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem('ai-agent.cosmetics.history.v2')).entries).toEqual([
      { question: '甲？', answer: 'A。' }, { question: '乙？', answer: 'B [3]' }, { type: 'history-only' },
    ]);
    expect(readCosmeticsHistory().messages).toEqual(expected);
    expect(writeCosmeticsHistory({ conversationId: null, expiresAtMs: null, messages: [] })).toBe(true);
    expect(sessionStorage.getItem(key)).toBeNull();
  });
});
