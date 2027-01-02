// Runs inside a Web Worker. Two jobs: pull the singing voice out of the mix, and turn voice into letter probabilities.
importScripts('ort.wasm.min.js');
ort.env.wasm.wasmPaths = new URL('.', self.location.href).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
let vocal = null, align = null;

// ---- FFT (radix 2, size 4096) ----
const N = 4096, H = 1024, D = 256, F = 2048, L = H * (D - 1);
const win = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
const cosT = new Float64Array(N / 2), sinT = new Float64Array(N / 2), rev = new Uint16Array(N);
for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / N); sinT[i] = Math.sin(2 * Math.PI * i / N) }
for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 12; b++) if (i >> b & 1) r |= 1 << (11 - b); rev[i] = r }
function fft(re, im, inverse) {
  for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t } }
  const sg = inverse ? 1 : -1;
  for (let len = 2; len <= N; len <<= 1) {
    const h = len >> 1, st = N / len;
    for (let i = 0; i < N; i += len) for (let k = 0; k < h; k++) {
      const c = cosT[k * st], s = sg * sinT[k * st], a = i + k, b = a + h;
      const xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
  if (inverse) for (let i = 0; i < N; i++) { re[i] /= N; im[i] /= N }
}

// One 5.9 s stereo block (44.1 kHz) in, the vocal part out. Left and right share one FFT.
async function separate(l, r) {
  const inp = new Float32Array(4 * F * D), re = new Float64Array(N), im = new Float64Array(N), half = N / 2;
  const at = i => i < 0 ? -i : i >= L ? 2 * L - 2 - i : i;
  for (let t = 0; t < D; t++) {
    for (let i = 0; i < N; i++) { const p = at(t * H + i - half); re[i] = l[p] * win[i]; im[i] = r[p] * win[i] }
    fft(re, im, false);
    for (let k = 0; k < F; k++) {
      const m = (N - k) % N;
      inp[k * D + t] = (re[k] + re[m]) / 2; inp[F * D + k * D + t] = (im[k] - im[m]) / 2;
      inp[2 * F * D + k * D + t] = (im[k] + im[m]) / 2; inp[3 * F * D + k * D + t] = (re[m] - re[k]) / 2;
    }
  }
  const o = await vocal.run({ input: new ort.Tensor('float32', inp, [1, 4, F, D]) }), y = o.output.data;
  const out = [new Float32Array(L), new Float32Array(L)], wt = new Float32Array(L);
  for (let t = 0; t < D; t++) {
    re.fill(0); im.fill(0);
    for (let k = 0; k < F; k++) {
      const a = y[k * D + t], b = k ? y[F * D + k * D + t] : 0, c = y[2 * F * D + k * D + t], d = k ? y[3 * F * D + k * D + t] : 0;
      re[k] = a - d; im[k] = b + c;
      if (k) { re[N - k] = a + d; im[N - k] = c - b }
    }
    fft(re, im, true);
    for (let i = 0; i < N; i++) { const p = t * H + i - half; if (p >= 0 && p < L) { out[0][p] += re[i] * win[i]; out[1][p] += im[i] * win[i]; wt[p] += win[i] * win[i] } }
  }
  for (let i = 0; i < L; i++) { const w = Math.max(wt[i], 1e-6); out[0][i] /= w; out[1][i] /= w }
  return out;
}

// 16 kHz voice in, log-probability per 20 ms frame out.
// `norm`: the letters that compete with each other (one language's alphabet). `cols`: the letters to hand back.
async function letters(x, cols, norm) {
  let m = 0; for (const v of x) m += v; m /= x.length;
  let s = 0; for (const v of x) s += (v - m) ** 2; s = Math.sqrt(s / x.length) + 1e-5;
  const z = Float32Array.from(x, v => (v - m) / s);
  const o = await align.run({ [align.inputNames[0]]: new ort.Tensor('float32', z, [1, z.length]) }), { data, dims } = o.logits, T = dims[1], V = dims[2], C = cols.length, K = norm.length;
  const out = new Float32Array(T * C);
  for (let t = 0; t < T; t++) {
    const r = t * V;
    let mx = -1e9; for (let c = 0; c < K; c++) { const v = data[r + norm[c]]; if (v > mx) mx = v }
    let q = 0; for (let c = 0; c < K; c++) q += Math.exp(data[r + norm[c]] - mx);
    q = Math.log(q) + mx; for (let c = 0; c < C; c++) out[t * C + c] = data[r + cols[c]] - q;
  }
  return out;
}

self.onmessage = async e => {
  const d = e.data;
  try {
    if (d.op === 'load') {
      const s = await ort.InferenceSession.create(new Uint8Array(d.model));
      if (d.name === 'vocal') vocal = s; else { if (align) await align.release(); align = s }
      postMessage({ id: d.id });
    } else if (d.op === 'free') { if (vocal) { await vocal.release(); vocal = null } postMessage({ id: d.id }) }
    else if (d.op === 'separate') { const [l, r] = await separate(d.l, d.r); postMessage({ id: d.id, l, r }, [l.buffer, r.buffer]) }
    else if (d.op === 'letters') { const p = await letters(d.x, d.cols, d.norm); postMessage({ id: d.id, p }, [p.buffer]) }
  } catch (err) { postMessage({ id: d.id, error: String(err && err.message || err) }) }
};
