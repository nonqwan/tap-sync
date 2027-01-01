# Tap Sync

โยนไฟล์เพลงเข้ามา แล้วได้ซับเนื้อเพลงพร้อมเวลาเป็นไฟล์ `.srt` ทุกอย่างทำงานในเบราว์เซอร์ เพลงไม่ถูกส่งออกจากเครื่อง

- ไม่ใส่อะไรเลย: ระบบแกะเนื้อจากเสียงร้องและใส่เวลาให้
- วางเนื้อเพลง: ระบบใช้คำตามที่วาง แล้วใส่เวลาให้
- บอกภาษาในเพลง: ช่วยเมื่อระบบเดาภาษาผิด

เปิดในคอม ครั้งแรกจะโหลดโมเดลประมาณ 2 GB แล้วเก็บไว้ในเบราว์เซอร์

## How it works

| Step | File | Model |
|---|---|---|
| Pull the singing out of the mix | `engine.js` | UVR_MDXNET_9482 (`m/split-*`) |
| Write down the lyrics | `autosync.js`, `lib/` | Qwen3-ASR, fetched from Hugging Face, run by [wllama](https://github.com/ngxson/wllama) |
| Time each letter, Thai | `engine.js` | wannaphong/wav2vec2-large-xlsr-53-th-cv8-newmm, shrunk (`m/thai-*`) |
| Time each letter, other languages | `engine.js` | Omnilingual-ASR 300M CTC, shrunk (`m/world-*`) |

`coi.js` adds the headers that let the page use several CPU cores on GitHub Pages.

To run it locally, serve this folder over http, for example `python3 -m http.server`.

Third-party parts keep their own licences: ONNX Runtime Web and wllama (MIT), Qwen3-ASR, Omnilingual-ASR and the Thai model (Apache-2.0).

`m/say-en.txt` (English words spelled the way they sound in Thai) is made from the CMU Pronouncing Dictionary; its licence is in `m/say-en-LICENSE.txt`.
