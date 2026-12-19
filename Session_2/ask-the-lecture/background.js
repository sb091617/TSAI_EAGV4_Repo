// Lecture Lens service worker: toolbar icon opens the side panel; shortcut for notes.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((e) => console.error('[Lecture Lens] setPanelBehavior failed', e));

// Alt+Shift+N: open the panel and ask it to start a note at the current video time.
// (_execute_action, Alt+Shift+L, is handled by Chrome itself.)
chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'add-note') return;
  // sidePanel.open must be called straight away, while the key press still counts as a user action.
  const opening = tab && tab.id != null
    ? chrome.sidePanel.open({ tabId: tab.id })
    : chrome.windows.getLastFocused().then((w) => chrome.sidePanel.open({ windowId: w.id }));
  opening
    .then(() => chrome.storage.session.set({ pendingNote: Date.now() })) // read by a panel that is just starting
    .then(() => chrome.runtime.sendMessage({ type: 'LL_ADD_NOTE' }).catch(() => {})) // already-open panel answers
    .catch((e) => console.error('[Lecture Lens] could not open the panel', e));
});
