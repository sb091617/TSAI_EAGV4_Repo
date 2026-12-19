# Lecture Lens

A Chrome extension (Manifest V3) for people who learn from long YouTube videos.
Search the transcript for any word or phrase, jump straight to that moment, and pin timestamped notes.
Everything stays on your computer: no servers, no accounts, no analytics, no API keys, no external code.

Plain HTML, CSS and JavaScript. No build step and no `npm install`.

## What it does

- **Search the whole transcript.** The transcript is searched as one continuous text, so a phrase split across two caption lines is still found.
  - Ignores case and punctuation (`dont` finds `Don't`).
  - Forgives typos: 1 typo in words of 5–7 letters, 2 typos in words of 8+ letters (`transfomer` finds `transformer`). Exact matches are listed first, typo matches (dotted underline) after.
  - Up/Down move through results, Enter jumps. The label reads "N matches in X ms".
  - Click a result to seek the video. Works with ads, theatre mode and fullscreen.
- **Heatmap.** A bar for the whole video showing where matches cluster. Click it to seek. It always uses *all* matches, even when the list shows only the first 400.
- **Works on every video that has captions** (manual or auto-generated, any language). A language menu appears when there are several tracks. Friendly messages for no captions, live streams, Shorts, still loading and errors (with a Try again button).
- **Timestamped notes.** **+ Note** captures the current time, Enter saves, Esc cancels. Notes are saved per video, sorted by time, and can be clicked, edited and deleted. They survive a browser restart.
- **Lecture Memory.** The last 30 transcripts you opened are remembered, so **All lectures** search works across them (and across your notes), grouped by video.
- **Struggle Spotter.** If you rewind over the same 30-second part three or more times, the panel gently asks "12:00–13:30 seems tricky. Add a note?" and marks the spot on the heatmap in amber. Nothing is ever shown on the YouTube page itself.
- **Smart Revisit.** When you open the panel, at most one card for a note that is 1, 3 or 7 days old: "3 days ago you noted “…”. Revisit?" (Revisit / Done / Later).
- **Welcome back.** Videos of 5+ minutes that you stopped partway (at least 20 s in, under 90% watched, within the last 7 days) are remembered locally (at most 20). The panel offers the most recent one — "Continue “title” at 12:34?" — with "+N more unfinished" that opens a short *Continue learning* list (up to 5, each with Continue and ✕). "No thanks" or ✕ removes a video until you watch it again.
- **Export** your notes as Markdown with clickable timestamp links, for one video or all videos.
- **Friendly first run.** If you're signed in to YouTube, Lecture Lens looks at what is already on the page (no extra network request) and asks "Shall I call you <first name>? Yes / Change". If it can't tell, it simply asks "What should I call you?". Only a first name is kept, only on this computer, and it is never logged.
- **Settings (⚙).** Your name (optional greeting), 5 accent colours, a demo button to preview the revisit card, and **Clear my data**.
- Follows light and dark mode, uses system fonts only.

## Install (Chrome 116 or newer, macOS / Windows / Linux)

1. Download or clone this folder (the one containing `manifest.json`).
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose this folder.
5. Pin the Lecture Lens icon (puzzle-piece menu) if you like.
6. Open a video on `youtube.com/watch…` and click the icon. The side panel opens.

After changing any file, click **Reload** on the extension card, then reload your YouTube tabs.
(Tabs opened *before* install or reload are handled automatically: the panel injects its scripts and retries.)

## Keyboard shortcuts

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Open Lecture Lens | Alt+Shift+L | ⌥⇧L |
| Add a note at the current time (opens the panel with the note box focused) | Alt+Shift+N | ⌥⇧N |

Change them any time at `chrome://extensions/shortcuts` (the panel footer has a **Change** button and always shows your current keys).
In the search box: **↑ / ↓** move between results, **Enter** jumps. In a note: **Enter** saves, **Shift+Enter** adds a line, **Esc** cancels.

## Permissions, and why

| Permission | Why it is needed |
| --- | --- |
| `sidePanel` | Shows Lecture Lens in Chrome's side panel and opens it from the toolbar icon or shortcut. |
| `storage` | Saves your notes, settings and remembered transcripts in `chrome.storage.local` on this computer. |
| `scripting` | Injects the page scripts into a YouTube tab that was already open before the extension was installed or reloaded. |
| Host: `https://www.youtube.com/*` | Lets the extension read the video's transcript and control the player on YouTube, and nowhere else. |

