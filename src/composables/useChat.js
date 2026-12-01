import { computed, getCurrentScope, onScopeDispose, reactive, ref } from 'vue';
import { CONVERSATION_APPS, COSMETICS_APP } from '../config/apps.js';
import { ChatRequestError, DEFAULT_TIMEOUT_MS, sendCompleteRequest, sendEventStreamRequest, validateChatResponse } from '../api/chat.js';
import { readCosmeticsHistory, writeCosmeticsHistory } from '../utils/cosmeticsHistory.js';

const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

function emptySession() {
  return {
    conversationId: null,
    expiresAtMs: null,
    messages: [],
    draft: '',
    error: '',
    outcome: 'idle',
    storageError: false,
    // Keep older failed drafts too if several requests fail while new text is being written.
    failedDrafts: [],
    get failedDraft() { return this.failedDrafts[0] ?? ''; },
    get failedDraftCount() { return this.failedDrafts.length; },
  };
}

function rememberConversation(current, { conversationId, expiresAt }) {
  if (current.conversationId !== conversationId) current.expiresAtMs = null;
  current.conversationId = conversationId;
  const deadline = Date.parse(expiresAt);
  if (Number.isFinite(deadline)) current.expiresAtMs = deadline;
}

function markExpired(current) {
  if (!current.conversationId) return;
  current.messages.push({ type: 'session-expired' });
  current.conversationId = null;
  current.expiresAtMs = null;
  current.outcome = 'expired';
}

