<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue';
import KnowledgeImport from './KnowledgeImport.vue';
import KnowledgeFileIndex from './KnowledgeFileIndex.vue';
import KnowledgeDirectoryProgress from './KnowledgeDirectoryProgress.vue';
import { indexLabels } from '../utils/knowledgeIndex.js';
import { deleteKnowledgeDirectory, deleteKnowledgeFile, getKnowledgeDownload, listKnowledgeFiles, readKnowledgeFile } from '../api/knowledge.js';

const props = defineProps({ active: { type: Boolean, default: true } });
const upload = ref(null);
const token = ref('');
const editing = ref(false);
const drawer = ref('');
const closeDetailButton = ref(null);
const closeTreeButton = ref(null);
const treeButton = ref(null);
const narrow = typeof window.matchMedia === 'function' ? window.matchMedia('(max-width: 760px)') : null;
let drawerTrigger;
const directory = ref(new URLSearchParams(location.search).get('dir') || '');
const expanded = ref(new Set(ancestors(directory.value)));
const folders = shallowReactive(new Map());
const currentFolder = computed(() => folders.get(directory.value));
const pageVisible = ref(!document.hidden);
const selected = ref('');
const detail = ref(null);
const detailError = ref('');
const downloading = ref(false);
const confirmingDelete = ref(false);
const deletingId = ref('');
const deleteButton = ref(null);
const cancelButton = ref(null);
const deletionNotice = ref(null);
const checkedIds = ref(new Set());
const files = computed(() => (currentFolder.value?.entries || []).filter(entry => entry.kind === 'file'));
const checkedFiles = computed(() => files.value.filter(file => checkedIds.value.has(file.documentId)));
const bulkTargets = ref(null);
const bulkProcessed = ref(null);
const bulkBusy = computed(() => bulkProcessed.value !== null);
const interruptedBatch = ref('');
const bulkButton = ref(null);
const bulkCancel = ref(null);
const directoryTarget = ref('');
const deletingDirectory = ref(false);
const directoryButton = ref(null);
const directoryCancel = ref(null);
const deleting = computed(() => Boolean(deletingId.value || bulkBusy.value || deletingDirectory.value));
let detailRequest = 0;
let importRefresh;
let refreshOnReturn = false;

const rootEntry = { kind: 'folder', path: '', name: '美妆知识库' };
const states = {
  PENDING_UPLOAD: '等待上传', VERIFYING: '正在核验', READY: '原件已就绪', EXPIRED: '上传已过期',
  SUPERSEDED: '已被更新取代', FAILED: '导入失败', UNCHANGED: '内容未变化',
};
function stateLabel(state) { return states[state] || state || '尚无上传记录'; }
function sourceLabel(entry) { return entry.currentTaskId ? '已就绪' : stateLabel(entry.latestState); }
function toggleEditing() {
  if (!token.value || deleting.value) return;
  editing.value = !editing.value;
  if (!editing.value) {
    checkedIds.value.clear();
    bulkTargets.value = null;
    confirmingDelete.value = false;
    directoryTarget.value = '';
  }
}
async function openDrawer(panel, trigger) {
  if (!narrow?.matches) return;
  drawerTrigger = trigger;
  drawer.value = panel;
  await nextTick();
  (panel === 'tree' ? closeTreeButton.value : closeDetailButton.value)?.focus({ preventScroll: true });
}
function closeDrawer() {
  drawer.value = '';
  if (drawerTrigger?.isConnected) drawerTrigger.focus({ preventScroll: true });
  drawerTrigger = null;
}
function resetDrawer() { drawer.value = ''; drawerTrigger = null; }
function updateVisibility() { pageVisible.value = !document.hidden; }
onMounted(() => {
  narrow?.addEventListener('change', resetDrawer);
  document.addEventListener('visibilitychange', updateVisibility);
});
onBeforeUnmount(() => {
  narrow?.removeEventListener('change', resetDrawer);
  document.removeEventListener('visibilitychange', updateVisibility);
});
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

