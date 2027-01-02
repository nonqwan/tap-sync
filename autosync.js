// Song in, timed lines out. With lyrics it only times them; without, it first writes the lyrics down. The song never leaves this computer.
const AutoSync = (() => {
  const SR = 16000, SEP = 1024 * 255, STEP = Math.floor(SEP * 0.9);
  const PARTS = { split: 1, thai: 8, world: 8, english: 6 };
  const cache = {
    open: () => new Promise((ok, no) => { const r = indexedDB.open('tapsync-models', 1); r.onupgradeneeded = () => r.result.createObjectStore('m'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) }),
    async get(k) { try { const db = await this.open(); return await new Promise((ok, no) => { const r = db.transaction('m').objectStore('m').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) }) } catch (e) { return null } },
    async size(k) { const b = await this.get(k); return b ? b.byteLength : 0 },
    async put(k, v) { try { const db = await this.open(); await new Promise((ok, no) => { const t = db.transaction('m', 'readwrite'); t.objectStore('m').put(v, k); t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error) }); return true } catch (e) { return false } }
  };
  const SIZE = { split: 27580606, thai: 218365523, world: 231333866, english: 175174095, engine: 11815498 };
  // one file, counted byte by byte. Twenty-five seconds without a byte means the line is dead: drop it and ask again.
  async function pull(path, got) {
    for (let go = 0; ; go++) {
      const stop = new AbortController(); let t; const wait = () => { clearTimeout(t); t = setTimeout(() => stop.abort(), AutoSync.patience) };
      try {
        wait(); const r = await fetch(path, { signal: stop.signal }); if (!r.ok) throw new Error('HTTP ' + r.status);
        const rd = r.body.getReader(), L = []; let n = 0;
        for (;;) { const { done, value } = await rd.read(); if (done) break; wait(); L.push(value); n += value.length; got(n) }
        const all = new Uint8Array(n); let o = 0; for (const c of L) { all.set(c, o); o += c.length } return all.buffer;
      } catch (e) { got(0, true); if (go >= 4) throw new Error('โหลดตัวฟังเพลงไม่ครบ'); await new Promise(r => setTimeout(r, 1000 * (go + 1))) } finally { clearTimeout(t) }
    }
  }
  // fetch a model's parts before they are needed, while the computer is busy with something else
  const ahead = {};
  function early(name, tell) {
    if (ahead[name]) return;
    const A = ahead[name] = { got: 0, again: false, kept: new Map() }; let had = 0;
    A.end = (async () => { for (let i = 0; i < PARTS[name]; i++) { const path = part(name, i); let n = await cache.size(path); if (!n) { const b = await pull(path, (k, again) => { A.got = had + k; A.again = !!again; tell(name, A.got, SIZE[name], again) }); n = b.byteLength; if (!await cache.put(path, b)) A.kept.set(path, b) } had += n; A.got = had; tell(name, had, SIZE[name]) } })();
    A.end.catch(() => { delete ahead[name] });
  }
  const part = (name, i) => `m/${name}-${String(i).padStart(2, '0')}.bin`;
  // tell(bytes so far, bytes in all, trying again?)
  async function model(name, tell) {
    const n = PARTS[name], bufs = []; let had = 0; const A = ahead[name]; tell(A ? A.got : 0, SIZE[name]);
    if (A) { const t = setInterval(() => { if (A.got !== had) tell(had = A.got, SIZE[name], A.again) }, 300); try { await A.end } catch (e) { } finally { clearInterval(t); had = 0 } }
    for (let i = 0; i < n; i++) {
      const path = part(name, i);
      let b = (A && A.kept.get(path)) || await cache.get(path);
      if (!b) { b = await pull(path, (k, again) => tell(had + k, SIZE[name], again)); await cache.put(path, b) }
      bufs.push(b); had += b.byteLength; tell(had, SIZE[name]);
    }
    delete ahead[name];
    // the parts are one gzip file cut into pieces
    return new Uint8Array(await new Response(new Blob(bufs).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }
  // which big files are already on this computer
  async function have() { const o = {}; for (const k of Object.keys(PARTS)) { o[k] = true; for (let i = 0; i < PARTS[k] && o[k]; i++) { try { const db = await cache.open(), key = `m/${k}-${String(i).padStart(2, '0')}.bin`; o[k] = !!await new Promise((ok, no) => { const r = db.transaction('m').objectStore('m').count(key); r.onsuccess = () => ok(r.result); r.onerror = no }) } catch (e) { o[k] = false } } } return o }
  function spawn() {
    const w = new Worker('engine.js'), wait = new Map(); let id = 0;
    w.onmessage = e => { const p = wait.get(e.data.id); wait.delete(e.data.id); e.data.error ? p.no(new Error(e.data.error)) : p.ok(e.data) };
    w.onerror = e => { for (const p of wait.values()) p.no(new Error(e.message || 'worker')); wait.clear() };
    return { call: (m, tr = []) => new Promise((ok, no) => { m.id = ++id; wait.set(id, { ok, no }); w.postMessage(m, tr) }), end: () => { w.terminate(); for (const p of wait.values()) p.no(new Error('stopped')); wait.clear() } };
  }
  const each = async (pool, jobs, fn, tick) => { let i = 0, done = 0; await Promise.all(pool.map(async w => { while (i < jobs.length) { const j = jobs[i++]; await fn(w, j); tick(++done / jobs.length) } })) };


  // ---- text ----
  const isThai = c => c >= '\u0e00' && c <= '\u0e7f', WORDLESS = /[\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u;
  const seg = window.Intl && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
  const tidy = t => t.normalize('NFC').replace(/\u0e4d\u0e32/g, '\u0e33').replace(/’/g, "'");
  // a line -> words: {t: text as shown, sp: a space comes before it}
  function split(line) {
    const out = [];
    tidy(line).split(/\s+/).filter(Boolean).forEach((w, i) => {
      if (seg && WORDLESS.test(w)) { let first = true; for (const { segment: t } of seg.segment(w)) { if (!/[\p{L}\p{M}\p{N}]/u.test(t) && t !== 'ๆ' && out.length && !first) out[out.length - 1].t += t; else out.push({ t, sp: first && i > 0 }); first = false } }
      else out.push({ t: w, sp: i > 0 });
    });
    return out;
  }
  // which model hears this letter: 0 = Thai, 1 = every other language
  const owner = c => isThai(c) ? 0 : 1;
  function letters(words, L) {  // fills w.k = [[model, letter id], ...]
    let prev = '';
    for (const w of words) {
      const t = w.t === 'ๆ' ? prev : w.t.replace(/ๆ/g, ''); if (w.t !== 'ๆ') prev = t;
      w.k = Array.from(t.toLowerCase()).filter(c => /[\p{L}\p{M}\p{N}']/u.test(c)).map(c => [owner(c), c]).filter(([m, c]) => c in L[m]);
    }
  }

  // ---- Viterbi: the best way to lay the letters, in order, over frames t0..t1. ----
  // `P[m]` holds {p, C, at} for each model. A letter and the rest after it are judged by the model that knows that letter.
  function lay(P, words, t0, t1, floor = -9) {
    const tk = []; // [model, column, word]
    words.forEach((w, i) => { if (!w.k.length) return; if (tk.length && (w.sp || w.br)) { const m = tk[tk.length - 1][0]; tk.push([m, 1, -1]) } for (const [m, c] of w.k) tk.push([m, P[m].at[c], i]) });
    const S = tk.length, T = t1 - t0, W = 2 * S + 1, out = words.map(() => null); if (!S || S > T) return out;
    const M = Uint8Array.from({ length: W }, (_, s) => tk[Math.min(S - 1, Math.max(0, (s & 1 ? s : s - 1) >> 1))][0]), K = Int32Array.from({ length: W }, (_, s) => s & 1 ? tk[s >> 1][1] : 0);
    const same = Uint8Array.from({ length: W }, (_, s) => s > 2 && s & 1 && !(tk[s >> 1][0] === tk[(s >> 1) - 1][0] && tk[s >> 1][1] === tk[(s >> 1) - 1][1]) ? 1 : 0);
    const pp = P.map(x => x && x.p), CC = P.map(x => x && x.C), pen = P.map(x => x && x.pen), lo = new Int32Array(W), hi_ = new Int32Array(W).fill(1e9);
    for (let s = 1; s < W; s += 2) { const w = words[tk[s >> 1][2]]; if (w && w.win) { lo[s] = w.win[0] * 50 - t0; hi_[s] = w.win[1] * 50 - t0 } }
    const em = (t, s) => { const m = M[s], v = pp[m][(t0 + t) * CC[m] + K[s]]; return (v > floor ? v : floor) - (pen[m] && K[s] ? pen[m][t0 + t] : 0) - (t < lo[s] || t > hi_[s] ? 25 : 0) };
    let v = new Float64Array(W).fill(-1e9), u = new Float64Array(W); const bp = new Uint8Array(T * W);
    v[0] = em(0, 0); v[1] = em(0, 1);
    for (let t = 1; t < T; t++) {
      const hi = Math.min(W, 2 * t + 2), row = t * W; u.fill(-1e9);
      for (let s = Math.max(0, W - 2 * (T - t) - 1); s < hi; s++) {
        let b = v[s], k = 0;
        if (s && v[s - 1] > b) { b = v[s - 1]; k = 1 }
        if (same[s] && v[s - 2] > b) { b = v[s - 2]; k = 2 }
        u[s] = b + em(t, s); bp[row + s] = k;
      }
      [v, u] = [u, v];
    }
    for (let t = T - 1, s = v[W - 1] > v[W - 2] ? W - 1 : W - 2; t >= 0; t--) {
      if (s & 1 && tk[s >> 1][2] >= 0) { const i = tk[s >> 1][2], o = out[i] || (out[i] = { s: 0, e: (t0 + t + 1) * 0.02, q: 0, n: 0 }); const m = M[s], out_ = pen[m] && pen[m][t0 + t] > 0; if (!o.ok || !out_) o.s = (t0 + t) * 0.02; if (!out_) { if (!o.ok) o.e = (t0 + t + 1) * 0.02; o.ok = 1 } /* a letter stranded where this language is not sung does not stretch its word */ o.q += Math.max(floor, pp[m][(t0 + t) * CC[m] + K[s]]); o.n++ }
      s -= bp[t * W + s];
    }
    return out.map(o => o && { s: o.s, e: o.e, q: o.q / o.n, n: o.n });
  }

  // Lyrics the singer's words were matched to: about when each lyric word is sung, judged by what was heard.
  // Loud music can push the letter timing far off; these windows keep it near the right part of the song.
  const bare = t => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ''), FILL = /^(la|oh|ooh|na|yeah|hey|da|uh|ah|eh|โอ้|โอ|ฮู้|ลา|อา|เย)*$/;
  function alike(a, b) {
    if (a === b) return 1; const n = a.length, m = b.length; if (!n || !m || Math.min(n, m) / Math.max(n, m) < 0.5) return 0;
    let p = new Uint8Array(m + 1); for (let i = 1; i <= n; i++) { const q = new Uint8Array(m + 1); for (let j = 1; j <= m; j++) q[j] = a[i - 1] === b[j - 1] ? p[j - 1] + 1 : Math.max(p[j], q[j - 1]); p = q }
    return 2 * p[m] / (n + m);
  }
  function windows(ref, heard, first, slack = 4) {
    const A = ref.map(w => bare(w.t)), B = heard.map(w => bare(w.t)), n = A.length, m = B.length, W = m + 1, D = new Float32Array((n + 1) * W), G = new Uint8Array((n + 1) * W), memo = new Map();
    const sc = (a, b) => { const k = a + '|' + b; let v = memo.get(k); if (v === undefined) { const s = alike(a, b); v = s >= 0.7 ? s * Math.sqrt(Math.min(a.length, 7)) : -9; memo.set(k, v) } return v };
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
      const s = sc(A[i - 1], B[j - 1]), d = s > 0 ? D[(i - 1) * W + j - 1] + s + (i > 1 && j > 1 && sc(A[i - 2], B[j - 2]) > 0 ? 0.6 : 0) : -9, u = D[(i - 1) * W + j], l = D[i * W + j - 1];
      D[i * W + j] = Math.max(u, l, d); G[i * W + j] = u >= l && u >= d ? 0 : l >= d ? 1 : 2;
    }
    const M = []; for (let i = n, j = m; i && j;) { const g = G[i * W + j]; if (!g) i--; else if (g === 1) j--; else { i--; j--; if (heard[j].at) M.push([i, heard[j].at.s]) } }
    M.reverse(); let low = -9;
    // when the first timing already agrees with what was heard, a word needs more neighbours backing it before it may move anything
    const at = M.filter(([i]) => first[i]), need = at.length && at.filter(([i, t]) => Math.abs(first[i].s - t) <= slack).length < at.length / 2 ? 3 : 5;
    for (const [i, t] of M) {
      const near = M.filter(([a, u]) => a !== i && Math.abs(a - i) <= 6 && Math.abs(u - t - (a - i) * 0.4) < 5).length;
      if (near >= need && !FILL.test(A[i]) && t + slack >= low) { ref[i].win = [t - slack, t + slack]; low = Math.max(low, t - slack) }
    }
  }

  // ---- writing the lyrics down (Qwen3-ASR, run by llama.cpp in the browser) ----
  const HF = 'https://huggingface.co/', EARS = {
    fine: { mb: 1640, url: HF + 'mradermacher/Qwen3-ASR-1.7B-GGUF/resolve/main/Qwen3-ASR-1.7B.Q4_K_M.gguf', mm: HF + 'ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/main/mmproj-Qwen3-ASR-1.7B-Q8_0.gguf' },
    fast: { mb: 700, url: HF + 'mradermacher/Qwen3-ASR-0.6B-GGUF/resolve/main/Qwen3-ASR-0.6B.Q4_K_M.gguf', mm: HF + 'ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/main/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf' }
  };
  const LANG = { th: 'Thai', en: 'English', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', es: 'Spanish', fr: 'French', de: 'German', id: 'Indonesian', vi: 'Vietnamese' };
  // the writer's tokens for the language names. In songs it leans to English: real Thai phrases score up to 12 below it, real English ones 13-28 above (12 test songs)
  const TOKEN = { th: 26392, en: 6364, ja: 10769, ko: 16134, zh: 8453, es: 15154, fr: 8585, de: 5938, id: 58829, vi: 48477 }, LEAN = { th: 12.3 };
  const NAME = Object.fromEntries(Object.entries(LANG).map(([k, v]) => [v, k]));
  // cut the voice into 14-26 s pieces at the quietest moment
  function cuts(x) {
    const h = 1600, n = Math.floor(x.length / h), e = new Float32Array(n), f = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let j = i * h; j < i * h + h; j++) s += x[j] * x[j]; e[i] = s / h }
    for (let i = 0; i < n; i++) f[i] = ((e[i - 1] || 0) + e[i] + (e[i + 1] || 0)) / 3;
    const out = []; let p = 0;
    while (n - p > 260) { let k = p + 140; for (let i = k; i < p + 260; i++) if (f[i] < f[k]) k = i; out.push([p / 10, k / 10]); p = k }
    out.push([p / 10, x.length / SR]);
    return out.filter(([a, b]) => { let s = 0, c = 0; for (let i = Math.round(a * 10); i < Math.min(n, b * 10); i++) { s += e[i]; c++ } return c > 2 && Math.sqrt(s / c) > 0.003 });
  }
  // every 0.1 s: is somebody singing?
  function voiced(x) {
    const n = Math.floor(x.length / 1600), e = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let j = i * 1600; j < i * 1600 + 1600; j++) s += x[j] * x[j]; e[i] = Math.sqrt(s / 1600) }
    const top = Float32Array.from(e).sort()[Math.floor(n * 0.9)] || 0; return Uint8Array.from(e, v => v > Math.max(0.004, top * 0.18) ? 1 : 0);
  }
  // the voice cut where the singer pauses, 3-13 s each: short enough to hold one language
  function phrases(x) {
    const L = voiced(x), n = L.length, e = new Float32Array(n), runs = []; let a = -1, last = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let j = Math.max(0, i * 1600 - 1600); j < Math.min(x.length, i * 1600 + 3200); j++) s += x[j] * x[j]; e[i] = s }
    for (let t = 0; t <= n; t++) if (t < n && L[t]) { if (a < 0) a = t; last = t } else if (a >= 0 && (t === n || t - last > 3)) { runs.push([a, last + 1]); a = -1 }
    const o = [], z = [];
    for (const r of runs) { const p = o[o.length - 1]; if (p && r[1] - p[0] <= 130 && r[0] - p[1] <= 12 && (p[1] - p[0] < 30 || r[1] - r[0] < 30)) p[1] = r[1]; else o.push(r) }
    for (let [p, b] of o) { while (b - p > 130) { let k = p + 40; for (let i = k; i < p + 120; i++) if (e[i] < e[k]) k = i; z.push([p, k]); p = k } if (b - p >= 5) z.push([p, b]) }
    return z.map(([p, b]) => [Math.max(0, p / 10 - 0.2), Math.min(n, b + 2) / 10]);
  }
  function wav(x) {
    const b = new DataView(new ArrayBuffer(44 + x.length * 2)), s = (o, t) => { for (let i = 0; i < 4; i++) b.setUint8(o + i, t.charCodeAt(i)) };
    s(0, 'RIFF'); b.setUint32(4, 36 + x.length * 2, true); s(8, 'WAVE'); s(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, SR, true); b.setUint32(28, SR * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, x.length * 2, true);
    for (let i = 0; i < x.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
    return b.buffer;
  }
  // the model's own language label is often wrong for songs, so go by the letters it wrote when they settle it
  const tongue = (t, said) => { const n = r => (t.match(r) || []).length, all = n(/\p{L}/gu); return !all ? '' : n(/[\u0e00-\u0e7f]/g) > all * 0.3 ? 'th' : n(/\p{Script=Hangul}/gu) > all * 0.3 ? 'ko' : n(/[\u3040-\u30ff]/g) > all * 0.1 ? 'ja' : n(/\p{Script=Han}/gu) > all * 0.3 ? 'zh' : ['th', 'ko', 'ja', 'zh'].includes(said) ? 'en' : said };
  let ear = null;
  // the same few words over and over is the model stuck, not a chorus
  const unstick = t => t.replace(/(.{2,40}?)\1{5,}/gu, '$1$1');
  async function openEar(x, quality, say, report) {
    const { Wllama } = await import(new URL('lib/wllama.js', document.baseURI).href), E = EARS[quality];
    let late = 0, stuck = null;
    const make = async gpu => {
      const w = new Wllama({ default: new URL('lib/wllama.wasm', document.baseURI).href }, { suppressNativeLog: true }); ear = w;
      const ready = w.loadModelFromUrl({ url: E.url, mmprojUrl: E.mm }, { n_ctx: 2048, n_threads: Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1)), ...(gpu ? {} : { n_gpu_layers: 0 }), progressCallback: ({ loaded, total }) => { const got = Math.min(loaded, total || loaded), of = total || E.mb * 1e6; if (got >= of) { say('words', 0, { opening: true }); if (gpu && !late) late = setTimeout(() => stuck && stuck(new Error('gpu')), 12e4) } else say('get-ear', got / of, { got, of }) } });
      ready.catch(() => { });
      try { await Promise.race([ready, new Promise((_, no) => stuck = no)]) } finally { clearTimeout(late); stuck = null }
      return w;
    };
    let gpu = !!(navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null)), w; say('get-ear', 0, { got: 0, of: E.mb * 1e6 });
    const cpu = async () => { try { await Promise.race([ear.exit(), new Promise(r => setTimeout(r, 4000))]) } catch (_) { } gpu = false; return make(false) };
    try { w = await make(gpu) } catch (e) { if (!gpu) throw e; w = await cpu() }
    say('words', 0, { first: true });
    // seconds a..b of the voice -> what is sung. `lang` makes it write in that language; without it the model decides.
    const once = async (a, b, lang, among) => {
      const messages = [{ role: 'system', content: '' }, { role: 'user', content: [{ type: 'audio', data: wav(x.subarray(Math.round(a * SR), Math.round(b * SR))) }] }];
      if (lang) messages.push({ role: 'assistant', content: `language ${LANG[lang]}<asr_text>` });
      let raw = '', alive; const live = new Promise((_, no) => { alive = () => { clearTimeout(live_); if (gpu) live_ = setTimeout(() => no(new Error('gpu')), 15e4) } }); let live_; alive();
      const made = w.createChatCompletion({ messages, stream: true, onData: c => { const d = c.choices && c.choices[0] && c.choices[0].delta; if (d && d.content) { raw += d.content; alive(); if (lang || raw.includes('<asr_text>')) report(null, 0, { typing: raw.replace(/^[\s\S]*<asr_text>/, '') }) } }, max_tokens: Math.min(260, 40 + Math.round((b - a) * 11)), temperature: 0, ...(among ? { logit_bias: Object.keys(TOKEN).map(l => [TOKEN[l], among.includes(l) ? LEAN[l] || 0 : -100]) } : {}) });
      // a graphics card that stays silent for two and a half minutes will not answer: the processor takes over
      made.catch(() => { }); live.catch(() => { });
      try { await Promise.race([made, live]) } finally { clearTimeout(live_) }
      const m = /^\s*(?:language\s+([^<]*))?<asr_text>([\s\S]*)$/.exec(raw);
      const text = unstick((m ? m[2] : raw).replace(/<[^>]*>/g, '').trim());
      return { a, b, lang: tongue(text, lang || NAME[((m && m[1]) || '').split(',')[0].trim()] || ''), said: ((m && m[1]) || '').split(',')[0].trim(), text };
    };
    const pick = async (a, b, lang, among) => {
      const h = await once(a, b, lang, among); if (!among || lang) return h;
      const l = NAME[h.said]; return among.some(k => new RegExp(LANG[k]).test(h.text)) && among.includes(l) ? once(a, b, l) : h; // the nudge towards a language name can slip that name into the words
    };
    return async (a, b, lang, among) => { try { return await pick(a, b, lang, among) } catch (e) { if (!gpu) throw e; w = await cpu(); return pick(a, b, lang, among) } };
  }

  // words with times -> subtitle lines, broken where the singer breathes
  const width = t => Array.from(t).filter(c => !/\p{M}/u.test(c)).reduce((n, c) => n + (/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u.test(c) ? 2 : 1), 0);
  const joinW = ws => ws.map((w, i) => (i && w.sp ? ' ' : '') + w.t).join('');
  function breakUp(ws) {
    const n = ws.length, best = new Float64Array(n + 1).fill(1e9), from = new Int32Array(n + 1); best[0] = 0;
    const end = i => { const a = ws[i - 1], b = ws[i]; if (!b) return 0; const g = Math.max(0, b.s - a.e); return -Math.min(g, 2) * 6 - (/[,.!?;:、。，！？…]$/.test(a.t) ? 4 : 0) - (b.sp && WORDLESS.test(a.t) && WORDLESS.test(b.t) ? 4 : 0) - (/^\p{Lu}\p{Ll}/u.test(b.t) ? 1.5 : 0) - (b.piece !== a.piece ? 1 : 0) };
    for (let j = 1; j <= n; j++) for (let i = j - 1; i >= 0 && j - i <= 40; i--) {
      const L = width(joinW(ws.slice(i, j))), d = ws[j - 1].e - ws[i].s; if ((L > 44 || d > 9) && j - i > 1) break;
      let gap = 0; for (let k = i + 1; k < j; k++) gap = Math.max(gap, ws[k].s - ws[k - 1].e);
      const c = best[i] + 3 + (L < 18 ? (18 - L) * 0.45 : 0) + (L > 32 ? (L - 32) * 0.5 : 0) + (gap > 2 ? 30 : 0) + end(j);
      if (c < best[j]) { best[j] = c; from[j] = i }
    }
    const out = []; for (let j = n; j > 0; j = from[j]) out.unshift(ws.slice(from[j], j)); return out;
  }

  // ---- which lyric line is sung when ----
  // The song leads. At every moment either some line is being sung or nothing in the lyrics is. Lines normally follow each other, but any may be
  // passed over (titles, [Hook], a verse left out of the recording) and the song may go back to one (a hook written once, sung four times).
  // L: per lyric line its letters [[model, column, word], ...]. Returns [{l, at: [per word {s, e, q, n}]}] in the order sung.
  function sung(P, L, T, { rest = 1, gain = 4.5, blank = 0.05, floor = -6, skip = 0, per = 5, back = 80, hint = 0, heard = [], words = [] } = {}) {
    const N = L.length, first = new Int32Array(N), last = new Int32Array(N), tk = []; // [model, column, line, letter index, may follow the letter before without a pause]
    L.forEach((l, n) => { first[n] = tk.length; l.forEach(([m, c], i) => { tk.push([m, 0, n, -1, 0]); tk.push([m, c, n, i, i && !(l[i - 1][0] === m && l[i - 1][1] === c) ? 1 : 0]) }); tk.push([l.length ? l[l.length - 1][0] : 0, 0, n, -1, 0]); last[n] = tk.length - 1 });
    const W = tk.length, M = Uint8Array.from(tk, x => x[0]), K = Int32Array.from(tk, x => x[1]), ln = Int32Array.from(tk, x => x[2]), hop = Uint8Array.from(tk, x => x[4]), on = Uint8Array.from(tk, x => x[3] >= 0 ? 1 : 0);
    const pp = P.map(x => x && x.p), CC = P.map(x => x ? x.C : 0), BIG = -1e9;
    let v = new Float64Array(W).fill(BIG), u = new Float64Array(W), F = new Float64Array(N + 1).fill(BIG), E = new Float64Array(N + 1); F[0] = 0;
    const bp = new Uint8Array(T * W), ent = new Int16Array(T * N), fb = new Uint8Array(T * (N + 1)), S = new Float64Array(N);
    // a word the writer heard here pulls the same word of the lyrics towards this moment
    const pull_ = new Float64Array(W), events = new Map(), put = (t, s, x) => { if (t < T) { t = Math.max(0, t); events.has(t) || events.set(t, []); events.get(t).push([s, x]) } };
    if (hint && heard.length) {
      const heads = new Map(); L.forEach((l, n) => l.forEach(([, , w], i) => { if (!i || l[i - 1][2] !== w) { const b = bare(words[n][w].t); heads.has(b) || heads.set(b, []); heads.get(b).push(first[n] + 2 * i + 1) } }));
      const memo = new Map(); for (const h of heard) { const b = bare(h.t); let g = memo.get(b); if (!g) { g = []; for (const [w, z] of heads) { const a = alike(w, b); if (a >= 0.7) g.push([z, a * Math.sqrt(Math.min(w.length, 7)) * (FILL.test(w) ? 0.4 : 1)]) } memo.set(b, g) } for (const [z, a] of g) for (const s of z) { put(Math.round((h.s - 0.4) * 50), s, a * hint); put(Math.round((h.s + 0.4) * 50), s, -a * hint) } }
    }
    for (let t = 0; t < T; t++) {
      if (events.has(t)) for (const [s, x] of events.get(t)) pull_[s] += x;
      let G = 0; for (let n = 1; n <= N; n++) if (F[n] > F[G]) G = n;
      let c = BIG, ca = 0;
      for (let n = 0; n < N; n++) { // line n may start after line n-1, after an earlier one, or after any
        const q = F[n] + per * n; if (q > c) { c = q; ca = n }
        let b = F[n], e = n; if (c - per * n - skip > b) { b = c - per * n - skip; e = ca } if (F[G] - back > b) { b = F[G] - back; e = G }
        S[n] = b; ent[t * N + n] = e;
      }
      let nb = 0; for (let m = 0; m < P.length; m++) if (pp[m]) nb = Math.max(nb, 1 - Math.exp(pp[m][t * CC[m]]));
      for (let n = 1; n <= N; n++) { const z = last[n - 1], a = v[z], b = z > first[n - 1] ? v[z - 1] : BIG, q = Math.max(a, b); if (q > F[n]) { E[n] = q; fb[t * (N + 1) + n] = a >= b ? 1 : 2 } else E[n] = F[n] } E[0] = F[0];
      const row = t * W;
      for (let s = 0; s < W; s++) {
        const n = ln[s], f = first[n], r = on[s] ? gain + (pull_[s] > 1e-6 ? pull_[s] : 0) : 0; let b = v[s], k = 0;
        if (s > f && v[s - 1] + r > b) { b = v[s - 1] + r; k = 1 }
        if (hop[s] && v[s - 2] + r > b) { b = v[s - 2] + r; k = 2 }
        if (s <= f + 1 && L[n].length && S[n] + r > b) { b = S[n] + r; k = 3 }
        const m = M[s], e = pp[m] ? pp[m][t * CC[m] + K[s]] : -30; u[s] = b + (e > floor ? e : floor) - (on[s] ? 0 : blank); bp[row + s] = k;
      }
      for (let n = 0; n <= N; n++) F[n] = E[n] - rest * nb;
      [v, u] = [u, v];
    }
    let f = 0, s = -1; for (let n = 1; n <= N; n++) if (F[n] > F[f]) f = n;
    for (let n = 0; n < N; n++) for (const z of [last[n], last[n] - 1]) if (z >= first[n] && v[z] > (s < 0 ? F[f] : v[s])) s = z;
    const out = []; let cur = null; const open = n => cur = { l: n, at: [] }; if (s >= 0) open(ln[s]);
    for (let t = T - 1; t >= 0; t--) {
      if (s < 0) { const b = fb[t * (N + 1) + f]; if (b) { s = last[f - 1] - (b - 1); open(f - 1) } continue }
      if (on[s]) { const w = L[cur.l][tk[s][3]][2], o = cur.at[w] || (cur.at[w] = { s: 0, e: (t + 1) * 0.02, q: 0, n: 0 }); o.s = t * 0.02; o.q += Math.max(floor, pp[M[s]] ? pp[M[s]][t * CC[M[s]] + K[s]] : -30); o.n++ }
      const k = bp[t * W + s]; if (k === 3) { out.push(cur); f = ent[t * N + cur.l]; s = -1 } else s -= k;
    }
    for (const r of out) for (const o of r.at) if (o) o.q /= o.n; return out.reverse();
  }

  const timed = R => R.map(r => { const w = r.at.filter(Boolean); let q = 0, n = 0; for (const o of w) { q += o.q * o.n; n += o.n } return { ...r, w, q: q / n, s: w.length ? w[0].s : 0, e: w.length ? w[w.length - 1].e : 0 } }).filter(r => r.w.length);

  // ---- pasted takes ----
  // Many songs paste the same recorded hook twice, to the sample. Finds such pairs: [{lag, same}] - `same[i]` says the voice at i half-seconds comes again `lag` seconds later.
  function fft(re, im) {
    const n = re.length; for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t } }
    for (let s = 2; s <= n; s <<= 1) { const h = s >> 1, c = new Float64Array(h), d = new Float64Array(h); for (let k = 0; k < h; k++) { c[k] = Math.cos(2 * Math.PI * k / s); d[k] = -Math.sin(2 * Math.PI * k / s) }
      for (let i = 0; i < n; i += s) for (let k = 0; k < h; k++) { const a = i + k, b = a + h, x = re[b] * c[k] - im[b] * d[k], y = re[b] * d[k] + im[b] * c[k]; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y } }
  }
  function pasted(x) {
    const q = 4, r = SR / q, n = Math.floor(x.length / q), y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = (x[i * q] + x[i * q + 1] + x[i * q + 2] + x[i * q + 3]) / 4;
    let N = 1; while (N < 2 * n) N <<= 1; const re = new Float32Array(N), im = new Float32Array(N); re.set(y); fft(re, im); for (let i = 0; i < N; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0 } fft(re, im);
    const out = [], h = r / 2;
    for (let go = 0; go < 4; go++) {
      let k = 0; for (let i = 10 * r; i < n; i++) if (re[i] > re[k] || !k) k = i; for (let i = Math.max(0, k - r / 10); i < Math.min(n, k + r / 10); i++) re[i] = -1e9;
      const same = []; for (let t = 0; t + k + r < n; t += h) { let a = 0, b = 0, c = 0; for (let i = t; i < t + r; i++) { a += y[i] * y[i + k]; b += y[i] * y[i]; c += y[i + k] * y[i + k] } same.push(b / r > 1e-5 && a / Math.sqrt(b * c + 1e-12) > 0.25 ? 1 : 0) }
      if (same.reduce((a, b) => a + b, 0) < 12) continue;
      for (let i = 0, z = -99; i < same.length; i++) if (same[i]) { if (i - z <= 8) same.fill(1, z, i); z = i } // short holes: breaths, or other sounds on top
      for (const i of same.flatMap((v, i) => v ? [i] : [])) for (let j = 1; j <= 1; j++) { if (i - j >= 0) same[i - j] = same[i - j] || 2; if (i + j < same.length) same[i + j] = same[i + j] || 2 } // the edges are soft
      out.push({ lag: k / r, same: same.map(v => v ? 1 : 0) });
    }
    return out;
  }
  // a line found in one copy of a pasted hook but missing in the other is sung there too
  function echo(rows, pairs, name) {
    rows = rows.slice(); const proof = r => r.w.reduce((t, w) => t + w.n * Math.max(0.1, w.q + 5.5), 0), shift = (r, d) => ({ ...r, s: r.s + d, e: r.e + d, w: r.w.map(w => ({ ...w, s: w.s + d, e: w.e + d })), at: r.at.map(w => w && { ...w, s: w.s + d, e: w.e + d }), copy: true });
    for (const { lag, same } of pairs) {
      const inside = r => { let n = 0, m = 0; for (let i = Math.round(r.s * 2); i <= r.e * 2; i++) { n++; m += same[i] || 0 } return m > n * 0.6 }, twin = (r, d) => rows.some(z => name(z) === name(r) && Math.abs(z.s - r.s - d) < 0.8);
      for (const [r, d] of rows.filter(r => !r.copy).flatMap(r => [[r, lag], [r, -lag]]).filter(([r, d]) => inside(d > 0 ? r : { s: r.s + d, e: r.e + d })).sort((a, b) => b[0].q - a[0].q)) {
        if (!rows.includes(r) || twin(r, d)) continue; const c = shift(r, d), over = rows.filter(z => Math.min(z.e, c.e) - Math.max(z.s, c.s) > 0.3 * Math.min(z.e - z.s, c.e - c.s));
        if (over.some(z => z.copy || twin(z, -d)) || over.reduce((t, z) => t + proof(z), 0) > proof(r) * 0.5) continue; rows = rows.filter(z => !over.includes(z)); rows.push(c);
      }
    }
    return rows.sort((a, b) => a.s - b.s);
  }

  // English inside a Thai song is sung the Thai way, and the Thai letter model hears it that way: spell it as it sounds (121,744 words, CMU Pronouncing Dictionary)
  let SAY = null; const ROUGH = { a: 'า', b: 'บ', c: 'ค', d: 'ด', e: 'เ', f: 'ฟ', g: 'ก', h: 'ฮ', i: 'ิ', j: 'จ', k: 'ค', l: 'ล', m: 'ม', n: 'น', o: 'อ', p: 'พ', q: 'ค', r: 'ร', s: 'ส', t: 'ท', u: 'ุ', v: 'ว', w: 'ว', x: 'ส', y: 'ย', z: 'ซ' };
  async function thaiWay(given, L) {
    if (!SAY) { const r = await fetch('m/say-en.txt'); if (!r.ok) throw new Error('HTTP ' + r.status); SAY = new Map((await r.text()).split('\n').map(l => l.split(' '))) }
    const say = w => { if (SAY.has(w)) return SAY.get(w); for (let k = w.length - 1; k > 0; k--) if (SAY.has(w.slice(0, k)) && SAY.has(w.slice(k))) return SAY.get(w.slice(0, k)) + SAY.get(w.slice(k)); return Array.from(w, c => ROUGH[c] || '').join('') };
    for (const l of given) { let prev = ''; for (const w of l) { const t = w.t === 'ๆ' ? prev : w.t; prev = t; w.k = Array.from(t.replace(/เเ/g, 'แ').replace(/ํา/g, 'ำ').toLowerCase().replace(/['’]/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/[a-z]+/g, say)).filter(c => c !== ' ' && c !== 'ๆ' && c in L).map(c => [0, c]) } }
  }
  const warp = (x, f) => { if (f === 1) return x; const n = Math.floor((x.length - 1) / f), y = new Float32Array(n); for (let i = 0; i < n; i++) { const p = i * f, k = Math.floor(p); y[i] = x[k] + (x[k + 1] - x[k]) * (p - k) } return y };

  let pool = [], runId = 0, kept = null; // the last song's voice and what was heard in it
  function stop() { runId++; pool.forEach(w => w.end()); pool = []; if (ear) { const e = ear; ear = null; e.exit().catch(() => { }) } }
  const mean = (a, f) => a.length ? a.reduce((s, x) => s + f(x), 0) / a.length : 0;

  // lines: lyric lines, or [] to have them written down. langs: [] = find out by listening.
  // small words that fill every English song and hardly any other
  const EN = new Set("the and you i'm i my me it's to of in is that your don't we all with for be this just like but on when what know got so never oh yeah".split(' '));
  const inEnglish = lines => { const w = lines.join(' ').toLowerCase().replace(/’/g, "'").match(/[\p{L}']+/gu) || []; return w.filter(x => EN.has(x)).length > w.length * 0.12 };

  async function run(file, lines, { langs = [], quality = 'fine' } = {}, report) {
    stop(); const me = runId, say = (step, p, more) => { if (me !== runId) throw new Error('stopped'); report(step, p, more || {}) };
    const bytes = step => (got, of, again) => say(step, got / of, { got, of, again });
    const cores = navigator.hardwareConcurrency || 2, mem = navigator.deviceMemory || 4, n = mem >= 8 && cores >= 8 ? 3 : mem >= 8 && cores >= 4 ? 2 : 1;
    try {
      say('read', 0);
      const ac = new OfflineAudioContext(2, 1, 44100), buf = await ac.decodeAudioData(await file.arrayBuffer());
      const L0 = buf.getChannelData(0), R0 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L0, len = buf.length;
      pool = Array.from({ length: n }, spawn);
      // given lyrics already show which languages are sung
      if (lines.length && !langs.length) {
        const w = {}; let all = 0; for (const l of lines) { const k = tongue(l, 'latin'), n = width(l); if (k) { w[k] = (w[k] || 0) + n; all += n } }
        const k = Object.keys(w).filter(l => w[l] > all * 0.12); if (k.length > 1) langs = k.map(l => l === 'latin' || l === '' ? 'en' : l); else if (k.length && k[0] !== 'latin' && k[0] !== 'en') langs = k;
      }
      const LT = await Promise.all(['thai', 'world'].map(async k => (await fetch(`m/letters-${k}.json`)).json()));
      const thai = lines.length > 0 && lines.some(l => isThai(l.trim()[0] || '') || /[\u0e00-\u0e7f]/.test(l)), latinOnly = lines.length && !thai;
      const english = latinOnly && inEnglish(lines);
      const need = thai ? ['thai'] : latinOnly ? (english ? ['world', 'english'] : ['world']) : !langs.length ? ['thai', 'world'] : [...(langs.includes('th') ? ['thai'] : []), ...(langs.some(l => l !== 'th') ? ['world'] : [])];
      say('plan', 0, { seconds: buf.duration, thai, need, ear: !thai, unknown: !lines.length && !langs.length, given: lines.length > 0, split: !kept || kept.file !== file });
      const bg = (name, got, of, again) => { if (me === runId) report('ahead', 0, { name, got, of, again }) };
      const fetchRest = async () => { for (const k of need) { early(k, bg); try { await ahead[k].end } catch (e) { } } };
      if (!kept || kept.file !== file) {
        const vm = await model('split', bytes('get-split'));
        await pull('ort-wasm-simd-threaded.wasm', (got, again) => say('get-engine', got / SIZE.engine, { got, of: SIZE.engine, again }));
        fetchRest(); say('split', 0, { opening: true });
        await Promise.all(pool.map(w => w.call({ op: 'load', name: 'vocal', model: vm.slice().buffer })));

        const jobs = []; for (let p = 0; p < len; p += STEP) jobs.push(p);
        const vL = new Float32Array(len), vR = new Float32Array(len), wt = new Float32Array(len);
        const fade = Float32Array.from({ length: SEP }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 1) / (SEP + 1)) + 1e-3);
        await each(pool, jobs, async (w, p) => {
          const l = new Float32Array(SEP), r = new Float32Array(SEP); l.set(L0.subarray(p, p + SEP)); r.set(R0.subarray(p, p + SEP));
          const o = await w.call({ op: 'separate', l, r }, [l.buffer, r.buffer]);
          for (let i = 0; i < SEP && p + i < len; i++) { vL[p + i] += o.l[i] * fade[i]; vR[p + i] += o.r[i] * fade[i]; wt[p + i] += fade[i] }
        }, p => say('split', p));
        await Promise.all(pool.map(w => w.call({ op: 'free' })));
        const oc = new OfflineAudioContext(1, Math.ceil(len / 44100 * SR), SR), vb = oc.createBuffer(1, len, 44100), mono = vb.getChannelData(0);
        for (let i = 0; i < len; i++) mono[i] = (vL[i] + vR[i]) / 2 / Math.max(wt[i], 1e-6);
        const src = oc.createBufferSource(); src.buffer = vb; src.connect(oc.destination); src.start();
        const x = (await oc.startRendering()).getChannelData(0);
        // the lyric writer hears words better with a little of the music left in (26 songs measured); timing uses the bare voice
        const xm = await (async () => {
          const c = new OfflineAudioContext(1, x.length, SR), b = c.createBuffer(1, len, 44100), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = mono[i] * 0.7 + (L0[i] + R0[i]) * 0.15;
          const q = c.createBufferSource(); q.buffer = b; q.connect(c.destination); q.start(); return (await c.startRendering()).getChannelData(0);
        })();
        kept = { file, x, xm, said: new Map() };
      }
      const { x, xm, said } = kept, T = Math.floor(x.length / 320);

      const free = !lines.length, given = free ? [] : lines.map(split); given.forEach(w => letters(w, LT));

      // one letter model per alphabet, loaded only when some words need it
      const P = [null, null]; let wins = []; for (let p = 0; p < x.length; p += 20 * SR) wins.push([Math.max(0, p - 2 * SR), Math.min(x.length, p + 22 * SR), p, p + 20 * SR]);
      const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Hiragana', 'Katakana', 'Han', 'Hangul', 'Arabic', 'Hebrew', 'Devanagari', 'Lao', 'Khmer', 'Myanmar'].map(s => new RegExp(`\\p{Script=${s}}`, 'u'));
      let inUse = '';
      async function hear(m, need) {
        const used = [...new Set([...(P[m] ? Object.keys(P[m].at) : []), ...need])], A = LT[m], nothing = m ? 0 : A._nothing, space = A[' ']; let rivals;
        if (m) { const plain = used.every(c => /[a-z']/.test(c)), sc = SCRIPTS.filter(r => used.some(c => r.test(c))); rivals = Object.keys(A).filter(c => c === "'" || used.includes(c) || (plain ? /^[a-z]$/.test(c) : sc.some(r => r.test(c)))) }
        else rivals = Object.keys(A).filter(c => c.length === 1 && c !== ' ');
        const keep = rivals.length < 400 ? rivals : used, norm = [...new Set([nothing, space, ...rivals.map(c => A[c])])];
        const cols = [nothing, space, ...keep.map(c => A[c])], C = cols.length, p = new Float32Array(T * C).fill(-20), at = Object.fromEntries(keep.map((c, i) => [c, i + 2]));
        for (let t = 0; t < T; t++) p[t * C] = 0;
        const name = m ? 'world' : 'thai';
        if (inUse !== name) { const am = await model(name, bytes('get-' + name)); say('time', 0, { opening: true }); for (const w of pool) await w.call({ op: 'load', name: 'align', model: am.slice().buffer }); inUse = name }
        await each(pool, wins, async (w, [a, b, s, end]) => {
          const c = new Float32Array(Math.max(b - a, 4000)); c.set(x.subarray(a, b));
          const o = (await w.call({ op: 'letters', x: c, cols, norm }, [c.buffer])).p, off = (s - a) / 320, t0 = s / 320;
          for (let t = 0; t < (end - s) / 320 && t0 + t < T && (off + t + 1) * C <= o.length; t++) p.set(o.subarray((off + t) * C, (off + t + 1) * C), (t0 + t) * C);
        }, q => say('time', q));
        P[m] = { p, C, at, cols, norm };
      }
      // listen to the whole song once more with the model that is loaded, straight into columns of its own
      async function again1(y, cols, norm) {
        const C = cols.length, p = new Float32Array(T * C).fill(-20); for (let t = 0; t < T; t++) p[t * C] = 0;
        return [wins.map(v => [y, p, ...v]), p, C, async (w, [y, p, a, b, s, end]) => {
          const c = new Float32Array(Math.max(b - a, 4000)); c.set(y.subarray(a, b));
          const o = (await w.call({ op: 'letters', x: c, cols: cols.map(c => c < 0 ? 0 : c), norm }, [c.buffer])).p, off = (s - a) / 320, t0 = s / 320;
          for (let t = 0; t < (end - s) / 320 && t0 + t < T && (off + t + 1) * C <= o.length; t++) for (let c = 0; c < C; c++) p[(t0 + t) * C + c] = cols[c] < 0 ? -20 : o[(off + t) * C + c];
        }];
      }
      // Lyrics in hand: hear the voice with a little of the music left in as well (cutting the music out takes words with it), and English with ears trained on English only.
      // The model of all languages often hears nothing at all in English rap. What every ear heard is averaged.
      async function hearMore() {
        const W = P[1]; if (!W) return []; const heard = [W.p];
        if (inUse !== 'world') { const am = await model('world', bytes('get-world')); say('time', 0, { opening: true }); for (const w of pool) await w.call({ op: 'load', name: 'align', model: am.slice().buffer }); inUse = 'world' }
        { say('time', 0); const [jobs, p, , fn] = await again1(xm, W.cols, W.norm); await each(pool, jobs, fn, q => say('time', q)); heard.push(p) }
        if (english) {
          const A = await (await fetch('m/letters-english.json')).json(), am = await model('english', bytes('get-english')); say('time', 0, { opening: true }); for (const w of pool) await w.call({ op: 'load', name: 'align', model: am.slice().buffer }); inUse = 'english';
          const cols = [A._nothing, A[' ']]; for (const [c, i] of Object.entries(W.at)) cols[i] = c in A ? A[c] : -1; const norm = Array.from({ length: A._all }, (_, i) => i);
          const a = await again1(x, cols, norm), b = await again1(xm, cols, norm); await each(pool, [...a[0], ...b[0]], a[3], q => say('time', q)); heard.push(a[1], b[1]);
        }
        const p = new Float32Array(W.p.length); for (let i = 0; i < p.length; i++) { let t = english ? 0 : Math.exp(W.p[i]); for (const h of heard) t += Math.exp(h[i]); p[i] = Math.log(t / (heard.length + (english ? 0 : 1)) + 1e-12) }
        P[1] = { ...W, p }; return heard;
      }
      const ready = async list => { for (const m of [0, 1]) { const need = new Set(list.flat().flatMap(w => w.k.filter(k => k[0] === m).map(k => k[1]))); if ([...need].some(c => !P[m] || !(c in P[m].at))) await hear(m, need) } };
      // the same voice heard four ways: bare and with some music, at full speed and slowed down. Averaged, they agree on what is sung far more often than any one of them.
      let each4 = [];
      async function hearThai() {
        const A = LT[0], keep = Object.keys(A).filter(c => c.length === 1 && c !== ' '), cols = [A._nothing, A[' '], ...keep.map(c => A[c])], C = cols.length, sum = new Float32Array(T * C), ways = [[x, 1], [xm, 1], [x, 0.85], [xm, 0.85]];
        if (inUse !== 'thai') { const am = await model('thai', bytes('get-thai')); say('time', 0, { opening: true }); for (const w of pool) await w.call({ op: 'load', name: 'align', model: am.slice().buffer }); inUse = 'thai' }
        const jobs = [], got = ways.map(([y, f]) => { const z = warp(y, f), n = Math.floor(z.length / 320), q = new Float32Array(n * C).fill(-20); for (let p = 0; p < z.length; p += 20 * SR) jobs.push([z, q, n, Math.max(0, p - 2 * SR), Math.min(z.length, p + 22 * SR), p, p + 20 * SR]); return { q, n, f } });
        await each(pool, jobs, async (w, [z, q, n, a, b, s, end]) => {
          const c = new Float32Array(Math.max(b - a, 4000)); c.set(z.subarray(a, b));
          const o = (await w.call({ op: 'letters', x: c, cols, norm: cols }, [c.buffer])).p, off = (s - a) / 320, t0 = s / 320;
          for (let t = 0; t < (end - s) / 320 && t0 + t < n && (off + t + 1) * C <= o.length; t++) q.set(o.subarray((off + t) * C, (off + t + 1) * C), (t0 + t) * C);
        }, q => say('time', q));
        each4 = got.map(({ q, n, f }) => { // every way on the song's own clock, kept apart as well: where they disagree, the line is doubtful
          const o = new Float32Array(T * C);
          for (let t = 0; t < T; t++) { const p = t / f, i = Math.min(n - 1, Math.floor(p)), j = Math.min(n - 1, i + 1), r = Math.min(1, p - i); for (let c = 0; c < C; c++) { const v = Math.exp(q[i * C + c]) * (1 - r) + Math.exp(q[j * C + c]) * r; sum[t * C + c] += v / got.length; o[t * C + c] = Math.log(v + 1e-12) } }
          return o;
        });
        for (let i = 0; i < sum.length; i++) sum[i] = Math.log(sum[i] + 1e-12);
        P[0] = { p: sum, C, at: Object.fromEntries(keep.map((c, i) => [c, i + 2])) }; P[1] = null;
      }
      const clear = ws => { let q = 0, n = 0; for (const w of ws) { q += (w.at ? w.at.q : -9) * w.k.length; n += w.k.length } return n ? q / n : -9 };
      // put each try's words on the voice, and say how well they fit what is heard there
      const fit = async tries => {
        for (const h of tries) { h.w = split(h.text); letters(h.w, LT) }
        await ready(tries.map(h => h.w));
        for (const h of tries) { const A = lay(P, h.w, Math.max(0, Math.round((h.a - 0.3) * 50)), Math.min(T, Math.round((h.b + 0.3) * 50))); h.w.forEach((w, i) => w.at = A[i]); h.q = clear(h.w) }
      };

      if (thai) { await thaiWay(given, LT[0]); await hearThai() }
      let heard = [], phr = [], deaf = false;
      if (!thai) try {
        let real_ = null;
        const ask = async (a, b, lang, among) => {
          let k = [quality, a, b, lang, among].join('|');
          // heard before without being told the language, and it was this one: same words
          if (!said.has(k) && lang && !among) { const f = [quality, a, b, null, undefined].join('|'); if (said.has(f) && said.get(f).lang === lang) k = f }
          if (!said.has(k)) { real_ = real_ || await openEar(xm, quality, say, (...a) => me === runId && report(...a)); said.set(k, await real_(a, b, lang, among)) }
          const h = { ...said.get(k) }; if (me === runId) report(null, 0, { heard: h.text }); return h;
        };
        const C = cuts(x), one = langs.length === 1 ? langs[0] : null, real = h => /\p{L}/u.test(h.text); let i = 0;
        if (langs.length < 2) for (const [a, b] of C) { say('words', i / C.length, { i: ++i, n: C.length }); const h = await ask(a, b, one); if (real(h)) heard.push(h) }
        await fit(heard);
        const sum = {}; for (const h of heard) sum[h.lang] = (sum[h.lang] || 0) + width(h.text) * (h.q > -3 ? 1 : 0.2);
        const allowed = l => !langs.length || langs.includes(l), main = Object.keys(sum).filter(l => l && allowed(l)).sort((a, b) => sum[b] - sum[a])[0] || langs[0];
        // more than one language in the song: long pieces blur them, so listen again phrase by phrase and let the writer pick among them
        const clearIn = {}; for (const h of heard) if (h.q > -5) for (const w of h.w) { const l = tongue(w.t, h.lang === 'th' || !LANG[h.lang] ? 'en' : h.lang); if (l) clearIn[l] = (clearIn[l] || 0) + w.k.length }
        const letterN = Object.values(clearIn).reduce((a, b) => a + b, 0);
        const latin = l => !['th', 'ja', 'ko', 'zh'].includes(l), found = Object.keys(clearIn).filter(l => LANG[l] && clearIn[l] >= Math.max(20, letterN * 0.08)), K = langs.length > 1 ? langs : !langs.length && found.length > 1 && found.some(l => !latin(l)) ? found : [];
        if (K.length) {
          const F = phrases(x); heard = []; let k = 0;
          // a stretch with two languages makes the letter model deaf to one of them, so it gets one phrase at a time too
          wins = []; let q = 0; const win = (a, b) => { a = Math.round(a * 50) * 320; b = Math.min(x.length, Math.round(b * 50) * 320); for (; b - a > 0; a += 24 * SR) wins.push([a, Math.min(b, a + 24 * SR), a, Math.min(b, a + 24 * SR)]) };
          for (const [a, b] of F) { if (a - q > 0.5) win(q, a); win(Math.max(a, q), b); q = Math.max(q, b) } if (x.length / SR - q > 0.5) win(q, x.length / SR); P[0] = P[1] = null;
          for (const [a, b] of F) { say('words', k / F.length, { i: ++k, n: F.length, phrases: true }); let h = await ask(a, b, null, K);
            if (real(h) && !K.includes(h.lang) && !latin(h.lang)) for (const l of K) { const g = await ask(a, b, l); if (g.lang === l && real(g)) { h = g; break } }
            if (real(h)) heard.push(h);
          }
          await fit(heard); phr = heard.slice();
        }
        // heard in a language the song is not in, or nothing like what is sung: try the song's own language(s) and keep what fits best
        if (!K.length && !one && main) for (let k = 0; k < heard.length; k++) {
          const h = heard[k]; if (allowed(h.lang) && (h.lang === main || h.q > -2)) continue;
          say('again', k / heard.length);
          const more = []; for (const l of new Set([main, ...langs])) if (l !== h.lang) { const g = await ask(h.a, h.b, l); if (real(g)) more.push(g) }
          await fit(more); heard[k] = [h, ...more].reduce((a, b) => b.q + (allowed(b.lang) ? 0.3 : 0) > a.q + (allowed(a.lang) ? 0.3 : 0) ? b : a);
        }
        // singing that got no words, such as the other language of a mixed song: listen to just that part again
        const loud = voiced(x), busy = new Uint8Array(loud.length);
        for (const h of heard) for (const w of h.w) if (w.at && w.at.q > -7) for (let t = Math.floor(w.at.s * 10) - 2; t < w.at.e * 10 + 3; t++) busy[t] = 1;
        const holes = []; for (let t = 0, a = -1, last = -1; t <= loud.length; t++) {
          if (t < loud.length && loud[t] && !busy[t]) { if (a < 0) a = t; last = t }
          else if (a >= 0 && (t === loud.length || busy[t] || t - last > 12)) { if (last - a >= 12) for (let p = a; p <= last; p += 200) holes.push([Math.max(0, p / 10 - 0.2), Math.min(loud.length, Math.min(last + 1, p + 200)) / 10 + 0.2]); a = -1 }
        }
        const extra = []; for (let k = 0; k < holes.length; k++) {
          say('again', k / holes.length, { i: k + 1, n: holes.length }); const [a, b] = holes[k], h = await ask(a, b, one, K.length ? K : null), g = [h];
          if (!K.length && !one && langs.length && !allowed(h.lang)) { g.length = 0; for (const l of langs) g.push(await ask(a, b, l)) }
          extra.push(g.filter(real));
        }
        await fit(extra.flat());
        for (const g of extra) if (g.length) { const h = g.reduce((a, b) => b.q > a.q ? b : a); if (h.q > AutoSync.sure && h.w.reduce((n, w) => n + w.k.length, 0) >= 8) { h.extra = true; heard.push(h) } }
        if (ear) { await ear.exit(); ear = null }
      } catch (e) { if (free || me !== runId) throw e; console.log('no second opinion', e); heard = []; deaf = true; if (ear) { const w = ear; ear = null; w.exit().catch(() => { }) } }
      if (free && !heard.length) throw new Error('ไม่ได้ยินเสียงร้องในเพลงนี้');
      let ears = []; if (!thai) { await ready(given); if (!free) ears = await hearMore() }
      if (AutoSync.peek) AutoSync.peek({ x, xm, P, T, heard, phr, given });
      say('place', 0);

      let out, spans, lost = [], odd = false; const ws = [];
      heard.sort((a, b) => a.a - b.a).forEach((h, k) => h.w.forEach((w, i) => {
        w.piece = k; if (!i) w.sp = true;
        if (w.at) { w.s = w.at.s; w.e = Math.max(w.at.e, w.s + 0.05); w.o = ws.length; ws.push(w) } else if (ws.length && !w.k.length && ws[ws.length - 1].piece === k) ws[ws.length - 1].t += (w.sp ? ' ' : '') + w.t;
      }));
      ws.sort((a, b) => a.s - b.s || a.o - b.o);
      if (free) {
        if (!ws.length) throw new Error('ไม่ได้ยินเสียงร้องในเพลงนี้');
        const L = breakUp(ws); out = L.map(l => joinW(l).replace(/[,、，]$/, '').trim());
        spans = L.map(l => ({ s: l[0].s, e: l[l.length - 1].e, low: mean(l, w => w.at.q) < AutoSync.doubt }));
      } else {
        const L = given.map(l => l.flatMap((w, i) => w.k.map(([m, c]) => [m, P[m].at[c], i])));
        kept.pairs = kept.pairs || pasted(x);
        const how = thai ? { gain: 4.5, floor: -7 } : { gain: english ? 4.5 : 5, floor: -8, hint: 15, heard: ws, words: given }, first = timed(sung(P, L, T, how));
        // place the lyrics again on each way of listening, and with stricter and looser rules. A line that lands elsewhere each time is a guess.
        const again = thai ? [...each4.map(p => [[{ ...P[0], p }, null], {}]), [P, { floor: -5.5 }], [P, { gain: 3.5 }], [P, { gain: 5.5, floor: -9 }]] : [...[{ floor: -6 }, { floor: -10 }, { gain: 4 }, { gain: 6 }, { hint: 0 }, { hint: 30 }].map(o => [P, o]), ...ears.map(p => [[P[0], { ...P[1], p }], {}])];
        for (const r of first) r.votes = 0;
        for (let i = 0; i < again.length; i++) { say('place', (i + 1) / (again.length + 1)); await new Promise(r => setTimeout(r)); const R = timed(sung(again[i][0], L, T, { ...how, ...again[i][1] })); for (const r of first) if (R.some(y => y.l === r.l && Math.abs(y.s - r.s) < 0.4)) r.votes++ }
        each4 = [];
        const rows = echo(first, kept.pairs, r => bare(lines[r.l]));
        if (!rows.length) throw new Error('ไม่ได้ยินเนื้อที่วางในเพลงนี้เลย เช็กว่าเป็นเนื้อของเพลงนี้ หรือลบเนื้อออกแล้วให้ระบบแกะเอง');
        // at least half of a line's words were also heard at that very time: no reason to doubt it
        const backed = r => { const g = given[r.l], s = r.w[0].s, e = r.w[r.w.length - 1].e, near = ws.filter(w => w.s > s - 0.6 && w.s < e + 0.6); let m = 0; g.forEach((w, i) => { if (r.at[i] && near.some(h => alike(bare(h.t), bare(w.t)) >= 0.8 && Math.abs(h.s - r.at[i].s) < 0.6)) m++ }); return m >= g.length / 2 };
        out = rows.map(r => lines[r.l]);
        spans = rows.map(r => ({ s: r.s, e: r.e, q: r.q, votes: r.votes, low: !(ws.length && backed(r)) && (r.votes <= (thai ? 3 : again.length * 2 / 3) || r.e - r.s < 0.3) }));
        // most lines land somewhere else each time, and the song itself does not back them up: probably another song's lyrics
        odd = first.length > 3 && first.reduce((n, r) => n + r.votes, 0) < first.length * again.length * 0.5 && spans.filter(s => s.low).length >= spans.length * 0.3;
        lost = lines.filter((l, i) => L[i].length && !rows.some(r => r.l === i));
      }
      return { lines: out, lost, deaf, odd, spans, duration: buf.duration, words: ws.map(({ t, sp, s, e, piece, at }) => ({ t, sp, s, e, piece, q: at.q })), heard: heard.map(({ a, b, lang, text, q, extra }) => ({ a, b, lang, text, q, extra })) };
    } finally { if (me === runId) stop() }
  }
  return { run, stop, have, LANG, EARS, patience: 25e3, wrong: 4, doubt: -6.5, sure: -3.5, _: { split, letters, lay, windows, sung, timed, pasted, echo, bare, alike, thaiWay, inEnglish } };
})();
