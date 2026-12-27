// Reads the logs of agent runs: what they used, and which of their calls were refused.
import { stripVTControlCharacters } from 'node:util';

// The log is terminal output with one JSON message on a line, and may hold other text.
export function readMessages(log) {
  const messages = [];
  for (const line of stripVTControlCharacters(log).split('\n')) {
    try {
      const message = JSON.parse(line);
      if (message !== null && typeof message === 'object') messages.push(message);
    } catch { /* not a message */ }
  }
  return messages;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  return (content || []).map((part) => part.text || '').join(' ');
}

function whoRefused(text) {
  if (text.includes('hook error: ')) return 'hook';
  if (text.startsWith('Permission ') || text.toLowerCase().includes('auto mode')) return 'Claude Code';
  return null;
}

// Tool calls that were refused, by whom. Only refusals count: an agent may also read the gate's own text.
export function refusals(log) {
  const found = [];
  for (const message of readMessages(log)) {
    if (message.type !== 'user' || !Array.isArray(message.message?.content)) continue;
    for (const part of message.message.content) {
      if (part.type !== 'tool_result' || !part.is_error) continue;
      const text = stripVTControlCharacters(textOf(part.content)), by = whoRefused(text);
      if (by) found.push({ by, reason: text.split(/\s+/).join(' ').slice(0, 300) });
    }
  }
  return found;
}

// What a run used. Claude Code reports it at the end, so a run that was cut off has no
// totals: finished is then false, and the numbers are null instead of a guess.
export function usage(log) {
  const result = readMessages(log).findLast((message) => message.type === 'result');
  const run = { finished: Boolean(result), models: [], minutes: null, input: null, cacheRead: null, cacheWrite: null, output: null, cost: null, summary: null, refused: refusals(log).length };
  if (!result) return run;
  const used = Object.entries(result.modelUsage || {});
  const total = (field) => used.reduce((sum, [, model]) => sum + (model[field] || 0), 0);
  return {
    ...run, models: used.map(([name]) => name), minutes: (result.duration_ms || 0) / 60000,
    input: total('inputTokens'), cacheRead: total('cacheReadInputTokens'), cacheWrite: total('cacheCreationInputTokens'), output: total('outputTokens'),
    cost: result.total_cost_usd ?? null, summary: typeof result.result === 'string' ? result.result : null,
  };
}
