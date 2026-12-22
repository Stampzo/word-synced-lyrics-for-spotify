# \# Word Sync Lyrics for Spotify

# 

# A Firefox extension that shows word-by-word synced, animated lyrics in a small floating panel on the Spotify Web Player (open.spotify.com).

# 

# \*\*Unofficial. Not affiliated with or endorsed by Spotify.\*\*

# 

# \## Features

# \- Word-level highlighting where timing data exists, line-level otherwise

# \- Floating panel: drag, resize, or expand to fullscreen

# \- Optional Picture-in-Picture mode: pop the lyrics into an always-on-top Firefox window (needs a Firefox version with Document Picture-in-Picture support, 151 or newer)

# \- Click any line to jump to that part of the song

# \- Album-art background

# \- Per-source sync offset (Better Lyrics / LRCLIB), remembered between sessions

# 

# \## Install

# Download the latest signed `.xpi` from the Releases page and open it in Firefox (Firefox 140 or newer).

# 

# \## Privacy

# The extension runs only on open.spotify.com. To find lyrics it sends the \*\*track title, artist, album and duration\*\* to:

# \- Better Lyrics API (`lyrics-api.boidu.dev`)

# \- LRCLIB (`lrclib.net`)

# 

# Nothing else is sent. It does not read or transmit your Spotify account, login or token. Offset and panel position are stored locally in your browser. No analytics.

# 

# \## Develop

# 1\. Clone the repo.

# 2\. Open `about:debugging#/runtime/this-firefox` and choose \*\*Load Temporary Add-on\*\*, then select `manifest.json`.

# 3\. Optional checks and packaging: `npx web-ext lint` and `npx web-ext build`.

# 

# Press \*\*D\*\* while hovering the panel for a debug readout.

# 

# \## Credits

# Lyrics come from third-party services; this project does not host or store any lyrics.

# 

