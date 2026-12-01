const legacyKey = 'ai-agent.cosmetics.history.v1';
const historyKey = 'ai-agent.cosmetics.history.v2';

// Older responses annotated plain Markdown with [rank]. Leave code, links and escaped text intact.
const markdownOrRank = /(`+|~{3,})[\s\S]*?\1|^(?: {4}|\t)[^\n]*|\\[^\n]|!?\[[^\]\n]*\]\([^\n)]*\)|\[(\d+)\](?!:)/gmu;

export function beautyAnswer({ answer, sources }) {
  if (!Array.isArray(sources) || !sources.length) return answer;
  const ranks = new Set(sources.map(source => source?.rank).filter(rank => Number.isInteger(rank) && rank > 0)
    .map(String));
  // A numeric Markdown link definition takes precedence over a legacy source with the same rank.
  for (const match of answer.matchAll(/^ {0,3}\[(\d+)\]:[ \t]+/gm)) ranks.delete(match[1]);
  return answer.replace(markdownOrRank, (text, delimiter, rank) =>
    ranks.has(rank) ? '' : text);
}

export function readCosmeticsHistory() {
  const restored = { conversationId: null, expiresAtMs: null, messages: [], storageError: false };
  try {
    const snapshot = JSON.parse(sessionStorage.getItem(historyKey));
    const legacy = !snapshot;
    const entries = legacy ? JSON.parse(sessionStorage.getItem(legacyKey)) : snapshot.entries;
    if (!Array.isArray(entries)) return restored;
    if (!legacy && typeof snapshot.conversationId === 'string' && snapshot.conversationId.trim()) {
      restored.conversationId = snapshot.conversationId;
      if (Number.isFinite(snapshot.expiresAtMs)) restored.expiresAtMs = snapshot.expiresAtMs;
    }
    // Previous releases kept completed turns newest first, without a server-side session.
    for (const entry of legacy ? entries.reverse() : entries) {
      if (!legacy && (entry?.type === 'session-expired' || entry?.type === 'history-only')) {
        restored.messages.push({ type: entry.type });
        continue;
      }
      if (typeof entry?.question !== 'string' || !entry.question.trim() || typeof entry.answer !== 'string') continue;
      const answer = beautyAnswer(entry);
      if (answer.trim()) restored.messages.push({ role: 'user', content: entry.question }, { role: 'assistant', content: answer });
    }
    if (legacy && restored.messages.length) {
      restored.messages.push({ type: 'history-only' });
      restored.storageError = !writeCosmeticsHistory(restored);
    }
  } catch {
    // Display the empty state when storage is unavailable or malformed.
  }
  return restored;
}

export function writeCosmeticsHistory({ conversationId, expiresAtMs, messages }) {
  try {
    const entries = [];
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i];
      if (message.type === 'session-expired' || message.type === 'history-only') {
        entries.push({ type: message.type });
      } else if (message.role === 'assistant' && !message.interrupted && messages[i - 1]?.role === 'user') {
        entries.push({ question: messages[i - 1].content, answer: message.content });
      }
    }
    if (conversationId || entries.length) {
      sessionStorage.setItem(historyKey, JSON.stringify({ conversationId, expiresAtMs, entries }));
    } else {
      sessionStorage.removeItem(historyKey);
    }
    sessionStorage.removeItem(legacyKey);
    return true;
  } catch {
    return false;
  }
}
