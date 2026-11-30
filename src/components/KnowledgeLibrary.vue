<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowReactive, watch } from 'vue';
import KnowledgeImport from './KnowledgeImport.vue';
import { deleteKnowledgeFile, getKnowledgeDownload, listKnowledgeFiles, readKnowledgeFile } from '../api/knowledge.js';

const props = defineProps({ active: { type: Boolean, default: true } });
const upload = ref(null);
const token = ref('');
const directory = ref(new URLSearchParams(location.search).get('dir') || '');
const expanded = ref(new Set(ancestors(directory.value)));
const folders = shallowReactive(new Map());
const currentFolder = computed(() => folders.get(directory.value));
const selected = ref('');
const detail = ref(null);
const detailError = ref('');
const downloading = ref(false);
const confirmingDelete = ref(false);
const deletingId = ref('');
const deleteButton = ref(null);
const cancelButton = ref(null);
const deletionNotice = ref(null);
let detailRequest = 0;
let importRefresh;
let refreshOnReturn = false;

const rootEntry = { kind: 'folder', path: '', name: '美妆知识库' };
const states = {
  PENDING_UPLOAD: '等待上传', VERIFYING: '正在核验', READY: '原件已就绪', EXPIRED: '上传已过期',
  SUPERSEDED: '已被更新取代', FAILED: '导入失败', UNCHANGED: '内容未变化',
};
function stateLabel(state) { return states[state] || state || '尚无上传记录'; }
function parentOf(path) { return path.slice(0, Math.max(0, path.lastIndexOf('/'))); }
function ancestors(path) {
  const paths = [''];
  for (const segment of path.split('/').filter(Boolean)) paths.push([paths.at(-1), segment].filter(Boolean).join('/'));
  return paths;
}
function writeLocation() {
  if (!props.active) return;
  const url = new URL(location.href);
  url.searchParams.set('view', 'knowledge');
  if (directory.value) url.searchParams.set('dir', directory.value); else url.searchParams.delete('dir');
  history.replaceState(history.state, '', url);
}

const tree = computed(() => {
  const visible = [];
  function visit(node, level) {
    visible.push({ node, level });
    if (node.kind !== 'folder' || !expanded.value.has(node.path)) return;
    const page = folders.get(node.path);
    for (const child of page?.entries || []) visit(child, level + 1);
    if (page?.nextOffset != null) visible.push({ node: { kind: 'more', path: node.path, name: '加载更多' }, level: level + 1 });
  }
  visit(rootEntry, 0);
  return visible;
});

function handleAuthError(err) {
  if (err.status === 401) {
    upload.value?.forgetGrant();
    return true;
  }
  return false;
}

async function loadFolder(path, { force = false, more = false } = {}) {
  const grant = token.value;
  const previous = folders.get(path);
  if (!grant || !props.active) return;
  if (more && (previous?.nextOffset == null || previous.loading)) return;
  if (!force && !more && previous && !previous.error) return;
  // Each call owns a specific page snapshot. A late response cannot replace a new grant or refresh.
  const pending = { entries: previous?.entries || [], nextOffset: previous?.nextOffset ?? null, loading: true };
  folders.set(path, pending);
  try {
    const reply = await listKnowledgeFiles(path, more ? previous.nextOffset : 0, grant);
    if (folders.get(path) !== pending) return;
    const entries = more ? [...previous.entries, ...reply.entries] : reply.entries;
    folders.set(path, { entries: [...new Map(entries.map(entry => [entry.path, entry])).values()], nextOffset: reply.nextOffset });
  } catch (err) {
    if (folders.get(path) !== pending || handleAuthError(err)) return;
    folders.set(path, { ...pending, loading: false, error: err.message });
  }
}

function clearSelection() {
  selected.value = '';
  detail.value = null;
  detailError.value = '';
  downloading.value = false;
  confirmingDelete.value = false;
  deletionNotice.value = null;
  detailRequest++;
}
function authorize(grant) {
  if (token.value === (grant || '')) return;
  folders.clear();
  clearSelection();
  token.value = grant || '';
}
watch([() => props.active, token], ([active, grant]) => {
  if (!active) return;
  writeLocation();
  if (grant && refreshOnReturn) {
    refreshOnReturn = false;
    refresh();
  }
  if (grant) for (const path of ancestors(directory.value)) void loadFolder(path);
}, { immediate: true });

