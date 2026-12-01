import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import KnowledgeLibrary from '../src/components/KnowledgeLibrary.vue';
import KnowledgeImport from '../src/components/KnowledgeImport.vue';

let wrapper;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const file = (path, documentId) => ({
  kind: 'file', name: path.split('/').at(-1), path, documentId, currentTaskId: 'old', latestState: 'FAILED',
});
const folder = (path) => ({ kind: 'folder', name: path.split('/').at(-1), path });
const readme = file('docs/A & B/README.md', 'doc-inner');
const importedGrant = () => sessionStorage.setItem('ai-agent.kb.grant',
  JSON.stringify({ token: 'test-grant', expiresAt: new Date(Date.now() + 60_000).toISOString() }));
function mountLibrary(fetchImpl) {
  vi.stubGlobal('fetch', fetchImpl);
  wrapper = mount(KnowledgeLibrary);
  return wrapper;
}
function action(text) {
  const found = wrapper.findAll('button').find(button => button.text() === text);
  expect(found, text).toBeTruthy();
  return found;
}

async function openForDelete(remove) {
  const docs = [readme, file('docs/A & B/other.md', 'doc-other')];
  history.replaceState(null, '', '/?view=knowledge&dir=docs%2FA+%26+B');
  importedGrant();
  const backend = vi.fn(async (url, options) => {
    if (url.endsWith('/upload-auth/status')) return json({ resendAt: null });
    expect(options.headers.Authorization).toBe('Bearer test-grant');
    if (options.method === 'DELETE') {
      expect(url).toBe('/api/ai/kb/files/doc-inner');
      const response = await remove();
      if (response.ok) docs.splice(0, 1);
      return response;
    }
    const match = docs.find(doc => url.endsWith('/' + doc.documentId));
    if (match) return json({ path: match.path, current: { filename: match.name } });
    const parent = new URL(url, location.origin).searchParams.get('parent');
    const pages = { '': [folder('docs')], docs: [folder('docs/A & B')], 'docs/A & B': docs };
    return json({ entries: pages[parent] || [], nextOffset: null });
  });
  mountLibrary(backend);
  await flushPromises();
  expect(wrapper.find('button.delete-button').exists()).toBe(false);
  await wrapper.get('button[aria-label="docs/A & B/README.md"]').trigger('click');
  await flushPromises();
  await action('编辑').trigger('click');
  await action('删除文件').trigger('click');
  return backend;
}
afterEach(() => {
  wrapper?.unmount();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('knowledge file workspace', () => {
  it('restores the directory, collapses a folder, and downloads the current version after a failed update', async () => {
    history.replaceState(null, '', '/?view=knowledge&dir=docs%2FA+%26+B');
    importedGrant();
    const pages = { '': [folder('docs'), file('README.md', 'doc-root')], docs: [folder('docs/A & B')], 'docs/A & B': [readme] };
    const backend = vi.fn(async (path, options) => {
      expect(options.headers.Authorization).toBe('Bearer test-grant');
      if (path.endsWith('/download')) return json({ url: 'http://localhost:9000/ai-agent-kb/source' });
      if (path.endsWith('/doc-inner')) {
        return json({ path: readme.path, current: { verifiedSha256: 'aa', actualSize: 5, filename: 'README.md', versionId: 'live-version' },
          latest: { state: 'FAILED', lastError: '新版指纹不匹配' } });
      }
      const parent = new URL(path, location.origin).searchParams.get('parent');
      return json({ parent, entries: pages[parent], nextOffset: null });
    });
    mountLibrary(backend);
    await flushPromises();
    expect(backend).toHaveBeenCalledTimes(3);
    const tree = wrapper.get('nav[aria-label="知识库目录"]');
    const docs = () => tree.get('button[aria-label="docs"]');
    await docs().trigger('click');
    expect(docs().attributes('aria-expanded')).toBe('false');
    expect(docs().text()).toContain('📁');
    expect(tree.find('button[aria-label="docs/A & B"]').exists()).toBe(false);
    expect(wrapper.findComponent(KnowledgeImport).props('targetDirectory')).toBe('docs');
    await docs().trigger('click');
    expect(docs().text()).toContain('📂');
    await tree.get('button[aria-label="docs/A & B/README.md"]').trigger('click');
    await flushPromises();
    const detail = wrapper.get('[aria-label="文件详情"]');
    expect(detail.text()).toContain('live-version');
    expect(detail.text()).toContain('新版指纹不匹配');
    expect(new URL(location.href).searchParams.get('dir')).toBe('docs/A & B');
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      expect(this.href).toBe('http://localhost:9000/ai-agent-kb/source');
    });
    await detail.findAll('button').find(button => button.text().includes('下载')).trigger('click');
    await flushPromises();
    expect(download).toHaveBeenCalledOnce();
  });

  it('lazily loads a second page and clears all file metadata when the grant expires', async () => {
    importedGrant();
    const backend = vi.fn()
      .mockResolvedValueOnce(json({ entries: [file('first.md', '1')], nextOffset: 1 }))
      .mockResolvedValueOnce(json({ entries: [file('second.md', '2')], nextOffset: null }))
      .mockResolvedValueOnce(json({ message: '授权已过期' }, 401));
    mountLibrary(backend);
    await flushPromises();
    expect(wrapper.text()).not.toContain('second.md');
    await wrapper.get('.more').trigger('click');
    await flushPromises();
    expect(backend.mock.calls[1][0]).toContain('offset=1');
    expect(wrapper.text()).toContain('first.md');
    expect(wrapper.text()).toContain('second.md');
    await action('刷新目录').trigger('click');
    await flushPromises();
    expect(wrapper.text()).not.toContain('first.md');
    expect(wrapper.text()).toContain('验证下方开发者邮箱');
    expect(sessionStorage.getItem('ai-agent.kb.grant')).toBeNull();
  });

  it('discards responses from an old grant and makes no file request before authorization', async () => {
    let resolveRequest;
    const backend = vi.fn(path => path.endsWith('/upload-auth/status')
      ? Promise.resolve(json({ resendAt: null }))
      : new Promise(resolve => { resolveRequest = resolve; }));
    mountLibrary(backend);
    await flushPromises();
    expect(backend.mock.calls.map(([path]) => path)).toEqual(['/api/ai/kb/upload-auth/status']);
    const auth = wrapper.findComponent(KnowledgeImport);
    auth.vm.$emit('authorized', 'old-grant');
    await flushPromises();
    auth.vm.$emit('authorized', null);
    resolveRequest(json({ entries: [file('private.md', 'doc')], nextOffset: null }));
    await flushPromises();
    expect(wrapper.text()).not.toContain('private.md');
  });

  it('shows the full directory index summary and per-file states from the paged list, before opening any file', async () => {
    importedGrant();
    const backend = vi.fn(async (path) => {
      expect(path).toContain('/files?');
      return json({
        entries: [
          folder('nested'),
          { ...file('ready.md', 'a'), latestState: 'READY', indexState: 'INDEXED', chunkCount: 17 },
          { ...file('next.md', 'b'), latestState: 'READY', indexState: 'QUEUED', chunkCount: 0 },
        ],
        nextOffset: 3,
        indexSummary: { enabled: true, total: 12, counts: { INDEXED: 7, PROCESSING: 3, QUEUED: 2 } },
      });
    });
    mountLibrary(backend);
    await flushPromises();
    const summary = wrapper.get('[aria-label="目录入库进度"]');
    expect(summary.text()).toMatch(/\b7\b/);
    expect(summary.text()).toMatch(/\b12\b/);
    const row = name => wrapper.findAll('.file-row').find(button => button.text().includes(name));
    expect(row('ready.md').text()).toContain('已入库');
    expect(row('ready.md').text()).toContain('17 个片段');
    expect(row('next.md').text()).toContain('等待入库');
    expect(backend).toHaveBeenCalledTimes(1);
  });

  it('refreshes ETL progress without dropping a checked file on the second page, then stops polling', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    importedGrant();
    let finished = false;
    const offsets = [];
    mountLibrary(async (url) => {
      const offset = Number(new URL(url, location.origin).searchParams.get('offset'));
      offsets.push(offset);
      const name = offset ? 'b' : 'a';
      return json({
        entries: [{ ...file(name + '.md', name), indexState: finished || offset ? 'INDEXED' : 'PROCESSING', chunkCount: 3 }],
        nextOffset: offset ? null : 1,
        indexSummary: { enabled: true, total: 2, counts: finished ? { INDEXED: 2 } : { INDEXED: 1, PROCESSING: 1 } },
      });
    });
    await flushPromises();
    await action('编辑').trigger('click');
    await action('加载更多文件').trigger('click');
    await flushPromises();
    await wrapper.get('input[aria-label="选择 b.md"]').setValue(true);
    finished = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(offsets).toEqual([0, 1, 0, 1]);
    expect(wrapper.get('input[aria-label="选择 b.md"]').element.checked).toBe(true);
    expect(wrapper.get('[aria-label="目录入库进度"]').text()).toMatch(/2\s*\/\s*2/);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(offsets).toHaveLength(4);
  });

  it('keeps browsing separate from editing, and drops selections and pending deletions on exit', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const remove = vi.fn();
    await openForDelete(remove);
    await action('退出编辑').trigger('click');
    expect(wrapper.find('[aria-label="确认删除文件"]').exists()).toBe(false);
    expect(wrapper.get('.library-browser').attributes('data-drawer')).toBe('detail');
    expect(wrapper.get('[aria-label="文件详情"]').text()).toContain(readme.path);
    expect(wrapper.findAll('button').some(button => button.text().includes('下载'))).toBe(true);
    expect(action('刷新目录').element.disabled).toBe(false);
    for (const text of ['删除文件', '批量删除', '删除整个目录', '上传文件', '上传文件夹']) {
      expect(wrapper.findAll('button').some(button => button.text() === text)).toBe(false);
    }
    expect(wrapper.find('input[aria-label="选择 ' + readme.path + '"]').exists()).toBe(false);
    await action('编辑').trigger('click');
    expect(wrapper.findComponent(KnowledgeImport).props('editing')).toBe(true);
    await wrapper.get('input[aria-label="选择 ' + readme.path + '"]').setValue(true);
    await action('批量删除').trigger('click');
    expect(wrapper.get('[aria-label="确认批量删除"]').text()).toContain(readme.path);
    await action('退出编辑').trigger('click');
    await action('编辑').trigger('click');
    expect(wrapper.find('[aria-label="确认批量删除"]').exists()).toBe(false);
    expect(wrapper.get('input[aria-label="选择 ' + readme.path + '"]').element.checked).toBe(false);
    expect(action('批量删除').element.disabled).toBe(true);
    await action('删除整个目录').trigger('click');
    expect(wrapper.find('[aria-label="确认删除整个目录"]').exists()).toBe(true);
    await action('退出编辑').trigger('click');
    expect(wrapper.find('[aria-label="确认删除整个目录"]').exists()).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it('confirms the full path, supports cancel, then removes only the selected file after a 204', async () => {
    let finish;
    const remove = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const backend = await openForDelete(remove);
    const confirmation = wrapper.get('[aria-label="确认删除文件"]');
    expect(confirmation.text()).toContain(readme.path);
    expect(confirmation.text()).toContain('历史版本');
    await action('取消').trigger('click');
    expect(remove).not.toHaveBeenCalled();
    expect(wrapper.find('[aria-label="确认删除文件"]').exists()).toBe(false);
    await action('删除文件').trigger('click');
    await action('确认删除').trigger('click');
    expect(action('正在删除…').element.disabled).toBe(true);
    expect(wrapper.find('button[aria-label="docs/A & B/README.md"]').exists()).toBe(true);
    finish(new Response(null, { status: 204 }));
    await flushPromises();
    expect(backend.mock.calls.filter(([, opts]) => opts.method === 'DELETE')).toHaveLength(1);
    expect(wrapper.text()).toContain('已删除「' + readme.path + '」及其历史版本。');
    expect(wrapper.find('[aria-label="文件详情"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="docs/A & B/README.md"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="docs/A & B/other.md"]').exists()).toBe(true);
  });

  it('keeps the file on rejection and distinguishes queued RustFS cleanup after retry', async () => {
    const remove = vi.fn().mockResolvedValueOnce(json({ message: '该文件有上传任务正在进行' }, 409))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    await openForDelete(remove);
    await action('确认删除').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).toContain('有上传任务正在进行');
    expect(wrapper.get('[aria-label="确认删除文件"]').text()).toContain(readme.path);
    expect(wrapper.find('button[aria-label="docs/A & B/README.md"]').exists()).toBe(true);
    await action('确认删除').trigger('click');
    await flushPromises();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain('已从目录移除，原件及历史版本正在后台清理');
    expect(wrapper.find('button[aria-label="docs/A & B/README.md"]').exists()).toBe(false);
  });

  it('keeps the next file selected if navigation happens during deletion', async () => {
    let finish;
    await openForDelete(() => new Promise(resolve => { finish = resolve; }));
    await action('确认删除').trigger('click');
    await wrapper.get('button[aria-label="docs/A & B/other.md"]').trigger('click');
    await flushPromises();
    finish(new Response(null, { status: 204 }));
    await flushPromises();
    expect(wrapper.get('[aria-label="文件详情"]').text()).toContain('other.md');
    expect(wrapper.find('button[aria-label="docs/A & B/README.md"]').exists()).toBe(false);
  });

  it('requires a new grant if authorization expires before confirming deletion', async () => {
    await openForDelete(() => json({ message: '授权已过期' }, 401));
    await action('确认删除').trigger('click');
    await flushPromises();
    expect(wrapper.find('[aria-label="文件详情"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('去验证邮箱');
    expect(wrapper.text()).not.toContain('已删除「');
    expect(wrapper.find('input[type=checkbox]').exists()).toBe(false);
    expect(wrapper.findComponent(KnowledgeImport).props('editing')).toBe(false);
  });
});

describe('bulk file deletion', () => {
  const all = 'input[aria-label="全选已加载的文件"]';
  const checkbox = path => 'input[aria-label="选择 ' + path + '"]';

  async function mountDirectory(remove) {
    importedGrant();
    const root = [folder('docs'), file('a.md', 'a'), file('b.md', 'b'), file('c.md', 'c'), file('unloaded.md', 'd')];
    const nested = [file('docs/a.md', 'other-a')];
    mountLibrary(async (url, options) => {
      if (url.endsWith('/upload-auth/status')) return json({ resendAt: null });
      expect(options.headers.Authorization).toBe('Bearer test-grant');
      if (options.method === 'DELETE') {
        const id = url.split('/').at(-1);
        const response = await remove(id);
        if (response.ok) {
          const index = root.findIndex(entry => entry.documentId === id);
          if (index !== -1) root.splice(index, 1);
        }
        return response;
      }
      const params = new URL(url, location.origin).searchParams;
      const entries = params.get('parent') === 'docs' ? nested : root;
      const offset = Number(params.get('offset'));
      const end = offset + 4;
      return json({ entries: entries.slice(offset, end), nextOffset: end < entries.length ? end : null });
    });
    await flushPromises();
    await action('编辑').trigger('click');
  }

  it('selects only loaded files, cancels without deleting, and clears selection on navigation', async () => {
    const remove = vi.fn();
    await mountDirectory(remove);
    await wrapper.get(all).setValue(true);
    expect(wrapper.find(checkbox('docs')).exists()).toBe(false);
    await action('批量删除').trigger('click');
    const confirm = wrapper.get('[aria-label="确认批量删除"]');
    expect(confirm.text()).toContain('a.md');
    expect(confirm.text()).toContain('c.md');
    expect(confirm.text()).not.toContain('unloaded.md');
    await action('取消').trigger('click');
    expect(remove).not.toHaveBeenCalled();
    await wrapper.get('button[aria-label="docs"]').trigger('click');
    await flushPromises();
    expect(wrapper.get(checkbox('docs/a.md')).element.checked).toBe(false);
    await wrapper.get('nav[aria-label="知识库目录"] button[aria-label="美妆知识库"]').trigger('click');
    expect(wrapper.get(checkbox('a.md')).element.checked).toBe(false);
  });

  it('sends one delete at a time and retries only the file rejected by the backend', async () => {
    let finishFirst;
    const remove = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValueOnce(json({ message: '该文件有上传任务正在进行' }, 409))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await mountDirectory(remove);
    await wrapper.get(all).setValue(true);
    await action('批量删除').trigger('click');
    await action('确认删除').trigger('click');
    expect(remove.mock.calls).toEqual([['a']]);
    finishFirst(new Response(null, { status: 204 }));
    await flushPromises();
    expect(remove.mock.calls).toEqual([['a'], ['b'], ['c']]);
    expect(wrapper.text()).toContain('该文件有上传任务正在进行');
    expect(wrapper.text()).toContain('后台清理');
    expect(wrapper.find(checkbox('a.md')).exists()).toBe(false);
    expect(wrapper.find(checkbox('c.md')).exists()).toBe(false);
    expect(wrapper.get(checkbox('b.md')).element.checked).toBe(true);
    await action('批量删除').trigger('click');
    await action('确认删除').trigger('click');
    await flushPromises();
    expect(remove.mock.calls).toEqual([['a'], ['b'], ['c'], ['b']]);
  });

  it('stops sending requests when the grant expires during a batch', async () => {
    const remove = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ message: '授权已过期' }, 401));
    await mountDirectory(remove);
    await wrapper.get(all).setValue(true);
    await action('批量删除').trigger('click');
    await action('确认删除').trigger('click');
    await flushPromises();
    expect(remove.mock.calls).toEqual([['a'], ['b']]);
    expect(sessionStorage.getItem('ai-agent.kb.grant')).toBeNull();
    expect(wrapper.text()).toContain('去验证邮箱');
    expect(wrapper.find(checkbox('b.md')).exists()).toBe(false);
  });
});

