// The SIMPLIFIED schema sent to the APIs: types, required, enum, additionalProperties:false only.
// Their schema modes do not support length / count / range limits, so those are enforced
// by hand in validate.js (see LIMITS there). Plain ES module.

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    found_in_video: { type: 'boolean' },
    citations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start_seconds: { type: 'number' },
          quote: { type: 'string' },
        },
        required: ['start_seconds', 'quote'],
        additionalProperties: false,
      },
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
  required: ['answer', 'found_in_video', 'citations', 'confidence'],
  additionalProperties: false,
};

// Gemini only: the same schema plus propertyOrdering, so "answer" is generated (and streamed) first.
// Claude's schema must stay free of keywords it does not know, so it keeps using REPLY_SCHEMA as is.
function withOrdering(node) {
  if (Array.isArray(node)) return node.map(withOrdering);
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = withOrdering(v);
    if (node.type === 'object' && node.properties) out.propertyOrdering = Object.keys(node.properties);
    return out;
  }
  return node;
}
export const GEMINI_SCHEMA = withOrdering(REPLY_SCHEMA);