function openFolder(path, toggle = false) {
  clearSelection();
  const close = toggle && expanded.value.has(path);
  for (const ancestor of ancestors(path)) expanded.value.add(ancestor);
  if (close) expanded.value.delete(path);
  directory.value = path;
  writeLocation();
  void loadFolder(path);
}
async function loadDetail() {
  if (!selected.value || !token.value) return;
  const request = ++detailRequest;
  detailError.value = '';
  try {
    const result = await readKnowledgeFile(selected.value, token.value);
    if (request === detailRequest) detail.value = result;
  } catch (err) {
    if (request === detailRequest && !handleAuthError(err)) detailError.value = err.message;
  }
}
function openFile(entry) {
  openFolder(parentOf(entry.path));
  selected.value = entry.documentId;
  void loadDetail();
}
function choose(entry, toggle = false) {
  if (entry.kind === 'folder') openFolder(entry.path, toggle);
  else if (entry.kind === 'more') void loadFolder(entry.path, { more: true });
  else openFile(entry);
}
function refresh() {
  if (!props.active) {
    refreshOnReturn = true;
    return;
  }
  for (const path of [...folders.keys()]) {
    if (path === directory.value || expanded.value.has(path)) void loadFolder(path, { force: true });
    else folders.delete(path);
  }
  void loadDetail();
}
function imported() {
  clearTimeout(importRefresh);
  importRefresh = setTimeout(refresh, 200);
}
onBeforeUnmount(() => { clearTimeout(importRefresh); token.value = ''; folders.clear(); clearSelection(); });

async function showDeleteConfirmation(open) {
  confirmingDelete.value = open;
  detailError.value = '';
  await nextTick();
  (open ? cancelButton.value : deleteButton.value)?.focus();
}

async function removeFile() {
  const id = selected.value;
  const grant = token.value;
  const path = detail.value?.path;
  if (!confirmingDelete.value || !id || !grant || !path || deletingId.value) return;
  deletingId.value = id;
  detailError.value = '';
  deletionNotice.value = null;
  try {
    const status = await deleteKnowledgeFile(id, grant);
    if (status !== 202 && status !== 204) throw new Error('未知的删除结果');
    if (token.value !== grant) return;
    if (selected.value === id) clearSelection();
    const parent = parentOf(path);
    const page = folders.get(parent);
    if (page) folders.set(parent, { ...page, entries: page.entries.filter(entry => entry.documentId !== id) });
    deletionNotice.value = { message: status === 202
      ? '「' + path + '」已从目录移除，原件及历史版本正在后台清理。'
      : '已删除「' + path + '」及其历史版本。' };
    refresh();
  } catch (err) {
    if (token.value !== grant || handleAuthError(err)) return;
    const message = err.status ? err.message : '未收到删除结果，请刷新目录核对后重试。';
    if (selected.value === id) detailError.value = message;
    else deletionNotice.value = { message: path + ' · ' + message, error: true };
  } finally {
    deletingId.value = '';
  }
}

async function download() {
  const id = selected.value;
  const grant = token.value;
  if (!id || !detail.value?.current || downloading.value) return;
  downloading.value = true;
  detailError.value = '';
  try {
    const { url } = await getKnowledgeDownload(id, grant);
    if (selected.value !== id || token.value !== grant) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = detail.value.current.filename;
    link.rel = 'noreferrer';
    document.body.append(link);
    link.click();
    link.remove();
  } catch (err) {
    if (selected.value === id && token.value === grant && !handleAuthError(err)) detailError.value = err.message;
  } finally {
    if (selected.value === id) downloading.value = false;
  }
}
</script>

