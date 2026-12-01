<script setup>
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue';
import { FIRST_APP } from '../config/apps.js';

const ChatWorkspace = defineAsyncComponent(() => import('./ChatWorkspace.vue'));
const BaseChatBenchmark = defineAsyncComponent(() => import('./BaseChatBenchmark.vue'));
const toolFromUrl = () => new URLSearchParams(location.search).get('tool') === 'benchmark' ? 'benchmark' : 'firstapp';
const tool = ref(toolFromUrl());
// Mount each tool on its first visit. A hidden tool keeps its draft and any running request.
const opened = ref(new Set([tool.value]));

function syncTool() {
  tool.value = toolFromUrl();
  opened.value.add(tool.value);
}

function selectTool(next) {
  if (next === tool.value) return;
  const url = new URL(location.href);
  if (next === 'benchmark') url.searchParams.set('tool', next);
  else url.searchParams.delete('tool');
  history.pushState(null, '', url);
  syncTool();
}

onMounted(() => window.addEventListener('popstate', syncTool));
onBeforeUnmount(() => window.removeEventListener('popstate', syncTool));
</script>

<template>
  <div class="page-heading">
    <h1>接口测试</h1>
    <div class="workspace-switch" role="group" aria-label="测试接口">
      <button type="button" aria-controls="firstapp-workspace" :aria-pressed="tool === 'firstapp'" @click="selectTool('firstapp')">FirstApp</button>
      <button type="button" aria-controls="benchmark-workspace" :aria-pressed="tool === 'benchmark'" @click="selectTool('benchmark')">Benchmark</button>
    </div>
  </div>
  <div v-if="opened.has('firstapp')" v-show="tool === 'firstapp'" id="firstapp-workspace">
    <ChatWorkspace :app="FIRST_APP" :active="tool === 'firstapp'" />
  </div>
  <div v-if="opened.has('benchmark')" v-show="tool === 'benchmark'" id="benchmark-workspace">
    <BaseChatBenchmark />
  </div>
  <nav class="test-resources" aria-label="接口调试资源">
    <a href="/api/health" target="_blank" rel="noopener">健康检查 ↗</a>
    <a href="/swagger-ui.html" target="_blank" rel="noopener">接口文档 ↗</a>
    <a href="/v3/api-docs" target="_blank" rel="noopener">OpenAPI JSON ↗</a>
  </nav>
</template>

<style src="../styles/api-tests.css" scoped></style>
