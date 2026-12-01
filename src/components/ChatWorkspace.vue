<script setup>
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue';
import MarkdownMessage from './MarkdownMessage.vue';
import { COSMETICS_APP } from '../config/apps.js';
import { useChat } from '../composables/useChat.js';

const ChatErrorNotice = defineAsyncComponent(() => import('./ChatErrorNotice.vue'));
const props = defineProps({
  app: { type: Object, default: () => COSMETICS_APP },
  active: { type: Boolean, default: true },
});

const {
  activeApp, activeAppId, session, pending, pendingMessage, streamedAnswer, streamStage,
  setDraft, selectApp, newConversation, send, restoreFailedDraft,
} = useChat({ apps: [props.app] });
const cosmeticsSelected = computed(() => activeAppId.value === COSMETICS_APP.id);

const delivery = ref(cosmeticsSelected.value ? 'events' : 'complete');
const messageInput = ref(null);
const messageList = ref(null);
const composing = ref(false);
const conversationLabel = computed(() => session.value.conversationId
  ? `会话 ${session.value.conversationId.slice(0, 8)}` : '新会话 · 尚未开始');
const historyHint = computed(() => {
  const last = session.value.messages.at(-1);
  if (!session.value.conversationId && last?.type === 'history-only') return '上一段记录仅供回看';
  if (!session.value.conversationId && last?.type === 'session-expired') return '上一段会话已过期，下次提问会开启新会话';
  return '可以接着上一轮提问，刷新本页可继续当前会话';
});
const requestStatus = computed(() => {
  if (pending.value && streamedAnswer.value) return '正在接收回答…';
  if (streamStage.value === 'generation.started') return '正在生成回答…';
  if (streamStage.value === 'turn.started') return '本轮已开始…';
  if (pending.value) return '正在等待回复，你可以先写下一条消息。';
  if (session.value.error) return activeAppId.value === 'firstapp' ? '消息已保留，可以编辑后再发送。' : '发送未完成，请查看提示。';
  if (session.value.outcome === 'expired') return '下次发送将开启新会话。';
  if (session.value.outcome === 'success') return cosmeticsSelected.value ? '已收到回复。' : '已收到回复，可以继续聊。';
  return cosmeticsSelected.value ? '' : '准备好了，随时开始。';
});

function focusInput() { nextTick(() => messageInput.value?.focus()); }

function submit() {
  if (composing.value || pending.value || !session.value.draft.trim()) return;
  // send() 在等待 HTTP 响应前清空当前草稿；输入框仍可写下一条。
  void send({ delivery: activeApp.value.eventStreamEndpoint ? delivery.value : 'complete' });
  focusInput();
}

function onKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey
      && !event.isComposing && !composing.value && event.keyCode !== 229 && !event.repeat) {
    event.preventDefault();
    submit();
  }
}

function useSuggestion(prompt) { setDraft(prompt); focusInput(); }
function startNewConversation() { if (newConversation()) focusInput(); }
function recoverDraft() { if (restoreFailedDraft()) focusInput(); }

// Recheck the FirstApp deadline after returning from a background test.
watch(() => props.active, active => {
  if (active) selectApp(activeAppId.value);
});

watch([() => session.value.messages.length, pending, streamedAnswer, activeAppId, () => props.active], async () => {
  await nextTick();
  if (props.active && messageList.value) messageList.value.scrollTop = messageList.value.scrollHeight;
}, { immediate: true });
</script>