async function loadFolder(path, { force = false, more = false, background = false, poll = false } = {}) {
  const grant = token.value;
  const previous = folders.get(path);
  if (!grant || (!props.active && !background)) return;
  if (more && (previous?.nextOffset == null || previous.loading)) return;
  if (!force && !more && previous && !previous.error) return;
  // Each call owns a specific page snapshot. A late response cannot replace a new grant or refresh.
  const pending = { ...previous, entries: previous?.entries || [], nextOffset: previous?.nextOffset ?? null, loading: !poll, polling: poll, error: '' };
  folders.set(path, pending);
  try {
    let reply = await listKnowledgeFiles(path, more ? previous.nextOffset : 0, grant);
    if (folders.get(path) !== pending) return;
    const entries = more ? [...previous.entries, ...reply.entries] : reply.entries;
    // Preserve already loaded pages when live ETL updates the visible directory.
    while (poll && entries.length < previous.entries.length && reply.nextOffset != null) {
      const offset = reply.nextOffset;
      reply = await listKnowledgeFiles(path, offset, grant);
      if (folders.get(path) !== pending) return;
      entries.push(...reply.entries);
      if (reply.nextOffset != null && reply.nextOffset <= offset) break;
    }
    folders.set(path, { entries: [...new Map(entries.map(entry => [entry.path, entry])).values()],
      nextOffset: reply.nextOffset, indexSummary: reply.indexSummary });
  } catch (err) {
    if (folders.get(path) !== pending || handleAuthError(err)) return;
    folders.set(path, { ...pending, loading: false, polling: false, error: err.message });
  }
}

watch([currentFolder, directory, token, () => props.active, pageVisible, deleting], ([page, path, grant, active, visible, busy], _, onCleanup) => {
  const counts = page?.indexSummary?.counts;
  if (!active || !visible || busy || !grant || !counts || page.loading || page.polling || page.error) return;
  if (!(counts.QUEUED || counts.PROCESSING)) return;
  const timer = setTimeout(() => loadFolder(path, { force: true, poll: true }), 4500);
  onCleanup(() => clearTimeout(timer));
});