// Also abort injected transports that ignore their signal; a late result must not change state.
async function waitForRequest(transport, parameters) {
  const { signal } = parameters;
  let rejectWaiting;
  const stopped = new Promise((resolve, reject) => { rejectWaiting = reject; });
  const onAbort = () => rejectWaiting(new ChatRequestError(
    'aborted', '已停止等待这次回复；这不代表服务器已取消处理。',
  ));
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal.aborted) onAbort();
    const response = await Promise.race([
      signal.aborted ? stopped : transport(parameters),
      stopped,
    ]);
    return validateChatResponse(response, parameters.app);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function useChat({
  apps = CONVERSATION_APPS, transport = sendCompleteRequest,
  fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!apps.length || new Set(apps.map(app => app.id)).size !== apps.length) {
    throw new TypeError('Applications must have unique IDs and include at least one entry.');
  }
  const appMap = new Map(apps.map(app => [app.id, app]));
  const sessions = reactive(new Map(apps.map(app => [app.id, emptySession()])));
  if (sessions.has(COSMETICS_APP.id)) {
    Object.assign(sessions.get(COSMETICS_APP.id), readCosmeticsHistory());
  }
  const draftVersions = new Map(apps.map(app => [app.id, 0]));
  const selectedId = ref(apps[0].id);
  const activeAppId = computed(() => selectedId.value);
  const activeApp = computed(() => appMap.get(selectedId.value));
  const session = computed(() => sessions.get(selectedId.value));
  const isPending = ref(false);
  const sentMessage = ref('');
  const pending = computed(() => isPending.value);
  const pendingMessage = computed(() => sentMessage.value);
  const streamedAnswer = ref('');
  const streamStage = ref('');
  let currentRequest = null;
  let disposed = false;
  let expiryTimer;

  function persistSession() {
    if (selectedId.value === COSMETICS_APP.id) session.value.storageError = !writeCosmeticsHistory(session.value);
  }

  // Recheck the active session's absolute deadline after long requests and browser suspension.
  function checkExpiry() {
    clearTimeout(expiryTimer);
    const current = session.value;
    if (disposed || isPending.value || current.expiresAtMs === null) return;
    const remaining = current.expiresAtMs - Date.now();
    if (remaining <= 0) {
      markExpired(current);
      persistSession();
    } else expiryTimer = setTimeout(checkExpiry, Math.min(remaining, MAX_TIMER_DELAY_MS));
  }

  checkExpiry();
  globalThis.document?.addEventListener('visibilitychange', checkExpiry);
  globalThis.window?.addEventListener('pageshow', checkExpiry);

  function setDraft(value) {
    if (disposed) return false;
    session.value.draft = String(value);
    session.value.error = '';
    if (!isPending.value) session.value.outcome = 'idle';
    draftVersions.set(selectedId.value, draftVersions.get(selectedId.value) + 1);
    return true;
  }

  function selectApp(appId) {
    if (disposed || isPending.value) return false;
    if (!appMap.has(appId)) throw new RangeError('Unknown application ID.');
    selectedId.value = appId;
    checkExpiry();
    return true;
  }

  function newConversation() {
    if (disposed || isPending.value) return false;
    sessions.set(selectedId.value, emptySession());
    persistSession();
    clearTimeout(expiryTimer);
    draftVersions.set(selectedId.value, 0);
    return true;
  }

  function restoreFailedDraft() {
    if (disposed || isPending.value || !session.value.failedDraft
      || session.value.draft.length !== 0) return false;
    setDraft(session.value.failedDrafts.shift());
    return true;
  }

  async function receiveEventReply(options) {
    let started = false;
    let streamId;
    try {
      await sendEventStreamRequest({
        ...options,
        onStage(event, data) {
          streamStage.value = event;
          if (event !== 'turn.started') return;
          if (started) throw new ChatRequestError('invalid-response', '重复收到本轮开始事件。');
          started = true;
          const id = data?.conversationId;
          if (id == null && !options.conversationId && options.app.id === COSMETICS_APP.id) return;
          if (typeof id !== 'string' || !id.trim() || (options.conversationId && id !== options.conversationId)) {
            throw new ChatRequestError('invalid-response', '事件流返回了无效的会话编号。');
          }
          streamId = id;
          const current = session.value;
          const oldId = current.conversationId;
          const oldDeadline = current.expiresAtMs;
          rememberConversation(current, data);
          if (oldId !== current.conversationId || oldDeadline !== current.expiresAtMs) persistSession();
        },
        onText(text) {
          if (!started) throw new ChatRequestError('invalid-response', '尚未收到本轮开始事件。');
          streamedAnswer.value += text;
        },
      });
    } catch (error) {
      if (error.code === 'stream-endpoint-missing' && !options.signal.aborted) return transport(options);
      throw error;
    }
    return { conversationId: streamId, answer: streamedAnswer.value };
  }

  async function send({ delivery = 'complete' } = {}) {
    if (disposed) return { ok: false, code: 'disposed' };
    if (isPending.value) return { ok: false, ignored: true };
    const current = session.value;
    if (delivery !== 'complete' && !(delivery === 'events' && activeApp.value.eventStreamEndpoint)) {
      current.error = '流式响应尚未接入，请使用完整回复。';
      current.outcome = 'error';
      return { ok: false, code: 'stream-unavailable' };
    }
    const originalDraft = current.draft;
    const message = originalDraft.trim();
    if (!message) {
      current.error = '请先输入消息。';
      current.outcome = 'error';
      return { ok: false, code: 'empty-message' };
    }

    const appId = selectedId.value;
    checkExpiry();
    clearTimeout(expiryTimer);
    const versionAtSend = draftVersions.get(appId);
    const controller = new AbortController();
    currentRequest = controller;
    current.error = '';
    // Clear synchronously, before waiting: any text written afterwards is a new draft.
    current.draft = '';
    isPending.value = true;
    sentMessage.value = message;
    try {
      const response = await waitForRequest(delivery === 'events' ? receiveEventReply : transport, {
        app: appMap.get(appId), message, conversationId: current.conversationId,
        fetchImpl, timeoutMs, signal: controller.signal,
      });
      if (disposed || controller.signal.aborted) return { ok: false, code: 'disposed' };
      if (current.conversationId && current.conversationId !== response.conversationId) {
        throw new ChatRequestError('invalid-response', '后端返回的会话编号与当前会话不一致。');
      }
      if (response.conversationId) rememberConversation(current, response);
      else if (current.messages.at(-1)?.type === 'history-only') current.messages.pop();
      current.messages.push(
        { role: 'user', content: message },
        { role: 'assistant', content: response.answer },
      );
      if (!response.conversationId) current.messages.push({ type: 'history-only' });
      persistSession();
      current.outcome = 'success';
      // Never clear or replace the user's next draft here.
      return { ok: true };
    } catch (error) {
      if (disposed) return { ok: false, code: 'disposed' };
      current.error = error instanceof ChatRequestError
        ? error.message : '这次请求未完成，请检查后端服务后再试。';
      if (streamedAnswer.value) {
        current.messages.push(
          { role: 'user', content: message },
          { role: 'assistant', content: streamedAnswer.value, interrupted: true },
        );
      }
      if (error instanceof ChatRequestError && error.code === 'session_expired' && current.conversationId) {
        markExpired(current);
        persistSession();
        current.error = '';
      } else if (appId !== COSMETICS_APP.id && current.conversationId === null) {
        current.error += ' 首轮未取得会话编号，可以重新发送；后台可能已执行上一条请求。';
      }
      if (draftVersions.get(appId) === versionAtSend) {
        current.draft = originalDraft;
      } else {
        current.failedDrafts.push(originalDraft);
      }
      if (current.error) current.outcome = 'error';
      return { ok: false, code: error instanceof ChatRequestError ? error.code : 'unknown' };
    } finally {
      if (currentRequest === controller) {
        currentRequest = null;
        isPending.value = false;
        sentMessage.value = '';
        streamedAnswer.value = '';
        streamStage.value = '';
        checkExpiry();
      }
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(expiryTimer);
    globalThis.document?.removeEventListener('visibilitychange', checkExpiry);
    globalThis.window?.removeEventListener('pageshow', checkExpiry);
    currentRequest?.abort();
    isPending.value = false;
    sentMessage.value = '';
  }

  if (getCurrentScope()) onScopeDispose(dispose);
  return {
    activeApp, activeAppId, session, pending, pendingMessage, streamedAnswer, streamStage,
    setDraft, selectApp, newConversation, send, restoreFailedDraft, dispose,
  };
}
