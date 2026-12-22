'use strict';
/*
  evren_llm.js — YZERA için EVREN LLM API istemcisi (OpenAI uyumlu)
  Uç nokta : https://evren-llmapi.ssyz.org.tr/v1/chat/completions
  Anahtar  : EVREN_LLM_API_KEY ortam değişkeni ya da bu klasördeki .evren_api_key dosyası
             (dosyada "evren_llm_" ile başlayan ilk satır kullanılır; # yorumları atlanır)
  Özellikler: düşünmeyi kapatma (thinking:false), reasoning_effort, akış (SSE), keep-alive satırlarını
              atlama, hata/zaman aşımında sıradaki modele yedek geçiş, kota ve model listesi okuma.

  Kullanım (modül):
    const { sohbet, modeller, kota } = require('./evren_llm');
    const r = await sohbet('Merhaba', { model: 'deepseek-v4.1-flash' });
    r.metin, r.dusunme, r.model, r.kullanim, r.sureMs, r.ilkYanitMs

  Kullanım (komut satırı):
    node evren_llm.js "Sorunuz" [--model=deepseek-v4.1-flash] [--thinking] [--akis] [--max=2048]
*/

const fs = require('fs');
const path = require('path');
const ayarlar = require('./ayarlar');

function tabanOku() {
  const t = ayarlar.apiTaban();
  return /\/v1$/.test(t) ? t : t + '/v1';
}
const ANAHTAR_DOSYA = path.join(__dirname, '.evren_api_key');

// Kısa model adları → API kimlikleri
const MODELLER = {
  auto: 'auto',
  deepseek: 'deepseek-v4.1-flash',
  qwen: 'qwen3.8-flash-next',
  gemma: 'gemma-4-31b',
  vl: 'qwen3-vl-30b',
  glm: 'glm-5.3',
};

// Varsayılan model zincirleri: ilk model yanıt vermezse (429/503/ağ hatası/zaman aşımı) sıradakine geçilir.
const ZINCIRLER = {
  hizli: ['deepseek-v4.1-flash', 'gemma-4-31b', 'qwen3-vl-30b'],
  guclu: ['deepseek-v4.1-flash', 'gemma-4-31b', 'qwen3-vl-30b'],
  gorsel: ['qwen3-vl-30b', 'gemma-4-31b', 'deepseek-v4.1-flash'],
  sohbet: ['qwen3-vl-30b', 'deepseek-v4.1-flash'],
};

function anahtarOku() {
  const a = ayarlar.apiAnahtar();
  if (a) return a;
  if (process.env.EVREN_LLM_API_KEY) return process.env.EVREN_LLM_API_KEY.trim();
  try {
    const satirlar = fs.readFileSync(ANAHTAR_DOSYA, 'utf8').split(/\r?\n/);
    const s = satirlar.map((x) => x.trim()).find((x) => x && !x.startsWith('#') && x.startsWith('evren_llm_'));
    if (s) return s;
  } catch {}
  throw new Error('EVREN LLM API anahtarı bulunamadı (EVREN_LLM_API_KEY ya da ' + ANAHTAR_DOSYA + ')');
}

function basliklar(anahtar, json) {
  const h = { 'X-API-Key': anahtar, Accept: json ? 'application/json' : 'text/event-stream' };
  if (json) h['Content-Type'] = 'application/json; charset=utf-8';
  return h;
}

async function istekYap(anahtar, yol, secenekler) {
  const { yontem = 'GET', govde, akis = false, zamanAsimiMs = 120000 } = secenekler || {};
  return fetch(tabanOku() + yol, {
    method: yontem,
    headers: basliklar(anahtar, govde !== undefined),
    body: govde !== undefined ? JSON.stringify(govde) : undefined,
    signal: AbortSignal.timeout(zamanAsimiMs),
  });
}

function hataMetni(status, govde) {
  let kod = '', mesaj = govde.slice(0, 300);
  try {
    const j = JSON.parse(govde);
    if (j && j.error) {
      kod = j.error.code || j.error.type || '';
      mesaj = j.error.message || mesaj;
    }
  } catch {}
  if (kod === 'terms_not_accepted') mesaj = 'Kullanım şartları onaylanmamış (terms_not_accepted). Test Alanı sayfasından onaylayın.';
  if (status === 429) mesaj = 'Hız/kota sınırı (429): ' + mesaj;
  if (status === 503) mesaj = 'Model kapasitesi dolu (503): ' + mesaj;
  return `EVREN LLM HTTP ${status}${kod ? ' [' + kod + ']' : ''}: ${mesaj}`;
}

