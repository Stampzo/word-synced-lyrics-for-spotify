// Fetches lyrics from the background page so CORS never blocks the content script.
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
async function getText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(r.status);
  return r.text();
}

browser.runtime.onMessage.addListener(async (msg) => {
  if (msg.type === "css") { const r = await fetch(browser.runtime.getURL("overlay.css")); return r.text(); }
  if (msg.type !== "lyrics") return;
  const { title, artist, album, duration } = msg;
  const q = new URLSearchParams({ s: title, a: artist, al: album || "", d: String(Math.round(duration)) });

  // 1) Word-level TTML
  try {
    const data = await getJSON("https://lyrics-api.boidu.dev/getLyrics?" + q);
    const ttml = typeof data === "string" ? data : data.ttml || data.lyrics;
    if (ttml && ttml.includes("<tt")) return { kind: "ttml", body: ttml };
  } catch (e) {}
  try {
    const t = await getText("https://lyrics-api.boidu.dev/getLyrics?" + q);
    if (t.includes("<tt")) return { kind: "ttml", body: t };
  } catch (e) {}

  // 2) LRCLIB line-level fallback
  try {
    const p = new URLSearchParams({ track_name: title, artist_name: artist, album_name: album || "", duration: String(Math.round(duration)) });
    let d;
    try { d = await getJSON("https://lrclib.net/api/get?" + p); }
    catch (e) {
      const res = await getJSON("https://lrclib.net/api/search?" + new URLSearchParams({ track_name: title, artist_name: artist }));
      d = res.find(x => x.syncedLyrics);
    }
    if (d && d.syncedLyrics) return { kind: "lrc", body: d.syncedLyrics };
  } catch (e) {}
  return { kind: "none" };
});
