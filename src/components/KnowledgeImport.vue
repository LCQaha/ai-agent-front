<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { fileDigest } from '../utils/fileDigest.js';
import {
  KnowledgeApiError, StorageUploadError, completeUpload, putToStorage, readUpload,
  readCodeStatus, requestCode, requestPart, requestUpload, verifyCode,
} from '../api/knowledge.js';

const props = defineProps({ targetDirectory: { type: String, default: '' }, initialGrant: Object, active: Boolean, editing: Boolean });
const emit = defineEmits(['authorized', 'imported']);
const grantKey = 'ai-agent.kb.grant';
const pendingKey = 'ai-agent.kb.challenge';
const pending = shallowRef(null);
const challenge = computed(() => pending.value?.challengeId || '');
const sendButton = ref(null);
const codeInput = ref(null);
const cooldownHint = ref(null);
const code = ref('');
const grant = shallowRef(null);
const now = ref(Date.now());
const authAction = ref('');
const sendingCode = computed(() => authAction.value === 'send');
const authError = ref('');
const jobs = shallowRef([]);
const batchDirectory = ref('');
const jobIndex = ref(0);
const job = computed(() => jobs.value[jobIndex.value]);
const file = computed(() => job.value?.file);
const results = ref([]);
const batchDone = ref(false);
const isBatch = computed(() => jobs.value.length > 1);
const totalBytes = computed(() => jobs.value.reduce((sum, item) => sum + item.file.size, 0));
const settledBytes = ref(0);
const fileInput = ref(null);
const folderInput = ref(null);
const startButton = ref(null);
let pickerDirectory = null;
const ticket = shallowRef(null);
const parts = ref([]);
const uploaded = ref(false);
const transferring = ref(false);
const finished = ref(false);
const sentBytes = ref(0);
const stage = ref('');
const state = ref('');
const receipt = shallowRef(null);
const error = ref('');
let timer;
let mounted = false;
let authRevision = 0;
const resendSeconds = computed(() => Math.max(0, Math.ceil(((pending.value?.resendAt || 0) - now.value) / 1000)));
const remaining = computed(() => Math.max(0, Math.ceil((Date.parse(grant.value?.expiresAt) - now.value) / 1000)) || 0);
const countdown = computed(() => Math.floor(remaining.value / 60) + ':' + String(remaining.value % 60).padStart(2, '0'));
const percent = computed(() => Math.min(100, Math.floor(100 * sentBytes.value / (file.value?.size || 1))));
const batchPercent = computed(() => {
  if (batchDone.value) return 100;
  const fraction = totalBytes.value
    ? (settledBytes.value + sentBytes.value) / totalBytes.value
    : results.value.length / (jobs.value.length || 1);
  // 上传字节到齐后，最后一个文件还要等后端核验。
  return Math.min(99, Math.floor(fraction * 100));
});
const batchSummary = computed(() => {
  const counts = { ready: 0, skipped: 0, failed: 0 };
  for (const result of results.value) {
    if (result.state === 'READY') counts.ready++;
    else if (result.state === 'UNCHANGED') counts.skipped++;
    else counts.failed++;
  }
  return `已核验 ${counts.ready} · 已跳过 ${counts.skipped} · 失败 ${counts.failed}`;
});
const terminal = computed(() => ['EXPIRED', 'FAILED', 'SUPERSEDED'].includes(state.value));

function forgetGrant() {
  const wasAuthorized = Boolean(grant.value);
  grant.value = null;
  try { sessionStorage.removeItem(grantKey); } catch { /* Storage can be disabled. */ }
  emit('authorized', null);
  if (wasAuthorized) checkCooldownOnEntry();
}
function focusAuthorization() {
  (codeInput.value || (resendSeconds.value ? cooldownHint.value : sendButton.value))?.focus();
}
function openPicker(folder = false) {
  syncTime();
  if (!props.editing || !grant.value || transferring.value) return;
  const input = folder ? folderInput.value : fileInput.value;
  if (!input) return;
  pickerDirectory = props.targetDirectory;
  input.value = '';
  input.click();
}
defineExpose({ forgetGrant, focusAuthorization, openPicker, transferring });

