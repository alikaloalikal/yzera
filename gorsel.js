'use strict';
/*
  YZERA — görsel üretimi.
  POST /api/gorsel  {istem}  → {ok, url}   (aynı istem tekrar gelirse diskten, yeniden üretmeden döner)
  GET  /gorsel/<ad>.jpg      → kayıtlı görsel
  Modeller: NVIDIA FLUX.2-klein-4B, olmazsa FLUX.1-schnell.
  Anahtar: NVIDIA_API_KEY ortam değişkeni; yoksa yzera klasöründeki ayarlar.env içindeki NVIDIA_API_KEY=... satırı.

  VİDEO (görselden hareketli):
  POST /api/video        {istem, gorselIstem, yeniden?} → {ok, id, durum: bekliyor|hazir|hata, url?, hata?}
  GET  /api/video/durum?id=<id>                         → aynı biçim
  GET  /video/<id>.mp4   → kayıtlı video (Range destekli)
  Sıra: önce NVIDIA Cosmos, olmazsa Hugging Face LTX (video_hf.py, gradio_client + HF_TOKEN).
  YZERA_VIDEO_SIRA=cosmos,hf  (tek biri yazılabilir: "hf")   YZERA_PYTHON=python   KARE=97
*/
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const ayarlar = require('./ayarlar');

const GEN = 'https://ai.api.nvidia.com/v1';
const MODELLER = [
  ['klein', GEN + '/genai/black-forest-labs/flux.2-klein-4b'],
  ['flux1', GEN + '/genai/black-forest-labs/flux.1-schnell'],
];
const ZAMAN_MS = (Number(process.env.YZERA_GORSEL_ZAMAN) || 60) * 1000;
const ISTEM_SINIR = 700;
const surer = new Map(); // ad → devam eden üretim (aynı istem iki kez üretilmesin)

function envOku(dizin, ad) {
  let k = (process.env[ad] || '').trim();
  if (!k) { try { const e = ayarlar.ekApi()[ad]; if (e) k = String(e).trim(); } catch {} }
  if (k) return k;
  try {
    const m = fs.readFileSync(path.join(dizin, 'ayarlar.env'), 'utf8').match(new RegExp('^\\s*' + ad + '\\s*=\\s*"?([^"\\r\\n]+)"?', 'm'));
    if (m) k = m[1].trim();
  } catch {}
  return k;
}
const anahtarOku = (dizin) => envOku(dizin, 'NVIDIA_API_KEY');
const istemTemiz = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, ISTEM_SINIR);
const adOlustur = (istem) => crypto.createHash('sha1').update(istem.toLowerCase()).digest('hex').slice(0, 16);

async function modelDene(url, istem, anahtar) {
  const bas = { Authorization: 'Bearer ' + anahtar, Accept: 'application/json', 'Content-Type': 'application/json' };
  let y = await fetch(url, {
    method: 'POST',
    headers: bas,
    body: JSON.stringify({ prompt: istem, width: 1024, height: 1024, steps: 4 }),
    signal: AbortSignal.timeout(ZAMAN_MS),
  });
  // Bazı uçlar 202 + NVCF-REQID döner: iş bitene kadar durum sorgulanır.
  const bitis = Date.now() + ZAMAN_MS;
  while (y.status === 202 && y.headers.get('nvcf-reqid') && Date.now() < bitis) {
    await new Promise((r) => setTimeout(r, 2000));
    y = await fetch(GEN + '/status/' + y.headers.get('nvcf-reqid'), { headers: bas, signal: AbortSignal.timeout(30000) });
  }
  const metin = await y.text();
  if (!y.ok) throw new Error('HTTP ' + y.status + ' ' + metin.slice(0, 200));
  const d = JSON.parse(metin);
  const a0 = (d.artifacts || [{}])[0] || {};
  const b64 = a0.base64 || d.image;
  const son = String(a0.finishReason || a0.finish_reason || '');
  if (son && !['SUCCESS', 'STOP'].includes(son.toUpperCase())) throw new Error('içerik filtresi (' + son + ')');
  if (!b64) throw new Error('yanıtta resim yok');
  const tampon = Buffer.from(b64, 'base64');
  if (tampon.length < 5000) throw new Error('boş/çok küçük resim');
  return tampon;
}

