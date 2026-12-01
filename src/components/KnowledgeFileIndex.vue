<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { enqueueKnowledgeIndex, readKnowledgeIndex } from '../api/knowledge.js';

const props = defineProps({
  documentId: { type: String, required: true },
  grant: { type: String, required: true },
  editing: Boolean,
});
const emit = defineEmits(['unauthorized', 'enqueued']);
const labels = {
  NOT_INDEXED: '尚未建立索引', QUEUED: '等待处理', PROCESSING: '正在建立索引',
  INDEXED: '向量化完成', FAILED: '索引失败', UNSUPPORTED: '暂不支持此文件格式',
};
const index = ref(null);
const busy = ref(false);
const error = ref('');
const controller = new AbortController();
let timer;

async function update(enqueue = false) {
  if (busy.value || (enqueue && !props.editing)) return;
  clearTimeout(timer);
  busy.value = true;
  error.value = '';
  try {
    const fetchIndex = enqueue ? enqueueKnowledgeIndex : readKnowledgeIndex;
    const result = await fetchIndex(props.documentId, props.grant, controller.signal);
    if (controller.signal.aborted) return;
    index.value = result;
    if (enqueue) emit('enqueued');
    if (result.state === 'QUEUED' || result.state === 'PROCESSING') {
      timer = setTimeout(update, 2500);
    }
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err.status === 401) emit('unauthorized');
    else error.value = err.status === 404
      ? '找不到文件索引，请刷新目录并确认后端已启用 ETL。' : err.message;
  } finally {
    busy.value = false;
  }
}
onMounted(() => update());
onBeforeUnmount(() => { clearTimeout(timer); controller.abort(); });
</script>

<template>
  <section class="index-status" aria-label="检索索引">
    <strong>检索索引</strong>
    <span v-if="index" role="status">
      {{ labels[index.state] || index.state }}
      <template v-if="index.state === 'INDEXED'"> · {{ index.chunkCount }} 个片段</template>
    </span>
    <span v-else-if="busy" role="status">读取中…</span>
    <span v-if="index?.error" class="issue">{{ index.error }}</span>
    <template v-if="error">
      <span role="alert" class="issue">{{ error }}</span>
      <button type="button" class="secondary-button" :disabled="busy" @click="update()">刷新索引状态</button>
    </template>
    <button v-else-if="editing && (index?.state === 'NOT_INDEXED' || index?.state === 'FAILED')"
            type="button" class="secondary-button" :disabled="busy" @click="update(true)">
      {{ index.state === 'FAILED' ? '重新索引' : '建立索引' }}
    </button>
  </section>
</template>

<style scoped>
.index-status {display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;margin-top:12px;border-top:1px solid var(--line);padding-top:12px;font-size:13px}
.index-status span {overflow-wrap:anywhere}.issue {color:#994727}
</style>
