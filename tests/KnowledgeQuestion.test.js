import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App.vue';
import { beautyStream, eventFrame } from './helpers/beautyStream.js';

const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
let wrapper;
const streamEndpoint = '/api/ai/kb/ask/event-stream';
async function openChat(ask, missingStreamStatus) {
  history.replaceState(null, '', '/');
  vi.stubGlobal('fetch', vi.fn((url, options) => {
    if (missingStreamStatus && url === streamEndpoint) return json({}, missingStreamStatus);
    expect(url).toBe(missingStreamStatus ? '/api/ai/kb/ask' : streamEndpoint);
    return ask(options);
  }));
  await mountPage();
}

async function mountPage() {
  wrapper = mount(App, { attachTo: document.body });
  await vi.dynamicImportSettled();
  await flushPromises();
}

async function askQuestion(text) {
  await wrapper.get('#message-input').setValue(text);
  await wrapper.get('#chat-form').trigger('submit');
  await flushPromises();
}

function messages() {
  return wrapper.findAll('#messages .message-text').map(node => node.text());
}

afterEach(() => {
  wrapper?.unmount();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

describe('cosmetics chat', () => {
  it('displays each decoded delta before completion, and saves the joined answer once', async () => {
    let input;
    const stream = new ReadableStream({ start(controller) { input = controller; } });
    await openChat(() => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    await askQuestion('怎么选？');
    const encoder = new TextEncoder();
    const first = encoder.encode(eventFrame('turn.started', { conversationId: 'beauty-a' }) + eventFrame('generation.started', {})
      + eventFrame('answer.delta', { text: '先确认' }));
    const split = first.indexOf(encoder.encode('先')[0]) + 1;
    input.enqueue(first.slice(0, split));
    await flushPromises();
    expect(wrapper.get('#request-status').text()).toContain('正在生成回答');
    input.enqueue(first.slice(split));
    await flushPromises();
    expect(messages()).toEqual(['怎么选？', '先确认']);
    expect(wrapper.get('#send-button').element.disabled).toBe(true);
    expect(JSON.parse(sessionStorage.getItem('ai-agent.cosmetics.history.v2'))).toMatchObject({ conversationId: 'beauty-a', entries: [] });
    input.enqueue(encoder.encode(eventFrame('answer.delta', { text: '肤质。' })));
    await flushPromises();
    expect(messages()).toEqual(['怎么选？', '先确认肤质。']);
    input.enqueue(encoder.encode(eventFrame('turn.finished', { status: 'completed' })));
    await flushPromises();
    expect(wrapper.get('#request-status').text()).toContain('已收到回复');
    expect(JSON.parse(sessionStorage.getItem('ai-agent.cosmetics.history.v2')).entries).toEqual([
      { question: '怎么选？', answer: '先确认肤质。' },
    ]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ['失败终态', eventFrame('turn.finished', { status: 'failed', error: { code: 'model_unavailable', message: '生成暂不可用。' } }), '生成暂不可用。'],
    ['断流', '', '未收到 turn.finished'],
  ])('marks partial content on %s without resending, then stores only the next completed pair', async (_, end, reason) => {
    const partial = eventFrame('turn.started', { conversationId: 'beauty-a' }) + eventFrame('answer.delta', { text: '收到一半' });
    const ask = vi.fn().mockResolvedValueOnce(new Response(partial + end, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(beautyStream('第二问的完整答案'));
    await openChat(ask);
    await askQuestion('第一问');
    expect(wrapper.get('[role="alert"]').text()).toContain(reason);
    expect(wrapper.get('#messages').text()).toContain('回答已中断');
    expect(wrapper.get('#message-input').element.value).toBe('第一问');
    expect(fetch).toHaveBeenCalledOnce();
    await askQuestion('第二问');
    expect(messages()).toEqual(['第一问', '收到一半', '第二问', '第二问的完整答案']);
    wrapper.unmount();
    await openChat(ask);
    expect(messages()).toEqual(['第二问', '第二问的完整答案']);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('aborts the stream on leaving the page without saving partial content or retrying', async () => {
    let input;
    const cancelled = vi.fn();
    const stream = new ReadableStream({ start(controller) { input = controller; }, cancel: cancelled });
    await openChat(() => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    await askQuestion('看看防晒');
    const frame = eventFrame('turn.started', { conversationId: 'beauty-a' }) + eventFrame('answer.delta', { text: '收到一半' });
    input.enqueue(new TextEncoder().encode(frame));
    await flushPromises();
    expect(messages()).toContain('收到一半');
    const signal = fetch.mock.calls[0][1].signal;
    wrapper.unmount();
    wrapper = null;
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(JSON.parse(sessionStorage.getItem('ai-agent.cosmetics.history.v2'))).toMatchObject({ conversationId: 'beauty-a', entries: [] });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('renders chronological messages, restores the transcript and continues the same session on refresh', async () => {
    const ask = vi.fn()
      .mockResolvedValueOnce(beautyStream('**规格**为 30 毫升。'))
      .mockResolvedValueOnce(beautyStream('资料不足。'));
    await openChat(ask);
    await askQuestion('甲产品的规格？');
    await askQuestion('乙产品的规格？');
    const transcript = ['甲产品的规格？', '规格为 30 毫升。', '乙产品的规格？', '资料不足。'];
    expect(messages()).toEqual(transcript);
    const bubbles = wrapper.findAll('.chat-panel #messages article');
    expect(bubbles.map(n => n.classes().find(c => c.startsWith('message--'))))
      .toEqual(['message--user', 'message--assistant', 'message--user', 'message--assistant']);
    expect(bubbles[1].get('strong').text()).toBe('规格');
    expect(wrapper.get('.chat-panel .composer-area #message-input').isVisible()).toBe(true);
    expect(wrapper.find('[aria-label="本次检索片段"]').exists()).toBe(false);
    wrapper.unmount();
    const afterRefresh = vi.fn().mockResolvedValueOnce(beautyStream('我记得。'));
    await openChat(afterRefresh);
    expect(messages()).toEqual(transcript);
    expect(afterRefresh).not.toHaveBeenCalled();
    await askQuestion('我之前问过什么？');
    expect(JSON.parse(afterRefresh.mock.calls[0][0].body)).toEqual({ message: '我之前问过什么？', conversationId: 'beauty-a' });
    expect(ask.mock.calls.map(([request]) => JSON.parse(request.body))).toEqual([
      { message: transcript[0] }, { message: transcript[2], conversationId: 'beauty-a' },
    ]);
  });

  it('migrates newest-first v1 records, drops known source markers, and leaves question text and ordinary numbers intact', async () => {
    const source = { rank: 1, path: 'private-guide.md', text: '原始片段不会显示', score: 0.941 };
    sessionStorage.setItem('ai-agent.cosmetics.history.v1', JSON.stringify([
      { question: '第二问', answer: '范围是 [10, 20] 毫升。', sources: [] },
      { question: '规格 [1]？', answer: '规格为 50 毫升。[1] 请对照说明 [8]。', sources: [source] },
    ]));
    const ask = vi.fn();
    await openChat(ask);
    const transcript = ['规格 [1]？', '规格为 50 毫升。 请对照说明 [8]。', '第二问', '范围是 [10, 20] 毫升。'];
    expect(messages()).toEqual(transcript);
    for (const text of [source.path, source.text, String(source.score), '余弦相似度']) {
      expect(wrapper.text()).not.toContain(text);
      expect(Object.values(sessionStorage).join('')).not.toContain(text);
    }
    wrapper.unmount();
    await openChat(ask);
    expect(messages()).toEqual(transcript);
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([404, 405])('falls back on HTTP %i and discards source data from the legacy JSON reply', async status => {
    const source = { rank: 2, path: 'private/source.txt', text: '非公开的片段说明', score: 0.774 };
    const ask = vi.fn().mockResolvedValueOnce(json({ answer: '容量是 30 ml。[2]', sources: [source] }));
    await openChat(ask, status);
    await askQuestion('这款的容量？');
    expect(messages()).toEqual(['这款的容量？', '容量是 30 ml。']);
    expect(wrapper.get('.session-divider').text()).toContain('仅供回看');
    expect(fetch.mock.calls.map(([url, request]) => [url, request.credentials])).toEqual([
      [streamEndpoint, 'omit'], ['/api/ai/kb/ask', 'omit'],
    ]);
    expect(wrapper.get('#messages').find('aside, details, button').exists()).toBe(false);
    for (const text of [source.path, source.text, String(source.score)]) {
      expect(wrapper.text()).not.toContain(text);
      expect(Object.values(sessionStorage).join('')).not.toContain(text);
    }
  });

  it('keeps completed turns, shows the failed stage, and retries without duplicating messages', async () => {
    let finish;
    const ask = vi.fn()
      .mockResolvedValueOnce(beautyStream('甲产品是 30 毫升。'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(beautyStream('乙产品是 50 毫升。'));
    await openChat(ask);
    await askQuestion('甲产品的规格？');
    await askQuestion('乙产品的规格？');
    expect(wrapper.get('#send-button').element.disabled).toBe(true);
    expect(messages()).toContain('甲产品是 30 毫升。');
    await wrapper.get('#chat-form').trigger('submit');
    expect(ask).toHaveBeenCalledTimes(2);
    finish(json({ message: '问题向量化失败。' }, 502));
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('问题向量化失败。');
    expect(messages()).toEqual(['甲产品的规格？', '甲产品是 30 毫升。']);
    expect(wrapper.get('#message-input').element.value).toBe('乙产品的规格？');
    await wrapper.get('#chat-form').trigger('submit');
    await flushPromises();
    expect(messages()).toEqual(['甲产品的规格？', '甲产品是 30 毫升。', '乙产品的规格？', '乙产品是 50 毫升。']);
    expect(ask.mock.calls.map(([request]) => JSON.parse(request.body))).toEqual([
      { message: '甲产品的规格？' }, { message: '乙产品的规格？', conversationId: 'beauty-a' },
      { message: '乙产品的规格？', conversationId: 'beauty-a' },
    ]);
  });

  it('keeps visible turns and the last saved record if storage fills up', async () => {
    const ask = vi.fn().mockResolvedValueOnce(beautyStream('之前的答复'))
      .mockResolvedValueOnce(beautyStream('新的答复'));
    await openChat(ask);
    await askQuestion('第一问');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    await askQuestion('第二问');
    expect(wrapper.get('.chat-panel').text()).toContain('未能保存');
    expect(messages()).toEqual(['第一问', '之前的答复', '第二问', '新的答复']);
    wrapper.unmount();
    await openChat(ask);
    expect(messages()).toEqual(['第一问', '之前的答复']);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('clears the current cosmetics chat without removing other session data', async () => {
    sessionStorage.setItem('unrelated-setting', 'saved');
    const ask = vi.fn().mockResolvedValueOnce(beautyStream('先核对规格。'));
    await openChat(ask);
    await askQuestion('怎么选规格？');
    await wrapper.get('#message-input').setValue('下一道美妆问题');
    expect(messages()).toEqual(['怎么选规格？', '先核对规格。']);
    await wrapper.get('#new-chat').trigger('click');
    expect(messages()).toEqual([]);
    expect(wrapper.get('#message-input').element.value).toBe('');
    expect(sessionStorage.getItem('unrelated-setting')).toBe('saved');
    wrapper.unmount();
    await openChat(ask);
    expect(messages()).toEqual([]);
    expect(ask).toHaveBeenCalledOnce();
  });

  it('continues with just the public chat ID and never sends prior turns or the management grant', async () => {
    sessionStorage.setItem('ai-agent.kb.grant', JSON.stringify({
      token: 'admin-only', expiresAt: new Date(Date.now() + 60000).toISOString(),
    }));
    const ask = vi.fn()
      .mockResolvedValueOnce(beautyStream('第一次回答'))
      .mockResolvedValueOnce(beautyStream('第二次回答'));
    await openChat(ask);
    expect(fetch).not.toHaveBeenCalled();
    await askQuestion('  第一问  ');
    await askQuestion('第二问');
    expect(messages()).toEqual(['第一问', '第一次回答', '第二问', '第二次回答']);
    expect(ask.mock.calls.map(([request]) => JSON.parse(request.body))).toEqual([
      { message: '第一问' }, { message: '第二问', conversationId: 'beauty-a' },
    ]);
    for (const [request] of ask.mock.calls) {
      expect(request.method).toBe('POST');
      expect(request.credentials).toBe('omit');
      expect(new Headers(request.headers).get('Accept')).toBe('text/event-stream');
      expect(new Headers(request.headers).has('Authorization')).toBe(false);
    }
    expect(wrapper.text()).not.toContain('beauty-a');
  });

  it('uses the same ID for all four messages in the reported conversation and a fresh ID after reset', async () => {
    const prompts = ['你好', '你是谁', '我是张三', '我是谁？'];
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    const ask = vi.fn();
    for (const text of ['你好。', '我是妆研助手。', '张三你好。', '你叫张三。']) {
      ask.mockResolvedValueOnce(beautyStream(text, { conversationId: 'beauty-1', expiresAt }));
    }
    ask.mockResolvedValueOnce(beautyStream('你希望我怎么称呼你？', { conversationId: 'beauty-2', expiresAt }));
    await openChat(ask);
    for (const prompt of prompts.slice(0, 3)) await askQuestion(prompt);
    wrapper.unmount();
    await openChat(ask);
    await askQuestion(prompts[3]);
    expect(messages().at(-1)).toBe('你叫张三。');
    await wrapper.get('#new-chat').trigger('click');
    await askQuestion(prompts[3]);
    expect(messages()).toEqual(['我是谁？', '你希望我怎么称呼你？']);
    expect(ask.mock.calls.map(([request]) => JSON.parse(request.body))).toEqual([
      { message: prompts[0] }, ...prompts.slice(1).map(message => ({ message, conversationId: 'beauty-1' })),
      { message: prompts[3] },
    ]);
  });

  it.each(['http', 'session_expired', 'conversation_expired'])('detaches a stale session after %s and keeps the draft', async rejection => {
    const response = rejection === 'http'
      ? json({ message: 'session missing' }, 410)
      : new Response(eventFrame('turn.finished', { status: 'failed', error: { code: rejection } }), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    const ask = vi.fn().mockResolvedValueOnce(beautyStream('记住了。')).mockResolvedValueOnce(response)
      .mockResolvedValueOnce(beautyStream('新的一轮。', { conversationId: 'beauty-b' }));
    await openChat(ask);
    await askQuestion('记住代号');
    await askQuestion('我的代号是什么？');
    expect(wrapper.get('#message-input').element.value).toBe('我的代号是什么？');
    expect(wrapper.get('.session-divider').text()).toContain('会话已过期');
    wrapper.unmount();
    await openChat(ask);
    expect(wrapper.findAll('.session-divider')).toHaveLength(1);
    await askQuestion('你好');
    expect(JSON.parse(ask.mock.calls[2][0].body)).toEqual({ message: '你好' });
    expect(messages()).toEqual(['记住代号', '记住了。', '你好', '新的一轮。']);
  });

  it('checks a saved deadline on refresh before the next message', async () => {
    sessionStorage.setItem('ai-agent.cosmetics.history.v2', JSON.stringify({
      conversationId: 'expired', expiresAtMs: Date.now() - 1000, entries: [{ question: '第一轮', answer: '旧回答' }],
    }));
    const ask = vi.fn().mockResolvedValueOnce(beautyStream('你好。'));
    await openChat(ask);
    expect(wrapper.get('.session-divider').text()).toContain('会话已过期');
    await askQuestion('你好');
    expect(JSON.parse(ask.mock.calls[0][0].body)).toEqual({ message: '你好' });
  });

  it('ignores a late reply from before a refresh and a new conversation', async () => {
    let finish;
    const old = vi.fn().mockResolvedValueOnce(beautyStream('旧回答'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await openChat(old);
    await askQuestion('旧会话');
    await askQuestion('延迟响应');
    const signal = old.mock.calls[1][0].signal;
    wrapper.unmount();
    expect(signal.aborted).toBe(true);
    const fresh = vi.fn().mockResolvedValue(beautyStream('新回答', { conversationId: 'new' }));
    await openChat(fresh);
    await wrapper.get('#new-chat').trigger('click');
    await askQuestion('新问题');
    finish(beautyStream('旧请求的迟到回答'));
    await flushPromises();
    wrapper.unmount();
    await openChat(fresh);
    expect(messages()).toEqual(['新问题', '新回答']);
    await askQuestion('继续');
    expect(JSON.parse(fresh.mock.calls[1][0].body)).toEqual({ message: '继续', conversationId: 'new' });
  });

  it('continues a session established by the synchronous response', async () => {
    const expiresAt = new Date(Date.now() + 60000).toISOString();
    const ask = vi.fn().mockResolvedValue(json({ conversationId: 'sync', answer: '记住了。', expiresAt }));
    await openChat(ask, 405);
    await askQuestion('同步首轮');
    wrapper.unmount();
    const followUp = vi.fn().mockResolvedValue(beautyStream('记得。', { conversationId: 'sync', expiresAt }));
    await openChat(followUp);
    await askQuestion('流式续聊');
    expect(JSON.parse(followUp.mock.calls[0][0].body)).toEqual({ conversationId: 'sync', message: '流式续聊' });
    expect(JSON.parse(sessionStorage.getItem('ai-agent.cosmetics.history.v2')).expiresAtMs).toBe(Date.parse(expiresAt));
  });

  it('opens legacy question links in chat, leaving email verification on the file management view', async () => {
    const backend = vi.fn().mockResolvedValue(json({}));
    vi.stubGlobal('fetch', backend);
    history.replaceState(null, '', '/?view=knowledge&panel=ask&dir=metadata&lang=zh#top');
    await mountPage();
    expect(wrapper.get('.beauty-chat').isVisible()).toBe(true);
    expect(wrapper.get('.chat-panel #message-input').isVisible()).toBe(true);
    expect(window.location.search + window.location.hash).toBe('?lang=zh#top');
    expect(backend).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain('开发者邮箱授权');
    const managementPath = wrapper.get('header a[href="/?view=knowledge"]').attributes('href');
    wrapper.unmount();
    history.replaceState(null, '', managementPath + '&dir=guides%2Fintro');
    await mountPage();
    expect(location.search).toContain('dir=guides%2Fintro');
    expect(backend.mock.calls.map(([path]) => path)).toEqual(['/api/ai/kb/upload-auth/status']);
    expect(wrapper.text()).toContain('开发者邮箱授权');
    expect(wrapper.find('.chat-panel, #benchmark-workspace').exists()).toBe(false);
  });

  it('opens a legacy benchmark bookmark directly on the selected test tool', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    history.replaceState(null, '', '/?view=benchmark');
    await mountPage();
    expect(new URLSearchParams(location.search).get('view')).toBe('tests');
    expect(new URLSearchParams(location.search).get('tool')).toBe('benchmark');
    expect(wrapper.get('[aria-controls="benchmark-workspace"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('#benchmark-workspace textarea').isVisible()).toBe(true);
    expect(wrapper.find('#message-input, #knowledge-workspace').exists()).toBe(false);
    expect(backend).not.toHaveBeenCalled();
  });
});