// Hata yedek modele geçmeye değer mi? (kapasite dolu, hız sınırı, sunucu hatası, ağ/zaman aşımı)
function yedeklenebilir(e) {
  const m = String(e && e.message ? e.message : e);
  return /HTTP (429|500|502|503|504)|kapasite|timeout|zaman aşımı|fetch failed|ECONN|ETIMEDOUT|socket/i.test(m);
}

function govdeHazirla(istem, sec) {
  const mesajlar = Array.isArray(istem)
    ? istem
    : [{ role: 'system', content: sec.sistem || 'Sen YZERA adlı Türkçe kişisel çalışma asistanısın. Kısa, net ve doğal Türkçe yanıt ver.' },
       { role: 'user', content: String(istem) }];
  const g = {
    model: sec.model || ZINCIRLER.guclu[0],
    messages: mesajlar,
    max_tokens: Number(sec.maxTokens) || 2048,
    stream: !!sec.akis,
  };
  if (sec.akis) g.stream_options = { include_usage: true };
  // Düşünme: varsayılan kapalı (hız için)
  g.thinking = sec.thinking === true;
  if (sec.thinking === true && sec.reasoningEffort) g.reasoning_effort = sec.reasoningEffort;
  if (typeof sec.sicaklik === 'number') g.temperature = sec.sicaklik;
  if (typeof sec.topP === 'number') g.top_p = sec.topP;
  if (sec.araclar) { g.tools = sec.araclar; if (sec.aracSecimi) g.tool_choice = sec.aracSecimi; }
  if (sec.yanitFormati) g.response_format = sec.yanitFormati;
  return g;
}

function akisOku(yanit, t0) {
  const okuyucu = yanit.body.getReader();
  const cozucu = new TextDecoder('utf-8');
  let tampon = '', metin = '', dusunme = '', model = '', kullanim = null, ilkYanitMs = null;
  const isle = (satir) => {
    if (!satir || satir.startsWith(':')) return; // keep-alive (10 sn'de bir ": ..." gelebilir)
    if (!satir.startsWith('data:')) return;
    const veri = satir.slice(5).trim();
    if (!veri || veri === '[DONE]') return;
    let j;
    try { j = JSON.parse(veri); } catch { return; }
    if (j.model) model = j.model;
    if (j.usage) kullanim = j.usage;
    const c = j.choices && j.choices[0];
    const d = c && c.delta;
    if (!d) return;
    const parcaD = d.reasoning_content || d.reasoning || '';
    const parcaM = typeof d.content === 'string' ? d.content : '';
    if (parcaD) dusunme += parcaD;
    if (parcaM) metin += parcaM;
    if (ilkYanitMs === null && (parcaD || parcaM)) ilkYanitMs = Math.round(performance.now() - t0);
  };
  return (async () => {
    for (;;) {
      const { value, done } = await okuyucu.read();
      if (done) break;
      tampon += cozucu.decode(value, { stream: true });
      let i;
      while ((i = tampon.indexOf('\n')) >= 0) {
        const satir = tampon.slice(0, i).replace(/\r$/, '');
        tampon = tampon.slice(i + 1);
        isle(satir);
      }
    }
    if (tampon.trim()) isle(tampon.trim());
    return { metin: metin.trim(), dusunme: dusunme.trim(), model, kullanim, ilkYanitMs: ilkYanitMs === null ? Math.round(performance.now() - t0) : ilkYanitMs };
  })();
}

/**
 * Sohbet tamamlama. Tek model ya da zincir dener.
 * @param {string|Array} istem  Kullanıcı mesajı (metin) ya da OpenAI biçimli messages dizisi
 * @param {object} sec  { model, zincir ('hizli'|'guclu'|'gorsel'|'sohbet'|dizi), thinking, reasoningEffort,
 *                        maxTokens, sicaklik, topP, akis, sistem, araclar, yanitFormati, zamanAsimiMs, denemeSayisi }
 */