describe('recursive directory deletion', () => {
  const path = 'docs/A & B';
  const sibling = 'docs/A & B-extra';
  const targetButton = () => action('删除整个目录');
  const confirm = () => action('确认删除整个目录');
  const dirParam = () => new URL(location.href).searchParams.get('dir');

  async function browse(remove, { keepSibling = true } = {}) {
    history.replaceState(null, '', '/?view=knowledge&' + new URLSearchParams({ dir: path }));
    importedGrant();
    let removed = false;
    const backend = vi.fn(async (url, options) => {
      if (url.endsWith('/upload-auth/status')) return json({ resendAt: null });
      expect(options.headers.Authorization).toBe('Bearer test-grant');
      const parsed = new URL(url, location.origin);
      if (options.method === 'DELETE') {
        expect(parsed.pathname).toBe('/api/ai/kb/directories');
        expect(parsed.searchParams.get('path')).toBe(path);
        const response = await remove();
        if (response.ok) removed = true;
        return response;
      }
      const parent = parsed.searchParams.get('parent');
      if (!parent) return json({ entries: !removed || keepSibling ? [folder('docs')] : [], nextOffset: null });
      if (parent === 'docs') {
        const entries = [...(removed ? [] : [folder(path)]), ...(keepSibling ? [folder(sibling)] : [])];
        return json({ entries, nextOffset: null });
      }
      if (parent === path && !removed) return json({ entries: [folder(path + '/nested')], nextOffset: 1 });
      return json({ entries: [], nextOffset: null });
    });
    mountLibrary(backend);
    await flushPromises();
    await action('编辑').trigger('click');
    return backend;
  }

  it('confirms the full directory and deletes it in one request, including documents outside the displayed page', async () => {
    const remove = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const backend = await browse(remove);
    await targetButton().trigger('click');
    const prompt = wrapper.get('[aria-label="确认删除整个目录"]');
    expect(prompt.text()).toContain(path);
    expect(prompt.text()).toContain('尚未加载的文件');
    await action('取消').trigger('click');
    expect(remove).not.toHaveBeenCalled();
    await targetButton().trigger('click');
    await confirm().trigger('click');
    await flushPromises();
    expect(remove).toHaveBeenCalledOnce();
    expect(backend.mock.calls.some(([url]) => url.includes('offset=1'))).toBe(false);
    expect(dirParam()).toBe('docs');
    expect(wrapper.findComponent(KnowledgeImport).props('targetDirectory')).toBe('docs');
    expect(wrapper.find('button[aria-label="' + path + '"]').exists()).toBe(false);
    expect(wrapper.find('button[aria-label="' + sibling + '"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('已删除整个目录「' + path + '」');
  });

  it('returns to the root when the last branch disappears and reports deferred cleanup', async () => {
    const remove = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    await browse(remove, { keepSibling: false });
    await targetButton().trigger('click');
    await confirm().trigger('click');
    await flushPromises();
    expect(dirParam()).toBeNull();
    expect(wrapper.find('button[aria-label="docs"]').exists()).toBe(false);
    expect(wrapper.find('.delete-directory-button').exists()).toBe(false);
    expect(wrapper.text()).toContain('原件及历史版本正在后台清理');
  });

  it('keeps the directory on conflict and clears the confirmation if a retry needs a new grant', async () => {
    const remove = vi.fn().mockResolvedValueOnce(json({ message: '子文件正在上传' }, 409))
      .mockResolvedValueOnce(json({ message: '请重新验证邮箱' }, 401));
    await browse(remove);
    await targetButton().trigger('click');
    await confirm().trigger('click');
    await flushPromises();
    expect(dirParam()).toBe(path);
    expect(wrapper.get('[role=alert]').text()).toContain('子文件正在上传');
    await confirm().trigger('click');
    await flushPromises();
    expect(wrapper.find('[aria-label="确认删除整个目录"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('去验证邮箱');
    expect(sessionStorage.getItem('ai-agent.kb.grant')).toBeNull();
  });
});
