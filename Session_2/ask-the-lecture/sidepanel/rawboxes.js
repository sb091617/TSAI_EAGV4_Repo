// What the "Why did the first try fail?" raw-output boxes show for one attempt. Pure: no DOM (so a test can call it).
// Normally ONE box: the model's output before parsing. If chaos mode changed the reply, the first box shows what the model REALLY wrote
// and a second box shows the corrupted JSON that the checks saw. Retry attempts are never changed, so they always have one box.
import { rawOutput } from '../shared/diagnostics.js';

// The reply text an attempt holds: h.text (what the checks saw), or, for a call that broke mid-stream, what had arrived.
const seen = (h) => (typeof h.text === 'string' && h.text ? h.text : (typeof h.partialText === 'string' ? h.partialText : ''));

export function rawBoxes(h) {
  const first = 'Raw model output before parsing (first 2,000 characters)';
  // chaos changed the reply: box 1 = what the model really wrote (h.original), box 2 = the corrupted text the checks saw.
  if (typeof h.original === 'string' && h.original) {
    return [
      { summary: first, text: rawOutput({ text: h.original }) },
      { summary: 'After chaos (what the checks saw)', text: rawOutput({ text: seen(h) }) },
    ];
  }
  // everything else (chaos off, the retry, a failed call): the one text we have. "(empty reply)" only when nothing arrived.
  return [{ summary: first, text: rawOutput({ text: seen(h) }) }];
}
