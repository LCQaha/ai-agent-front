import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import KnowledgeFileIndex from '../src/components/KnowledgeFileIndex.vue';
import KnowledgeLibrary from '../src/components/KnowledgeLibrary.vue';

let wrapper;
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
const file = id => ({ kind: 'file', name: id + '.md', path: id + '.md', documentId: id, latestState: 'READY' });

function library(handler) {
  sessionStorage.setItem('ai-agent.kb.grant', JSON.stringify({
    token: 'test-grant', expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }));
  vi.stubGlobal('fetch', vi.fn(async (path, options) => {
    if (path.endsWith('/upload-auth/status')) return response({ resendAt: null });
    expect(options.headers.Authorization).toBe('Bearer test-grant');
    if (path.includes('/files?')) return response({ entries: [file('a'), file('b')], nextOffset: null });
    if (/\/files\/[ab]$/.test(path)) return response({ path: path.at(-1) + '.md', current: { versionId: 'v1' } });
    return handler(path, options);
  }));
  wrapper = mount(KnowledgeLibrary);
}
afterEach(() => {
  wrapper?.unmount();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('知识库 ETL', () => {
  it('可给历史文件排队，跟踪进展并停止查询已完成的索引', async () => {
    vi.useFakeTimers();
    const states = ['NOT_INDEXED', 'QUEUED', 'PROCESSING', 'INDEXED'];
    const fetch = vi.fn((path, options) => {
      expect(path).toBe('/api/ai/kb/files/one/index');
      expect(options.headers.Authorization).toBe('Bearer grant');
      return Promise.resolve(response({ state: states.shift(), chunkCount: 7 }));
    });
    vi.stubGlobal('fetch', fetch);
    wrapper = mount(KnowledgeFileIndex, { props: { documentId: 'one', grant: 'grant' } });
    await flushPromises();
    expect(wrapper.find('button').exists()).toBe(false);
    await wrapper.setProps({ editing: true });
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(fetch.mock.calls[1][1].method).toBe('POST');
    expect(wrapper.text()).toContain('等待处理');
    await vi.advanceTimersByTimeAsync(2500);
    expect(wrapper.text()).toContain('正在建立索引');
    await vi.advanceTimersByTimeAsync(2500);
    expect(wrapper.get('[role=status]').text().replace(/\s+/g, ' ')).toBe('向量化完成 · 7 个片段');
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('切换文件时丢弃上个文件的索引响应，失败文件可重新索引', async () => {
    let resolveFirst;
    let firstSignal;
    library((path, options) => {
      if (path.endsWith('/a/index')) {
        firstSignal = options.signal;
        return new Promise(resolve => { resolveFirst = resolve; });
      }
      expect(path).toBe('/api/ai/kb/files/b/index');
      return response(options.method === 'GET' ? { state: 'FAILED', error: 'Embedding 调用超时' } : { state: 'QUEUED' });
    });
    await flushPromises();
    const tree = wrapper.get('[aria-label="知识库目录"]');
    await tree.get('[aria-label="a.md"]').trigger('click');
    await flushPromises();
    await tree.get('[aria-label="b.md"]').trigger('click');
    await flushPromises();
    resolveFirst(response({ state: 'INDEXED', chunkCount: 999 }));
    await flushPromises();
    expect(firstSignal.aborted).toBe(true);
    const index = wrapper.get('[aria-label="检索索引"]');
    expect(index.text()).toContain('Embedding 调用超时');
    expect(index.text()).not.toContain('999');
    expect(index.find('button').exists()).toBe(false);
    await wrapper.findAll('button').find(button => button.text() === '编辑').trigger('click');
    await index.get('button').trigger('click');
    await flushPromises();
    expect(index.text()).toContain('等待处理');
  });

  it('ETL 未启用时文件仍可管理', async () => {
    library((path) => {
      expect(path).toBe('/api/ai/kb/files/a/index');
      return response({}, 404);
    });
    await flushPromises();
    await wrapper.get('[aria-label="a.md"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[aria-label="检索索引"]').text()).toContain('启用 ETL');
    expect(wrapper.find('.delete-button').exists()).toBe(false);
    await wrapper.findAll('button').find(button => button.text() === '编辑').trigger('click');
    expect(wrapper.get('.delete-button').exists()).toBe(true);
  });
});