<template>
  <section class="library" aria-label="知识库文件">
    <div class="library-browser">
      <nav class="folder-pane" aria-label="知识库目录">
        <h2>目录</h2>
        <ul>
          <li v-for="{ node, level } in tree" :key="node.kind + ':' + node.path">
            <button type="button" :style="{ '--depth': Math.min(level, 8) }" :disabled="!token"
                    :aria-label="node.kind === 'more' ? '加载更多 ' + node.path : node.path || node.name"
                    :aria-expanded="node.kind === 'folder' ? expanded.has(node.path) : undefined"
                    :aria-current="node.kind === 'folder' ? (!selected && node.path === directory) : (node.kind === 'file' && selected === node.documentId)"
                    @click="choose(node, true)">
              <span class="caret" aria-hidden="true">{{ node.kind === 'folder' ? expanded.has(node.path) ? '▾' : '▸' : '' }}</span>
              <span v-if="node.kind !== 'more'" aria-hidden="true" class="node-icon">{{ node.kind === 'file' ? '📄' : expanded.has(node.path) ? '📂' : '📁' }}</span>
              <span>{{ node.name }}</span>
            </button>
          </li>
        </ul>
      </nav>
      <section class="files-pane" aria-label="目录内容">
        <div class="directory-bar">
          <nav class="crumbs" aria-label="目录路径">
            <span v-for="(path, i) in ancestors(directory)" :key="path">
              <span v-if="i" aria-hidden="true"> / </span>
              <button type="button" :disabled="!token" :aria-current="path === directory ? 'location' : undefined" @click="openFolder(path)">{{ path.split('/').at(-1) || '美妆知识库' }}</button>
            </span>
          </nav>
          <button type="button" class="secondary-button" :disabled="!token || currentFolder?.loading" @click="refresh">刷新目录</button>
        </div>
        <p v-if="!token" class="folder-message">
          验证下方开发者邮箱后，可以浏览文件和下载原件。
          <button type="button" class="secondary-button" @click="upload?.focusAuthorization()">去验证邮箱</button>
        </p>
        <template v-else>
          <p v-if="deletionNotice" class="deletion-notice" :role="deletionNotice.error ? 'alert' : 'status'"
             :class="deletionNotice.error ? 'error-message' : 'folder-message'">{{ deletionNotice.message }}</p>
          <p v-if="currentFolder?.error" role="alert" class="error-message">{{ currentFolder.error }}</p>
          <p v-if="!currentFolder || currentFolder.loading" role="status" class="folder-message">正在读取目录…</p>
          <p v-else-if="!currentFolder.entries.length && !currentFolder.error" class="folder-message">此目录暂无文件。</p>
          <template v-if="currentFolder?.entries.length">
            <div class="list-head" aria-hidden="true"><span>名称</span><span>最近导入</span></div>
            <button v-for="entry in currentFolder.entries" :key="entry.path" class="file-row" type="button"
                    :aria-pressed="entry.kind === 'file' ? selected === entry.documentId : undefined" @click="choose(entry)">
              <span class="entry-name"><span aria-hidden="true" class="node-icon">{{ entry.kind === 'folder' ? '📁' : '📄' }}</span>{{ entry.name }}</span>
              <span :class="{ issue: entry.latestState === 'FAILED' }">{{ entry.kind === 'folder' ? '文件夹' : stateLabel(entry.latestState) }}</span>
            </button>
            <button v-if="currentFolder.nextOffset != null" type="button" class="secondary-button more" :disabled="currentFolder.loading" @click="loadFolder(directory, { more: true })">加载更多文件</button>
          </template>
        </template>
        <section v-if="selected" class="file-detail" aria-label="文件详情" aria-live="polite">
          <h3>文件详情</h3>
          <p v-if="detailError" role="alert" class="error-message">{{ detailError }}</p>
          <p v-if="!detail && !detailError" role="status">正在读取文件详情…</p>
          <template v-if="detail">
            <dl>
              <dt>知识库路径</dt><dd>{{ detail.path }}</dd>
              <dt>当前原件</dt><dd>{{ !detail.current ? '尚无已发布版本' : detail.current.verifiedSha256 ? '已核验' : '已保存，待补指纹' }}</dd>
              <template v-if="detail.current">
                <dt>文件大小</dt><dd>{{ detail.current.actualSize?.toLocaleString('zh-CN') }} 字节</dd>
                <dt>RustFS 对象</dt><dd>{{ detail.current.bucket }} / {{ detail.current.objectKey }}</dd>
                <dt>对象版本</dt><dd>{{ detail.current.versionId }}</dd>
                <template v-if="detail.current.verifiedSha256"><dt>SHA-256</dt><dd>{{ detail.current.verifiedSha256 }}</dd></template>
              </template>
              <dt>最近导入</dt><dd>{{ stateLabel(detail.latest?.state) }}
                <time v-if="detail.latest?.createdAt" :datetime="detail.latest.createdAt">{{ new Date(detail.latest.createdAt).toLocaleString('zh-CN') }}</time>
              </dd>
              <template v-if="detail.latest?.lastError"><dt>失败原因</dt><dd class="issue">{{ detail.latest.lastError }}</dd></template>
            </dl>
            <div class="file-actions">
              <button v-if="detail.current" class="secondary-button" type="button" :disabled="downloading || deletingId === selected" @click="download">{{ downloading ? '准备下载…' : '下载当前原件' }}</button>
              <button v-if="!confirmingDelete" ref="deleteButton" class="secondary-button delete-button" type="button"
                      :disabled="Boolean(deletingId)" @click="showDeleteConfirmation(true)">删除文件</button>
            </div>
            <div v-if="confirmingDelete" class="delete-confirmation" role="group" aria-label="确认删除文件" @keydown.esc="!deletingId && showDeleteConfirmation(false)">
              <strong>永久删除「{{ detail.path }}」？</strong>
              <p>将删除 RustFS 中的原件及其历史版本，并从知识库目录移除该文件。此操作无法撤销。</p>
              <div class="file-actions">
                <button ref="cancelButton" class="secondary-button" type="button" :disabled="Boolean(deletingId)" @click="showDeleteConfirmation(false)">取消</button>
                <button class="secondary-button confirm-delete" type="button" :disabled="Boolean(deletingId)" @click="removeFile">{{ deletingId === selected ? '正在删除…' : '确认删除' }}</button>
              </div>
            </div>
          </template>
        </section>
      </section>
    </div>
    <KnowledgeImport ref="upload" :active="active" :target-directory="directory" @authorized="authorize" @imported="imported" />
  </section>
