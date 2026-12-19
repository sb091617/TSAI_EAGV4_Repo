# Lecture Lens: manual test checklist

Setup: `chrome://extensions` → Developer mode → **Load unpacked** → pick this folder.
After any code change click **Reload** on the extension card and reload your YouTube tabs.
Open DevTools → Console on the YouTube tab to see `[Lecture Lens]` lines.

Automatic tests first (no install needed):

```
node tests/search.test.js
node tests/logic.test.js
node tests/validate.test.mjs
node tests/diagnostics.test.mjs
node --test tests/*.test.*        # 127 tests, all pass
```

Tick each box. "Expect" says what a pass looks like.

## 1. Transcripts

- [ ] **Manual captions** – `https://www.youtube.com/watch?v=Ilg3gGewQ5U` (3Blue1Brown). Click the icon.
  Expect: "Loading the transcript…", then "87 lines loaded (…)". Console says which method worked. YouTube's Transcript panel is NOT left open and the description looks as before. A language dropdown appears if there are several tracks.
- [ ] **Auto captions / long** – `https://www.youtube.com/watch?v=DL9uJKqugjc`. Expect: 1,109 lines. Search for something said near the end (around 2:39) and find it.
- [ ] **Non-English video** – any video whose captions are not English. Expect: a transcript loads in that language (or your browser language if a manual track exists). Search with words in that language, including accents.
- [ ] **Language label** – on any video the panel shows "Transcript: <language>" above the search box. On a non-English video it shows that video's language (original-language manual track first, else auto-generated). Use the dropdown to switch to English (or another language): the label and the lines change. If switching isn't possible, the label says which language you got instead.
- [ ] **Never the previous video's transcript** – open an English video, wait for it to load, then click straight to a Hindi (or any other-language) video WITHOUT reloading the page. Expect: the line count and the lines are the new video's, and the label names its language. Repeat in the other direction and a few times quickly (click through 3 videos in a row). If YouTube keeps showing old lines, you get "Hmm, the transcript didn't load…" instead of wrong lines.
- [ ] **One-time cache clean-up** – after updating to this version, open the panel once. Expect: your notes, name, colour, "Welcome back" list and tricky-spot marks are all still there, and "All lectures" starts empty (saved transcripts were cleared once and refill as you open videos). Open the panel again later: nothing is cleared a second time.
- [ ] **Language dropdown** – it appears only when the video has 2 or more caption tracks. A video with a single track (e.g. only auto-generated Hindi) correctly has no dropdown; the label still names the language.
- [ ] **Slow / flaky loading** – open a long video right after a page load and click the icon. Expect: it waits and loads (up to ~15 s per try), and if everything fails once it retries by itself after ~2 s before showing "Hmm, the transcript didn't load this time…" with **Try again**.
- [ ] **Help** – Settings (⚙) → "Having trouble?" opens a list covering reload, no captions, Shorts/live, ads, signed-out/age-restricted, ad blockers, incognito, layout changes and clearing data. The same list is in README.md.
- [ ] **No-caption video** – a video with captions turned off by its owner. Expect: "This video doesn't have captions…" (a friendly message, not an error). The Notes tab still works.
- [ ] **Live stream** – any live video. Expect: "This is a live stream or premiere…".
- [ ] **Shorts** – open a `youtube.com/shorts/…` URL. Expect: "Shorts aren't supported. Open it as a normal video."
- [ ] **Other pages** – YouTube home page or any non-YouTube tab. Expect: "Open a YouTube video to start".
- [ ] **URL variants** – `…watch?v=ID&t=120s`, `…&list=…`, and a playlist video. Expect: the transcript loads for each.

## 2. Long videos (2+ hours)

- [ ] Open the 2h39m video. Search a very common word (e.g. "the"). Expect: "Showing first 400 of N matches. Type more words to narrow down." and a **Show all** button; the label shows milliseconds; typing stays smooth.
- [ ] Click **Show all**. Expect: the rest appear in batches without freezing. Type a new search: the notice and the 400 limit return.
- [ ] The heatmap shows clusters from ALL matches. Click a spot: the video seeks there.

## 3. Search quality

- [ ] A typo of a 5–7 letter word (`transfomer`) finds the right word; a typo of an 8+ letter word with two mistakes (`archtectre`) finds it too. Typo matches are underlined with dots and listed after exact ones.
- [ ] A phrase that spans two caption lines is found, and jumps to where the phrase starts.
- [ ] `dont` finds "Don't". Upper/lower case does not matter.
- [ ] **↑ / ↓** move the highlighted row, **Enter** jumps to it.
- [ ] Results: click one. The video seeks to that time.

## 4. Videos with ads, player modes

- [ ] **A video with an ad** – open one that plays a pre-roll ad. Click a result during and after the ad. Expect: the video seeks correctly after the ad (it does not break the ad); rewinding during an ad does not create "tricky" spots.
- [ ] **Theatre mode** and **fullscreen** – click results and notes. Expect: seeking still works.

## 5. Switching and reliability

