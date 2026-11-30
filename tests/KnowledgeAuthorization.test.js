import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import KnowledgeLibrary from '../src/components/KnowledgeLibrary.vue';

const base = '/api/ai/kb';
const start = Date.parse('2026-11-30T00:00:00Z');
const at = seconds => new Date(start + seconds * 1000).toISOString();
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});
let page;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(start);
});

afterEach(() => {
  page?.unmount();
  page = undefined;
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openPage() {
  page?.unmount();
  page = mount(KnowledgeLibrary);
  await flushPromises();
}

function sendButton() {
  return page.get('.kb-auth button[type="button"]');
}

function rootFolder() {
  return page.get('nav[aria-label="知识库目录"] button');
}

describe('developer email verification timers', () => {
  it('restores a pending code after refresh and accepts it during the resend cooldown', async () => {
    const backend = vi.fn(async (path, options) => {
      if (path === base + '/upload-auth/status') return json({ resendAt: null });
      if (path === base + '/upload-auth/challenges') {
        return json({ challengeId: 'original', resendAt: at(60), expiresAt: at(300) });
      }
      if (path === base + '/upload-auth/verify') {
        expect(JSON.parse(options.body)).toEqual({ challengeId: 'original', code: '01234567' });
        return json({ token: 'grant', expiresAt: at(926) });
      }
      if (path.startsWith(base + '/files?')) {
        expect(options.headers.Authorization).toBe('Bearer grant');
        return json({ entries: [{ kind: 'file', name: 'sample.md', path: 'sample.md', documentId: 'sample' }] });
      }
      throw new Error('Unexpected request ' + path);
    });
    vi.stubGlobal('fetch', backend);
    await openPage();
    await sendButton().trigger('click');
    await flushPromises();
    await page.get('#kb-code').setValue('01234567');
    expect(sendButton().element.disabled).toBe(true);
    expect(JSON.stringify(sessionStorage)).not.toContain('01234567');

    vi.setSystemTime(at(26));
    await openPage();
    expect(page.get('#kb-code').element.value).toBe('');
    expect(sendButton().element.disabled).toBe(true);
    expect(page.get('.kb-auth').text()).toContain('34');
    expect(rootFolder().element.disabled).toBe(true);
    await page.get('#kb-code').setValue('01234567');
    await page.get('.kb-auth form').trigger('submit');
    await flushPromises();
    expect(rootFolder().element.disabled).toBe(false);
    expect(page.text()).toContain('sample.md');
    expect(backend.mock.calls.filter(([path]) => path.endsWith('/challenges'))).toHaveLength(1);
  });

  it('preserves the original grant deadline after refresh, locks the directory and reopens verification at expiry', async () => {
    vi.stubGlobal('fetch', vi.fn(async path => path.endsWith('/status')
      ? json({ resendAt: null }) : json({ entries: [] })));
    sessionStorage.setItem('ai-agent.kb.grant', JSON.stringify({ token: 'valid', expiresAt: at(900) }));
    await openPage();
    expect(rootFolder().element.disabled).toBe(false);
    vi.setSystemTime(at(895));
    await openPage();
    expect(page.get('.kb-auth').text()).toContain('0:05');
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(rootFolder().element.disabled).toBe(true);
    expect(sendButton().element.disabled).toBe(false);
    expect(sessionStorage.getItem('ai-agent.kb.grant')).toBeNull();
    await openPage();
    expect(sendButton().element.disabled).toBe(false);
  });

  it('restores the server Retry-After countdown without a challenge and enables a new request at the original deadline', async () => {
    const backend = vi.fn(async path => {
      if (path.endsWith('/status')) return json({ resendAt: null });
      if (path.endsWith('/challenges')) {
        return json({ detail: '验证码已发送，请稍后再试' }, 429, { 'Retry-After': '27' });
      }
      throw new Error('Unexpected request ' + path);
    });
    vi.stubGlobal('fetch', backend);
    await openPage();
    await sendButton().trigger('click');
    await flushPromises();
    expect(sendButton().element.disabled).toBe(true);
    expect(page.get('.kb-auth').text()).toContain('27');
    vi.setSystemTime(at(20));
    await openPage();
    expect(sendButton().element.disabled).toBe(true);
    expect(page.get('.kb-auth').text()).toContain('7');
    expect(page.find('#kb-code').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(sendButton().element.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sendButton().element.disabled).toBe(false);
    expect(backend.mock.calls.filter(([path]) => path.endsWith('/challenges'))).toHaveLength(1);
  });

  it('shows the server cooldown when a directory request rejects a locally unexpired grant', async () => {
    sessionStorage.setItem('ai-agent.kb.grant', JSON.stringify({ token: 'revoked', expiresAt: at(900) }));
    const backend = vi.fn(async path => {
      if (path.startsWith(base + '/files?')) return json({ detail: '请重新验证邮箱' }, 401);
      if (path.endsWith('/status')) return json({ resendAt: at(9) });
      throw new Error('Unexpected request ' + path);
    });
    vi.stubGlobal('fetch', backend);
    await openPage();
    expect(rootFolder().element.disabled).toBe(true);
    expect(sessionStorage.getItem('ai-agent.kb.grant')).toBeNull();
    expect(sendButton().element.disabled).toBe(true);
    expect(page.get('.kb-auth').text()).toContain('9');
    vi.setSystemTime(at(7));
    await openPage();
    expect(sendButton().element.disabled).toBe(true);
    expect(page.get('.kb-auth').text()).toContain('2');
    await vi.advanceTimersByTimeAsync(2000);
    expect(sendButton().element.disabled).toBe(false);
    expect(backend.mock.calls.filter(([path]) => path.startsWith(base + '/files?'))).toHaveLength(1);
  });

  it('reads the global cooldown when opened without local state, and expires a newly issued code even after refresh', async () => {
    const backend = vi.fn(async path => {
      if (path.endsWith('/status')) return json({ resendAt: at(12) });
      if (path.endsWith('/challenges')) return json({ challengeId: 'pending', resendAt: at(72), expiresAt: at(312) });
      throw new Error('Unexpected request ' + path);
    });
    vi.stubGlobal('fetch', backend);
    await openPage();
    expect(sendButton().element.disabled).toBe(true);
    expect(page.find('#kb-code').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(sendButton().element.disabled).toBe(false);
    await sendButton().trigger('click');
    await flushPromises();
    expect(page.find('#kb-code').exists()).toBe(true);
    vi.setSystemTime(at(310));
    await openPage();
    expect(page.find('#kb-code').exists()).toBe(true);
    expect(sendButton().element.disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(page.find('#kb-code').exists()).toBe(false);
    expect(sendButton().element.disabled).toBe(false);
    expect(rootFolder().element.disabled).toBe(true);
  });
});