</template>

<style scoped>
.library {display:grid;gap:20px}
.library-browser {display:grid;grid-template-columns:minmax(210px,28%) minmax(0,1fr);background:#fffefa;border:1px solid var(--line);border-radius:16px;overflow:hidden}
.folder-pane {padding:18px 12px;background:#eef2e9;border-right:1px solid var(--line)}
h2,h3 {margin:0 0 12px;font-size:15px} .folder-pane h2 {padding-left:8px}
.folder-pane ul {list-style:none;padding:0;margin:0}
.folder-pane button,.file-row,.crumbs button {background:transparent;border:0;text-align:left}
.folder-pane button {display:flex;align-items:center;gap:5px;width:100%;border-radius:6px;padding:7px 6px 7px calc(5px + var(--depth)*12px);overflow-wrap:anywhere}
.caret,.node-icon {flex:none} .caret {width:12px;color:var(--muted);text-align:center}
.folder-pane button:hover:not(:disabled),.file-row:hover {background:#e9efe5}
.folder-pane button[aria-current=true],.file-row[aria-pressed=true] {background:#dbe7d9}
.files-pane {min-width:0;padding:18px 22px}
.directory-bar {display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.directory-bar>.secondary-button {flex:none} .crumbs {overflow-wrap:anywhere;min-width:0}
.crumbs button {padding:3px 0;color:var(--green);overflow-wrap:anywhere}.crumbs button[aria-current]{font-weight:650}
.folder-message,.file-detail time {color:var(--muted);font-size:13px}
.file-row,.list-head {display:grid;grid-template-columns:minmax(0,1fr) minmax(7em,28%);align-items:center;gap:12px;width:100%;padding:9px 8px}
.file-row {border-radius:6px;font-size:14px;overflow-wrap:anywhere}.entry-name {display:flex;align-items:center;gap:8px}
.list-head {border-bottom:1px solid var(--line);color:var(--muted);font-size:12px}
.more,.file-detail button {margin-top:10px}.file-detail {border-top:1px solid var(--line);margin-top:16px;padding-top:14px}
.file-detail dl {display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 16px;margin:0;font-size:13px}
.file-detail dt {color:var(--muted)}.file-detail dd {margin:0;overflow-wrap:anywhere}.file-detail time {margin-left:6px}.issue {color:#994727}
.file-actions {display:flex;flex-wrap:wrap;gap:8px}
.delete-button {color:#963b32}
.deletion-notice {overflow-wrap:anywhere}
.delete-confirmation {margin-top:12px;padding:12px 14px;border:1px solid #e8c5bf;border-radius:8px;background:#fff6f3;overflow-wrap:anywhere;font-size:14px}
.delete-confirmation p {margin:6px 0 0;color:var(--muted)}
.confirm-delete {background:#963b32;color:#fff;border-color:#963b32}
.confirm-delete:hover:not(:disabled) {background:#7f3028;color:#fff}
@media(max-width:640px){.library-browser{grid-template-columns:1fr}.folder-pane{border-right:0;border-bottom:1px solid var(--line)}.files-pane{padding:14px}.directory-bar{flex-wrap:wrap}}
@media(pointer:coarse){.folder-pane button,.file-row{min-height:44px}}
</style>
