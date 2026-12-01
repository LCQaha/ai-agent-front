export function eventFrame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function beautyStream(answer, started = { conversationId: 'beauty-a' }) {
  return new Response(
    eventFrame('turn.started', started)
      + eventFrame('generation.started', {})
      + eventFrame('answer.delta', { text: answer })
      + eventFrame('turn.finished', { status: 'completed' }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}
