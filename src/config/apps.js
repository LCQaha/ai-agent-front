export const COSMETICS_APP = Object.freeze({
  id: 'cosmetics',
  name: '妆研助手',
  description: '说说你的肤质、产品名，或想比较的两款产品。',
  endpoint: '/api/ai/kb/ask',
  eventStreamEndpoint: '/api/ai/kb/ask/event-stream',
  suggestions: Object.freeze([
    Object.freeze({ label: '油皮能用神仙水吗？', prompt: '我是油皮，SK-II 神仙水可以用吗？' }),
    Object.freeze({ label: '怎么选通勤防晒？', prompt: '日常通勤用的防晒，选购时应该比较哪些方面？' }),
    Object.freeze({ label: '如何对比面霜成分？', prompt: '比较两款面霜时，应该怎么看成分表？' }),
  ]),
});

export const FIRST_APP = Object.freeze({
  id: 'firstapp',
  name: 'FirstApp',
  description: '记住同一会话里的提问和回答，可随时切换回复方式。',
  endpoint: '/api/ai/first-app',
  eventStreamEndpoint: '/api/ai/first-app/event-stream',
  suggestions: Object.freeze([
    Object.freeze({ label: '记下一个代号', prompt: '请记住，我的代号是青松。' }),
    Object.freeze({ label: '接着上次聊', prompt: '我刚才告诉你的代号是什么？' }),
  ]),
});

export const CONVERSATION_APPS = Object.freeze([FIRST_APP]);
export const APP_REGISTRY = Object.freeze([COSMETICS_APP, ...CONVERSATION_APPS]);