<template>
  <div :class="cosmeticsSelected ? 'beauty-chat' : 'workspace'">
    <aside v-if="!cosmeticsSelected" class="app-panel" aria-label="对话设置">
      <h2 class="panel-label">对话设置</h2>
      <div class="delivery-settings">
        <label for="delivery-select">回复方式</label>
        <select id="delivery-select" v-model="delivery" :disabled="pending">
          <option value="complete">完整回复</option>
          <option value="events">事件流（SSE）</option>
        </select>
      </div>
      <div class="session-note"><p>完整回复和事件流共用同一段会话。刷新页面会开启新会话。</p></div>
    </aside>

    <section class="chat-panel" aria-labelledby="active-app-name">
      <div class="chat-header">
        <div class="chat-heading">
          <span v-if="!cosmeticsSelected" class="app-avatar" aria-hidden="true">{{ activeApp.name.charAt(0) }}</span>
          <div>
            <template v-if="cosmeticsSelected">
              <h1 id="active-app-name">美妆咨询</h1>
              <p class="chat-history-hint">{{ historyHint }}</p>
            </template>
            <template v-else>
              <h2 id="active-app-name">{{ activeApp.name }}</h2>
              <p id="conversation-label" :title="session.conversationId || ''">{{ conversationLabel }}</p>
            </template>
          </div>
        </div>
        <div class="chat-header-actions">
          <ChatErrorNotice v-if="activeAppId === 'firstapp' && active" :session="session" />
          <button id="new-chat" class="secondary-button" type="button" :disabled="pending" @click="startNewConversation">＋ 新建会话</button>
        </div>
      </div>

      <div class="chat-body">
        <div v-if="!session.messages.length && !pending" class="empty-state">
          <div class="welcome-copy">
            <h2>{{ cosmeticsSelected ? '今天想了解哪款美妆？' : '开始一段测试对话' }}</h2>
            <p :class="cosmeticsSelected ? 'beauty-subtitle' : 'welcome-description'">
              {{ cosmeticsSelected ? activeApp.description : '先告诉我一个代号，再问我是否记得。' }}
            </p>
            <div class="suggestions" aria-label="示例问题">
              <button v-for="suggestion in activeApp.suggestions" :key="suggestion.label" type="button"
                      @click="useSuggestion(suggestion.prompt)">{{ suggestion.label }} <span aria-hidden="true">↗</span></button>
            </div>
          </div>
          <img v-if="cosmeticsSelected" class="beauty-welcome-photo" src="/images/beauty-still-life.webp"
               width="780" height="520" alt="" decoding="async">
        </div>
        <div ref="messageList" id="messages" class="messages" role="log" aria-live="polite" aria-relevant="additions" aria-label="对话记录">
          <template v-for="(message, index) in session.messages" :key="`${activeAppId}-${index}`">
            <div v-if="message.type === 'session-expired'" class="session-divider" role="separator" aria-label="上一段会话已过期">
              上一段会话已过期
            </div>
            <div v-else-if="message.type === 'history-only'" class="session-divider" role="separator">
              以上为旧版聊天记录，仅供回看
            </div>
            <article v-else class="message" :class="`message--${message.role}`">
              <span class="message-avatar" aria-hidden="true">{{ message.role === 'user' ? '你' : activeApp.name.charAt(0) }}</span>
              <div class="message-content">
                <div class="message-role">{{ message.role === 'user' ? '你' : activeApp.name }}</div>
                <p v-if="message.role === 'user'" class="message-text">{{ message.content }}</p>
                <MarkdownMessage v-else class="message-text" :content="message.content" />
                <small v-if="message.interrupted">回答已中断</small>
              </div>
            </article>
          </template>
          <template v-if="pending">
            <article class="message message--user">
              <span class="message-avatar" aria-hidden="true">你</span>
              <div class="message-content"><div class="message-role">你</div><p class="message-text">{{ pendingMessage }}</p></div>
            </article>
            <article class="message" :class="streamedAnswer ? 'message--assistant' : 'message--pending'">
              <span class="message-avatar" aria-hidden="true">{{ activeApp.name.charAt(0) }}</span>
              <div class="message-content">
                <div class="message-role">{{ activeApp.name }}</div>
                <MarkdownMessage v-if="streamedAnswer" class="message-text" :content="streamedAnswer" />
                <p v-else class="message-text">{{ streamStage ? requestStatus : '正在等待回复…' }}</p>
              </div>
            </article>
          </template>
        </div>
      </div>

      <div class="composer-area">
        <p v-if="session.storageError" class="field-hint" role="status">浏览器未能保存最新记录，刷新后可能只恢复先前的问答。</p>
        <p v-if="session.error && activeAppId !== 'firstapp'" id="error-message" class="error-message" role="alert">{{ session.error }}</p>
        <div v-if="session.failedDraft" class="failed-draft" role="status">
          <p>已保留 {{ session.failedDraftCount }} 条发送失败的原文。当前草稿不会被覆盖。</p>
          <details><summary>查看待恢复原文</summary><p class="failed-draft-text">{{ session.failedDraft }}</p></details>
          <button class="secondary-button" type="button" :disabled="pending || session.draft.length > 0" @click="recoverDraft">恢复到输入框</button>
          <span v-if="session.draft.length > 0">先保存或清空当前草稿，即可恢复。</span>
        </div>
        <form id="chat-form" @submit.prevent="submit">
          <label class="visually-hidden" for="message-input">输入消息</label>
          <div class="composer">
            <textarea ref="messageInput" id="message-input" name="message" rows="3"
                      :value="session.draft" :placeholder="cosmeticsSelected ? '输入产品、肤质或选购问题…' : '输入测试问题…'" aria-describedby="keyboard-hint request-status"
                      @input="setDraft($event.target.value)" @keydown="onKeydown"
                      @compositionstart="composing = true" @compositionend="composing = false"></textarea>
            <div class="composer-toolbar">
              <span id="keyboard-hint">Enter 发送 · Shift + Enter 换行</span>
              <button id="send-button" class="send-button" type="submit" :disabled="pending || !session.draft.trim()">{{ pending ? '等待回复…' : '发送 ↗' }}</button>
            </div>
          </div>
        </form>
        <div class="composer-caption"><span id="request-status" role="status">{{ requestStatus }}</span></div>
      </div>
    </section>
  </div>
</template>

<style src="../styles/beauty-chat.css"></style>
