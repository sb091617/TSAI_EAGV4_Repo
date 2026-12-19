# Lecture Lens: manual test checklist

Setup: `chrome://extensions` → Developer mode → **Load unpacked** → pick this folder.
After any code change click **Reload** on the extension card and reload your YouTube tabs.
Open DevTools → Console on the YouTube tab to see `[Lecture Lens]` lines.

Automatic tests first (no install needed):

```
node tests/search.test.js
node tests/logic.test.js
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
- [ ] DevTools → Network on the panel shows no requests to anything but YouTube.
- [ ] The console never shows cookies, tokens or `Authorization` values.
