import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import KnowledgeImport from '../src/components/KnowledgeImport.vue';

const base = '/api/ai/kb';
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});
let wrapper;
afterEach(() => {
  wrapper?.unmount();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function storageStub(send, { manual = false } = {}) {
  const puts = [];
  class FakeRequest {
    upload = {};
    headers = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    getResponseHeader(name) { return name === 'ETag' ? this.eTag : null; }
    send(body) {
      this.body = body;
      puts.push(this);
      if (!manual) {
        this.upload.onprogress({ loaded: body.size });
        this.finish();
      }
    }
    finish() {
      Object.assign(this, { status: 200, ...send?.(this) });
      this.onload();
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  return puts;
}

async function click(text) {
  const button = wrapper.findAll('button').find(item => item.text() === text);
  expect(button, text).toBeTruthy();
  await button.trigger('click');
  await flushPromises();
}

async function authorize(fetchImpl) {
  fetchImpl
    .mockResolvedValueOnce(json({ challengeId: 'c1' }))
    .mockResolvedValueOnce(json({ token: 'verified', expiresAt: new Date(Date.now() + 900000).toISOString() }));
  await click('发送验证码');
  await wrapper.get('#kb-code').setValue('10000000');
  await wrapper.get('form').trigger('submit');
  await flushPromises();
}

async function pickFiles(files) {
  const picker = wrapper.get('#kb-file');
  Object.defineProperty(picker.element, 'files', { configurable: true, value: files });
  await picker.trigger('change');
}

async function pickFile() {
  const file = new File(['abcd'], 'example.md', { type: 'text/markdown' });
  await pickFiles([file]);
  return file;
}

function mountEditor(props = {}) {
  return mount(KnowledgeImport, { props: { editing: true, ...props } });
}

const task = {
  taskId: 'id-1', taskToken: 'status-only', state: 'PENDING_UPLOAD', bucket: 'test-bucket',
  uploadMode: 'single', url: 'http://localhost:9000/signed', headers: { 'If-None-Match': '*' },
  objectKey: 'imports/id-1/example.md',
};

describe('Knowledge import', () => {
  it('keeps authorization in browse mode and drops an unstarted selection when editing ends', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    wrapper = mount(KnowledgeImport);
    await authorize(backend);
    expect(wrapper.find('#kb-file').exists()).toBe(false);
    await wrapper.setProps({ editing: true, targetDirectory: 'guides' });
    const pickerClick = vi.spyOn(wrapper.get('#kb-file').element, 'click');
    wrapper.vm.openPicker();
    expect(pickerClick).toHaveBeenCalledOnce();
    await wrapper.setProps({ targetDirectory: 'brands' });
    await pickFile();
    expect(wrapper.get('.kb-panel').text()).toContain('guides/example.md');
    await wrapper.setProps({ editing: false });
    expect(wrapper.find('.kb-panel').exists()).toBe(false);
    expect(wrapper.get('.kb-auth').text()).toContain('授权剩余');
    await wrapper.setProps({ editing: true });
    expect(wrapper.find('.kb-panel').exists()).toBe(false);
    expect(backend).toHaveBeenCalledTimes(2);
  });

  it('shows a sending indicator until the email request settles and prevents a second request', async () => {
    let finishMail;
    const backend = vi.fn(() => new Promise(resolve => { finishMail = resolve; }));
    vi.stubGlobal('fetch', backend);
    wrapper = mount(KnowledgeImport);
    const button = wrapper.get('.kb-auth button[type="button"]');

    await button.trigger('click');
    expect(button.text()).toContain('正在发送验证码');
    expect(button.attributes('aria-busy')).toBe('true');
    expect(button.element.disabled).toBe(true);
    expect(button.find('.kb-mail-spinner').exists()).toBe(true);
    await button.trigger('click');
    expect(backend).toHaveBeenCalledTimes(1);

    finishMail(json({ challengeId: 'c1' }));
    await flushPromises();
    expect(button.find('.kb-mail-spinner').exists()).toBe(false);
    expect(button.attributes('aria-busy')).toBe('false');
    expect(button.text()).toContain('秒后可重新发送');
    expect(wrapper.get('#kb-code').exists()).toBe(true);
  });

  it('distinguishes an unavailable backend from a mail error returned by that backend', async () => {
    const backend = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(json({ message: '授权邮件发送失败，请检查 SMTP 配置后重试' }, 502));
    vi.stubGlobal('fetch', backend);
    wrapper = mount(KnowledgeImport);
    await click('发送验证码');
    expect(wrapper.get('[role=alert]').text()).toContain('Spring Boot 是否已启动');
    await click('发送验证码');
    expect(wrapper.get('[role=alert]').text()).toContain('SMTP 配置');
  });

  it('verifies the email, registers metadata, PUTs the browser File directly and displays the READY receipt', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    const puts = storageStub();
    wrapper = mountEditor();
    expect(wrapper.get('#kb-file').element.disabled).toBe(true);
    await authorize(backend);
    const file = await pickFile();
    backend.mockResolvedValueOnce(json(task)).mockResolvedValueOnce(json({
      state: 'READY', filename: 'example.md', actualSize: 4, versionId: 'stored-version-1',
    }));
    await click('开始上传');
    const create = backend.mock.calls[2];
    expect(create[0]).toBe(base + '/imports');
    expect(JSON.parse(create[1].body)).toMatchObject({
      filename: 'example.md', contentType: 'text/markdown', size: 4, relativePath: 'example.md',
      sha256: '88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589',
      requestId: expect.any(String),
    });
    expect(create[1].headers['X-Task-Token']).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(create[1].headers.Authorization).toBe('Bearer verified');
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toBe(file);
    expect(puts[0].url).toBe(task.url);
    expect(puts[0].headers).toEqual(task.headers);
    const [url, request] = backend.mock.calls[3];
    expect(url).toBe(base + '/imports/id-1/complete');
    expect(request.headers['X-Task-Token']).toBe(task.taskToken);
    expect(wrapper.text()).toContain(task.objectKey);
    expect(wrapper.text()).toContain('READY');
    const receipt = wrapper.get('.kb-receipt').text();
    expect(receipt).toContain('example.md');
    expect(receipt).toContain('4 字节');
    expect(receipt).toContain('stored-version-1');
  });

  it('continues a multipart upload after reauthorization and confirms the original task with both ETags', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    const puts = storageStub(req => ({ eTag: '"' + req.url.slice(-1) + '"' }));
    wrapper = mountEditor();
    await authorize(backend);
    await pickFile();
    backend.mockResolvedValueOnce(json({ ...task, uploadMode: 'multipart', partSize: 2 }))
      .mockResolvedValueOnce(json({ url: 'http://localhost:9000/part-1' }))
      .mockResolvedValueOnce(json({ detail: '授权已过期' }, 401));
    await click('开始上传');
    expect(wrapper.get('[role=alert]').text()).toContain('授权已过期');
    await authorize(backend);
    backend.mockResolvedValueOnce(json({ url: 'http://localhost:9000/part-2' }))
      .mockResolvedValueOnce(json({ state: 'READY' }));
    await click('继续上传');
    expect(puts.map(put => [put.url, put.body.size])).toEqual([
      ['http://localhost:9000/part-1', 2], ['http://localhost:9000/part-2', 2],
    ]);
    expect(JSON.parse(backend.mock.calls.at(-1)[1].body)).toEqual({
      parts: [{ partNumber: 1, eTag: '"1"' }, { partNumber: 2, eTag: '"2"' }],
    });
    expect(backend.mock.calls.filter(([url]) => url === base + '/imports')).toHaveLength(1);
    expect(wrapper.text()).toContain('READY');
  });

  it('keeps both directory paths, skips matching originals and fixes the batch destination when selected', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    const puts = storageStub();
    wrapper = mountEditor({ targetDirectory: '美妆' });
    await authorize(backend);
    const files = ['source/README.md', 'source/brands/README.md'].map(path => {
      const file = new File(['abcd'], 'README.md');
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      return file;
    });
    const picker = wrapper.get('#kb-folder');
    Object.defineProperty(picker.element, 'files', { value: files });
    await picker.trigger('change');
    await wrapper.setProps({ targetDirectory: '另一个目录' });
    backend.mockResolvedValueOnce(json({state:'UNCHANGED'})).mockResolvedValueOnce(json({state:'UNCHANGED'}));
    await click('开始上传');
    expect(backend.mock.calls.slice(2).map(([, req]) => JSON.parse(req.body).relativePath))
      .toEqual(['美妆/README.md', '美妆/brands/README.md']);
    expect(puts).toHaveLength(0);
    expect(wrapper.emitted('imported')).toHaveLength(1);
    expect(wrapper.get('details').findAll('li').map(row => row.text())).toEqual([
      expect.stringContaining('美妆/README.md'), expect.stringContaining('美妆/brands/README.md'),
    ]);
    expect(wrapper.get('details').text()).toContain('内容未变化');
  });

  it('keeps one byte-weighted progress bar across files and waits for the final receipt before 100%', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    const puts = storageStub(undefined, { manual: true });
    wrapper = mountEditor();
    await authorize(backend);
    await pickFiles([new File(['1234'], 'small.md'), new File(['123456789012'], 'large.md')]);
    const selector = 'progress[aria-label="整批导入进度"]';
    const bar = wrapper.get(selector).element;
    function expectProgress(percent) {
      expect(wrapper.findAll('progress')).toHaveLength(1);
      expect(wrapper.get(selector).element).toBe(bar);
      expect(bar.value).toBe(percent);
    }
    expectProgress(0);
    let release;
    const lastReceipt = new Promise(resolve => { release = resolve; });
    backend.mockResolvedValueOnce(json(task)).mockResolvedValueOnce(json({ state: 'READY' }))
      .mockResolvedValueOnce(json({ ...task, taskId: 'id-2' })).mockReturnValueOnce(lastReceipt);

    await click('开始上传');
    await vi.waitFor(() => expect(puts).toHaveLength(1));
    await wrapper.setProps({ editing: false });
    expect(wrapper.find('.kb-panel .send-button').exists()).toBe(false);
    puts[0].upload.onprogress({ loaded: 4 });
    puts[0].finish();
    await vi.waitFor(() => expect(puts).toHaveLength(2));
    expectProgress(25);
    expect(wrapper.emitted('imported')).toBeUndefined();
    puts[1].upload.onprogress({ loaded: 4 });
    await flushPromises();
    expectProgress(50);
    puts[1].upload.onprogress({ loaded: 12 });
    puts[1].finish();
    await flushPromises();
    expect(backend.mock.calls.at(-1)[0]).toBe(base + '/imports/id-2/complete');
    expectProgress(99);
    release(json({ state: 'READY' }));
    await flushPromises();
    expectProgress(100);
    expect(wrapper.emitted('imported')).toHaveLength(1);
  });

  it('counts skipped and rejected files as processed and reports each outcome at the end', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    const puts = storageStub();
    wrapper = mountEditor();
    await authorize(backend);
    await pickFiles([new File(['old'], 'old.md'), new File(['bad'], 'rejected.md'), new File(['new'], 'new.md')]);
    backend.mockResolvedValueOnce(json({ state: 'UNCHANGED' }))
      .mockResolvedValueOnce(json({ detail: '文件过大' }, 413))
      .mockResolvedValueOnce(json(task)).mockResolvedValueOnce(json({ state: 'READY' }));
    await click('开始上传');
    await vi.waitFor(() => expect(wrapper.get('progress[aria-label="整批导入进度"]').element.value).toBe(100));
    expect(puts).toHaveLength(1);
    expect(wrapper.text()).toContain('已核验 1');
    expect(wrapper.text()).toContain('已跳过 1');
    expect(wrapper.text()).toContain('失败 1');
    expect(wrapper.get('details').findAll('li').map(row => row.text())).toEqual([
      expect.stringContaining('内容未变化'), expect.stringContaining('文件过大'), expect.stringContaining('new.md'),
    ]);
    expect(wrapper.emitted('imported')).toHaveLength(1);
  });

  it('keeps batch progress on retry and refreshes the library once per pause or completion', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    const puts = storageStub(undefined, { manual: true });
    wrapper = mountEditor();
    await authorize(backend);
    await pickFiles([new File(['1234'], 'first.md'), new File(['123456789012'], 'second.md')]);
    const bar = wrapper.get('progress[aria-label="整批导入进度"]').element;
    backend.mockResolvedValueOnce(json(task)).mockResolvedValueOnce(json({ state: 'READY' }))
      .mockResolvedValueOnce(json({ ...task, taskId: 'id-2' }));
    await click('开始上传');
    await vi.waitFor(() => expect(puts).toHaveLength(1));
    puts[0].finish();
    await vi.waitFor(() => expect(puts).toHaveLength(2));
    puts[1].upload.onprogress({ loaded: 4 });
    puts[1].onerror();
    await flushPromises();
    expect(bar.value).toBe(50);
    expect(wrapper.emitted('imported')).toHaveLength(1);

    backend.mockResolvedValueOnce(json({ detail: '原件尚未上传' }, 409))
      .mockResolvedValueOnce(json({ url: 'http://localhost:9000/retry' }))
      .mockResolvedValueOnce(json({ state: 'READY' }));
    await click('继续上传');
    await vi.waitFor(() => expect(puts).toHaveLength(3));
    puts[2].upload.onprogress({ loaded: 2 });
    await flushPromises();
    expect(wrapper.get('progress[aria-label="整批导入进度"]').element).toBe(bar);
    expect(bar.value).toBe(50);
    puts[2].upload.onprogress({ loaded: 8 });
    await flushPromises();
    expect(bar.value).toBe(75);
    puts[2].finish();
    await flushPromises();
    expect(bar.value).toBe(100);
    expect(wrapper.emitted('imported')).toHaveLength(2);
    expect(backend.mock.calls.filter(([url]) => url === base + '/imports')).toHaveLength(2);
  });

  it('reuses the file request identity after losing the registration response', async () => {
    const backend = vi.fn();
    vi.stubGlobal('fetch', backend);
    wrapper = mountEditor();
    await authorize(backend);
    await pickFile();
    backend.mockRejectedValueOnce(new TypeError('连接中断')).mockResolvedValueOnce(json({state:'UNCHANGED'}));
    await click('开始上传');
    await click('开始上传');
    expect(backend.mock.calls[2][1]).toEqual(backend.mock.calls[3][1]);
    expect(wrapper.text()).toContain('内容未变化');
  });
});
