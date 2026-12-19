// Lists the Gemini Flash models your key can use and times a tiny request on each.
// Usage (the key stays in your shell, is never printed, never written to a file):
//   read -s GEMINI_API_KEY; export GEMINI_API_KEY; node scripts/gemini-probe.mjs
const key = (process.env.GEMINI_API_KEY || '').trim();
if (!key) { console.error('Set GEMINI_API_KEY first (see the usage line at the top of this file).'); process.exit(1); }
const BASE = 'https://generativelanguage.googleapis.com/v1beta/';
const headers = { 'x-goog-api-key': key, 'content-type': 'application/json' };

const models = [];
let token = '';
do {
  const r = await fetch(BASE + 'models?pageSize=200' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { headers });
  if (!r.ok) { console.error('ListModels failed: HTTP', r.status); process.exit(1); }
  const j = await r.json();
  models.push(...(j.models || []));
  token = j.nextPageToken || '';
} while (token);

const flash = models.filter((m) => /flash/i.test(m.name) && (m.supportedGenerationMethods || []).includes('generateContent'))
  .map((m) => m.name.replace(/^models\//, '')).filter((n) => !/image|tts|live|audio|embedding/i.test(n));
console.log('Flash models your key lists (' + flash.length + '):\n  ' + flash.join('\n  ') + '\n');

// Tiny request: tells model time apart from rate-limit waits. No retries here, so a 429 shows up as a 429.
for (const name of flash) {
  const body = { contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: ok' }] }], generationConfig: { maxOutputTokens: 200 } };
  const t0 = Date.now();
  let line;
  try {
    const r = await fetch(BASE + 'models/' + name + ':generateContent', { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      const u = j.usageMetadata || {};
      line = `${secs}s  OK   out ${u.candidatesTokenCount || 0} + thinking ${u.thoughtsTokenCount || 0}`;
    } else {
      const e = j.error || {};
      const retry = JSON.stringify(e.details || '').match(/"retryDelay":"([^"]+)"/);
      line = `${secs}s  HTTP ${r.status} ${e.status || ''}${retry ? ' retryDelay ' + retry[1] : ''}`;
    }
  } catch (e) { line = 'failed: ' + (e && e.name); }
  console.log(name.padEnd(32), line);
}