async function uret(istem, dosya, dizin, logla) {
  const anahtar = anahtarOku(dizin);
  if (!anahtar) throw new Error('NVIDIA_API_KEY bulunamadı (ortam değişkeni veya yzera/ayarlar.env)');
  let sonHata;
  for (const [ad, url] of MODELLER) {
    try {
      const t = await modelDene(url, istem, anahtar);
      fs.writeFileSync(dosya, t);
      logla(`görsel üretildi (${ad}): ${path.basename(dosya)} ${t.length} bayt`);
      return;
    } catch (e) {
      sonHata = e;
      logla(`görsel hatası (${ad}): ${e && e.message ? e.message : e}`);
    }
  }
  throw sonHata || new Error('görsel üretilemedi');
}

// true dönerse istek burada karşılanmıştır.
async function gorselIstegi(req, res, url, c) {
  const klasor = path.join(c.dizin, 'gorseller');

  if (req.method === 'GET' && /^\/gorsel\/[a-f0-9]{16}\.jpg$/.test(url.pathname)) {
    const dosya = path.join(klasor, path.basename(url.pathname));
    try {
      const t = fs.readFileSync(dosya);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': t.length, 'Cache-Control': 'private, max-age=31536000' });
      res.end(t);
    } catch {
      res.writeHead(404);
      res.end();
    }
    return true;
  }

  if (req.method === 'POST' && url.pathname === '/api/gorsel') {
    if (!c.yetkili(req)) { c.cevapJson(res, 403, { hata: 'Yetkisiz istek' }); return true; }
    let v;
    try { v = await c.govdeOku(req, 20000); } catch (e) { c.cevapJson(res, 400, { hata: e.message }); return true; }
    const istem = istemTemiz(v.istem);
    if (!istem) { c.cevapJson(res, 400, { hata: 'Boş istem' }); return true; }
    try {
      const { ad } = await gorselHazir(istem, c);
      c.cevapJson(res, 200, { ok: true, url: '/gorsel/' + ad + '.jpg' });
    } catch (e) {
      c.cevapJson(res, 502, { hata: 'Görsel üretilemedi: ' + (e && e.message ? e.message : e) });
    }
    return true;
  }
  return false;
}


// ---------------------------------------------------------------- görsel (ortak) ----
async function gorselHazir(istem, c) {
  const ad = adOlustur(istem);
  const klasor = path.join(c.dizin, 'gorseller');
  const dosya = path.join(klasor, ad + '.jpg');
  if (!fs.existsSync(dosya)) {
    fs.mkdirSync(klasor, { recursive: true });
    if (!surer.has(ad)) surer.set(ad, uret(istem, dosya, c.dizin, c.logla).finally(() => surer.delete(ad)));
    await surer.get(ad);
  }
  return { ad, dosya };
}

// ---------------------------------------------------------------- video ----
const COSMOS = GEN + '/cosmos/nvidia/cosmos3-nano';
const VIDEO_ZAMAN_MS = 15 * 60 * 1000;
const isler = new Map(); // id → {durum, hata, kaynak, bas}
let cosmosYok = false;   // 404 gelirse süreç boyunca bir daha denenmez
let kuyruk = Promise.resolve(); // aynı anda tek video işi