function savePending(value) {
  pending.value = value;
  try {
    if (value) sessionStorage.setItem(pendingKey, JSON.stringify(value));
    else sessionStorage.removeItem(pendingKey);
  } catch { /* The active page can continue with its in-memory challenge. */ }
}

function syncTime() {
  now.value = Date.now();
  if (grant.value && !remaining.value) forgetGrant();
  const current = pending.value;
  if (!current) return;
  if (current.challengeId && current.expiresAt <= now.value) {
    code.value = '';
    authError.value = '验证码已过期，请重新申请。';
    savePending(current.resendAt > now.value ? { resendAt: current.resendAt } : null);
  } else if (!current.challengeId && !(current.resendAt > now.value)) {
    savePending(null);
  }
}

async function syncCooldown() {
  const revision = ++authRevision;
  try {
    const status = await readCodeStatus();
    if (!mounted || revision !== authRevision || grant.value) return;
    const resendAt = Date.parse(status?.resendAt);
    now.value = Date.now();
    if (resendAt > now.value) savePending({ ...pending.value, resendAt });
    else if (!challenge.value) savePending(null);
  } catch { /* Older backends still enforce the cooldown on the send request. */ }
}

function checkCooldownOnEntry() {
  if (mounted && props.active && !grant.value && !pending.value && !authAction.value) void syncCooldown();
}
watch(() => props.active, checkCooldownOnEntry);

function activateGrant(value) {
  now.value = Date.now();
  if (!value?.token || !(Date.parse(value.expiresAt) > now.value)) return forgetGrant();
  grant.value = value;
  savePending(null);
  code.value = '';
  authError.value = '';
  try { sessionStorage.setItem(grantKey, JSON.stringify(value)); } catch { /* Keep this grant in memory. */ }
  emit('authorized', value.token);
}
onMounted(() => {
  mounted = true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(pendingKey));
    if (Number.isFinite(saved?.resendAt) && (!saved.challengeId || Number.isFinite(saved.expiresAt))) pending.value = saved;
  } catch { /* No usable challenge to restore. */ }
  let saved = props.initialGrant;
  if (!saved) {
    try { saved = JSON.parse(sessionStorage.getItem(grantKey)); } catch { /* No usable grant to restore. */ }
  }
  if (saved) activateGrant(saved);
  syncTime();
  checkCooldownOnEntry();
  timer = setInterval(() => { if (grant.value || pending.value) syncTime(); }, 1000);
  window.addEventListener('focus', syncTime);
  document.addEventListener('visibilitychange', syncTime);
});
onUnmounted(() => {
  mounted = false;
  clearInterval(timer);
  window.removeEventListener('focus', syncTime);
  document.removeEventListener('visibilitychange', syncTime);
});

async function getCode() {
  syncTime();
  if (authAction.value || resendSeconds.value) return;
  authRevision++;
  const requestedAt = now.value;
  authAction.value = 'send';
  authError.value = '';
  try {
    const issued = await requestCode();
    if (!mounted) return;
    if (!issued.challengeId) throw new Error('验证码申请未返回编号。');
    savePending({
      challengeId: issued.challengeId,
      expiresAt: Date.parse(issued.expiresAt) || requestedAt + 300_000,
      resendAt: Date.parse(issued.resendAt) || requestedAt + 60_000,
      failedAttempts: 0,
    });
    code.value = '';
    syncTime();
    await nextTick();
    codeInput.value?.focus();
  } catch (err) {
    if (!mounted) return;
    if (err instanceof KnowledgeApiError && err.status === 429) {
      now.value = Date.now();
      savePending({ ...pending.value, resendAt: err.resendAt || now.value + 60_000 });
      if (!err.resendAt) void syncCooldown();
    } else authError.value = err.message;
  } finally {
    authAction.value = '';
  }
}

