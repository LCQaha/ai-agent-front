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
  await action('删除文件').trigger('click');
  return backend;
}
afterEach(() => {
  wrapper?.unmount();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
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
    await detail.get('button').trigger('click');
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
    await wrapper.get('.directory-bar > button').trigger('click');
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
  });
});
