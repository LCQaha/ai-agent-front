const historyKey = 'ai-agent.cosmetics.history.v1';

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
  try {
    const turns = JSON.parse(sessionStorage.getItem(historyKey));
    const messages = [];
    if (!Array.isArray(turns)) return { messages, storageError: false };
    let needsMigration = false;
    // The old list put the newest reply first. The chat panel displays messages chronologically.
    for (const turn of turns.reverse()) {
      if (typeof turn?.question !== 'string' || !turn.question.trim() || typeof turn.answer !== 'string') continue;
      const answer = beautyAnswer(turn);
      if (!answer.trim()) continue;
      messages.push({ role: 'user', content: turn.question }, { role: 'assistant', content: answer });
      if (Object.hasOwn(turn, 'sources')) needsMigration = true;
    }
    return { messages, storageError: needsMigration && !writeCosmeticsHistory(messages) };
  } catch {
    return { messages: [], storageError: false };
  }
}

export function writeCosmeticsHistory(messages) {
  try {
    if (messages.length === 0) {
      sessionStorage.removeItem(historyKey);
    } else {
      const turns = [];
      for (let i = messages.length - 1; i > 0; i -= 2) {
        const user = messages[i - 1];
        const assistant = messages[i];
        if (user.role === 'user' && assistant.role === 'assistant' && !assistant.interrupted) {
          turns.push({ question: user.content, answer: assistant.content });
        }
      }
      sessionStorage.setItem(historyKey, JSON.stringify(turns));
    }
    return true;
  } catch {
    return false;
  }
}