async function unlock() {
  syncTime();
  if (authAction.value || !challenge.value || !/^\d{8}$/.test(code.value)) return;
  authRevision++;
  const id = challenge.value;
  authAction.value = 'verify';
  authError.value = '';
  try {
    const verified = await verifyCode(id, code.value.trim());
    if (!mounted) return;
    now.value = Date.now();
    if (!verified.token || !(Date.parse(verified.expiresAt) > now.value)) throw new Error('后端没有返回有效的上传授权。');
    activateGrant(verified);
  } catch (err) {
    if (!mounted) return;
    authError.value = err.message;
    if (err instanceof KnowledgeApiError && err.status === 401 && challenge.value === id) {
      code.value = '';
      const failedAttempts = (pending.value.failedAttempts || 0) + 1;
      if (failedAttempts >= 5) {
        savePending({ resendAt: pending.value.resendAt });
        authError.value = '验证次数已用完，请重新申请验证码。';
      } else savePending({ ...pending.value, failedAttempts });
      syncTime();
    }
  } finally {
    authAction.value = '';
  }
}

function clearTask() {
  ticket.value = null;
  parts.value = [];
  uploaded.value = false;
  sentBytes.value = 0;
  stage.value = '';
  state.value = '';
  receipt.value = null;
  finished.value = false;
  error.value = '';
}

watch(() => props.editing, editing => {
  if (editing) return;
  pickerDirectory = null;
  if (!transferring.value && !stage.value && !ticket.value && !results.value.length) {
    jobs.value = [];
  }
});

async function chooseFiles(event, directory = false) {
  const destination = pickerDirectory ?? props.targetDirectory;
  pickerDirectory = null;
  syncTime();
  if (!props.editing || !grant.value || transferring.value) return;
  const chosen = Array.from(event.target.files);
  if (!chosen.length) return;
  clearTask();
  results.value = [];
  settledBytes.value = 0;
  jobIndex.value = 0;
  batchDirectory.value = destination;
  batchDone.value = false;
  jobs.value = chosen.map(f => {
    const path = directory ? f.webkitRelativePath.split('/').slice(1).join('/') : f.name;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const taskToken = btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
    return { file: f, path: [destination, path].filter(Boolean).join('/'), requestId: crypto.randomUUID(), taskToken };
  });
  await nextTick();
  startButton.value?.focus();
}

function applyStatus(result) {
  state.value = result.state;
  receipt.value = result;
  if (result.state === 'UNCHANGED') {
    finished.value = true;
    stage.value = '内容未变化，已跳过';
  } else if (result.state === 'READY') {
    finished.value = true;
    sentBytes.value = file.value.size;
    stage.value = ticket.value?.disposition === 'UPDATED' ? '新版已核验，待导入'
      : ticket.value?.disposition === 'REPAIRED' ? '已修复原件，待导入' : '已上传，待导入';
  } else if (result.state === 'EXPIRED') {
    stage.value = '上传任务已过期';
  } else if (result.state === 'FAILED' || result.state === 'SUPERSEDED') {
    error.value = result.lastError || '请检查上传文件与任务登记的信息。';
    stage.value = '后端核验失败';
  } else if (result.state === 'VERIFYING') {
    stage.value = '后端正在核验原件';
  } else {
    stage.value = '等待上传确认';
  }
}

function updateSentBytes(loaded) {
  sentBytes.value = Math.max(sentBytes.value, Math.min(loaded, file.value.size));
}

