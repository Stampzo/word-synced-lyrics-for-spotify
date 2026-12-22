// Fetches lyrics from the background page so CORS never blocks the content script.
const get = (url) => fetch(url, { signal: AbortSignal.timeout(8000) });

// Word-level TTML
async function betterLyrics({ title, artist, album, duration }) {
  const q = new URLSearchParams({ s: title, a: artist, al: album || "", d: String(Math.round(duration)) });
  const r = await get("https://lyrics-api.boidu.dev/getLyrics?" + q);
  if (!r.ok) return null;
  let t = await r.text();
  try { const d = JSON.parse(t); t = typeof d === "string" ? d : d.ttml || d.lyrics || ""; } catch (e) {}
  return typeof t === "string" && t.includes("<tt") ? t : null;
}

// Line-level LRC
async function lrclib({ title, artist, album, duration }) {
  const p = new URLSearchParams({ track_name: title, artist_name: artist, album_name: album || "", duration: String(Math.round(duration)) });
  const r = await get("https://lrclib.net/api/get?" + p);
  let d = r.ok ? await r.json() : null;
  if (!d || !d.syncedLyrics) {
    const s = await get("https://lrclib.net/api/search?" + new URLSearchParams({ track_name: title, artist_name: artist }));
    d = s.ok ? (await s.json()).find((x) => x.syncedLyrics) : null;
  }
  return d?.syncedLyrics || null;
}

browser.runtime.onMessage.addListener(async (msg) => {
  if (msg.type === "css") { const r = await fetch(browser.runtime.getURL("overlay.css")); return r.text(); }
  if (msg.type !== "lyrics") return;
  const [ttml, lrc] = await Promise.all([betterLyrics(msg).catch(() => null), lrclib(msg).catch(() => null)]);
  return { ttml, lrc };
});
