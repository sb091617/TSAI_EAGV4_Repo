// Shared settings for every model call. Plain ES module: no chrome.*, no DOM.
// Used by the side panel AND by the Node benchmark script.

export const ANTHROPIC_VERSION = '2026-10-21';
export const TIMEOUT_MS = 120000;      // per ATTEMPT, in total (a retry is a second attempt with its own 120 s). Some slow Gemini replies can hit this (see results.md)
export const IDLE_MS = 30000;          // per attempt: no bytes at all for this long. Starts only AFTER the first byte arrives
export const SLOW_NOTICE_MS = 15000;   // show "Still working…" if no visible answer text has appeared by then
export const MAX_TOKENS = 4000;       // thinking tokens count as output tokens
export const CLAUDE_EFFORT = 'low';   // the same explicit effort on both Claude models (record it in results.md)
export const GEMINI_THINKING_LEVEL = 'LOW'; // lowest level gemini-3.8-flash accepts (MINIMAL is not supported on it)

// "id" is what is saved in chrome.storage.local; "apiModel" is what the provider expects.
export const MODELS = [
  { id: 'claude-haiku-5-5',  label: 'Claude Haiku 5.5',  provider: 'anthropic', apiModel: 'claude-haiku-5-5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic', apiModel: 'claude-sonnet-5-5' },
  { id: 'gemini-flash',      label: 'Gemini Flash',      provider: 'google',    apiModel: 'gemini-3.8-flash' },
  // Same Gemini code path. Its docs list thinking levels minimal/low/medium/high (minimal is the default), so it asks for MINIMAL,
  // the lowest. If Google rejects that setting the call is retried with NO thinking setting at all (see askGemini).
  { id: 'gemini-flash-lite', label: 'Gemini Flash-Lite', provider: 'google',    apiModel: 'gemini-3.5-flash-lite', thinkingLevel: 'MINIMAL' },
];
export const DEFAULT_MODEL = 'claude-haiku-5-5';
// Strict on purpose: an unknown id is an error. It must NEVER silently turn into Claude Haiku,
// or a benchmark could record a Claude answer as a Gemini one.
export const modelById = (id) => {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`unknown model "${id}" (expected one of: ${MODELS.map((x) => x.id).join(', ')})`);
  return m;
};

// The escalation ladder (panel only; the benchmark never uses it): cheapest first. It is a Settings CHOICE, not a model:
// MODELS stays exactly the list of real models, and modelById stays strict.
export const LADDER_TOTAL_MS = 240000; // the whole ladder, all rungs together (each attempt still has its own 120 s)
export const LADDER = {
  id: 'ladder',
  label: 'Ladder: Flash-Lite -> Haiku -> Sonnet (cheapest first)',
  rungs: [
    { id: 'gemini-flash-lite', short: 'Flash-Lite', provider: 'google' },
    { id: 'claude-haiku-5-5', short: 'Haiku', provider: 'anthropic' },
    { id: 'claude-sonnet-5-5', short: 'Sonnet', provider: 'anthropic' },
  ],
};
export const MODEL_CHOICES = [...MODELS.map((m) => ({ id: m.id, label: m.label })), { id: LADDER.id, label: LADDER.label }];
