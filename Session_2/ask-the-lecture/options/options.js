import { MODEL_CHOICES, DEFAULT_MODEL } from '../shared/config.js';
import { CHAOS_KINDS } from '../sidepanel/chaos.js';

const $ = (id) => document.getElementById(id);
$('model').replaceChildren(...MODEL_CHOICES.map((m) => new Option(m.label + (m.id === DEFAULT_MODEL ? ' (default)' : ''), m.id)));

$('chaosKind').replaceChildren(...CHAOS_KINDS.map((k) => new Option(k.label, k.id)));

chrome.storage.local.get(['anthropicKey', 'geminiKey', 'model', 'chaosOn', 'chaosKind']).then((r) => {
  $('chaosOn').checked = r.chaosOn === true; // OFF unless it was switched on
  $('chaosKind').value = CHAOS_KINDS.some((k) => k.id === r.chaosKind) ? r.chaosKind : 'random';
  $('anthropicKey').value = r.anthropicKey || '';
  $('geminiKey').value = r.geminiKey || '';
  $('model').value = MODEL_CHOICES.some((m) => m.id === r.model) ? r.model : DEFAULT_MODEL;
});

$('show').addEventListener('change', () => {
  const t = $('show').checked ? 'text' : 'password';
  $('anthropicKey').type = t; $('geminiKey').type = t;
});

const say = (t) => { $('msg').textContent = t; setTimeout(() => { $('msg').textContent = ''; }, 2500); };

// The model is saved the moment you pick it (no need to press Save), so the dropdown can never show a model that
// is not really saved. Save only writes the keys, so an old Settings tab can never overwrite a newer model choice.
$('model').addEventListener('change', async () => {
  await chrome.storage.local.set({ model: $('model').value });
  say('Model saved ✓');
});
// Chaos settings save the moment they change, like the model.
const saveChaos = async () => { await chrome.storage.local.set({ chaosOn: $('chaosOn').checked, chaosKind: $('chaosKind').value }); say($('chaosOn').checked ? 'Chaos mode ON ✓' : 'Chaos mode off ✓'); };
$('chaosOn').addEventListener('change', saveChaos);
$('chaosKind').addEventListener('change', saveChaos);
chrome.storage.onChanged.addListener((c) => { // another Settings tab changed it: show the truth
  if (c.model && MODEL_CHOICES.some((m) => m.id === c.model.newValue)) $('model').value = c.model.newValue;
});

$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    anthropicKey: $('anthropicKey').value.trim(),
    geminiKey: $('geminiKey').value.trim(),
  });
  say('Keys saved ✓');
});