There are no other permissions: no `tabs`, no `downloads`, no `history`, no access to other sites.

## How the transcript is loaded

Methods are tried in this order and the first that works wins. The console logs which one worked (`[Lecture Lens] transcript loaded via …`).

1. **YouTube's transcript endpoint** (`youtubei/v1/get_transcript`), called from the page itself. At the time of writing YouTube answers this with an error for many requests, so it fails quietly (one `console.info` line) and is not retried on that page.
2. **YouTube's own transcript panel.** It is opened off-screen and invisible, read, then closed again, and the description and scroll position are restored. A panel you opened yourself is read and left open.
3. **The caption track URL** from the player data (`fmt=json3`). It often returns nothing without a token, so it goes last.

Seeking uses the page's own player (`movie_player.seekTo`), with the `<video>` element as a fallback.

## Languages

The panel always says which transcript really loaded ("Transcript: Hindi (auto-generated)"). Lecture Lens picks, in this order: the video's original-language manual track, your browser's language, English, then auto-generated captions. The dropdown (shown when a video has several tracks) switches the language and reloads. When the transcript is read from YouTube's own panel, Lecture Lens uses that panel's language menu to switch; if YouTube's markup prevents that, the panel tells you which language you got instead.

Loading is patient: it waits up to about 15 seconds for YouTube to draw the transcript, and if every method fails it tries the whole chain once more after 2 seconds before showing an error.

## Having trouble?

- **First try:** click Reload on the extension at `chrome://extensions`, reload the YouTube tab, then press *Try again* in the panel.
- **"No captions":** the video really has none (not even automatic ones). That is expected, not a bug. Notes still work.
- **Shorts and live streams** are not supported. Open a normal video, or wait for the live stream to end.
- **An ad is playing:** wait for it to finish, then press *Try again*.
- **Signed-out, age-restricted or members-only videos:** YouTube may hide the transcript. Sign in (and confirm your age or membership), then reload.
- **Ad blockers or other YouTube extensions** can hide the transcript panel Lecture Lens reads. Try turning them off for youtube.com.
- **Incognito:** turn on "Allow in Incognito" for Lecture Lens at `chrome://extensions`.
- **YouTube changed its layout:** press *Try again*. If it keeps failing, report it with the `[Lecture Lens]` lines from the page console (right-click → Inspect → Console).
- **Still stuck, or storage full:** Settings → *Clear my data* (this removes your notes and saved lectures).

The same list is in the panel: Settings (⚙) → *Having trouble?*.

## Privacy

- All data lives in `chrome.storage.local` on your computer. Nothing is sent anywhere by Lecture Lens.
- No login tokens, cookies, visitor IDs or request headers are ever logged or stored. The one in-memory copy of a YouTube request is kept in the page only until you close the tab.
- **Settings → Clear my data** removes everything Lecture Lens has saved.

## Project layout

```
manifest.json            Manifest V3, permissions, shortcuts
background.js            Opens the side panel; handles the add-note shortcut
content/main.js          Runs in YouTube's own page (MAIN world): transcript loading, seek, time
content/bridge.js        Isolated content script: relays messages, spots rewinds, remembers position
sidepanel/panel.html|css|js   The side panel UI
sidepanel/search.js      Transcript search (normalising, phrase, fuzzy), no library
sidepanel/logic.js       Pure helpers (times, revisit, cache plan, Markdown)
sidepanel/data.js        Everything stored in chrome.storage.local
icons/                   16, 48 and 128 px icons
tests/                   Unit tests (run with Node, no install needed)
TESTING.md               Manual test checklist
```

## Tests

```
node tests/search.test.js
node tests/logic.test.js
```

The rest is a manual checklist: see [TESTING.md](TESTING.md).

## Known limits

- YouTube changes its page often. If transcript loading breaks, the console shows which method failed and why.
- Shorts and live streams are not supported (a friendly message is shown).
- Switching language through YouTube's own transcript panel is best effort (its markup changes); the panel always shows which language actually loaded.