async function putFile(retrying) {
  const selected = file.value;
  const task = ticket.value;
  if (task.uploadMode === 'single') {
    let signed = task;
    if (retrying) {
      // A timeout can hide a successful write. Confirm before requesting a fresh URL.
      try {
        applyStatus(await completeUpload(task, []));
        if (finished.value || terminal.value || state.value === 'VERIFYING') return;
      } catch (err) {
        if (!(err instanceof KnowledgeApiError && err.status === 409)) throw err;
      }
      if (!grant.value) throw new Error('请重新验证后继续上传。');
      signed = await requestPart(task, 1, grant.value.token);
    }
    stage.value = '上传原件';
    try {
      await putToStorage(signed, selected, updateSentBytes);
    } catch (err) {
      // A retry may find a previous successful write whose response never reached the browser.
      if (!(err instanceof StorageUploadError && err.status === 412)) throw err;
    }
  } else if (task.uploadMode === 'multipart') {
    if (!Number.isSafeInteger(task.partSize) || task.partSize < 1) throw new Error('后端返回的分段大小无效。');
    const count = Math.ceil(selected.size / task.partSize);
    for (let n = parts.value.length + 1; n <= count; n++) {
      if (!grant.value || Date.now() >= Date.parse(grant.value.expiresAt)) {
        forgetGrant();
        throw new Error('授权已到期，重新验证后可继续上传剩余分段。');
      }
      const signed = await requestPart(task, n, grant.value.token);
      const start = (n - 1) * task.partSize;
      const blob = selected.slice(start, Math.min(start + task.partSize, selected.size));
      stage.value = '上传第 ' + n + ' / ' + count + ' 段';
      const eTag = await putToStorage(signed, blob, loaded => updateSentBytes(start + loaded));
      if (!eTag) throw new Error('浏览器无法读取分段 ETag，请检查 RustFS 的跨域响应头。');
      parts.value.push({ partNumber: n, eTag });
      updateSentBytes(start + blob.size);
    }
  } else {
    throw new Error('后端返回了未知上传方式。');
  }
  updateSentBytes(selected.size);
  uploaded.value = true;
}

async function uploadCurrent() {
  if (file.value.size === 0) {
    applyStatus({ state: 'FAILED', lastError: '空文件，未上传' });
    return;
  }
  const retrying = Boolean(ticket.value);
  if (!ticket.value) {
    if (!grant.value) throw new Error('请先验证开发者邮箱。');
    stage.value = '计算文件指纹';
    job.value.digest ??= await fileDigest(file.value);
    if (!grant.value) throw new Error('授权已到期，请重新验证后继续。');
    stage.value = '核对已有版本';
    ticket.value = await requestUpload(file.value, grant.value.token, job.value.path, job.value.digest, job.value.requestId, job.value.taskToken);
    state.value = ticket.value.state;
    if (state.value !== 'PENDING_UPLOAD') {
      applyStatus(ticket.value);
      return;
    }
  }
  if (state.value === 'VERIFYING') {
    applyStatus(await readUpload(ticket.value));
    return;
  }
  if (!uploaded.value) await putFile(retrying);
  if (finished.value || terminal.value || state.value === 'VERIFYING') return;
  stage.value = '核对 RustFS 原件';
  applyStatus(await completeUpload(ticket.value, parts.value));
}

function recordResult() {
  const result = { path: job.value.path, documentId: ticket.value?.documentId, state: state.value, text: error.value || stage.value };
  results.value.push(result);
  settledBytes.value += file.value.size;
  if (jobIndex.value + 1 === jobs.value.length) {
    batchDone.value = true;
  } else {
    jobIndex.value++;
    clearTask();
  }
}

function notifyLibrary() {
  const last = results.value.at(-1);
  emit('imported', { ...last, relativePath: last.path });
}

async function upload() {
  if (!props.editing || !job.value || transferring.value || batchDone.value) return;
  const previousCount = results.value.length;
  transferring.value = true;
  error.value = '';
  try {
    while (!batchDone.value) {
      try {
        await uploadCurrent();
      } catch (err) {
        if (!(err instanceof KnowledgeApiError)) throw err;
        const rejectedFile = [400, 413, 422].includes(err.status) || (err.status === 409 && !ticket.value);
        if (!rejectedFile) throw err;
        applyStatus({ state: 'FAILED', lastError: err.message });
      }
      if (!finished.value && !terminal.value) break;
      recordResult();
    }
  } catch (err) {
    if (err instanceof KnowledgeApiError && err.status === 401 && !uploaded.value) forgetGrant();
    error.value = err.message;
    stage.value = uploaded.value ? '等待上传确认' : '上传未完成';
  } finally {
    transferring.value = false;
    if (results.value.length > previousCount) notifyLibrary();
  }
}