function clearSelection() {
  if (drawer.value === 'detail') closeDrawer();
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
  interruptedBatch.value = !grant && bulkBusy.value
    ? `批量删除已停止，已收到 ${bulkProcessed.value} / ${bulkTargets.value.length} 个文件的处理结果。请重新验证后核对目录。` : '';
  folders.clear();
  editing.value = false;
  resetDrawer();
  clearSelection();
  checkedIds.value.clear();
  bulkTargets.value = null;
  bulkProcessed.value = null;
  directoryTarget.value = '';
  deletingDirectory.value = false;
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
  if (bulkBusy.value) return;
  directoryTarget.value = '';
  if (path !== directory.value) checkedIds.value.clear();
  bulkTargets.value = null;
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
function choose(entry, toggle = false, trigger) {
  if (entry.kind === 'folder') {
    openFolder(entry.path, toggle);
    if (drawer.value === 'tree') closeDrawer();
  }
  else if (entry.kind === 'more') void loadFolder(entry.path, { more: true });
  else {
    openFile(entry);
    void openDrawer('detail', drawer.value === 'tree' ? treeButton.value : trigger);
  }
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
  if (open && !editing.value) return;
  confirmingDelete.value = open;
  detailError.value = '';
  await nextTick();
  (open ? cancelButton.value : deleteButton.value)?.focus();
}

async function deleteFromDirectory(file, grant) {
  const status = await deleteKnowledgeFile(file.documentId, grant);
  if (status !== 202 && status !== 204) throw new Error('未知的删除结果');
  if (token.value !== grant) return status;
  if (selected.value === file.documentId) clearSelection();
  checkedIds.value.delete(file.documentId);
  const parent = parentOf(file.path);
  const page = folders.get(parent);
  if (page) {
    const entries = page.entries.filter(entry => entry.documentId !== file.documentId);
    const nextOffset = page.nextOffset == null ? null : page.nextOffset - (page.entries.length - entries.length);
    folders.set(parent, { ...page, entries, nextOffset, loading: false, polling: false });
  }
  return status;
}

function deleteError(err) {
  return err.status ? err.message : '未收到删除结果，请刷新目录核对后重试。';
}

async function confirmDirectory(open) {
  if (deletingDirectory.value || (open && !editing.value)) return;
  if (open && drawer.value) closeDrawer();
  directoryTarget.value = open ? directory.value : '';
  deletionNotice.value = null;
  confirmingDelete.value = false;
  await nextTick();
  (open ? directoryCancel.value : directoryButton.value)?.focus();
}

async function removeDirectory() {
  const path = directoryTarget.value;
  const grant = token.value;
  if (!editing.value || !path || path !== directory.value || !grant || deletingDirectory.value) return;
  deletingDirectory.value = true;
  deletionNotice.value = null;
  try {
    const status = await deleteKnowledgeDirectory(path, grant);
    if (status !== 202 && status !== 204) throw new Error('未知的删除结果');
    if (token.value !== grant) return;

    clearSelection();
    checkedIds.value.clear();
    for (const cached of [...folders.keys(), ...expanded.value]) {
      if (cached === path || cached.startsWith(path + '/')) {
        folders.delete(cached);
        expanded.value.delete(cached);
      }
    }
    // Directories are inferred from document paths. Removing the last branch can also remove its parents.
    const parents = ancestors(parentOf(path));
    for (const parent of parents) folders.delete(parent);
    let destination = '';
    for (const parent of parents.slice().reverse()) {
      if (!parent) break;
      await loadFolder(parent, { force: true, background: true });
      if (token.value !== grant) return;
      if (folders.get(parent)?.entries.length) {
        destination = parent;
        break;
      }
      expanded.value.delete(parent);
    }
    openFolder(destination);
    for (const ancestor of ancestors(destination)) void loadFolder(ancestor);
    deletionNotice.value = { message: status === 202
      ? '「' + path + '」整个目录已移除，原件及历史版本正在后台清理。'
      : '已删除整个目录「' + path + '」及其全部文件。' };
  } catch (err) {
    if (token.value !== grant || handleAuthError(err)) return;
    deletionNotice.value = { error: true, message: deleteError(err) };
  } finally {
    if (token.value === grant) deletingDirectory.value = false;
  }
}

async function removeFile() {
  const id = selected.value;
  const grant = token.value;
  const path = detail.value?.path;
  if (!editing.value || !confirmingDelete.value || !id || !grant || !path || deletingId.value || bulkTargets.value) return;
  deletingId.value = id;
  detailError.value = '';
  deletionNotice.value = null;
  try {
    const status = await deleteFromDirectory({ documentId: id, path }, grant);
    if (token.value !== grant) return;
    deletionNotice.value = { message: status === 202
      ? '「' + path + '」已从目录移除，原件及历史版本正在后台清理。'
      : '已删除「' + path + '」及其历史版本。' };
    refresh();
  } catch (err) {
    if (token.value !== grant || handleAuthError(err)) return;
    const message = deleteError(err);
    if (selected.value === id) detailError.value = message;
    else deletionNotice.value = { message: path + ' · ' + message, error: true };
  } finally {
    deletingId.value = '';
  }
}

async function showBulkConfirmation(open) {
  if (deletingId.value || bulkBusy.value || (open && !editing.value)) return;
  bulkTargets.value = open && checkedFiles.value.length ? [...checkedFiles.value] : null;
  confirmingDelete.value = false;
  await nextTick();
  (bulkTargets.value ? bulkCancel.value : bulkButton.value)?.focus();
}

async function removeCheckedFiles() {
  const targets = bulkTargets.value;
  const grant = token.value;
  if (!editing.value || !targets?.length || !grant || bulkBusy.value || deletingId.value) return;
  bulkProcessed.value = 0;
  deletionNotice.value = null;
  let completed = 0;
  let pending = 0;
  const failures = [];
  try {
    for (const file of targets) {
      if (token.value !== grant) return;
      try {
        const status = await deleteFromDirectory(file, grant);
        if (status === 202) pending++;
        else completed++;
      } catch (err) {
        if (token.value !== grant || handleAuthError(err)) return;
        failures.push({ path: file.path, message: deleteError(err) });
      }
      if (token.value !== grant) return;
      bulkProcessed.value++;
    }
    const summary = [`已删除 ${completed} 个文件`];
    if (pending) summary.push(`${pending} 个已从目录移除，原件正在后台清理`);
    if (failures.length) summary.push(`${failures.length} 个未确认删除`);
    deletionNotice.value = { message: summary.join('，') + '。', failures, error: failures.length > 0 };
    if (failures.length) {
      // Keep loaded pages and failed selections available for inspection and retry.
      if (currentFolder.value) void loadFolder(directory.value, { force: true, poll: true });
      for (const path of ancestors(directory.value).slice(0, -1)) void loadFolder(path, { force: true });
    } else {
      refresh();
    }
  } finally {
    if (token.value === grant) {
      bulkTargets.value = null;
      bulkProcessed.value = null;
    }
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
    <div class="library-shell">
      <KnowledgeDirectoryProgress v-if="token" :summary="currentFolder?.indexSummary" :directory="directory" />
      <div class="directory-bar">
        <nav class="crumbs" aria-label="目录路径">
          <span v-for="(path, i) in ancestors(directory)" :key="path">
            <span v-if="i" aria-hidden="true"> / </span>
            <button type="button" :disabled="!token || bulkBusy || deletingDirectory" :aria-current="path === directory ? 'location' : undefined" @click="openFolder(path)">{{ path.split('/').at(-1) || '美妆知识库' }}</button>
          </span>
        </nav>
        <button type="button" class="secondary-button" :disabled="!token || currentFolder?.loading || bulkTargets !== null || deletingDirectory" @click="refresh">刷新目录</button>
        <template v-if="editing">
          <button type="button" class="secondary-button" :disabled="upload?.transferring || deleting" @click="upload?.openPicker(false)">上传文件</button>
          <button type="button" class="secondary-button" :disabled="upload?.transferring || deleting" @click="upload?.openPicker(true)">上传文件夹</button>
          <button v-if="directory" ref="directoryButton" type="button" class="secondary-button delete-directory-button"
                  :disabled="Boolean(directoryTarget || deletingId || bulkTargets)" @click="confirmDirectory(true)">删除整个目录</button>
        </template>
        <button v-if="token" type="button" class="send-button edit-toggle" :disabled="deleting" @click="toggleEditing">{{ editing ? '退出编辑' : '编辑' }}</button>
      </div>
    <div class="library-browser" :class="{ editing, locked: !token }" :data-drawer="drawer" @keydown.esc="!confirmingDelete && !bulkTargets && !directoryTarget && closeDrawer()">
      <nav class="folder-pane" aria-label="知识库目录">
        <div class="pane-heading"><h2>目录</h2><button v-if="drawer === 'tree'" ref="closeTreeButton" class="drawer-control" type="button" aria-label="关闭目录" @click="closeDrawer">关闭</button></div>
        <ul>
          <li v-for="{ node, level } in tree" :key="node.kind + ':' + node.path">
            <button type="button" :style="{ '--depth': Math.min(level, 8) }" :disabled="!token || bulkBusy || deletingDirectory"
                    :aria-label="node.kind === 'more' ? '加载更多 ' + node.path : node.path || node.name"
                    :aria-expanded="node.kind === 'folder' ? expanded.has(node.path) : undefined"
                    :aria-current="node.kind === 'folder' ? (!selected && node.path === directory) : (node.kind === 'file' && selected === node.documentId)"
                    @click="choose(node, true, $event.currentTarget)">
              <span class="caret" aria-hidden="true">{{ node.kind === 'folder' ? expanded.has(node.path) ? '▾' : '▸' : '' }}</span>
              <span v-if="node.kind !== 'more'" aria-hidden="true" class="node-icon">{{ node.kind === 'file' ? '📄' : expanded.has(node.path) ? '📂' : '📁' }}</span>
              <span>{{ node.name }}</span>
            </button>
          </li>
        </ul>
      </nav>
      <section class="files-pane" aria-label="目录内容" :inert="Boolean(drawer)">
        <div class="pane-heading">
          <h2>{{ directory.split('/').at(-1) || '根目录' }}</h2>
          <button v-if="token" ref="treeButton" class="drawer-control" type="button" @click="openDrawer('tree', $event.currentTarget)">目录</button>
        </div>
        <p v-if="!token" class="folder-message">
          <span v-if="interruptedBatch" role="status">{{ interruptedBatch }}</span>
          <span v-else>验证下方开发者邮箱后，可以浏览文件和下载原件。</span>
          <button type="button" class="secondary-button" @click="upload?.focusAuthorization()">去验证邮箱</button>
        </p>
        <template v-else>
          <div v-if="directoryTarget" class="delete-confirmation" role="group" aria-label="确认删除整个目录" @keydown.esc.stop="confirmDirectory(false)">
            <strong>永久删除目录「{{ directoryTarget }}」？</strong>
            <p>将递归删除全部子目录和文件<span v-if="currentFolder?.indexSummary">（当前共 {{ currentFolder.indexSummary.total }} 个文件）</span>，包括尚未加载的文件、原件、历史版本和已生成的向量分块。此操作无法撤销。</p>
            <div class="file-actions">
              <button ref="directoryCancel" class="secondary-button" type="button" :disabled="deletingDirectory" @click="confirmDirectory(false)">取消</button>
              <button class="secondary-button confirm-delete" type="button" :disabled="deletingDirectory" @click="removeDirectory">{{ deletingDirectory ? '正在删除目录…' : '确认删除整个目录' }}</button>
            </div>
          </div>
          <div v-if="deletionNotice" class="deletion-notice" :role="deletionNotice.error ? 'alert' : 'status'"
               :class="deletionNotice.error ? 'error-message' : 'folder-message'">
            {{ deletionNotice.message }}
            <ul v-if="deletionNotice.failures?.length" class="batch-paths">
              <li v-for="failure in deletionNotice.failures" :key="failure.path">{{ failure.path }} · {{ failure.message }}</li>
            </ul>
          </div>
          <div v-if="editing && (files.length || bulkTargets)" class="bulk-toolbar">
            <label><input type="checkbox" aria-label="全选已加载的文件"
                          :checked="files.length > 0 && checkedFiles.length === files.length"
                          :indeterminate="checkedFiles.length > 0 && checkedFiles.length < files.length"
                          :disabled="Boolean(bulkTargets || deletingId || directoryTarget)"
                          @change="checkedIds = $event.target.checked ? new Set(files.map(file => file.documentId)) : new Set()">
              全选已加载的文件</label>
            <span v-if="checkedFiles.length" class="selection-count">已选 {{ checkedFiles.length }} 个</span>
            <button ref="bulkButton" class="secondary-button bulk-delete" type="button"
                    :disabled="!checkedFiles.length || Boolean(bulkTargets || deletingId || directoryTarget)" @click="showBulkConfirmation(true)">批量删除</button>
          </div>
          <div v-if="bulkTargets" class="delete-confirmation" role="group" aria-label="确认批量删除"
               @keydown.esc.stop="showBulkConfirmation(false)">
            <strong>永久删除选中的 {{ bulkTargets.length }} 个文件？</strong>
            <p>将移除目录记录、原件、历史版本和已生成的向量分块。此操作无法撤销。</p>
            <ul class="batch-paths"><li v-for="file in bulkTargets" :key="file.documentId">{{ file.path }}</li></ul>
            <div class="file-actions">
              <button ref="bulkCancel" type="button" class="secondary-button" :disabled="bulkBusy" @click="showBulkConfirmation(false)">取消</button>
              <button type="button" class="secondary-button confirm-delete" :disabled="bulkBusy" @click="removeCheckedFiles">确认删除</button>
              <span v-if="bulkBusy" role="status">正在删除… {{ bulkProcessed }} / {{ bulkTargets.length }}</span>
            </div>
          </div>
          <p v-if="currentFolder?.error" role="alert" class="error-message">{{ currentFolder.error }}</p>
          <p v-if="!currentFolder || currentFolder.loading" role="status" class="folder-message">正在读取目录…</p>
          <p v-else-if="!currentFolder.entries.length && !currentFolder.error" class="folder-message">此目录暂无文件。</p>
          <template v-if="currentFolder?.entries.length">
            <div class="list-head" aria-hidden="true"><span>文件名</span><span class="source-col">原件状态</span><span>向量入库</span></div>
            <div v-for="entry in currentFolder.entries" :key="entry.path" class="entry-row">
              <label v-if="editing && entry.kind === 'file'" class="row-check">
                <input v-model="checkedIds" type="checkbox" :value="entry.documentId" :aria-label="'选择 ' + entry.path"
                       :disabled="Boolean(bulkTargets || deletingId || directoryTarget)">
              </label>
              <button class="file-row" type="button" :disabled="bulkBusy || deletingDirectory"
                      :aria-pressed="entry.kind === 'file' ? selected === entry.documentId : undefined" @click="choose(entry, false, $event.currentTarget)">
                <span class="entry-name"><span aria-hidden="true" class="node-icon">{{ entry.kind === 'folder' ? '📁' : '📄' }}</span><span>{{ entry.name }}<small v-if="entry.kind === 'file'" class="mobile-source">{{ sourceLabel(entry) }}</small></span></span>
                <span class="source-col" :class="{ issue: !entry.currentTaskId && entry.latestState === 'FAILED' }">{{ entry.kind === 'folder' ? '文件夹' : sourceLabel(entry) }}</span>
                <span v-if="entry.kind === 'file'" class="index-cell">
                  <span class="index-label" :data-index="entry.indexState">{{ indexLabels[entry.indexState] || '暂无索引状态' }}</span>
                  <small v-if="entry.indexState === 'INDEXED' && entry.chunkCount != null">{{ entry.chunkCount }} 个片段</small>
                </span>
              </button>
            </div>
            <button v-if="currentFolder.nextOffset != null" type="button" class="secondary-button more" :disabled="currentFolder.loading || Boolean(bulkTargets) || deletingDirectory" @click="loadFolder(directory, { more: true })">加载更多文件</button>
          </template>
        </template>
      </section>
      <button v-if="drawer" type="button" class="drawer-backdrop" aria-label="返回文件列表" @click="closeDrawer"></button>
      <aside class="inspector">
        <div class="pane-heading"><h2>文件详情</h2><button v-if="drawer === 'detail'" ref="closeDetailButton" type="button" class="drawer-control" aria-label="关闭文件详情" @click="closeDrawer">关闭</button></div>
        <section v-if="selected" class="file-detail" aria-label="文件详情" aria-live="polite">
          <p v-if="detailError" role="alert" class="error-message">{{ detailError }}</p>
          <p v-if="!detail && !detailError" role="status">正在读取文件详情…</p>
          <template v-if="detail">
            <h3>{{ detail.path.split('/').at(-1) }}</h3>
            <p class="doc-path">{{ detail.path }}</p>
            <div class="file-actions">
              <button v-if="detail.current" class="secondary-button" type="button" :disabled="downloading || deletingId === selected" @click="download">{{ downloading ? '准备下载…' : '下载当前原件' }}</button>
              <button v-if="editing && !confirmingDelete" ref="deleteButton" class="secondary-button delete-button" type="button"
                      :disabled="Boolean(deletingId || bulkTargets || directoryTarget)" @click="showDeleteConfirmation(true)">删除文件</button>
            </div>
            <KnowledgeFileIndex v-if="active && detail.current && !confirmingDelete" :key="selected + ':' + detail.current.versionId"
                                :document-id="selected" :grant="token" :editing="editing" @enqueued="imported" @unauthorized="upload?.forgetGrant()" />
            <div v-if="confirmingDelete" class="delete-confirmation" role="group" aria-label="确认删除文件" @keydown.esc.stop="!deletingId && showDeleteConfirmation(false)">
              <strong>永久删除「{{ detail.path }}」？</strong>
              <p>将删除 RustFS 原件及其历史版本、已生成的向量分块和目录记录。此操作无法撤销。</p>
              <div class="file-actions">
                <button ref="cancelButton" class="secondary-button" type="button" :disabled="Boolean(deletingId)" @click="showDeleteConfirmation(false)">取消</button>
                <button class="secondary-button confirm-delete" type="button" :disabled="Boolean(deletingId)" @click="removeFile">{{ deletingId === selected ? '正在删除…' : '确认删除' }}</button>
              </div>
            </div>
            <dl>
              <dt>当前原件</dt><dd>{{ !detail.current ? '尚无已发布版本' : detail.current.verifiedSha256 ? '已核验' : '已保存，待补指纹' }}</dd>
              <template v-if="detail.current?.actualSize != null"><dt>文件大小</dt><dd>{{ detail.current.actualSize.toLocaleString('zh-CN') }} 字节</dd></template>
              <dt>最近导入</dt><dd>{{ stateLabel(detail.latest?.state) }}
                <time v-if="detail.latest?.createdAt" :datetime="detail.latest.createdAt">{{ new Date(detail.latest.createdAt).toLocaleString('zh-CN') }}</time>
              </dd>
              <template v-if="detail.latest?.lastError"><dt>失败原因</dt><dd class="issue">{{ detail.latest.lastError }}</dd></template>
            </dl>
            <details v-if="detail.current" :key="selected" class="source-detail">
              <summary>RustFS 与校验信息</summary>
              <dl>
                <dt>RustFS 对象</dt><dd>{{ detail.current.bucket }} / {{ detail.current.objectKey }}</dd>
                <dt>对象版本</dt><dd>{{ detail.current.versionId }}</dd>
                <template v-if="detail.current.verifiedSha256"><dt>SHA-256</dt><dd>{{ detail.current.verifiedSha256 }}</dd></template>
              </dl>
            </details>
          </template>
        </section>
        <p v-else class="inspector-empty">选择文件查看详情</p>
      </aside>
    </div>
    </div>
    <KnowledgeImport ref="upload" :active="active" :editing="editing" :target-directory="directory" @authorized="authorize" @imported="imported" />
  </section>
</template>

<style scoped>
.library {display:grid;gap:20px;min-width:0}
.library-shell {min-width:0;background:#fffefa;border:1px solid var(--line);border-radius:16px;overflow:hidden}
.library :deep([data-index=INDEXED]) {--index-mark:#397658;--index-text:#255d43;--index-bg:#e2eee2}
.library :deep([data-index=PROCESSING]) {--index-mark:#538294;--index-text:#245e70;--index-bg:#e3eef1}
.library :deep([data-index=QUEUED]) {--index-mark:#c3a365;--index-text:#795b24;--index-bg:#f4eddd}
.library :deep([data-index=FAILED]) {--index-mark:#b97464;--index-text:#8b4033;--index-bg:#f6e7e2}
.library-browser {position:relative;display:grid;grid-template-columns:minmax(145px,19%) minmax(0,1fr) minmax(225px,28%);height:clamp(390px,62vh,660px)}
.library-browser.locked {height:auto;min-height:145px}
.folder-pane,.files-pane,.inspector {min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#cbd4c6 transparent}
.folder-pane {background:#eef2e9;border-right:1px solid var(--line)}
.pane-heading {position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:43px;padding:8px 14px;background:inherit;border-bottom:1px solid var(--line)}
.pane-heading h2 {margin:0;font-size:14px;font-weight:650;overflow-wrap:anywhere}
.folder-pane ul {list-style:none;padding:7px;margin:0}
.folder-pane button,.file-row,.crumbs button {background:transparent;border:0;text-align:left}
.folder-pane button {display:flex;align-items:center;gap:5px;width:100%;border-radius:6px;padding:7px 6px 7px calc(5px + var(--depth)*12px);overflow-wrap:anywhere}
.caret,.node-icon {flex:none} .caret {width:12px;color:var(--muted);text-align:center}
.folder-pane button:hover:not(:disabled),.file-row:hover {background:#e9efe5}
.folder-pane button[aria-current=true],.file-row[aria-pressed=true] {background:#dbe7d9}
.files-pane {background:#fffefa}
.files-pane>p,.files-pane>.more,.files-pane>.delete-confirmation,.files-pane>.deletion-notice {margin:10px 14px}
.directory-bar {display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 16px;background:#f7f8f3;border-bottom:1px solid var(--line)}
.edit-toggle {min-width:64px}
.directory-bar>.secondary-button {flex:none} .crumbs {flex:1;overflow-wrap:anywhere;min-width:0}
.delete-directory-button {color:#963b32}
.crumbs button {padding:3px 0;color:var(--green);overflow-wrap:anywhere}.crumbs button[aria-current]{font-weight:650}
.folder-message,.file-detail time {color:var(--muted);font-size:13px}
.file-row,.list-head {display:grid;grid-template-columns:minmax(0,1fr) minmax(64px,.37fr) minmax(74px,.41fr);align-items:center;gap:8px;width:100%;padding:9px 12px}
.file-row {min-height:46px;font-size:13px;overflow-wrap:anywhere}.entry-name {display:flex;align-items:center;gap:8px;min-width:0}
.source-col,.mobile-source,.index-cell small {color:var(--muted);font-size:11px}.mobile-source {display:none}
.index-cell {display:grid;gap:2px;justify-items:start}.index-label {padding:2px 6px;border-radius:5px;background:var(--index-bg,#ebeee8);color:var(--index-text,#526356);font-size:12px;font-weight:600}
.list-head {border-bottom:1px solid var(--line);color:var(--muted);font-size:12px}
.inspector {background:#f8f9f4;border-left:1px solid var(--line)}
.inspector-empty,.doc-path {color:var(--muted);font-size:12px;overflow-wrap:anywhere}.inspector-empty {margin:14px}
.file-detail {padding:14px}.file-detail h3 {overflow-wrap:anywhere;margin:0;font-size:20px;letter-spacing:-.02em}
.doc-path {margin:0 0 12px}.file-detail dl {display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 10px;margin:14px 0;font-size:13px}
.source-detail {border-top:1px solid var(--line);padding-top:8px;font-size:12px}.source-detail summary {cursor:pointer;color:var(--muted)}
.source-detail dl {grid-template-columns:minmax(0,1fr);gap:3px}.source-detail dd {font:12px/1.5 ui-monospace,monospace;margin-bottom:5px}
.file-detail dt {color:var(--muted)}.file-detail dd {margin:0;overflow-wrap:anywhere}.file-detail time {margin-left:6px}.issue {color:#994727}
.file-actions {display:flex;flex-wrap:wrap;gap:8px}
.bulk-toolbar {display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;padding:7px 12px;border-bottom:1px solid var(--line);font-size:13px}
.bulk-toolbar label,.row-check {display:flex;align-items:center;gap:6px;cursor:pointer}
.bulk-toolbar input,.row-check input {accent-color:var(--green);width:16px;height:16px;margin:0}
.selection-count {color:var(--muted)}
.bulk-delete {margin-left:auto;color:#963b32}
.entry-row {display:grid;grid-template-columns:minmax(0,1fr);align-items:center;border-bottom:1px solid var(--line)}
.editing .entry-row {grid-template-columns:28px minmax(0,1fr)}
.editing .entry-row .file-row {grid-column:2}
.row-check {align-self:stretch;justify-content:end;margin:0}
.editing .list-head {width:calc(100% - 28px);margin-left:28px}
.bulk-toolbar label {margin:0}
.batch-paths {margin:8px 0;padding-left:20px;max-height:9rem;overflow:auto;overflow-wrap:anywhere}
.delete-confirmation .file-actions {margin-top:10px;align-items:center}
.delete-button {color:#963b32}
.deletion-notice {overflow-wrap:anywhere}
.delete-confirmation {margin-top:12px;padding:12px 14px;border:1px solid #e8c5bf;border-radius:8px;background:#fff6f3;overflow-wrap:anywhere;font-size:14px}
.delete-confirmation p {margin:6px 0 0;color:var(--muted)}
.confirm-delete {background:#963b32;color:#fff;border-color:#963b32}
.confirm-delete:hover:not(:disabled) {background:#7f3028;color:#fff}
.drawer-control,.drawer-backdrop {display:none}
@media(max-width:1020px) {
  .file-row,.list-head {grid-template-columns:minmax(0,1fr) minmax(76px,.44fr)}
  .source-col {display:none}.mobile-source {display:block;font-weight:400}
}
@media(max-width:760px) {
  .library-browser {grid-template-columns:minmax(0,1fr);height:clamp(380px,65vh,590px);overflow:hidden}
  .directory-bar {padding:8px 12px;gap:6px}.crumbs {min-width:min(130px,100%)}
  .edit-toggle {min-width:52px}
  .folder-pane,.inspector {display:none;position:absolute;inset-block:0;z-index:3;width:min(88%,340px);box-shadow:0 6px 24px #203b3020}
  .folder-pane {left:0}.inspector {right:0}
  [data-drawer=tree] .folder-pane,[data-drawer=detail] .inspector {display:block}
  .drawer-control {display:inline-block;background:none;border:0;color:var(--green);font-size:13px;padding:5px 8px}
  .drawer-backdrop {position:absolute;inset:0;display:block;z-index:2;border:0;background:#203b3036}
}
@media(pointer:coarse){.folder-pane button,.file-row{min-height:44px}}
</style>
