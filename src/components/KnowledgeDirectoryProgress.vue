<script setup>
import { computed } from 'vue';
import { indexLabels } from '../utils/knowledgeIndex.js';

const props = defineProps({ summary: Object, directory: String });
const segments = computed(() => Object.entries(indexLabels)
  .map(([state, label]) => ({ state, label, count: props.summary?.counts?.[state] || 0 }))
  .filter(item => item.count > 0));
</script>

<template>
  <section class="directory-progress" aria-label="目录入库进度">
    <div class="progress-heading">
      <div><p>{{ directory || '美妆知识库' }} · 含子目录</p><h2>目录入库进度</h2></div>
      <p v-if="summary?.enabled" class="progress-count">
        <strong>{{ summary.counts.INDEXED || 0 }}</strong> / {{ summary.total }} 个文件已入库
      </p>
    </div>
    <template v-if="summary?.enabled && summary.total">
      <div class="progress-track" aria-hidden="true">
        <span v-for="item in segments" :key="item.state" :data-index="item.state" :style="{ flexGrow: item.count }"></span>
      </div>
      <ul class="legend">
        <li v-for="item in segments" :key="item.state" :data-index="item.state"><i aria-hidden="true"></i>{{ item.label }} {{ item.count }}</li>
      </ul>
    </template>
    <p v-else class="progress-note">{{ !summary ? '暂无目录入库统计' : summary.enabled ? '此目录暂无文件。' : 'ETL 未启用' }}</p>
  </section>
</template>

<style scoped>
.directory-progress {padding:18px 22px 14px;border-bottom:1px solid var(--line)}
.progress-heading {display:flex;align-items:end;justify-content:space-between;flex-wrap:wrap;gap:4px 12px}
h2,p {margin:0} h2 {font-size:21px;letter-spacing:-.025em}
p,.legend {color:var(--muted);font-size:12px;overflow-wrap:anywhere}
.progress-count {font-variant-numeric:tabular-nums}.progress-count strong {font-size:28px;color:var(--green);line-height:1}
.progress-track {display:flex;height:8px;gap:2px;border-radius:4px;overflow:hidden;margin:12px 0 8px}
.progress-track span,.legend i {background:var(--index-mark,#b9c3b6)}
.legend {display:flex;gap:4px 14px;flex-wrap:wrap;list-style:none;margin:0;padding:0}
.legend li {display:flex;align-items:center;gap:5px}.legend i {width:8px;height:8px;border-radius:2px}
.progress-note {margin-top:6px}
</style>