async function refresh() {
  if (!ticket.value || transferring.value) return;
  transferring.value = true;
  error.value = '';
  try {
    applyStatus(await readUpload(ticket.value));
    if (finished.value || terminal.value) {
      recordResult();
      notifyLibrary();
    }
  } catch (err) {
    error.value = err.message;
  } finally {
    transferring.value = false;
  }
}

</script>

<template>
  <section class="kb-grid" :class="{ 'kb-has-job': job }" aria-label="知识库原件上传">
    <section class="kb-auth">
      <h2>开发者邮箱授权</h2>
      <p v-if="remaining" role="status">可浏览目录和上传文件，授权剩余 <strong>{{ countdown }}</strong></p>
      <template v-else>
        <p>通过开发者邮箱验证后，15 分钟内可浏览目录和上传文件。</p>
        <button ref="sendButton" type="button" class="secondary-button kb-send-code"
                :disabled="!!authAction || resendSeconds > 0" :aria-busy="sendingCode" @click="getCode">
          <template v-if="sendingCode"><span class="kb-mail-spinner" aria-hidden="true"></span>正在发送验证码…</template>
          <template v-else>{{ resendSeconds ? resendSeconds + ' 秒后可重新发送' : challenge ? '重新发送验证码' : '发送验证码' }}</template>
        </button>
        <span class="visually-hidden" role="status">{{ sendingCode ? '正在向开发者邮箱发送验证码' : '' }}</span>
        <p v-if="resendSeconds && !challenge" ref="cooldownHint" tabindex="-1" role="status">验证码已申请。可在原申请页面输入，或等倒计时结束后在此申请新码。</p>
        <form v-if="challenge" class="kb-verify" @submit.prevent="unlock">
          <label for="kb-code">邮件中的 8 位验证码</label>
          <input id="kb-code" ref="codeInput" v-model="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{8}" maxlength="8" required>
          <button class="send-button" :disabled="!!authAction || code.length !== 8" :aria-busy="authAction === 'verify'">验证并授权</button>
        </form>
      </template>
      <p v-if="authError" class="error-message" role="alert">{{ authError }}</p>
    </section>

    <template v-if="editing">
      <input id="kb-file" ref="fileInput" type="file" multiple hidden aria-label="选择文件" :disabled="transferring || !remaining" @change="chooseFiles($event)">
      <input id="kb-folder" ref="folderInput" type="file" webkitdirectory multiple hidden aria-label="选择文件夹，导入其内容" :disabled="transferring || !remaining" @change="chooseFiles($event, true)">
    </template>
    <section v-if="job" class="kb-panel">
      <h2>导入原件</h2>
      <p class="kb-destination">目标目录　{{ batchDirectory || '知识库根目录' }}</p>
      <p v-if="!isBatch" class="kb-destination">{{ job.path }}</p>
      <div v-if="isBatch" class="kb-batch-progress">
        <div class="kb-batch-heading"><strong>整批导入进度</strong><span>{{ batchPercent }}%</span></div>
        <progress :value="batchPercent" max="100" aria-label="整批导入进度"></progress>
        <div class="kb-batch-caption">
          <span>已处理 {{ results.length }} / {{ jobs.length }}</span>
          <span v-if="batchDone">{{ batchSummary }}</span>
          <span v-else class="kb-current-file" :title="job.path">{{ job.path }}</span>
        </div>
      </div>
      <div class="kb-actions">
        <button v-if="editing && !batchDone" ref="startButton" type="button" class="send-button"
                :disabled="!file || transferring || (!remaining && !uploaded && state !== 'VERIFYING')" @click="upload">
          {{ transferring ? '处理中…' : uploaded ? '确认上传' : ticket ? '继续上传' : '开始上传' }}
        </button>
        <button v-if="ticket && !batchDone && !(isBatch && transferring)" type="button" class="secondary-button" :disabled="transferring" @click="refresh">刷新状态</button>
        <button v-if="editing && batchDone" type="button" class="secondary-button" @click="openPicker()">选择下一份文件</button>
      </div>
      <p v-if="stage && (!isBatch || (!transferring && !batchDone))" class="kb-stage" role="status">{{ stage }}</p>
      <div v-if="!isBatch && ticket && !finished && !terminal" class="kb-progress">
        <progress :value="percent" max="100" aria-label="原件上传进度"></progress>
        <span>{{ percent }}%</span>
      </div>
      <p v-if="error && !(isBatch && batchDone)" class="error-message" role="alert">{{ error }}</p>
      <details v-if="isBatch && !transferring && results.length"><summary>本次导入结果（{{ results.length }} / {{ jobs.length }}）</summary>
        <ul><li v-for="r in results" :key="r.path">{{ r.path }} · {{ r.text }}</li></ul>
      </details>
      <dl v-if="!isBatch && ticket && state !== 'UNCHANGED'" class="kb-receipt">
        <dt>原文件</dt><dd>{{ receipt?.filename ?? file.name }}</dd>
        <dt>任务 ID</dt><dd>{{ ticket.taskId }}</dd>
        <dt>任务表</dt><dd>public.kb_import_task</dd>
        <dt>数据库状态</dt><dd>{{ state }}</dd>
        <template v-if="ticket.bucket"><dt>RustFS Bucket</dt><dd>{{ ticket.bucket }}</dd></template>
        <dt>对象路径</dt><dd>{{ ticket.objectKey }}</dd>
        <template v-if="receipt?.actualSize != null"><dt>已核验大小</dt><dd>{{ receipt.actualSize.toLocaleString('zh-CN') }} 字节</dd></template>
        <template v-if="receipt?.versionId"><dt>对象版本</dt><dd>{{ receipt.versionId }}</dd></template>
      </dl>
      <p v-if="!isBatch && state === 'READY'" class="field-hint">原件已核验，等待 ETL。</p>
    </section>
  </section>