async function sohbet(istem, sec = {}) {
  const anahtar = anahtarOku();
  let zincir;
  if (Array.isArray(sec.zincir)) zincir = sec.zincir;
  else if (sec.model) zincir = [MODELLER[sec.model] || sec.model];
  else zincir = (ZINCIRLER[sec.zincir || 'guclu'] || ZINCIRLER.guclu).slice();
  zincir = [...new Set(zincir)];
  const zamanAsimiMs = Number(sec.zamanAsimiMs) || 120000;
  const hatalar = [];
  const t0 = performance.now();
  for (const model of zincir) {
    const govde = govdeHazirla(istem, { ...sec, model });
    try {
      const y = await istekYap(anahtar, '/chat/completions', { yontem: 'POST', govde, zamanAsimiMs });
      if (!y.ok) {
        const hata = new Error(hataMetni(y.status, await y.text()));
        if (y.status === 429 || y.status === 500 || y.status === 502 || y.status === 503 || y.status === 504) hata.yedeklenebilir = true;
        throw hata;
      }
      let sonuc;
      if (sec.akis) {
        sonuc = await akisOku(y, t0);
      } else {
        const j = await y.json();
        const c = j.choices && j.choices[0];
        const m = (c && c.message) || {};
        sonuc = {
          metin: String(m.content || '').trim(),
          dusunme: String(m.reasoning_content || m.reasoning || '').trim(),
          model: j.model || model,
          kullanim: j.usage || null,
          ilkYanitMs: Math.round(performance.now() - t0),
        };
      }
      return { ...sonuc, istenenModel: model, sureMs: Math.round(performance.now() - t0), zincir, hatalar };
    } catch (e) {
      hatalar.push({ model, hata: String(e && e.message ? e.message : e) });
      const gec = e && (e.yedeklenebilir || yedeklenebilir(e));
      if (!gec || model === zincir[zincir.length - 1]) break;
    }
  }
  const son = hatalar[hatalar.length - 1];
  const err = new Error(son ? son.hata : 'EVREN LLM çağrısı başarısız');
  err.hatalar = hatalar;
  throw err;
}

async function modeller() {
  const y = await istekYap(anahtarOku(), '/models', { zamanAsimiMs: 15000 });
  if (!y.ok) throw new Error(hataMetni(y.status, await y.text()));
  const j = await y.json();
  return j.data || [];
}

async function kota() {
  const y = await istekYap(anahtarOku(), '/quota', { zamanAsimiMs: 15000 });
  if (!y.ok) throw new Error(hataMetni(y.status, await y.text()));
  return y.json();
}

module.exports = { sohbet, modeller, kota, anahtarOku, MODELLER, ZINCIRLER };

// ---- Komut satırı ---------------------------------------------------------
if (require.main === module) {
  const args = process.argv.slice(2);
  const bayrak = (ad) => args.includes('--' + ad);
  const deger = (ad, vars) => {
    const a = args.find((x) => x.startsWith('--' + ad + '='));
    return a ? a.slice(ad.length + 3) : vars;
  };
  const soru = args.filter((x) => !x.startsWith('--')).join(' ').trim();
  const islem = soru === 'modeller' ? 'modeller' : soru === 'kota' ? 'kota' : 'sohbet';
  (async () => {
    try {
      if (islem === 'modeller') {
        const ms = await modeller();
        console.log(ms.map((m) => m.id).join('\n'));
        return;
      }
      if (islem === 'kota') {
        console.log(JSON.stringify(await kota(), null, 1));
        return;
      }
      if (!soru) {
        console.log('Kullanım: node evren_llm.js "Sorunuz" [--model=deepseek-v4.1-flash] [--zincir=guclu] [--thinking] [--akis] [--max=2048]');
        return;
      }
      const r = await sohbet(soru, {
        model: deger('model'),
        zincir: deger('zincir'),
        thinking: bayrak('thinking'),
        reasoningEffort: deger('effort'),
        maxTokens: Number(deger('max')) || 2048,
        akis: bayrak('akis'),
      });
      console.log('model   : ' + r.model + (r.istenenModel !== r.model ? ' (istenen ' + r.istenenModel + ')' : ''));
      console.log('süre    : ' + r.sureMs + ' ms' + (r.akis ? ' · ilk çıktı ' + r.ilkYanitMs + ' ms' : ''));
      if (r.kullanim) console.log('token   : ' + JSON.stringify(r.kullanim.completion_tokens_details || '') + ' · giriş ' + r.kullanim.prompt_tokens + ' · çıkış ' + r.kullanim.completion_tokens + (r.kullanim.evren ? ' · kredi ' + r.kullanim.evren.credits_charged_cr : ''));
      if (r.hatalar && r.hatalar.length) console.log('hatalar : ' + r.hatalar.map((h) => h.model + ' → ' + h.hata).join(' | '));
      console.log('---');
      console.log(r.metin);
    } catch (e) {
      console.error('HATA: ' + (e && e.message ? e.message : e));
      process.exit(1);
    }
  })();
}
