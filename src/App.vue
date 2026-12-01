<script setup>
import { defineAsyncComponent } from 'vue';

const ChatWorkspace = defineAsyncComponent(() => import('./components/ChatWorkspace.vue'));
const ApiTests = defineAsyncComponent(() => import('./components/ApiTests.vue'));
const KnowledgeLibrary = defineAsyncComponent(() => import('./components/KnowledgeLibrary.vue'));

const url = new URL(location.href);
let page = url.searchParams.get('view');
if (page === 'knowledge' && url.searchParams.get('panel') === 'ask') {
  // Keep bookmarks to the former public Q&A panel opening the cosmetics chat.
  for (const key of ['view', 'panel', 'dir']) url.searchParams.delete(key);
  history.replaceState(history.state, '', url);
  page = 'chat';
} else if (page === 'benchmark') {
  url.searchParams.set('view', 'tests');
  url.searchParams.set('tool', 'benchmark');
  history.replaceState(history.state, '', url);
  page = 'tests';
}

const section = page === 'tests' ? '接口测试' : page === 'knowledge' ? '数据库维护平台' : '';
document.title = section ? section + ' · 妆研助手' : '妆研助手';
</script>

<template>
  <div class="page" :class="{ 'beauty-home': !section }">
    <header class="site-header">
      <a class="brand" href="/" aria-label="妆研助手首页">
        <span class="brand-mark" aria-hidden="true">妆</span>
        <span class="brand-name">妆研助手</span>
      </a>
      <nav class="header-nav" aria-label="主导航">
        <a href="/?view=tests" target="_blank" rel="noopener" :aria-current="page === 'tests' ? 'page' : undefined">接口测试 <span aria-hidden="true">↗</span></a>
        <a href="/?view=knowledge" target="_blank" rel="noopener" :aria-current="page === 'knowledge' ? 'page' : undefined">数据库维护平台 <span aria-hidden="true">↗</span></a>
      </nav>
    </header>

    <main>
      <ApiTests v-if="page === 'tests'" />
      <template v-else-if="page === 'knowledge'">
        <div class="page-heading"><h1>{{ section }}</h1></div>
        <KnowledgeLibrary id="knowledge-workspace" />
      </template>
      <ChatWorkspace v-else id="chat-workspace" />
    </main>
  </div>
</template>