</template>

<style scoped>
.kb-grid { display: grid; gap: 24px; }
.kb-grid.kb-has-job { grid-template-columns: minmax(210px, 290px) minmax(0, 1fr); }
.kb-auth, .kb-panel { padding: 24px; border: 1px solid var(--line); border-radius: 16px; }
.kb-auth { background: #eef2e9; }
.kb-send-code { display: inline-flex; align-items: center; gap: 7px; }
.kb-mail-spinner { width: 1em; height: 1em; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: kb-mail-spin .75s linear infinite; }
@keyframes kb-mail-spin { to { transform: rotate(1turn); } }
.kb-panel { min-width: 0; background: #fffefa; }
.kb-destination, .kb-panel li { overflow-wrap: anywhere; font-size: 13px; margin: 10px 0; }
h2 { font-size: 18px; margin: 0 0 18px; }
.kb-auth > p { font-size: 13px; }
.kb-actions, .kb-progress { display: flex; gap: 12px; align-items: center; margin: 18px 0; }
.kb-verify { margin-top: 16px; }
.kb-verify input { color: var(--ink); border: 1px solid var(--line); border-radius: 8px; padding: 10px; width: 100%; background: white; font: inherit; font-size: 14px; }
.kb-verify button { margin-top: 10px; }
.kb-stage { font-size: 14px; color: var(--green); font-weight: 600; }
.kb-progress { font-size: 12px; }
progress { width: min(300px, 80%); accent-color: var(--green); }
.kb-batch-progress { margin-top: 18px; }
.kb-batch-heading, .kb-batch-caption { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-variant-numeric: tabular-nums; }
.kb-batch-heading { font-size: 14px; }
.kb-batch-progress progress { display: block; width: 100%; height: 12px; margin: 8px 0; }
.kb-batch-caption { color: var(--muted); font-size: 13px; }
.kb-batch-caption > :first-child { flex-shrink: 0; }
.kb-current-file { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-receipt { display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; border-top: 1px solid var(--line); padding-top: 16px; font-size: 13px; }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; font-family: ui-monospace, monospace; }
.error-message { margin-top: 12px; }
@media (max-width: 640px) { .kb-grid.kb-has-job { grid-template-columns: minmax(0, 1fr); gap: 14px; } .kb-auth, .kb-panel { padding: 17px; } }
</style>
