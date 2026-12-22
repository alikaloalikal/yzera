'use strict';
/*
  YZERA — kalıcı ayarlar (ayarlar.json, bu klasörde tutulur ve .gitignore'dadır).
  Öncelik sırası: ayarlar.json → ortam değişkeni → varsayılan.
  Alanlar: dil ('tr'|'en'), sehir, model, apiTaban, apiAnahtar
*/
const fs = require('fs');
const path = require('path');

const DOSYA = path.join(__dirname, 'ayarlar.json');
function dosyaOku() {
  try {
    const j = JSON.parse(fs.readFileSync(DOSYA, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

function oku() { return dosyaOku(); }

function guncelle(yama) {
  const y = { ...dosyaOku() };
  for (const [k, v] of Object.entries(yama || {})) {
    if (v === undefined || v === null) continue;
    y[k] = v;
  }
  fs.writeFileSync(DOSYA, JSON.stringify(y, null, 2), 'utf8');
  return oku();
}

const dil = () => (dosyaOku().dil === 'en' ? 'en' : 'tr');
const sehir = () => String(dosyaOku().sehir || '').trim() || process.env.YZERA_SEHIR || 'Konya';
const model = () => String(dosyaOku().model || '').trim() || process.env.YZERA_HIZLI_MODEL || 'deepseek-v4.1-flash';

function apiTaban() {
  const t = String(dosyaOku().apiTaban || '').trim();
  return (t || process.env.EVREN_LLM_BASE || process.env.ANTHROPIC_BASE_URL || 'https://evren-llmapi.ssyz.org.tr').replace(/\/+$/, '').replace(/\/v1$/, '');
}

const apiAnahtar = () => String(dosyaOku().apiAnahtar || '').trim();

function maskele(k) {
  if (!k) return '';
  return k.length <= 12 ? k.slice(0, 6) + '…' : k.slice(0, 10) + '…' + k.slice(-4);
}

// Ayarlar penceresindeki "Ekle" menüsünde hazır gelen modüller
const HAZIR_API = [
  { ad: 'NVIDIA_API_KEY', baslik: 'Görsel üretimi (NVIDIA FLUX)', aciklama: 'NVIDIA API anahtarı ile görsel üretir' },
  { ad: 'HF_TOKEN', baslik: 'Video (Hugging Face LTX)', aciklama: 'Hugging Face token ile görselden video üretir' },
];

function ekApi() {
  const a = dosyaOku().ekApi;
  return a && typeof a === 'object' ? a : {};
}

// yama: { AD: "deger" } — boş değer ilgili anahtarı siler
function ekApiGuncelle(yama, sil) {
  const mevcut = { ...ekApi() };
  for (const ad of (sil || [])) delete mevcut[ad];
  for (const [ad, v] of Object.entries(yama || {})) {
    const x = String(v == null ? '' : v).trim();
    if (x) mevcut[ad] = x; else delete mevcut[ad];
  }
  guncelle({ ekApi: mevcut });
  return mevcut;
}

module.exports = { DOSYA, HAZIR_API, oku, guncelle, dil, sehir, model, apiTaban, apiAnahtar, maskele, ekApi, ekApiGuncelle };