- [ ] **Switching videos without reload** – click another video link (or a recommended video). Expect: the panel loads the new transcript and that video's own notes on its own, and "Show all" resets.
- [ ] **Browser back/forward** – the panel follows.
- [ ] **Tab opened before install** – with a YouTube video already open, click **Reload** on the extension card (do NOT reload the YouTube tab), then click the icon. Expect: it still loads (the panel injects scripts and retries).
- [ ] **Switching tabs** – switch between a YouTube tab and another site. Expect: the panel updates each time.

## 6. Notes

- [ ] Click **+ Note**. Expect: the Notes tab opens, "Note at m:ss" matches the video time, the cursor is in the box.
- [ ] Type, press **Enter**. Expect: saved. **Esc** cancels. Shift+Enter adds a line.
- [ ] Add two notes at different times. Expect: sorted by time. Click a time: the video seeks.
- [ ] **Edit** (Enter saves, Esc cancels) and **Delete** (needs a second click).
- [ ] Close Chrome completely and reopen. Expect: the notes are still there.
- [ ] Another video has its own notes.
- [ ] **Export notes** and **Export all**. Expect: a `.md` file with `[12:34](https://www.youtube.com/watch?v=ID&t=754s)` links that open at that time.

## 7. Shortcuts and labels

- [ ] **Mac:** footer shows `Open ⌥⇧L · Add note ⌥⇧N`. **Windows/Linux:** `Open Alt+Shift+L · Add note Alt+Shift+N`.
- [ ] Press the add-note shortcut with the panel closed. Expect: panel opens on the Notes tab with the box focused. Press it again with the panel open. Expect: same.
- [ ] Press the open shortcut. Expect: the panel opens.
- [ ] Change a key at `chrome://extensions/shortcuts`, click back into the panel. Expect: the footer updates. The **Change** button opens that page.

## 8. Light and dark mode

- [ ] Switch your OS between light and dark. Expect: the panel follows; text is readable; the heatmap, amber marks, cards and the 5 accent colours all look right in both.

## 9. Learning features

- [ ] **Lecture Memory / All lectures** – open 3 videos, choose **All lectures**, search a shared word. Expect: results grouped by video with counts; your notes appear with a "note" badge. Clicking a result in another video opens it at that time in the same tab.
- [ ] **Struggle Spotter** – on a video, three or more times jump back about 30 s over the same part (for a range, rewind from 13:30 to 12:00 each time). Open the panel. Expect: "12:00–13:30 seems tricky. Add a note?", an amber strip on the heatmap, and **Add note** creates a note there. **Not now** does not ask again. Nothing appears on the YouTube page.
- [ ] **Smart Revisit** – **Settings → Preview revisit card** shows the card for your newest note. Revisit jumps there. Done/Later change no data.
- [ ] **Welcome back** – watch a video of 5+ minutes past 20 seconds (pause or just leave). Go to the YouTube home page (or another video) and open the panel. Expect: "Welcome back! Continue “title” at m:ss?". **Continue** opens it at that time.
- [ ] **Welcome back rules** – a video under 5 minutes, or one you watched to 90%+, is never offered. **No thanks** (or ✕) removes that video; it only comes back after you watch it again. With 2+ unfinished videos the card shows "+N more unfinished"; clicking it opens "Continue learning" (max 5 rows, each with title, position, Continue, ✕).
- [ ] **First-run name** – open Settings → **Reset name prompt** (keeps your notes and lectures), on a YouTube page while signed in. Expect: "Shall I call you <first name>?" (Yes / Change), or "What should I call you?" if the name can't be found. Signed out: the plain question. The tip "open your YouTube profile menu once…" shows only when signed in but no name was found; after opening the avatar menu once, Reset name prompt should suggest your name. Skip never asks again. The console never shows the name.
- [ ] **Settings** – set a name (greeting changes), pick each accent colour, **Clear my data** needs two clicks and then removes notes, saved lectures and settings.

## 10. Safety checks

- [ ] Nothing is added to the YouTube page (no popups, banners or buttons).
- [ ] DevTools → Network on the panel shows no requests to anything but YouTube, **until you press Ask** (Ask sends the transcript to the provider you picked in Settings, and nowhere else).
- [ ] The console never shows cookies, tokens or `Authorization` values.

## 11. Chaos mode (demo of the checks)

- [ ] **Settings → Chaos mode (for demos and testing)** is OFF after a fresh install. Switch it on and pick "made-up quote". Expect "Chaos mode ON ✓". Reload the Settings tab: it is still on, with the same choice.
- [ ] Open a video with a transcript, ask a question. Expect: "🧪 Chaos mode is ON (made-up quote)…" above the answer, then "🧪 Chaos: replaced citations[0].quote with a sentence that is not in the transcript". The streamed text is grey ("checking… not verified yet") and is never shown as confirmed. Then "retrying: …quote not found…", then a verified answer with the badge "fixed on retry". The grey info line ends with "chaos: made-up quote".
- [ ] Open **Why did the first try fail?** Expect: "🧪 Chaos: …" first, the corrupted reply, the exact error, and (under Raw model output) the corrupted JSON.
- [ ] Repeat with **remove a field**, **wrong type** (error says start_seconds must be a number, and no "NaN" appears anywhere) and **timestamp past the end** (error says "is after the end of the video"), and with **random** a few times.
- [ ] Switch chaos OFF and ask again. Expect: no 🧪 line and no "chaos:" in the info line.
- [ ] Run `node --test tests/chaos.test.mjs`. Expect all pass. The benchmark never turns chaos on: `grep -i chaos bench/*.mjs` prints nothing.