async function cosmosVideo(jpg, istem, cikti, dizin) {
  const anahtar = anahtarOku(dizin);
  if (!anahtar) throw new Error('NVIDIA_API_KEY yok');
  const bas = { Authorization: 'Bearer ' + anahtar, Accept: 'application/json', 'Content-Type': 'application/json' };
  const govde = {
    model_mode: 'image2video',
    input_reference: 'data:image/jpeg;base64,' + fs.readFileSync(jpg).toString('base64'),
    resolution: '480_1_1',
    num_frames: Number(process.env.KARE) || 97,
    num_inference_steps: 35,
    fps: 24,
    seed: Math.floor(Math.random() * 1e6),
    prompt: istem + ' Keep the scene, the people and the style exactly as in the image.',
  };
  for (let deneme = 0; deneme < 5; deneme++) {
    let y = await fetch(COSMOS, { method: 'POST', headers: bas, body: JSON.stringify(govde), signal: AbortSignal.timeout(VIDEO_ZAMAN_MS) });
    const bitis = Date.now() + VIDEO_ZAMAN_MS;
    while (y.status === 202 && y.headers.get('nvcf-reqid') && Date.now() < bitis) {
      await new Promise((r) => setTimeout(r, 3000));
      y = await fetch(GEN + '/status/' + y.headers.get('nvcf-reqid'), { headers: bas, signal: AbortSignal.timeout(30000) });
    }
    const t = await y.text();
    if (y.status === 404) { cosmosYok = true; throw new Error('bu hesapta yok (404)'); }
    if (y.status === 422) { // kabul edilmeyen alanı çıkarıp yeniden dene
      const m = t.match(/"loc":\s*\[\s*"body",\s*"(\w+)"/);
      if (m && m[1] in govde) { delete govde[m[1]]; continue; }
    }
    if (!y.ok) throw new Error('HTTP ' + y.status + ' ' + t.slice(0, 200).replace(/\s+/g, ' '));
    const j = JSON.parse(t);
    if (!j.b64_video) throw new Error('yanıtta b64_video yok');
    fs.writeFileSync(cikti, Buffer.from(j.b64_video, 'base64'));
    return;
  }
  throw new Error('istek kabul edilmedi');
}

function hfVideo(jpg, istem, cikti, c) {
  const python = process.env.YZERA_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  for (const a of ['HF_TOKEN', 'HF_SPACE', 'HF_SURE', 'HF_BOYUT']) {
    const v = envOku(c.dizin, a);
    if (v) env[a] = v;
  }
  return new Promise((ok, hata) => {
    execFile(python, ['-u', path.join(__dirname, 'video_hf.py'), jpg, cikti, istem], { env, timeout: VIDEO_ZAMAN_MS + 60000, maxBuffer: 4 * 1024 * 1024 }, (err, out, errout) => {
      if (!err && fs.existsSync(cikti)) return ok();
      const son = String((out || '') + '\n' + (errout || '')).trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
      hata(new Error((son || (err && err.message) || 'bilinmeyen hata').slice(0, 300)));
    });
  });
}

function donustur(ham, mp4, logla) { // H.264'e çevir; ffmpeg yoksa/olmazsa ham dosya olduğu gibi kullanılır
  return new Promise((ok) => {
    execFile('ffmpeg', ['-y', '-loglevel', 'error', '-i', ham, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { timeout: 180000 }, (err) => {
      if (err) {
        logla('ffmpeg çevirmesi olmadı, ham dosya kullanılıyor: ' + (err.message || err).toString().slice(0, 120));
        try { fs.copyFileSync(ham, mp4); } catch {}
      }
      ok();
    });
  });
}

async function videoIsi(id, istem, gorselIstem, c) {
  const is = isler.get(id);
  const sira = (process.env.YZERA_VIDEO_SIRA || 'cosmos,hf').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const hatalar = [];
  try {
    const { dosya: jpg } = await gorselHazir(gorselIstem, c);
    const klasor = path.join(c.dizin, 'videolar');
    fs.mkdirSync(klasor, { recursive: true });
    const ham = path.join(klasor, id + '.ham');
    const gecici = path.join(klasor, id + '.tmp.mp4');
    const mp4 = path.join(klasor, id + '.mp4');
    for (const k of sira) {
      try {
        if (k === 'cosmos') {
          if (cosmosYok) { hatalar.push('Cosmos: bu hesapta yok'); continue; }
          is.kaynak = 'cosmos';
          await cosmosVideo(jpg, istem, ham, c.dizin);
        } else if (k === 'hf') {
          is.kaynak = 'hf';
          await hfVideo(jpg, istem, ham, c);
        } else continue;
        await donustur(ham, gecici, c.logla);
        try { fs.unlinkSync(ham); } catch {}
        if (!fs.existsSync(gecici)) throw new Error('video dosyası oluşmadı');
        fs.renameSync(gecici, mp4);
        is.durum = 'hazir';
        c.logla(`video üretildi (${k}): ${id}.mp4 ${fs.statSync(mp4).size} bayt, ${Math.round((Date.now() - is.bas) / 1000)} sn`);
        return;
      } catch (e) {
        hatalar.push((k === 'cosmos' ? 'Cosmos' : k === 'hf' ? 'HF' : k) + ': ' + String(e && e.message ? e.message : e));
        c.logla('video hatası (' + k + '): ' + hatalar[hatalar.length - 1]);
      }
    }
    throw new Error(hatalar.join(' | ') || 'video üretilemedi');
  } catch (e) {
    is.durum = 'hata';
    is.hata = String(e && e.message ? e.message : e).slice(0, 500);
  }
}

function videoDurum(id, c) {
  if (fs.existsSync(path.join(c.dizin, 'videolar', id + '.mp4'))) return { ok: true, id, durum: 'hazir', url: '/video/' + id + '.mp4' };
  const is = isler.get(id);
  if (!is) return { ok: true, id, durum: 'yok', hata: 'İş bulunamadı (sunucu yeniden başlamış olabilir)' };
  return { ok: true, id, durum: is.durum, kaynak: is.kaynak, hata: is.hata };
}

function videoServis(req, res, dosya) {
  let st;
  try { st = fs.statSync(dosya); } catch { res.writeHead(404); res.end(); return; }
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  const bas = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=31536000' };
  if (r && (r[1] || r[2])) {
    let a = r[1] ? Number(r[1]) : Math.max(0, st.size - Number(r[2]));
    let b = r[1] && r[2] ? Math.min(Number(r[2]), st.size - 1) : st.size - 1;
    if (a > b || a >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); res.end(); return; }
    res.writeHead(206, { ...bas, 'Content-Range': `bytes ${a}-${b}/${st.size}`, 'Content-Length': b - a + 1 });
    fs.createReadStream(dosya, { start: a, end: b }).pipe(res);
  } else {
    res.writeHead(200, { ...bas, 'Content-Length': st.size });
    fs.createReadStream(dosya).pipe(res);
  }
}

async function videoIstegi(req, res, url, c) {
  if (req.method === 'GET' && /^\/video\/[a-f0-9]{16}\.mp4$/.test(url.pathname)) {
    videoServis(req, res, path.join(c.dizin, 'videolar', path.basename(url.pathname)));
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/api/video/durum') {
    if (!c.yetkili(req)) { c.cevapJson(res, 403, { hata: 'Yetkisiz istek' }); return true; }
    const id = url.searchParams.get('id') || '';
    if (!/^[a-f0-9]{16}$/.test(id)) { c.cevapJson(res, 400, { hata: 'Geçersiz id' }); return true; }
    c.cevapJson(res, 200, videoDurum(id, c));
    return true;
  }
  if (req.method === 'POST' && url.pathname === '/api/video') {
    if (!c.yetkili(req)) { c.cevapJson(res, 403, { hata: 'Yetkisiz istek' }); return true; }
    let v;
    try { v = await c.govdeOku(req, 20000); } catch (e) { c.cevapJson(res, 400, { hata: e.message }); return true; }
    const istem = istemTemiz(v.istem);
    const gorselIstem = istemTemiz(v.gorselIstem);
    if (!istem || !gorselIstem) { c.cevapJson(res, 400, { hata: 'Video için hem hareket tarifi hem kaynak görsel istemi gerekli' }); return true; }
    const id = adOlustur(adOlustur(gorselIstem) + '|' + istem);
    const var_ = videoDurum(id, c);
    if (var_.durum === 'hazir') { c.cevapJson(res, 200, var_); return true; }
    const is = isler.get(id);
    if (is && (is.durum === 'bekliyor' || (is.durum === 'hata' && !v.yeniden))) { c.cevapJson(res, 200, videoDurum(id, c)); return true; }
    isler.set(id, { durum: 'bekliyor', bas: Date.now() });
    kuyruk = kuyruk.then(() => videoIsi(id, istem, gorselIstem, c)).catch(() => {});
    c.cevapJson(res, 200, { ok: true, id, durum: 'bekliyor' });
    return true;
  }
  return false;
}

// true dönerse istek burada karşılanmıştır (görsel + video).
async function hepsi(req, res, url, c) {
  return (await gorselIstegi(req, res, url, c)) || (await videoIstegi(req, res, url, c));
}

module.exports = { gorselIstegi: hepsi };
