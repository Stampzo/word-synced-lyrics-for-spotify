(() => {
  const $ = (s) => document.querySelector(s);
  function typing() {
    const a = document.activeElement;
    return !!a && ((a.tagName === "INPUT" && a.type !== "range") || a.tagName === "TEXTAREA" || a.isContentEditable);
  }
  const state = { gen: 0, key: "", lines: [], open: false, idx: -1, raf: 0, ref: { t: 0, at: 0 } };

  // ---------- Playback adapter ----------
  const parseClock = (s) => {
    if (!s) return 0;
    const p = s.split(":").map(Number);
    return p.length === 3 ? p[0]*3600 + p[1]*60 + p[2] : p.length === 2 ? p[0]*60 + p[1] : p[0];
  };
  const trackInfo = () => {
    // 1) Media Session (most stable), 2) tab title "Song • Artist", 3) DOM selectors
    let title = "", artist = "", album = "";
    try {
      const m = navigator.mediaSession && navigator.mediaSession.metadata;
      if (m && m.title) { title = m.title; artist = m.artist; album = m.album; }
    } catch (e) {}
    if (!title) {
      const parts = document.title.split(" \u2022 ");
      if (parts.length >= 2) { title = parts[0].trim(); artist = parts[1].replace(/\s*\|.*$/, "").trim(); }
    }
    if (!title) {
      title = $('[data-testid="context-item-link"]')?.textContent?.trim() || "";
      artist = $('[data-testid="context-item-info-artist"]')?.textContent?.trim() || "";
    }
    const dur = parseClock($('[data-testid="playback-duration"]')?.textContent);
    return title && artist ? { title, artist, album, duration: dur } : null;
  };
  // Clock. Spotify's progress bar input keeps the exact position in milliseconds in its `value` attribute
  // (its .value property is rounded to 5s steps, so the attribute is the one to read). Every change is a
  // reading of "where the song is right now"; we keep our own smooth clock and let readings nudge it.
  // Falls back to the on-screen timer (whole seconds) if the bar isn't there.
  const cache = new Map();
  const $c = (sel) => { let e = cache.get(sel); if (!e || !e.isConnected) { e = $(sel); cache.set(sel, e); } return e; };
  const clock = { base: 0, frozen: 0, playing: false, have: false, hist: [], outAt: 0, pend: null, pendAt: 0, since: 0, lastKey: null, lastAt: 0 };
  const stats = { reloads: 0, flips: 0, gap: 0, shown: 0, resetAt: 0, ticks: [] };
  let clockSrc = "none";
  const posAt = (now) => (clock.playing ? (now - clock.base) / 1000 : clock.frozen);
  const playingNow = () => {
    const l = $c('[data-testid="control-button-playpause"]')?.getAttribute("aria-label");
    return l ? /pause/i.test(l) : performance.now() - clock.lastAt < 1400;
  };
  const readPos = () => {
    const t = $c('[data-testid="playback-position"]')?.textContent;
    const timerMs = t ? parseClock(t) * 1000 : null;
    const raw = $c('[data-testid="playback-progressbar"] input')?.getAttribute("value");
    const barMs = raw == null ? NaN : Number(raw);
    if (isFinite(barMs) && barMs >= 0 && (timerMs == null || Math.abs(barMs - timerMs) < 2500)) { clockSrc = "bar"; return barMs; }
    if (timerMs != null) { clockSrc = "timer"; return timerMs; }
    clockSrc = "none"; return null;
  };
  const syncClock = () => {
    const posMs = readPos();
    if (posMs == null) return;
    const now = performance.now(), raw = playingNow();
    if (raw !== clock.pend) { clock.pend = raw; clock.pendAt = now; }
    const playing = now - clock.pendAt > 150 ? raw : clock.playing;
    if (playing !== clock.playing) {
      if (!playing) clock.frozen = posAt(now); else clock.base = now - clock.frozen * 1000;
      clock.playing = playing; clock.hist = []; clock.outAt = 0; stats.flips++;
    }
    if (posMs === clock.lastKey) return;
    const dt = clock.lastAt ? now - clock.lastAt : 1000;
    clock.lastKey = posMs; clock.lastAt = now;
    stats.ticks.push(now);
    while (stats.ticks.length && now - stats.ticks[0] > 5000) stats.ticks.shift();
    if (!playing) { clock.frozen = posMs / 1000; return; }
    const implied = now - posMs, off = implied - clock.base;
    if (!clock.have) { clock.base = implied; clock.hist = [[now, implied]]; clock.have = true; clock.since = now; clock.outAt = 0; return; }
    if (Math.abs(off) > 1500) {
      // Odd reading: ignore it unless it persists (a real seek) or is huge (new track).
      if (!clock.outAt) clock.outAt = now;
      if (Math.abs(off) > 5000 || now - clock.outAt > 400) { clock.base = implied; clock.hist = [[now, implied]]; clock.outAt = 0; clock.since = now; }
      return;
    }
    clock.outAt = 0;
    clock.hist.push([now, implied]);
    while (clock.hist[0][0] < now - 5000) clock.hist.shift();
    // Late readings only ever push "implied" later, so the lowest recent one is the truest. Catch up to it
    // quickly at first, then gently, so the lyrics never visibly jump.
    let low = Infinity;
    for (const h of clock.hist) if (h[1] < low) low = h[1];
    const delta = low - clock.base, rate = now - clock.since < 5000 ? 500 : 150;
    clock.base += delta < 0 ? Math.max(delta, -rate * dt / 1000) : delta * Math.min(1, 0.1 * dt / 1000);
  };
  let offset = 0;
  try { offset = Number(localStorage.getItem("wsync-offset")) || 0; } catch (e) {}
  const nowSec = () => posAt(performance.now());

  // ---------- Click a line to seek ----------
  // Spotify's player isn't scriptable from here, so do what a person would: click the progress bar at the
  // right spot (its input only moves in 5s steps, so it is kept as a fallback).
  const toast = (msg) => {
    let t = root.querySelector("#wsync-toast");
    if (!t) { t = document.createElement("div"); t.id = "wsync-toast"; root.appendChild(t); }
    t.textContent = msg; t.style.display = "block";
    clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = "none"; }, 3000);
  };
  const fire = (el, type, C, x, y) => el.dispatchEvent(new C(type, {
    bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0,
    buttons: /down|move/.test(type) ? 1 : 0, pointerId: 1, pointerType: "mouse", isPrimary: true,
  }));
  const barPos = () => Number($c('[data-testid="playback-progressbar"] input')?.getAttribute("value"));
  function seekTo(sec) {
    const box = $c('[data-testid="playback-progressbar"]');
    const inp = box && box.querySelector("input");
    const max = Number(inp?.getAttribute("max"));
    if (!box || !(max > 0)) { toast("Can't find Spotify's progress bar."); return; }
    const ms = Math.min(Math.max(sec * 1000, 0), max - 500);
    const r = box.getBoundingClientRect(), x = r.left + (ms / max) * r.width, y = r.top + r.height / 2;
    const target = box.querySelector("div") || box;
    for (const [type, C] of [["pointerdown", PointerEvent], ["mousedown", MouseEvent], ["pointermove", PointerEvent], ["mousemove", MouseEvent], ["pointerup", PointerEvent], ["mouseup", MouseEvent], ["click", MouseEvent]]) fire(target, type, C, x, y);
    // Move our clock straight away; the next real readings confirm (or correct) it.
    const now = performance.now();
    clock.base = now - ms; clock.frozen = ms / 1000; clock.hist = []; clock.outAt = 0; clock.since = now; clock.have = true;
    setTimeout(() => {
      if (Math.abs(barPos() - ms) < 3500) return; // it worked
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (set) { set.call(inp, String(Math.round(ms / 5000) * 5000)); inp.dispatchEvent(new Event("input", { bubbles: true })); inp.dispatchEvent(new Event("change", { bubbles: true })); }
      setTimeout(() => { if (Math.abs(barPos() - ms) > 6500) toast("Spotify ignored the seek. Use its progress bar instead."); }, 1500);
    }, 1500);
  }

  // ---------- Parsers ----------
  function parseTTML(xml) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const lines = [];
    doc.querySelectorAll("p").forEach((p) => {
      const start = parseClock(p.getAttribute("begin")), end = parseClock(p.getAttribute("end"));
      const words = [];
      p.querySelectorAll(":scope > span[begin]").forEach((s) => {
        if (s.querySelector("span[begin]")) return;
        words.push({ text: s.textContent, start: parseClock(s.getAttribute("begin")), end: parseClock(s.getAttribute("end")) });
      });
      // Preserve spacing between spans (TTML puts spaces as text nodes between spans).
      const spaced = [];
      let prevSpan = null;
      p.childNodes.forEach((n) => {
        if (n.nodeType === 3 && n.textContent.trim() === "" && spaced.length) spaced[spaced.length - 1].space = true;
        if (n.nodeType === 1 && n.getAttribute("begin") != null) {
          const w = words.find((w) => w.text === n.textContent && w.start === parseClock(n.getAttribute("begin")));
          if (w) spaced.push({ ...w, space: false });
        }
      });
      const finalWords = spaced.length ? spaced : words;
      if (finalWords.length) lines.push({ start: start || finalWords[0].start, end: end || finalWords.at(-1).end, words: finalWords });
      else if (p.textContent.trim()) lines.push({ start, end, words: [{ text: p.textContent.trim(), start, end, space: false }] });
    });
    return lines;
  }
  function parseLRC(lrc) {
    const raw = [];
    lrc.split("\n").forEach((l) => {
      const m = l.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
      if (m && m[3].trim()) raw.push({ start: +m[1]*60 + +m[2], text: m[3].trim() });
    });
    return raw.map((r, i) => {
      const end = raw[i + 1]?.start ?? r.start + 5;
      const toks = r.text.split(/\s+/), dur = (end - r.start) / toks.length;
      return { start: r.start, end, words: toks.map((t, j) => ({ text: t, start: r.start + j*dur, end: r.start + (j+1)*dur, space: true })), lineOnly: true };
    });
  }

  // ---------- Overlay ----------
  const root = document.createElement("div");
  root.id = "wsync-root";
  root.innerHTML = '<button id="wsync-close" aria-label="Close lyrics">Close</button><div id="wsync-status"></div><div id="wsync-scroll"></div>';
  document.body.appendChild(root);
  const toggle = document.createElement("button");
  toggle.id = "wsync-toggle"; toggle.type = "button"; toggle.className = "float";
  toggle.title = "Word-synced lyrics"; toggle.setAttribute("aria-label", "Word-synced lyrics");
  toggle.append(...new DOMParser().parseFromString('<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="6" y="3" width="6" height="11" rx="3"/><path d="M3 11a6 6 0 0 0 12 0M9 17v4M6 21h6M19 3v6M16 6h6"/></svg>', "text/html").body.childNodes);
  document.body.appendChild(toggle);
  const sync = document.createElement("div"); sync.id = "wsync-sync";
  sync.innerHTML = '<button aria-label="Lyrics later" title="Lyrics later (Shift for bigger steps)">−</button><span id="wsync-off" title="Click to reset"></span><button aria-label="Lyrics sooner" title="Lyrics sooner (Shift for bigger steps)">+</button>';
  root.appendChild(sync);
  const offEl = sync.children[1];
  const showOff = () => { offEl.textContent = "Offset " + (offset >= 0 ? "+" : "\u2212") + Math.abs(offset).toFixed(2) + "s"; };
  const offKey = () => "wsync-offset-" + (state.source || "none");
  const loadOffset = () => { try { return Number(localStorage.getItem(offKey()) ?? localStorage.getItem("wsync-offset")) || 0; } catch (e) { return 0; } };
  const setOffset = (v) => { offset = Math.round(v * 100) / 100; try { localStorage.setItem(offKey(), String(offset)); } catch (e) {} showOff(); };
  sync.children[0].onclick = (e) => setOffset(offset - (e.shiftKey ? 0.25 : 0.05));
  sync.children[2].onclick = (e) => setOffset(offset + (e.shiftKey ? 0.25 : 0.05));
  offEl.onclick = () => setOffset(0);
  addEventListener("keydown", (e) => {
    if (!state.open || typing() || !root.matches(":hover")) return;
    const d = e.shiftKey ? 0.25 : 0.05;
    if (e.key === "[" || e.key === "{") setOffset(offset - d);
    if (e.key === "]" || e.key === "}") setOffset(offset + d);
  });
  showOff();

  // Album art as the page background (Media Session artwork, falling back to the cover in the player bar).
  const bg = document.createElement("div"); bg.id = "wsync-bg";
  const shade = document.createElement("div"); shade.id = "wsync-shade";
  root.prepend(shade); root.prepend(bg);
  const artUrl = () => {
    try {
      const a = navigator.mediaSession.metadata?.artwork;
      if (a && a.length) {
        let best = "", bs = -1;
        for (let i = 0; i < a.length; i++) { const sz = parseInt(a[i].sizes) || 0; if (sz >= bs) { bs = sz; best = a[i].src; } }
        if (best) return best;
      }
    } catch (e) {}
    const src = $('[data-testid="cover-art-image"]')?.src || "";
    return src.replace("ab67616d00004851", "ab67616d0000b273");
  };
  const setArt = (u) => {
    state.art = u;
    const img = new Image();
    img.onload = () => {
      if (state.art !== u) return;
      bg.classList.remove("on");
      setTimeout(() => { if (state.art !== u) return; bg.style.backgroundImage = 'url("' + u + '")'; bg.classList.add("on"); }, 300);
    };
    img.src = u;
  };
  // ---------- Floating panel: drag, resize, expand ----------
  const closeBtn = root.querySelector("#wsync-close");
  const bar = document.createElement("div"); bar.id = "wsync-bar";
  bar.innerHTML = '<span id="wsync-title">Lyrics</span>';
  const fullBtn = document.createElement("button"); fullBtn.id = "wsync-full"; fullBtn.textContent = "Expand"; fullBtn.title = "Toggle fullscreen";
  bar.appendChild(fullBtn); bar.appendChild(closeBtn); root.appendChild(bar);
  const grip = document.createElement("div"); grip.id = "wsync-grip"; grip.title = "Drag to resize"; root.appendChild(grip);
  let geo = null;
  try { geo = JSON.parse(localStorage.getItem("wsync-geo")); } catch (e) {}
  const clampGeo = (g) => {
    const w = Math.min(Math.max(g.w, 260), innerWidth - 16), h = Math.min(Math.max(g.h, 240), innerHeight - 16);
    return { w, h, x: Math.min(Math.max(g.x, 8), innerWidth - w - 8), y: Math.min(Math.max(g.y, 8), innerHeight - h - 8) };
  };
  const applyGeo = () => {
    if (!geo || !isFinite(geo.x + geo.y + geo.w + geo.h)) return;
    geo = clampGeo(geo);
    Object.assign(root.style, { left: geo.x + "px", top: geo.y + "px", right: "auto", bottom: "auto", width: geo.w + "px", height: geo.h + "px" });
  };
  const saveGeo = () => { try { localStorage.setItem("wsync-geo", JSON.stringify(geo)); } catch (e) {} };
  const curGeo = () => { const r = root.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const isFull = () => root.classList.contains("full");
  let drag = null, rs = null;
  bar.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || isFull()) return;
    drag = { g: curGeo(), px: e.clientX, py: e.clientY }; bar.setPointerCapture(e.pointerId); e.preventDefault();
  });
  bar.addEventListener("pointermove", (e) => {
    if (!drag) return;
    geo = clampGeo({ ...drag.g, x: drag.g.x + e.clientX - drag.px, y: drag.g.y + e.clientY - drag.py }); applyGeo();
  });
  bar.addEventListener("pointerup", () => { if (drag) { drag = null; saveGeo(); } });
  grip.addEventListener("pointerdown", (e) => {
    if (isFull()) return;
    rs = { g: curGeo(), px: e.clientX, py: e.clientY }; grip.setPointerCapture(e.pointerId); e.preventDefault();
  });
  grip.addEventListener("pointermove", (e) => {
    if (!rs) return;
    geo = clampGeo({ ...rs.g, w: Math.min(rs.g.w + e.clientX - rs.px, innerWidth - rs.g.x - 8), h: Math.min(rs.g.h + e.clientY - rs.py, innerHeight - rs.g.y - 8) }); applyGeo();
  });
  grip.addEventListener("pointerup", () => { if (rs) { rs = null; saveGeo(); } });
  fullBtn.onclick = () => { fullBtn.textContent = root.classList.toggle("full") ? "Shrink" : "Expand"; };
  addEventListener("resize", applyGeo);

  // ---------- Picture-in-Picture (Firefox Document PiP): move the whole panel into an always-on-top window ----------
  let mode = "panel", pipWin = null, cssText = "";
  try { mode = localStorage.getItem("wsync-mode") === "pip" ? "pip" : "panel"; } catch (e) {}
  const saveMode = (m) => { mode = m; try { localStorage.setItem("wsync-mode", m); } catch (e) {} };
  const pipSupported = () => { try { return !!window.documentPictureInPicture; } catch (e) { return false; } };
  const pipBtn = document.createElement("button"); pipBtn.id = "wsync-pip";
  const showPipBtn = () => { pipBtn.textContent = pipWin ? "Dock" : "PiP"; pipBtn.title = pipWin ? "Move back onto the page" : "Pop out into Picture-in-Picture"; };
  showPipBtn();
  bar.insertBefore(pipBtn, fullBtn);
  browser.runtime.sendMessage({ type: "css" }).then((t) => { cssText = t || ""; }).catch(() => {});
  function stopLoop() { state.gen++; try { (state.rafWin || window).cancelAnimationFrame(state.raf); } catch (e) {} }
  function leavePip() {
    const w = pipWin; if (!w) return;
    pipWin = null; state.win = null; root.classList.remove("pip");
    document.body.appendChild(root); showPipBtn();
    try { w.close(); } catch (e) {}
  }
  async function openPip() {
    let w;
    try { w = await window.documentPictureInPicture.requestWindow({ width: 420, height: 560 }); }
    catch (e) { toast("Couldn't open Picture-in-Picture."); saveMode("panel"); stopLoop(); loop(); return; }
    if (!cssText) { try { cssText = await browser.runtime.sendMessage({ type: "css" }); } catch (e) {} }
    const st = w.document.createElement("style");
    st.textContent = (cssText || "") + "\nhtml,body{margin:0;height:100%;overflow:hidden;background:#0a0710}";
    w.document.head.appendChild(st);
    w.document.body.appendChild(root);
    root.classList.add("open", "pip"); root.classList.remove("full");
    pipWin = w; state.win = w; showPipBtn();
    // Keys pressed in the PiP window reach the same shortcuts as on the page.
    w.addEventListener("keydown", (e) => window.dispatchEvent(new KeyboardEvent("keydown", { key: e.key, shiftKey: e.shiftKey, bubbles: true })));
    // Closing the PiP window with its own X puts the panel back on the page and closes it.
    w.addEventListener("pagehide", () => {
      if (pipWin !== w) return;
      pipWin = null; state.win = null; root.classList.remove("pip");
      document.body.appendChild(root); showPipBtn(); setOpen(false);
    });
    stopLoop(); loop(); // the PiP window runs its own animation frames, so it keeps going when the Spotify tab is hidden
  }
  pipBtn.onclick = () => {
    if (pipWin) { saveMode("panel"); leavePip(); applyGeo(); stopLoop(); loop(); return; }
    if (!pipSupported()) { toast("Picture-in-Picture for web pages needs a newer Firefox (151+)."); return; }
    saveMode("pip"); openPip();
  };


  // ---------- Playback controls (drive Spotify's own buttons) ----------
  const icon = (d) => '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="' + d + '"/></svg>';
  const PLAY = icon("M8 5v14l11-7z"), PAUSE = icon("M6 5h4v14H6zM14 5h4v14h-4z");
  const ctl = document.createElement("div"); ctl.id = "wsync-controls";
  const markup = (html) => [...new DOMParser().parseFromString(html, "text/html").body.childNodes];
  ctl.append(...markup('<div id="wsync-seekrow"><span>0:00</span><input type="range" min="0" max="1000" value="0" aria-label="Seek"><span>0:00</span></div>' +
    '<div id="wsync-row"><div id="wsync-buttons">' +
    '<button data-a="skip-back" aria-label="Previous">' + icon("M6 5h2v14H6zM20 5v14L9 12z") + '</button>' +
    '<button data-a="playpause" aria-label="Play or pause">' + PLAY + '</button>' +
    '<button data-a="skip-forward" aria-label="Next">' + icon("M16 5h2v14h-2zM4 5v14l11-7z") + '</button></div></div>'));
  root.appendChild(ctl);
  ctl.querySelector("#wsync-row").appendChild(sync);
  for (const btn of ctl.querySelectorAll("#wsync-buttons button")) {
    btn.onclick = () => {
      const real = $('[data-testid="control-button-' + btn.dataset.a + '"]');
      if (real) real.click(); else toast("Can't find Spotify's button.");
    };
  }
  const slider = ctl.querySelector("input"), times = ctl.querySelectorAll("#wsync-seekrow span");
  const playBtn = ctl.querySelector('[data-a="playpause"]');
  const fmt = (ms) => Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  let seeking = false, ctlAt = 0, shownPlaying = false;
  slider.addEventListener("input", () => { seeking = true; times[0].textContent = fmt(Number(slider.value)); });
  slider.addEventListener("change", () => { seekTo(Number(slider.value) / 1000); seeking = false; });
  function updateControls() {
    const now = performance.now();
    if (now - ctlAt < 200) return;
    ctlAt = now;
    const dims = scroller.clientWidth + "x" + scroller.clientHeight;
    if (dims !== lastSize) { lastSize = dims; state.idx = -2; } // resized: re-fit and re-centre the current line
    const max = Number($c('[data-testid="playback-progressbar"] input')?.getAttribute("max")) || 0;
    if (max) { slider.max = max; times[1].textContent = fmt(max); }
    if (!seeking && max) { const ms = Math.max(0, Math.min(posAt(now) * 1000, max)); slider.value = ms; times[0].textContent = fmt(ms); }
    if (clock.playing !== shownPlaying) { shownPlaying = clock.playing; playBtn.replaceChildren(...markup(shownPlaying ? PAUSE : PLAY)); }
  }

  const dbg = document.createElement("div"); dbg.id = "wsync-debug"; root.appendChild(dbg);
  const diag = document.createElement("div"); diag.id = "wsync-diag"; root.appendChild(diag);
  let diagOn = false;
  addEventListener("keydown", (e) => { if (state.open && !typing() && root.matches(":hover") && (e.key === "d" || e.key === "D")) { diagOn = !diagOn; diag.style.display = diagOn ? "block" : "none"; root.classList.toggle("dbg", diagOn); } });
  const report = () => {
    const L = [], els = [...document.querySelectorAll("video, audio")];
    L.push("media elements: " + els.length + "  iframes: " + document.querySelectorAll("iframe").length);
    els.slice(0, 4).forEach((m) => { try { L.push(m.tagName + " dur=" + m.duration + " t=" + m.currentTime.toFixed(2) + " paused=" + m.paused); } catch (e) {} });
    const pb = document.querySelector('[data-testid="playback-progressbar"]'), inp = pb && pb.querySelector("input");
    L.push("timer: " + (document.querySelector('[data-testid="playback-position"]')?.textContent || "none"));
    L.push("bar input: " + (inp ? inp.value + " / " + inp.max : "none"));
    L.push("bar html: " + (pb ? pb.outerHTML.slice(0, 350) : "none"));
    return L.join("\n");
  };
  const scroller = root.querySelector("#wsync-scroll"), status = root.querySelector("#wsync-status");
  status.textContent = "Play a track on Spotify to see lyrics.";

  const setOpen = (v) => {
    state.open = v; root.classList.toggle("open", v); toggle.classList.toggle("on", v);
    if (v) {
      applyGeo(); state.lastF = 0;
      if (mode === "pip" && pipSupported() && !pipWin) openPip(); else { stopLoop(); loop(); }
    } else {
      leavePip(); root.classList.remove("full"); fullBtn.textContent = "Expand"; stopLoop();
    }
  };
  toggle.onclick = () => setOpen(!state.open);
  root.querySelector("#wsync-close").onclick = () => setOpen(false);
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !state.open || typing()) return;
    if (isFull()) { root.classList.remove("full"); fullBtn.textContent = "Expand"; } else setOpen(false);
  });

  function render() {
    scroller.innerHTML = "";
    state.lines.forEach((ln, i) => {
      const el = document.createElement("div");
      el.className = "wsync-line"; el.dataset.i = i;
      ln.words.forEach((w) => {
        const s = document.createElement("span");
        s.className = "wsync-word"; s.textContent = w.text + (w.space ? " " : "");
        w.el = s; w.q = w.st = undefined; el.appendChild(s);
      });
      ln.el = el;
      el.onclick = () => seekTo(ln.start - offset);
      scroller.appendChild(el);
    });
    state.idx = -1;
  }

  // Keep the current line fully visible between the top bar and the controls, shrinking it if it is too tall.
  let fitted = null, lastSize = "";
  function showLine(el) {
    if (fitted) fitted.style.fontSize = "";
    fitted = el; el.style.fontSize = "";
    const top = 48, room = Math.max(60, scroller.clientHeight - top - ctl.offsetHeight);
    let size = parseFloat((state.win || window).getComputedStyle(el).fontSize);
    while (el.offsetHeight > room && size > 13) { size -= 1.5; el.style.fontSize = size + "px"; }
    scroller.scrollTo({ top: el.offsetTop - top - Math.max(0, room - el.offsetHeight) / 2, behavior: "smooth" });
  }

  function frame() {
    updateControls();
    const t = nowSec() + offset;
    const nowMs = performance.now();
    if (nowMs - (frame.dbgAt || 0) > 250) { frame.dbgAt = nowMs; if (nowMs - stats.resetAt > 5000) { stats.shown = stats.gap; stats.gap = 0; stats.resetAt = nowMs; } dbg.textContent = "sync:" + (offset >= 0 ? "+" : "") + offset.toFixed(2) + "s clock:" + clockSrc + " t:" + t.toFixed(1) + " lines:" + state.lines.length + " line:" + state.idx + " source:" + (state.source || "-") + " upd:" + (stats.ticks.length / 5).toFixed(1) + "/s gap:" + Math.round(stats.shown) + "ms reloads:" + stats.reloads + " flips:" + stats.flips; if (diagOn) diag.textContent = report(); }
    let idx = -1;
    for (let i = 0; i < state.lines.length; i++) if (state.lines[i].start <= t) idx = i; else break;
    if (idx !== state.idx) {
      state.lines.forEach((l, i) => {
        l.el.classList.toggle("active", i === idx);
        l.el.classList.toggle("past", i < idx);
      });
      if (idx >= 0) showLine(state.lines[idx].el);
      state.idx = idx;
    }
    if (idx >= 0) {
      for (const w of state.lines[idx].words) {
        const p = Math.min(1, Math.max(0, (t - w.start) / Math.max(0.05, w.end - w.start)));
        const st = p >= 1 ? 2 : p > 0 ? 1 : 0;
        const q = st === 1 ? Math.round(p * 200) / 2 : st === 2 ? 100 : 0;
        if (q !== w.q) { w.q = q; w.el.style.setProperty("--p", q + "%"); }
        if (st !== w.st) { w.st = st; w.el.classList.toggle("sung", st === 2); w.el.classList.toggle("now", st === 1); }
      }
    }
  }
  function loop(gen) {
    if (gen !== undefined && gen !== state.gen) return; // a newer loop took over
    const g = state.gen, n = performance.now();
    if (state.lastF) stats.gap = Math.max(stats.gap, n - state.lastF);
    state.lastF = n;
    syncClock(); frame();
    if (state.open) { const W = state.win || window; state.rafWin = W; state.raf = W.requestAnimationFrame(() => loop(g)); }
  }

  // ---------- Track change ----------
  // ---------- Lyric source picker ----------
  const srcBtn = document.createElement("button"); srcBtn.id = "wsync-source";
  bar.querySelector("#wsync-title").replaceWith(srcBtn);
  let available = {}, preferred = "Better Lyrics";
  try { preferred = localStorage.getItem("wsync-source") || preferred; } catch (e) {}
  function showSource(searching) {
    const names = Object.keys(available);
    srcBtn.disabled = searching || names.length < 2;
    srcBtn.textContent = searching ? "Searching\u2026" : !names.length ? "No lyrics found" : names.length === 1 ? "Only " + names[0] : state.source + " \u21c4";
    srcBtn.title = names.length > 1 ? "Switch lyric source" : names.length === 1 ? "This is the only source with lyrics for this song" : "";
  }
  function useSource(name) {
    state.source = name; state.lines = available[name];
    offset = loadOffset(); showOff(); render(); showSource();
  }
  srcBtn.onclick = () => {
    const names = Object.keys(available);
    if (names.length < 2) return;
    preferred = names[(names.indexOf(state.source) + 1) % names.length];
    try { localStorage.setItem("wsync-source", preferred); } catch (e) {}
    useSource(preferred);
  };

  async function load(info, id) {
    status.textContent = "Finding lyrics\u2026"; status.style.display = "block";
    scroller.innerHTML = ""; state.lines = []; available = {}; showSource(true);
    let res = null;
    try { res = await browser.runtime.sendMessage({ type: "lyrics", ...info }); } catch (e) { console.warn("[wordsync]", e); }
    if (state.key !== id) return;
    const found = {};
    for (const [name, body, parse] of [["Better Lyrics", res?.ttml, parseTTML], ["LRCLIB", res?.lrc, parseLRC]]) {
      if (!body) continue;
      try { const lines = parse(body); if (lines.length) found[name] = lines; } catch (e) { console.warn("[wordsync]", name, e); }
    }
    available = found;
    const names = Object.keys(found);
    if (!names.length) { state.source = "none"; showSource(); status.textContent = "No synced lyrics found for " + info.title + "."; return; }
    status.style.display = "none"; status.textContent = "";
    useSource(found[preferred] ? preferred : names[0]);
  }
  let pendingId = "";
  // Sit next to Spotify's own lyrics/queue buttons; float in the corner if the player bar isn't there.
  function placeToggle() {
    const next = $('[data-testid="lyrics-button"]') || $('[data-testid="control-button-queue"]');
    if (next && next.parentElement) {
      if (toggle.nextSibling !== next) next.parentElement.insertBefore(toggle, next);
      toggle.classList.remove("float");
    } else if (toggle.parentElement !== document.body) {
      document.body.appendChild(toggle); toggle.classList.add("float");
    }
  }
  placeToggle();
  setInterval(() => {
    placeToggle(); // Spotify re-renders its player bar, so re-check
    const u = artUrl(); if (u && u !== state.art) setArt(u);
    const info = trackInfo();
    if (!info) { if (!state.key) { status.style.display = "block"; status.textContent = "Play a track on Spotify to see lyrics."; } return; }
    if (!(info.duration > 0)) return; // timer not populated yet
    // Identity = title + length. The artist string differs between Spotify's sources, so using it can make
    // one song look like several and reload (blank) the lyrics. Two polls in a row must agree to switch.
    const id = info.title.trim().toLowerCase() + "|" + Math.round(info.duration);
    if (id === state.key) { pendingId = ""; return; }
    if (id !== pendingId) { pendingId = id; return; }
    pendingId = ""; state.key = id; stats.reloads++;
    clock.have = false; clock.hist = []; clock.outAt = 0; clock.lastKey = null; clock.base = performance.now(); clock.frozen = 0;
    load(info, id);
  }, 1000);
})();