## 12. Ladder (cheapest model first)

- [ ] **Settings → Model** has "Ladder: Flash-Lite -> Haiku -> Sonnet (cheapest first)" as the last choice; the other choices and the default are unchanged. The help text says it may send the transcript to both Google and Anthropic. Pick it. Expect "Model saved ✓".
- [ ] Ask a question the video answers. Expect: "Trying Flash-Lite…", a grey streamed answer with "checking Flash-Lite… (not verified yet)", then a verified answer and above it "Answered by Flash-Lite". The grey info line starts "Ladder · N s total · cost $0 (free tier)".
- [ ] Turn **Chaos mode** on (made-up quote) and ask again. Expect: the chaos line, Flash-Lite's first try fails, its retry fixes it (still "Answered by Flash-Lite"). Chaos only ever touches Flash-Lite's first attempt.
- [ ] Remove the **Gemini key** in Settings (keep the Anthropic key) and ask. Expect: "Answered by Haiku (Flash-Lite skipped (no key))" and a cost with "TODO (cache read price)". Put the key back.
- [ ] Remove the **Anthropic key** only and ask something Flash-Lite answers: the answer comes from Flash-Lite and Haiku is never tried.
- [ ] Press **Stop** while it runs. Expect: "Stopped. No verified answer." and nothing greyed.
- [ ] **Why did the first try fail?** lists each failed rung's attempts, labelled with the model name.
- [ ] `node --test tests/ladder-run.test.mjs tests/ladder.test.mjs` pass. The 240 s limit is tested with a shortened limit; the real value is `LADDER_TOTAL_MS` in `shared/config.js`.

## 13. Session 2: Ask, manual tests (errors and edge cases)

Use the **Ask** tab with a model chosen in Settings. After each failure test, ask again to confirm the panel works normally (Ask enabled, no stuck "Asking…").

- [ ] **Wrong key.** Settings → paste a wrong key for the chosen provider (e.g. `sk-ant-wrong`), Save, ask. Expect: a friendly message that the key was not accepted, with a button/link to Settings; no stack trace, and the key is never shown in the message or the console. Put the right key back.
- [ ] **No key.** Clear the key for the chosen provider, Save, ask. Expect: "no key saved" message pointing to Settings, and no request is sent (DevTools → Network shows nothing to the provider).
- [ ] **No internet.** Turn Wi-Fi off (or DevTools → Network → Offline), ask. Expect: a "no internet" message, and Ask works again once you are back online.
- [ ] **429 (rate limit).** Easiest with Gemini on the free tier: ask many questions quickly until Google says you are asking too fast. Expect: a "too fast / rate limit, wait about a minute" message, not a crash, and no fallback to another model.
- [ ] **503 / overloaded.** If a provider says it is busy, expect "busy right now, try again in a moment". (Cannot be forced; the automatic tests cover it.)
- [ ] **Out of credits.** Use an Anthropic key with no credit, or a spending limit that is reached. Expect: a message that credits or the spending limit ran out, pointing to the Anthropic console.
- [ ] **A question that is not in the video.** Ask something the lecture never covers (e.g. about a different subject). Expect: a verified answer that says the lecture does not cover it, `found_in_video` false, no citation chips, and the badge still shows ✓ shape ✓ truth.
- [ ] **A 2+ hour video.** Open a video of 2 hours or more, wait for the transcript, ask about something near the end. Expect: an answer with chips whose times are past 1:00:00 (shown like 1:18:44), clicking a chip seeks there, and the first-try badge is usually green. The cost line shows a larger token count.
- [ ] **Stop mid-stream.** Ask, and press **Stop** while the grey text is streaming. Expect: "Stopped.", the grey text disappears, no chips or badge, Ask works again immediately. Repeat during the retry (use Chaos mode to force one).
- [ ] **Switching video mid-answer.** Ask, then click another video before the answer finishes. Expect: the old answer is cancelled and cleared, nothing from it appears on the new video, and Ask works on the new video.
- [ ] **Switching model in Settings.** Ask with one model, then open Settings, pick another, and ask again. Expect: the label above the answer (`Model: …`) and the grey info line name the model that was really used. Pick an option while a reply is streaming: the running answer keeps its model, the next question uses the new one.
- [ ] **Raw output boxes (chaos).** With Chaos mode on, open **Why did the first try fail?**. Expect: the first box shows what the model really wrote, a second box "After chaos (what the checks saw)" shows the corrupted JSON, and the retry has one box.

