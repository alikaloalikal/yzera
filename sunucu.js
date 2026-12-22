'use strict';
/*
  YZERA — yerel köprü sunucusu
  Sadece 127.0.0.1 üzerinde dinler; arayüz ile Claude Code arasında köprü kurar.
*/

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

// Windows konsolu Türkçe'de varsayılan olarak OEM 857 kullanır; PowerShell çıktısı bu yüzden ç/ğ/ş/ı harflerini bozuyordu.
// Sunucunun konsolunu UTF-8'e çeker; claude ve onun başlattığı PowerShell aynı konsolu devralır.
if (process.platform === 'win32') {
  try { spawnSync('cmd.exe', ['/d', '/c', 'chcp 65001>nul'], { stdio: 'ignore', windowsHide: true }); } catch {}
}
const { gorselIstegi } = require('./gorsel');
const { aracIslem } = require('./araclar');
const ayarlar = require('./ayarlar');
const { sohbet: evrenSohbet, modeller: evrenModeller } = require('./evren_llm');

const DIZIN = __dirname;
const PROJE = process.env.YZERA_PROJE || path.join(os.homedir(), 'yzera-proje');
const LOG = path.join(DIZIN, 'yzera.log');
const SOHBET_KLASOR = path.join(DIZIN, 'sohbetler');
const INDEKS_DOSYA = path.join(SOHBET_KLASOR, 'indeks.json');
const OTURUM_DOSYA = path.join(DIZIN, 'oturum.json'); // eski tek oturumlu sürümden geçiş için
const GECMIS_DOSYA = path.join(DIZIN, 'gecmis.json'); // eski tek oturumlu sürümden geçiş için
const GECMIS_SINIR = 300;
const VARSAYILAN_BASLIK = 'Yeni sohbet';
const PORT = Number(process.env.YZERA_PORT) || 7391;
const TOKEN = crypto.randomBytes(18).toString('hex');

// Arayüz (ve içindeki TOKEN) yalnızca bu kullanıcının ev klasöründeki giriş anahtarını bilene verilir.
const GIRIS_DOSYA = path.join(os.homedir(), '.yzera-giris');
function girisOku() {
  try {
    const k = fs.readFileSync(GIRIS_DOSYA, 'utf8').trim();
    if (/^[a-f0-9]{48}$/.test(k)) return k;
  } catch {}
  const k = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(GIRIS_DOSYA, k, { mode: 0o600 });
  return k;
}
const GIRIS = girisOku();

// API anahtarı içeren geçici Claude ayar dosyaları; iş bitince ve sunucu kapanırken silinir.
const ayarDosyalari = new Set();
function ayarDosyasiSil(d) {
  try { fs.unlinkSync(d); } catch {}
  ayarDosyalari.delete(d);
}
process.on('exit', () => { for (const d of [...ayarDosyalari]) ayarDosyasiSil(d); });

const CLAUDE =
  process.env.CLAUDE_EXE ||
  [
    path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    path.join(os.homedir(), '.local', 'bin', 'claude.exe'), // yerel (native) kurulum
  ].find((p) => fs.existsSync(p)) || 'claude.exe';

// Model zincirleri (EVREN LLM API). İlk model ilk yanıtı süre içinde vermezse sıradakine geçilir.
// Virgülle ayrılmış ortam değişkeniyle değiştirilebilir: YZERA_HIZLI_ZINCIR, YZERA_GUCLU_ZINCIR
const zincirOku = (ad, varsayilan) =>
  (process.env[ad] ? process.env[ad].split(',').map((x) => x.trim()).filter(Boolean) : varsayilan);
const HIZLI_ZINCIR = zincirOku('YZERA_HIZLI_ZINCIR', []);
// Ölçümde qwen3.8-flash-next araçlı yolda deepseek'ten hızlı çıkmadı (tur başına ~4,3 sn, deepseek ~3,4 sn); varsayılan deepseek.
// Denemek için: YZERA_GUCLU_ZINCIR=qwen3.8-flash-next,deepseek-v4.1-flash
let GUCLU_ZINCIR = zincirOku('YZERA_GUCLU_ZINCIR', [ayarlar.model()]);
// İlk yanıt (ilk token / ilk araç çağrısı) için beklenecek en fazla süre (sn)
// Alt ajan ve küçük arka plan işleri için model adları (EVREN Claude adlarını tanımaz).
// YZERA_ALT_AJAN_MODEL, YZERA_KUCUK_MODEL ile değiştirilebilir.
const ALT_AJAN_MODEL = process.env.YZERA_ALT_AJAN_MODEL || 'deepseek-v4.1-flash';
const KUCUK_MODEL = process.env.YZERA_KUCUK_MODEL || 'qwen3.8-flash-next';

// Ses: konuşmayı yazıya (ASR) ve yazıyı sese (TTS) çeviren EVREN modelleri.
// Okuma sesi YZERA_SES ile değiştirilebilir: deniz, ece, emre, kaan.
const ASR_MODEL = process.env.YZERA_ASR_MODEL || 'qwen3-asr-1.7b';
const TTS_MODEL = process.env.YZERA_TTS_MODEL || 'voxcpm2';
const SES_ADLARI = ['deniz', 'ece', 'emre', 'kaan'];
const SES_VARSAYILAN = SES_ADLARI.includes(process.env.YZERA_SES) ? process.env.YZERA_SES : 'deniz';

const ILK_YANIT_HIZLI_MS = (Number(process.env.YZERA_ILK_YANIT_HIZLI) || 10) * 1000;
const ILK_YANIT_GUCLU_MS = (Number(process.env.YZERA_ILK_YANIT_GUCLU) || 20) * 1000;

// ---- Otomatik kip seçimi -------------------------------------------------
// hizli   : araçsız, düşünme kapalı, hızlı model → anlık sohbet
// dusunme : araçsız, düşünme açık, güçlü model → zor soru/analiz/kod sohbeti
// arac    : tam yetki (dosya, komut, web) → iş yaptıran istekler
// Hızlı/düşünme kipinde model iş gerektiğini görürse ilk kelime olarak ARAC_GEREK yazar,
// sunucu bunu kullanıcıya göstermeden aynı mesajı araç kipinde baştan çalıştırır.
const DUSUNME_TOKEN = Number(process.env.YZERA_DUSUNME_TOKEN) || 6000;
const ARAC_ISARET = 'ARAC_GEREK';
// Araçlı yolda yalnızca gerekli araçlar yüklenir: ToolSearch/Agent/Task gibi araçların tanımı her turda token yer ve
// ekstra tur (ToolSearch) açıyordu. Süreç bu ayarla açılamazsa bir kez kısıtsız denenir ve bu oturum boyunca kısıtlama bırakılır.
// Kapatmak için YZERA_ARAC_KISITLI=0, listeyi değiştirmek için YZERA_ARAC_LISTESI="Bash,Read,..."
const ARAC_KISITLI = process.env.YZERA_ARAC_KISITLI !== '0';
const ARAC_LISTESI = process.env.YZERA_ARAC_LISTESI || 'Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch';
const ARAC_KAPALI = process.env.YZERA_ARAC_KAPALI ||
  'Task,Agent,ToolSearch,CronCreate,CronDelete,CronList,EnterWorktree,ExitWorktree,ListAgents,Monitor,NotebookEdit,ReportFindings,ScheduleWakeup,SendMessage,TaskStop,Workflow';
let kisitliBozuk = false;
// Açık Chrome'a erişim: arka plan süreci sunucuyla bir kez başlar ve bağlantıyı açık tutar; izin her mesajda sorulmaz.
// Gerekli: npm install -g chrome-devtools-mcp@1.14.0 ve chrome://inspect/#remote-debugging. Varsayılan kapalı; açmak için YZERA_CHROME=1.
const CHROME_BASLAT = 'chrome-devtools start --autoConnect --no-usage-statistics --no-performance-crux';
if (process.env.YZERA_CHROME === '1') {
  require('child_process').exec(CHROME_BASLAT, { windowsHide: true }, (e) => {
    if (e) console.error('Chrome bağlantısı başlatılamadı: ' + e.message);
  });
}
const HIZLI_EK =
  ' Bu modda araç yok. Dosya, klasör, komut, bilgisayar işlemi, web araması veya dosya değişikliği gerektiren bir iş istenirse ' +
  'başka HİÇBİR şey yazmadan yalnızca ' + ARAC_ISARET + ' yaz. Aksi halde hemen, kısa ve doğrudan yanıtla.';

const ARAC_ANAHTAR = [
  'chrome', 'sayfa', 'sekme', 'panel', 'site', 'ölç', 'yavaşlat', 'şişir',
  'dosya', 'klasör', 'klasor', 'masaüstü', 'masaustu', 'indirilenler', 'bilgisayar', 'powershell', 'terminal',
  'çalıştır', 'calistir', 'kurulum', 'kur ', 'indir', 'güncelleme', 'guncelleme', 'kayıt defteri', 'görev yöneticisi',
  'http://', 'https://', 'kontrol et', 'otobüs',
  'sunucuya', 'yükle', 'yukle', 'uygula', 'onayla',
  'oluştur', 'olustur', 'kaydet', 'sil ', 'taşı', 'kopyala', 'ara bul', 'bul ', 'tara ', 'düzelt', 'duzelt',
  // güncel bilgi gerektirenler: hızlı kipte önce "ARAC_GEREK" bekleyip vakit kaybetmesin
  'hava ', 'hava durumu', 'havası', 'dolar', 'euro', 'borsa', 'son dakika', 'haberler', 'maç sonu', 'kur ',
  'c:\\', 'd:\\', '.js', '.html', '.php', '.py', '.json', '.zip', '.rar', '.apk', '.ps1', '.bat', '.log',
];
const DUSUNME_ANAHTAR = [
  'karşılaştır', 'karsilastir', 'analiz', 'planla', 'tasarla', 'mimari', 'optimiz', 'algoritma', 'strateji',
  'adım adım', 'adim adim', 'detaylı', 'detayli', 'derinlemesine', 'hata ayıkla', 'neden çalışmıyor',
  'kod yaz', 'fonksiyon yaz', 'avantaj', 'dezavantaj', 'hangisi daha', 'mantığını', 'çöz',
  // neden / sebep arayan sorular
  'neden', 'nedeni', 'niçin', 'niye', 'sebebi', 'sebep', 'nasıl çalış', 'nasıl oluyor', 'ne demek',
  // sorun, hata, performans
  'sorun', 'hata', 'hatası', 'bug', 'debug', 'çalışmıyor', 'çalışmadı', 'olmuyor', 'olmadı', 'bozuldu',
  'çöküyor', 'çöktü', 'donuyor', 'takılıyor', 'yavaş', 'kasıyor', 'performans', 'optimize', 'bellek', 'sızıntı',
  'exception', 'stack trace', 'hata mesajı', 'kilitleniyor', 'çakışıyor', 'çelişki', 'tutarsız',
  // karar, öneri, değerlendirme
  'sence', 'öner', 'tavsiye', 'en iyi', 'en mantıklı', 'hangisi', 'ne yapmalı', 'ne yapmam', 'nasıl yaparım',
  'değerlendir', 'yorumla', 'incele', 'inceleme', 'açıkla', 'anlat', 'farkı ne', 'farkları', 'fark nedir',
  'karar ver', 'doğru mu', 'yanlış mı', 'mümkün mü', 'olur mu', 'eksik', 'risk', 'güvenlik', 'güvenli mi',
  // planlama ve büyük işler
  'plan', 'yol haritası', 'senaryo', 'sistem kur', 'baştan yaz', 'yeniden yaz', 'refactor', 'kapsamlı',
  'ayrıntılı', 'tamamen yeniden', 'entegre', 'otomasyon kur', 'mantık',
  // hesap ve mantık
  'hesapla', 'matematik', 'formül', 'ispat', 'olasılık', 'ihtimal',
];

// Araçlı turda eklenir: geçmişteki araçsız cevaplar taklit edilmesin.
const ARAC_EK =
  ' Bu turda tüm araçların AÇIK. Geçmişteki ' + ARAC_ISARET + ' yazıları ve "araçlar kapalı" ifadeleri eski araçsız turlara aittir; ' +
  'onları tekrarlama, ' + ARAC_ISARET + ' asla yazma, işi araçları kullanarak yap. ' +
  'Hız önemli: basit işleri mümkün olduğunca TEK komutta bitir (ör. tek Bash komutuyla hem say hem ayır), ' +
  'sonucu ayrıca doğrulamak için ek tur açma, çıktıyı doğrudan yanıtla.';

function kipSec(mesaj, ekVar) {
  const m = String(mesaj || '').toLocaleLowerCase('tr');
  // Elle zorlama: /hızlı  /düşün  /araç
  const on = m.match(/^\/(hizli|hızlı|dusun|düşün|arac|araç)(\s|$)/);
  if (on) return on[1].startsWith('h') ? 'hizli' : on[1].startsWith('d') ? 'dusunme' : 'arac';
  if (ekVar) return 'arac';
  if (/(^|\s)(aç|giriş|girişi)([\s.!?]|$)/.test(m)) return 'arac';
  if (ARAC_ANAHTAR.some((k) => m.includes(k))) return 'arac';
  if (m.length > 400 || DUSUNME_ANAHTAR.some((k) => m.includes(k))) return 'dusunme';
  return 'hizli';
}

// Araçlar açıkken de zor sorularda (analiz, karşılaştırma, hata ayıklama, uzun mesaj) düşünme açılır.
// Elle zorlama: /düşün → açık, /hızlı → kapalı.
function zorSoru(mesaj) {
  const m = String(mesaj || '').toLocaleLowerCase('tr');
  if (/^\/(dusun|düşün)(\s|$)/.test(m)) return true;
  if (/^\/(hizli|hızlı)(\s|$)/.test(m)) return false;
  return m.length > 400 || DUSUNME_ANAHTAR.some((k) => m.includes(k));
}

// Otomatik karar: kısa/uzun uçlar doğrudan, ortadakiler küçük modele sorulur (EVET/HAYIR, ~1 sn).
// Küçük model yanıt vermezse anahtar kelime listesine düşülür. YZERA_OTO_DUSUNME=0 ile kapatılır.
async function zorSoruOto(mesaj) {
  const m = String(mesaj || '').trim();
  if (/^\/(dusun|düşün|hizli|hızlı)(\s|$)/i.test(m)) return zorSoru(m);
  if (m.length > 400) return true;
  if (m.length < 20) return false;
  if (DUSUNME_ANAHTAR.some((k) => m.toLocaleLowerCase('tr').includes(k))) return true;
  if (process.env.YZERA_OTO_DUSUNME !== '1') return false; // varsayılan kapalı: küçük modele sorma gecikmesi yok (açmak için YZERA_OTO_DUSUNME=1)
  const ayar = evrenAyarlari();
  if (!ayar.anahtar) return false;
  try {
    const y = await fetch(ayar.taban.replace(/\/+$/, '') + '/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ayar.anahtar,
        Authorization: 'Bearer ' + ayar.anahtar,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: KUCUK_MODEL,
        max_tokens: 5,
        system:
          'Kullanıcı mesajının derin düşünme gerektirip gerektirmediğine karar ver. ' +
          'EVET: analiz, karşılaştırma, hata ayıklama, çok adımlı planlama, mantık veya matematik, mimari/tasarım kararı, karmaşık kod yazma. ' +
          'HAYIR: selamlama, basit bilgi sorusu, kısa komut, dosya açma/okuma/listeleme gibi basit işler. ' +
          'Yalnızca EVET veya HAYIR yaz.',
        messages: [{ role: 'user', content: m.slice(0, 1500) }],
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!y.ok) throw new Error('HTTP ' + y.status);
    const v = await y.json();
    const metin = (v.content || []).map((b) => (b && b.text) || '').join('').trim().toLocaleUpperCase('tr');
    const sonuc = metin.startsWith('EVET');
    logla(`otomatik düşünme kararı: ${sonuc ? 'açık' : 'kapalı'} (${metin.slice(0, 10)})`);
    return sonuc;
  } catch (e) {
    logla('düşünme kararı alınamadı, kapalı: ' + (e && e.message ? e.message : e));
    return false;
  }
}

// Görsel/video işaretleri: hem Claude Code yolunda (SISTEM_PROMPT) hem hızlı API yolunda (HIZLI_SISTEM) geçerli olmalı.
const GORSEL_KURALI = [
  'GÖRSEL: Kullanıcı bir şeyi görselleştirmeni, çizmeni veya "şunu görselle / şöyle yap" gibi görsel çağrıştıran bir iş istediğinde önce isteneni metinle yap, sonra görsel üretmeden yalnızca "Görsel de üreteyim mi?" diye sor ve yanıtın sonuna [[düğme: Görsel üret]] yaz. Kullanıcı onaylayınca ("üret", "evet", "uygula: Görsel üret") hiçbir araç çalıştırma; kısa bir cümle ve ayrı satırda [[görsel: ayrıntılı İngilizce görsel tarifi]] yaz (konu, stil, ışık, kompozisyon; en fazla 500 karakter, resim üstünde yazı olmasın). Kullanıcı doğrudan "görsel üret/çiz" derse sormadan işareti yaz.',
  'VİDEO: Kullanıcı bir görselin hareketli halini ("hareketlisini üret", "canlandır", "video yap") isterse araç çalıştırma; kısa bir cümle ve ayrı satırda [[video: yalnızca hareketi anlatan İngilizce tarif]] yaz (kamera hareketi, ortam hareketi, ışık; en fazla 300 karakter; sahneyi ve kişileri yeniden anlatma, yazı olmasın). Kaynak olarak sohbetteki son görsel kullanılır. Sohbette görsel yoksa aynı yanıtta önce [[görsel: ...]] sonra [[video: ...]] yaz. Yanıtta en fazla bir [[video: ...]] olsun; kullanıcı istemeden video işareti yazma ve video önerme.',
].join(' ');

const SISTEM_PROMPT = [
  'Bu arayüz YZERA adlı kişisel bir çalışma penceresidir.',
  'Kullanıcı Türkçe konuşuyor; her zaman kısa, net ve doğal Türkçe yanıt ver.',
  'Sakin, yardımcı ve doğrudan ol. Gereksiz giriş cümleleri kurma.',
  'Yanıtlarını Markdown ile biçimlendir; kod bloklarını dil etiketiyle yaz.',
  `Proje klasörü ${PROJE}. Bu klasördeki dosyalar üzerinde çalışabilirsin.`,
  'Kullanıcının bir şey yazmasına gerek bırakma: istenen işi hemen kendin yap. Seçim, onay veya bilgi gerekiyorsa soruyu kısa tut ve seçenekleri yanıtın en sonuna her biri ayrı satırda [[düğme: kısa etiket]] biçiminde yaz (en fazla 5, etiket 40 karakteri geçmesin).',
  'Yalnızca mevcut dosyaları değiştirmeden veya herhangi bir şeyi silmeden önce yapacaklarını kısa maddelerle yaz, sonuna [[düğme: Onayla ve uygula]] ekle ve dur; kullanıcı butona basınca uygula.',
  GORSEL_KURALI,
].join(' ');

// Her sohbetin kendi görevi vardır: sohbet id → çalışan claude süreci (veya hızlı yol denetçisi).
// Sohbetler arasında geçmek görevleri durdurmaz; yalnızca durdur/sil/kapat durdurur.
const aktifler = new Map();
const gorevKayitlari = new Set(); // eşzamanlı görevleri izler (kota farkı ölçümü için)
let indeks = { aktif: null, liste: [] };
indeksYukle();
try { fs.mkdirSync(PROJE, { recursive: true }); } catch (e) { logla('proje klasörü açılamadı: ' + e.message); }

// Log şişmesin: 512 KB'ı geçince yzera.log, yzera.log.eski olur (öncekini ezer) ve yeni dosya başlar.
// Toplam en fazla ~1 MB yer tutar. Kontrol sunucu açılırken ve her 50 satırda bir yapılır.
const LOG_MAX = 512 * 1024;
let logSayac = 0;
function logKirp() {
  try {
    if (fs.statSync(LOG).size > LOG_MAX) fs.renameSync(LOG, LOG + '.eski');
  } catch {} // dosya başka programda açıksa bu tur atlanır, sonraki kontrolde yeniden denenir
}
function logla(mesaj) {
  try {
    if (++logSayac % 50 === 1) logKirp();
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${mesaj}\n`);
  } catch {}
}

function jsonOku(dosya, varsayilan) {
  try {
    return JSON.parse(fs.readFileSync(dosya, 'utf8'));
  } catch {
    return varsayilan;
  }
}

// Yazma yarıda kesilirse dosya bozulmasın diye önce geçici dosyaya yazılır.
function guvenliYaz(dosya, nesne) {
  fs.mkdirSync(path.dirname(dosya), { recursive: true }); // klasör sonradan silinmişse yeniden aç
  const gecici = dosya + '.tmp';
  fs.writeFileSync(gecici, JSON.stringify(nesne), 'utf8');
  fs.renameSync(gecici, dosya);
}

function idGecerli(id) {
  return typeof id === 'string' && /^[a-f0-9]{12}$/.test(id);
}

function kayitBul(id) {
  return idGecerli(id) ? indeks.liste.find((k) => k.id === id) || null : null;
}

function sohbetDosyasi(id) {
  return path.join(SOHBET_KLASOR, id + '.json');
}

function sohbetOku(id) {
  const d = jsonOku(sohbetDosyasi(id), null);
  return {
    oturum: d && typeof d.oturum === 'string' ? d.oturum : null,
    gecmis: d && Array.isArray(d.gecmis) ? d.gecmis : [],
    tokenSon: d && d.tokenSon && typeof d.tokenSon === 'object' ? d.tokenSon : null,
  };
}

function sohbetYaz(id, d) {
  guvenliYaz(sohbetDosyasi(id), d);
}

function indeksKaydet() {
  try {
    guvenliYaz(INDEKS_DOSYA, indeks);
  } catch (e) {
    logla('sohbet listesi kaydedilemedi: ' + e.message);
  }
}

function baslikUret(metin) {
  const t = String(metin || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'Ekli dosyalar';
  return t.length > 44 ? t.slice(0, 44).trimEnd() + '…' : t;
}

function sohbetOlustur(baslik) {
  const id = crypto.randomBytes(6).toString('hex');
  const simdi = new Date().toISOString();
  indeks.liste.push({ id, baslik: baslik || VARSAYILAN_BASLIK, olusturma: simdi, guncelleme: simdi, mesaj: 0 });
  sohbetYaz(id, { oturum: null, gecmis: [] });
  return id;
}

function enYeniId() {
  const sirali = [...indeks.liste].sort((a, b) => String(b.guncelleme).localeCompare(String(a.guncelleme)));
  return sirali.length ? sirali[0].id : null;
}

function indeksYukle() {
  try {
    fs.mkdirSync(SOHBET_KLASOR, { recursive: true });
  } catch (e) {
    logla('sohbetler klasörü açılamadı: ' + e.message);
  }

  const d = jsonOku(INDEKS_DOSYA, null);
  if (d && Array.isArray(d.liste)) {
    indeks = { aktif: d.aktif, liste: d.liste.filter((k) => k && idGecerli(k.id)) };
  } else {
    // İlk açılış: eski tek oturumlu sürümün oturum/geçmiş dosyalarını ilk sohbet olarak al.
    const eskiOturum = jsonOku(OTURUM_DOSYA, {}).oturum;
    const eskiGecmis = jsonOku(GECMIS_DOSYA, []);
    const gecmis = Array.isArray(eskiGecmis) ? eskiGecmis : [];
    if (typeof eskiOturum === 'string' || gecmis.length) {
      const id = sohbetOlustur('Önceki sohbet');
      sohbetYaz(id, { oturum: typeof eskiOturum === 'string' ? eskiOturum : null, gecmis });
      const k = kayitBul(id);
      k.mesaj = gecmis.length;
      const ilk = gecmis.find((x) => x && x.rol === 'kullanici');
      if (ilk && ilk.metin) k.baslik = baslikUret(ilk.metin);
      const son = gecmis[gecmis.length - 1];
      if (son && son.zaman) k.guncelleme = son.zaman;
      indeks.aktif = id;
    }
  }

  if (!indeks.liste.length) indeks.aktif = sohbetOlustur();
  if (!kayitBul(indeks.aktif)) indeks.aktif = enYeniId();
  indeksKaydet();
}

function oturumKaydet(id, oturumId) {
  if (!kayitBul(id)) return;
  try {
    const d = sohbetOku(id);
    d.oturum = oturumId;
    sohbetYaz(id, d);
  } catch (e) {
    logla('oturum kaydedilemedi: ' + e.message);
  }
}

function gecmisEkle(id, kayit) {
  const k = kayitBul(id);
  if (!k) return; // sohbet silinmişse yeniden oluşturma
  try {
    const d = sohbetOku(id);
    const simdi = new Date().toISOString();
    d.gecmis.push({ ...kayit, zaman: simdi });
    d.gecmis = d.gecmis.slice(-GECMIS_SINIR);
    sohbetYaz(id, d);
    k.guncelleme = simdi;
    k.mesaj = d.gecmis.length;
    if (kayit.rol === 'kullanici' && k.baslik === VARSAYILAN_BASLIK) k.baslik = baslikUret(kayit.metin);
    indeksKaydet();
  } catch (e) {
    logla('geçmiş yazılamadı: ' + e.message);
  }
}

function gorevDurdur(id) {
  const p = aktifler.get(id);
  if (!p) return false;
  aktifler.delete(id); // önce silinir: süreç kapanınca "kullanıcı durdurdu" olarak anlaşılır
  surecOldur(p);
  return true;
}

function hepsiniDurdur() {
  for (const id of [...aktifler.keys()]) gorevDurdur(id);
}

function kayitSil(id, nesne) {
  if (aktifler.get(id) === nesne) aktifler.delete(id);
}

function gorevDurdurNesne(id, nesne) {
  kayitSil(id, nesne);
  surecOldur(nesne);
}

function yeniSohbet() {
  // Çalışan görevler durdurulmaz; yeni sohbet yanlarında açılır.
  // Zaten boş bir sohbet varsa yenisini açmak yerine onu kullan; liste boş sohbetle dolmasın.
  const bos = indeks.liste.find((k) => k.mesaj === 0);
  indeks.aktif = bos ? bos.id : sohbetOlustur();
  indeksKaydet();
  return indeks.aktif;
}

function cevapJson(res, kod, nesne) {
  const govde = JSON.stringify(nesne);
  res.writeHead(kod, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(govde),
    'Cache-Control': 'no-store',
  });
  res.end(govde);
}

function govdeOku(req, sinir = 200000) {
  return new Promise((tamam, hata) => {
    let veri = '';
    let uzunluk = 0;
    req.on('data', (parca) => {
      uzunluk += parca.length;
      if (uzunluk > sinir) {
        req.destroy();
        return hata(new Error('İstek çok büyük'));
      }
      veri += parca;
    });
    req.on('end', () => {
      if (!veri) return tamam({});
      try {
        tamam(JSON.parse(veri));
      } catch (e) {
        hata(new Error('Geçersiz JSON'));
      }
    });
    req.on('error', hata);
  });
}

function govdeOkuHam(req, sinir = 50 * 1024 * 1024) {
  return new Promise((tamam, hata) => {
    const parcalar = [];
    let uzunluk = 0;
    req.on('data', (parca) => {
      uzunluk += parca.length;
      if (uzunluk > sinir) {
        req.destroy();
        return hata(new Error('Dosya çok büyük (en fazla 50 MB)'));
      }
      parcalar.push(parca);
    });
    req.on('end', () => tamam(Buffer.concat(parcalar)));
    req.on('error', hata);
  });
}

function yetkili(req) {
  return req.headers['x-yzera'] === TOKEN;
}

function dosyaAdi(p) {
  if (!p) return '';
  return String(p).split(/[\\/]/).pop();
}

// Mesajda adı geçen scriptin yolunu bulur; model diskte arama yapmadan doğrudan okusun.
// Araç çıktısından kısa durum satırı: KAPATILDI/KAPATILAMADI/HATA gibi satırlar varsa onları, yoksa ilk satırı gösterir.
function sonucOzeti(icerik, hata) {
  let metin = '';
  if (typeof icerik === 'string') metin = icerik;
  else if (Array.isArray(icerik)) metin = icerik.map((b) => (b && b.text) || '').join('\n');
  const satirlar = metin.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const onemli = satirlar.filter((x) => /KAPATILDI|KAPATILAMADI|BAŞARILI|BAŞARISIZ|ATLANDI|HATA|ERROR|denied|erişim/i.test(x));
  const sec = (onemli.length ? onemli : satirlar).slice(0, 4).map((x) => x.slice(0, 140));
  if (!sec.length) return hata ? 'hata verdi' : 'tamamlandı';
  return sec.join(' | ');
}

// ---- Hızlı yol: basit sohbet Claude Code açılmadan doğrudan API'den akışlı yanıtlanır ----------------
// Claude Code her mesajda yeni süreç açıyor ve her turda araç tanımlarını gönderiyor; "merhaba", "bu ne demek" gibi
// sorularda bu bekleme gereksiz. Model iş gerektiğini anlarsa ilk kelime ARAC_GEREK yazar, sunucu bunu ekrana
// düşürmeden aynı mesajı normal (araçlı) yoldan çalıştırır. Kapatmak için YZERA_HIZLI_API=0.
// Ölçüm (17 Aralık): deepseek-v4.1-flash ilk kelimeyi 339 ms'de verdi; qwen3.8-flash-next 4 sn içinde vermedi. Varsayılan deepseek; denemek için YZERA_HIZLI_MODEL.
let HIZLI_MODEL = ayarlar.model();
function dilEki() { return ayarlar.dil() === 'en' ? ' ÖNEMLİ: Soru hangi dilde olursa olsun her zaman İngilizce yanıt ver.' : ''; }
// Ölçüm (17 Aralık): sağlayıcı "merhaba"ya bile başlıkları 2–5 sn'de, ilk metni 6,5–17 sn'de veriyor
// (önce düşünme bloğu akıyor). 4 sn'lik sınır her seferinde dolduğu için hızlı yol hiç çalışmıyordu;
// 30 sn, basit sohbeti ağır Claude Code yoluna düşürmeden doğrudan yanıtlamaya izin verir.
const HIZLI_ILK_MS = (Number(process.env.YZERA_HIZLI_ILK) || 30) * 1000; // bu sürede ilk kelime gelmezse normal yola geç
const HIZLI_GECMIS = 12;
const HIZLI_SISTEM =
  'Bu arayüz YZERA adlı kişisel bir çalışma penceresidir. Kullanıcı Türkçe konuşuyor; her zaman kısa, net ve doğal Türkçe yanıt ver. ' +
  'Sakin, yardımcı ve doğrudan ol; gereksiz giriş cümleleri kurma. Yanıtlarını Markdown ile biçimlendir. ' + GORSEL_KURALI + ' ' + HIZLI_EK;
// ARAC_ANAHTAR'a ek olarak: bilgisayarda iş yaptıran kelimeler baştan normal yola gider (boşuna ARAC_GEREK turu olmasın).
const HIZLI_ENGEL = [
  'kapat', 'başlat', 'baslat', 'durdur', 'program', 'uygulama', 'sürücü', 'surucu', 'disk', 'servis', 'temizle',
  'kaldır', 'kaldir', 'güncelle', 'yeniden başlat', 'ekran kartı', 'ekle', 'değiştir', 'listele', 'yzera', 'ram ',
];

function hizliUygun(mesaj, ekVar, zorMu) {
  if (process.env.YZERA_HIZLI_API === '0' || ekVar || zorMu) return false;
  const m = String(mesaj || '').toLocaleLowerCase('tr');
  if (m.length > 300 || m.startsWith('/')) return false;
  if (/(^|\s)(aç|giriş|girişi)([\s.!?]|$)/.test(m)) return false;
  if (ARAC_ANAHTAR.some((k) => m.includes(k)) || HIZLI_ENGEL.some((k) => m.includes(k))) return false;
  return true;
}

function hizliMesajlar(sohbetId) {
  const g = sohbetOku(sohbetId).gecmis
    .filter((k) => (k.rol === 'kullanici' || k.rol === 'yzera') && String(k.metin || '').trim() && !String(k.metin).trimStart().startsWith(ARAC_ISARET))
    .slice(-HIZLI_GECMIS);
  const m = [];
  for (const k of g) {
    const rol = k.rol === 'kullanici' ? 'user' : 'assistant';
    const metin = String(k.metin).slice(0, 3000);
    if (m.length && m[m.length - 1].role === rol) m[m.length - 1].content += '\n\n' + metin;
    else m.push({ role: rol, content: metin });
  }
  while (m.length && m[0].role !== 'user') m.shift();
  return m;
}

// Hızlı yolda yanıtlanan konuşmalar Claude Code oturumuna girmez; sonraki mesaj araçlı yola giderse bu özet başa eklenir.
function hizliBaglam(sohbetId) {
  const g = sohbetOku(sohbetId).gecmis.slice(0, -1); // son kayıt şu anki kullanıcı mesajı
  let bas = g.length;
  for (let i = g.length - 1; i >= 0; i--) {
    if (g[i].rol === 'yzera' && !g[i].hizli) break;
    bas = i;
  }
  const parca = g.slice(bas).filter((k) => (k.rol === 'kullanici' || k.rol === 'yzera') && k.metin).slice(-8);
  if (!parca.some((k) => k.hizli)) return '';
  return '[Önceki kısa konuşma (araçsız hızlı yanıtlanmıştı, bağlam olarak oku):\n' +
    parca.map((k) => (k.rol === 'kullanici' ? 'Kullanıcı: ' : 'Sen: ') + String(k.metin).slice(0, 600)).join('\n') + ']\n\n';
}

// Sonuç: {durum:'bitti'|'iptal'|'hata'|'yukselt', metin, giris, cikis, mesaj}. 'yukselt': normal yola geç.
async function hizliCevap(sohbetId, ctrl, yaz) {
  const ayar = evrenAyarlari();
  const sonuc = { durum: 'yukselt', metin: '', giris: 0, cikis: 0, mesaj: '' };
  if (!ayar.anahtar) return sonuc;
  const mesajlar = hizliMesajlar(sohbetId);
  if (!mesajlar.length || mesajlar[mesajlar.length - 1].role !== 'user') return sonuc;
  const basla = Date.now();
  const ilkZaman = setTimeout(() => ctrl.abort('ilk'), HIZLI_ILK_MS);
  let okuyucu = null;
  try {
    const y = await fetch(ayar.taban.replace(/\/+$/, '') + '/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ayar.anahtar,
        Authorization: 'Bearer ' + ayar.anahtar,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: HIZLI_MODEL, max_tokens: 4096, stream: true, system: HIZLI_SISTEM + dilEki(), messages: mesajlar }),
      signal: ctrl.signal,
    });
    if (!y.ok) throw new Error('HTTP ' + y.status);
    okuyucu = y.body.getReader();
    const dec = new TextDecoder('utf-8');
    let tampon = '';
    let karar = false;
    let onTampon = '';
    let ilkMs = 0;
    const metinGeldi = (t) => {
      if (!t) return;
      if (!ilkMs) { ilkMs = Date.now() - basla; clearTimeout(ilkZaman); }
      if (karar) { sonuc.metin += t; yaz(t); return; }
      onTampon += t;
      const kes = onTampon.trimStart();
      if (kes.startsWith(ARAC_ISARET)) { sonuc.durum = 'yukselt'; throw new Error('ARAC_GEREK'); }
      if (kes.length < ARAC_ISARET.length && ARAC_ISARET.startsWith(kes)) return; // henüz belli değil
      karar = true;
      sonuc.metin += onTampon;
      yaz(onTampon);
      onTampon = '';
    };
    for (;;) {
      const { done, value } = await okuyucu.read();
      if (done) break;
      tampon += dec.decode(value, { stream: true });
      let i;
      while ((i = tampon.indexOf('\n')) >= 0) {
        const satir = tampon.slice(0, i).trim();
        tampon = tampon.slice(i + 1);
        if (!satir.startsWith('data:')) continue;
        const ham = satir.slice(5).trim();
        if (!ham || ham === '[DONE]') continue;
        let o;
        try { o = JSON.parse(ham); } catch { continue; }
        if (o.type === 'message_start' && o.message && o.message.usage) sonuc.giris = Number(o.message.usage.input_tokens) || sonuc.giris;
        else if (o.type === 'message_delta' && o.usage) {
          sonuc.cikis = Number(o.usage.output_tokens) || sonuc.cikis;
          if (o.usage.input_tokens) sonuc.giris = Number(o.usage.input_tokens) || sonuc.giris;
        } else if (o.type === 'content_block_delta' && o.delta && o.delta.type === 'text_delta') metinGeldi(o.delta.text);
        else if (o.type === 'error') throw new Error((o.error && o.error.message) || 'API hatası');
      }
    }
    if (!karar && onTampon) {
      if (onTampon.trimStart().startsWith(ARAC_ISARET)) { sonuc.durum = 'yukselt'; return sonuc; }
      sonuc.metin += onTampon;
      yaz(onTampon);
    }
    clearTimeout(ilkZaman);
    sonuc.durum = 'bitti';
    sonuc.ilkMs = ilkMs;
    return sonuc;
  } catch (e) {
    clearTimeout(ilkZaman);
    try { if (okuyucu) okuyucu.cancel().catch(() => {}); } catch {} // reddedilen söz yakalanmazsa Node süreci çökertir
    const neden = ctrl.signal.aborted ? String(ctrl.signal.reason) : '';
    if (neden === 'kullanici') { sonuc.durum = 'iptal'; return sonuc; }
    // Henüz ekrana metin gitmediyse hata ne olursa olsun normal yola geçilir.
    if (!sonuc.metin) {
      logla('hızlı yol normal yola geçti: ' + (e && e.message ? e.message : e) + (neden === 'ilk' ? ` (ilk kelime ${HIZLI_ILK_MS / 1000} sn içinde gelmedi)` : ''));
      sonuc.durum = 'yukselt';
      return sonuc;
    }
    sonuc.durum = 'hata';
    sonuc.mesaj = 'Yanıt yarıda kesildi: ' + (e && e.message ? e.message : e);
    return sonuc;
  }
}

function aracOzeti(ad, girdi) {
  girdi = girdi || {};
  switch (ad) {
    case 'Write':
      return `${dosyaAdi(girdi.file_path) || 'dosya'} yazılıyor`;
    case 'Edit':
      return `${dosyaAdi(girdi.file_path) || 'dosya'} düzenleniyor`;
    case 'Read':
      return `${dosyaAdi(girdi.file_path) || 'dosya'} okunuyor`;
    case 'Glob':
    case 'Grep':
      return 'proje içinde aranıyor';
    case 'Bash':
    case 'PowerShell':
      return String(girdi.description || '').trim().slice(0, 90) || 'komut çalıştırılıyor';
    case 'WebSearch':
    case 'WebFetch':
      return 'web üzerinde araştırılıyor';
    case 'NotebookEdit':
      return 'not defteri düzenleniyor';
    default:
      return `${ad} çalıştırılıyor`;
  }
}

function surecOldur(cocuk) {
  if (!cocuk || cocuk.killed) return;
  if (typeof cocuk.abort === 'function') { // doğrudan API (hızlı yol) isteği: süreç değil, iptal denetçisi
    cocuk.killed = true;
    try { cocuk.abort('kullanici'); } catch {}
    return;
  }
  try {
    spawn('taskkill', ['/pid', String(cocuk.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch {
    try {
      cocuk.kill();
    } catch {}
  }
}

async function sohbetBaslat(req, res) {
  if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });

  let veri;
  try {
    veri = await govdeOku(req);
  } catch (e) {
    return cevapJson(res, 400, { hata: e.message });
  }

  const mesaj = String(veri.mesaj || '').trim();
  if (!mesaj) return cevapJson(res, 400, { hata: 'Boş mesaj' });
  if (!fs.existsSync(CLAUDE)) {
    return cevapJson(res, 500, { hata: 'claude.exe bulunamadı: ' + CLAUDE });
  }

  let sohbetId = indeks.aktif;
  if (veri.sohbet != null) {
    if (!kayitBul(veri.sohbet)) return cevapJson(res, 404, { hata: 'Sohbet bulunamadı (silinmiş olabilir)' });
    sohbetId = veri.sohbet;
  }
  if (aktifler.has(sohbetId)) return cevapJson(res, 409, { hata: 'Bu sohbet hâlâ önceki görevde' });
  if (indeks.aktif !== sohbetId) {
    indeks.aktif = sohbetId;
    indeksKaydet();
  }
  let oturum = sohbetOku(sohbetId).oturum;
  let temizDenendi = false; // ARAC_GEREK gelirse bir kez temiz oturumla denenir

  const gorunen = veri.gorunen && typeof veri.gorunen === 'object' ? veri.gorunen : {};
  gecmisEkle(sohbetId, {
    rol: 'kullanici',
    metin: String(gorunen.metin != null ? gorunen.metin : mesaj).slice(0, 20000),
    ekler: Array.isArray(gorunen.ekler)
      ? gorunen.ekler.slice(0, 20).map((e) => ({ ad: String((e && e.ad) || ''), yol: String((e && e.yol) || '') }))
      : [],
  });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let bitti = false;
  const gonder = (nesne) => {
    if (bitti) return;
    res.write(`data: ${JSON.stringify(nesne)}\n\n`);
  };

  const kalp = setInterval(() => {
    if (!bitti) res.write(': nabız\n\n');
  }, 15000);

  // Günlük araçlar (hava, namaz, deprem, hatırlatma, liste, Windows araçları): model çalıştırılmadan yanıtlanır
  const eksiz = !(Array.isArray(gorunen.ekler) && gorunen.ekler.length);
  const gunluk = eksiz ? aracIslem(mesaj) : null;
  if (gunluk) {
    const basla = Date.now();
    const yanit = await gunluk;
    const sureMs = Date.now() - basla;
    logla(`modelsiz işlem: hazır yanıt (${sureMs} ms)`);
    gecmisEkle(sohbetId, { rol: 'yzera', metin: yanit, sureMs, maliyet: 0 });
    gonder({ t: 'metin', s: yanit });
    gonder({ t: 'son', metin: yanit, hata: false, sureMs, maliyet: 0 });
    gonder({ t: 'bitti', kod: 0 });
    bitti = true;
    clearInterval(kalp);
    return res.end();
  }

  if (!evrenAyarlari().anahtar) {
    gonder({ t: 'hata', mesaj: 'EVREN API anahtarı tanımlı değil.' });
    gonder({ t: 'bitti', kod: 1 });
    bitti = true;
    clearInterval(kalp);
    return res.end();
  }

  // Tam erişim: onay sorulmadan çalışır ve proje dışındaki klasörlere de erişebilir.
  const argumanlar = [
    '-p',
    mesaj,
    '--output-format',
    'stream-json',
    '--verbose',
    '--strict-mcp-config',
    '--include-partial-messages',
    '--dangerously-skip-permissions',
    '--add-dir',
    process.env.USERPROFILE || path.parse(PROJE).root,
    '--add-dir',
    path.parse(PROJE).root,
  ];

  // Otomatik kip: basit sohbet anlık (araçsız), zor soru düşünme açık, iş gerektiren istek araçlı
  const ekVar = Array.isArray(gorunen.ekler) && gorunen.ekler.length > 0;
  const ilkKip = 'arac'; // araçsız kipler kapalı: her mesaj tüm araçlarla çalışır
  let cocuk = null;
  // Bu sohbetin yeri hemen ayrılır; aşağıdaki beklemeler sırasında durdur/sil gelirse görev hiç başlamaz.
  const gorev = { karisik: gorevKayitlari.size > 0 }; // başka sohbet de çalışıyorsa kota farkı doğru ölçülemez
  for (const g of gorevKayitlari) g.karisik = true;
  gorevKayitlari.add(gorev);
  const rezerv = { killed: false, abort() { this.killed = true; } };
  aktifler.set(sohbetId, rezerv);
  const zorMu = await zorSoruOto(mesaj);
  if (res.destroyed || res.writableEnded || rezerv.killed) { // karar beklenirken istemci ayrıldıysa veya durdurulduysa başlatma
    kayitSil(sohbetId, rezerv);
    gorevKayitlari.delete(gorev);
    bitti = true;
    clearInterval(kalp);
    if (!res.writableEnded) res.end();
    return;
  }
  const kotaOnce = kotaKullanimi(); // yanıt başlamadan önceki günlük kullanım
  let bekleyen = null; // yanıt sonrası kota farkını bekleyen iş

  // Hızlı yol: basit sohbet doğrudan API'den (Claude Code açılmadan). Olmazsa aşağıdaki normal yola düşer.
  if (hizliUygun(mesaj, ekVar, zorMu)) {
    const ctrl = new AbortController();
    const kimlik = { killed: false, abort: (n) => ctrl.abort(n || 'kullanici') };
    aktifler.set(sohbetId, kimlik);
    let hizliAktif = true;
    res.on('close', () => { if (hizliAktif && !bitti) ctrl.abort('kullanici'); });
    const basla = Date.now();
    const sonuc = await hizliCevap(sohbetId, ctrl, (t) => gonder({ t: 'metin', s: t }));
    hizliAktif = false;
    kayitSil(sohbetId, kimlik);
    if (sonuc.durum !== 'yukselt') {
      gorevKayitlari.delete(gorev);
      const sureMs = Date.now() - basla;
      const token = { giris: sonuc.giris, cikis: sonuc.cikis, onbellek: 0, toplam: sonuc.giris + sonuc.cikis };
      logla(`hızlı yol: ${sonuc.durum}, model ${HIZLI_MODEL}, ilk kelime ${sonuc.ilkMs || 0} ms, toplam ${sureMs} ms, token giriş ${token.giris} çıkış ${token.cikis}`);
      if (sonuc.metin) gecmisEkle(sohbetId, { rol: 'yzera', metin: sonuc.metin.slice(0, 100000), sureMs, maliyet: 0, token, hizli: true });
      if (sonuc.durum === 'hata') gonder({ t: 'hata', mesaj: sonuc.mesaj });
      gonder({ t: 'son', metin: sonuc.metin, hata: sonuc.durum === 'hata', sureMs, maliyet: 0, token: token.toplam ? token : undefined });
      gonder({ t: 'bitti', kod: 0 });
      bitti = true;
      clearInterval(kalp);
      if (!res.writableEnded) res.end();
      return;
    }
  }
  // Hızlı yolda yanıtlanmış konuşmalar Claude Code oturumunda yoktur; araçlı yola geçince özet olarak eklenir.
  const hizliOnek = hizliBaglam(sohbetId);
  if (hizliOnek) argumanlar[1] = hizliOnek + argumanlar[1];

  function calistir(sira, kip) {
  const guclu = kip === 'arac'; // araçlı tam yetki kipi
  const zincir = kip === 'hizli' ? [...new Set([...HIZLI_ZINCIR, ...GUCLU_ZINCIR])] : GUCLU_ZINCIR;
  const ilkYanitMs = kip === 'hizli' ? ILK_YANIT_HIZLI_MS : ILK_YANIT_GUCLU_MS;
  const model = zincir[sira] || '';
  const sonModel = sira >= zincir.length - 1;
  const arg = [...argumanlar];
  let ayarDosya = null;
  if (!guclu) arg[1] = mesaj; // araçsız kipte dosya ipucu eklenmez
  // ~/.claude/settings.json içindeki env, süreç ortamındaki değerleri ezebilir; bu yüzden model adları
  // --settings ile bu oturuma özel olarak da verilir (dosya ayarlarıyla birleşir, onlardan önceliklidir).
  {
    const ozelEnv = {};
    if (model) {
      Object.assign(ozelEnv, {
        ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: KUCUK_MODEL,
        ANTHROPIC_SMALL_FAST_MODEL: KUCUK_MODEL,
        CLAUDE_CODE_SUBAGENT_MODEL: ALT_AJAN_MODEL,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      });
    }
    // Ayarlar penceresinden girilen EVREN API adresi/anahtarı Claude Code oturumuna da geçirilir
    ozelEnv.ANTHROPIC_BASE_URL = ayarlar.apiTaban();
    const ozelAnahtar = evrenAyarlari().anahtar;
    if (ozelAnahtar) { ozelEnv.ANTHROPIC_AUTH_TOKEN = ozelAnahtar; ozelEnv.ANTHROPIC_API_KEY = ozelAnahtar; }
    if (Object.keys(ozelEnv).length) {
      // Anahtar komut satırında (süreç listesinde) görünmesin diye dosyayla verilir.
      ayarDosya = path.join(os.homedir(), '.yzera-ayar-' + crypto.randomBytes(6).toString('hex') + '.json');
      fs.writeFileSync(ayarDosya, JSON.stringify({ env: ozelEnv }), { mode: 0o600 });
      ayarDosyalari.add(ayarDosya);
      arg.push('--settings', ayarDosya);
    }
  }
  let yeniOturum = false;
  if (oturum) {
    arg.push('--resume', oturum);
    // Araçsız tur oturumun kopyasında çalışır; yarıda kesilirse asıl geçmiş kirlenmez.
    if (!guclu) arg.push('--fork-session');
  } else {
    yeniOturum = true;
    arg.push('--session-id', crypto.randomUUID());
  }
  const daraltildi = guclu && ARAC_KISITLI && !kisitliBozuk;
  if (guclu) {
    if (daraltildi) {
      arg.push('--tools', ARAC_LISTESI);
      // --tools bazı sürümlerde yok sayılabiliyor (log'da 24 araç yüklendi); kullanılmayan araçlar ayrıca kapatılır.
      arg.push('--disallowedTools', ARAC_KAPALI);
    }
    arg.push('--append-system-prompt', SISTEM_PROMPT + ARAC_EK + dilEki());
  } else {
    // Hızlı mod: araç yok, kısa sistem istemi → model çok daha az bağlam işler
    arg.push('--tools', '', '--disallowedTools', 'Bash,PowerShell,Read,Write,Edit,Glob,Grep,Agent,Task,WebFetch,WebSearch,NotebookEdit,ToolSearch',
      '--system-prompt', SISTEM_PROMPT + HIZLI_EK + dilEki());
  }

  const surec = spawn(CLAUDE, arg, {
    cwd: PROJE,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], // istem argümanla gidiyor; açık stdin 3 sn bekletiyordu
    env: {
      ...process.env,
      MAX_THINKING_TOKENS: (kip === 'dusunme' || zorMu) ? String(DUSUNME_TOKEN) : (process.env.YZERA_DUSUNME || '0'),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', // gereksiz arka plan istekleri kapalı
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      ...(guclu ? {} : { CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' }),
      ...(model ? { ANTHROPIC_MODEL: model } : {}),
      // Küçük arka plan işleri ve alt ajanlar için EVREN'in tanıdığı modeller
      ANTHROPIC_SMALL_FAST_MODEL: KUCUK_MODEL,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: KUCUK_MODEL,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model || ALT_AJAN_MODEL,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model || ALT_AJAN_MODEL,
      CLAUDE_CODE_SUBAGENT_MODEL: ALT_AJAN_MODEL,
    },
  });
  if (ayarDosya) {
    const d = ayarDosya;
    surec.once('close', () => ayarDosyasiSil(d));
    surec.once('error', () => ayarDosyasiSil(d));
  }
  cocuk = surec;
  aktifler.set(sohbetId, surec);
  logla(`sohbet başladı (pid ${surec.pid}, ${yeniOturum ? 'yeni oturum' : 'devam'}, kip ${kip}, model ${model || 'varsayılan'}, araç kısıtı ${guclu ? (daraltildi ? 'açık' : kisitliBozuk ? 'kapalı (bozuk)' : 'kapalı') : 'araçsız'}${sonModel ? '' : `, ${Math.round(ilkYanitMs / 1000)} sn içinde yanıt gelmezse sıradaki modele geçilir`})`);

  let iptal = false;
  let ciktiVar = false;
  let zamanlayici = null;
  const gecis = (neden) => {
    iptal = true;
    clearTimeout(zamanlayici);
    logla(`model değişiyor: ${model} → ${zincir[sira + 1]} (${neden})`);
    surecOldur(surec);
    calistir(sira + 1, kip);
  };
  let yukseltildi = false;
  const yukselt = () => {
    if (yukseltildi || iptal) return; // aynı mesaj için araç kipi yalnızca bir kez başlatılır
    yukseltildi = true;
    iptal = true;
    temizDenendi = true;
    oturum = null; // eski geçmişteki ARAC_GEREK taklit edilmesin
    clearTimeout(zamanlayici);
    logla(`ARAC_GEREK yakalandı (${kip}): temiz oturumla yeniden deneniyor`);
    surecOldur(surec);
    calistir(0, 'arac');
  };
  const ciktiGeldi = () => {
    ciktiVar = true;
    clearTimeout(zamanlayici);
  };
  if (!sonModel) {
    zamanlayici = setTimeout(() => {
      if (!ciktiVar && !bitti && !iptal) gecis('ilk yanıt gelmedi');
    }, ilkYanitMs);
  }

    let tampon = '';
    let hataMetni = '';
    let yanitMetni = '';
    let yanitKaydedildi = false;
    let karar = temizDenendi; // ilk denemede ARAC_GEREK ekrana düşmesin diye kısa ön tampon
    let onTampon = '';
    const tamponuBosalt = () => {
      if (karar) return;
      karar = true;
      if (onTampon) {
        yanitMetni += onTampon;
        gonder({ t: 'metin', s: onTampon });
        onTampon = '';
      }
    };

    surec.stdout.setEncoding('utf8');
    surec.stdout.on('data', (parca) => {
      tampon += parca;
      let i;
      while ((i = tampon.indexOf('\n')) >= 0) {
        const satir = tampon.slice(0, i).trim();
        tampon = tampon.slice(i + 1);
        if (!satir) continue;
        let olay;
        try {
          olay = JSON.parse(satir);
        } catch {
          continue;
        }
        isle(olay);
      }
    });

    surec.stderr.setEncoding('utf8');
    surec.stderr.on('data', (parca) => {
      hataMetni = (hataMetni + parca).slice(-4000);
    });

    function isle(olay) {
      if (iptal) return; // öldürülen/değiştirilen sürecin geç gelen çıktısı karışmasın
      if (olay.type === 'system' && olay.subtype === 'init' && Array.isArray(olay.tools)) logla('yüklenen araçlar: ' + olay.tools.join(', '));
      if (olay.type === 'stream_event') {
        const e = olay.event;
        if (e && e.type === 'content_block_delta') ciktiGeldi();
        if (
          e &&
          e.type === 'content_block_delta' &&
          e.delta &&
          e.delta.type === 'text_delta' &&
          e.delta.text
        ) {
          if (!karar) {
            // İlk kelimeler ARAC_GEREK mi diye bekle; değilse hemen akıt
            onTampon += e.delta.text;
            const kes = onTampon.trimStart();
            if (kes.startsWith(ARAC_ISARET)) return yukselt();
            if (kes.length < ARAC_ISARET.length && ARAC_ISARET.startsWith(kes)) return; // henüz belli değil
            return tamponuBosalt();
          }
          yanitMetni += e.delta.text;
          gonder({ t: 'metin', s: e.delta.text });
        }
        return;
      }

      if (olay.type === 'assistant') {
        ciktiGeldi();
        const icerik =
          olay.message && Array.isArray(olay.message.content) ? olay.message.content : [];
        for (const blok of icerik) {
          if (blok && blok.type === 'tool_use') {
            if (kip !== 'arac') return yukselt(); // araçsız turda araç denendiyse araç kipine geç
            logla('araç: ' + blok.name + ' — ' + aracOzeti(blok.name, blok.input) + ' ' + JSON.stringify(blok.input || {}).slice(0, 300));
            gonder({ t: 'arac', id: blok.id, ad: blok.name, ozet: aracOzeti(blok.name, blok.input) });
          }
        }
        return;
      }

      if (olay.type === 'user') {
        const ic = olay.message && Array.isArray(olay.message.content) ? olay.message.content : [];
        for (const blok of ic) {
          if (blok && blok.type === 'tool_result') {
            gonder({ t: 'adim', id: blok.tool_use_id, ok: !blok.is_error, ozet: sonucOzeti(blok.content, blok.is_error) });
          }
        }
        return;
      }

      if (olay.type === 'result') {
        ciktiGeldi();
        if (!temizDenendi && typeof olay.result === 'string' && olay.result.trim().startsWith(ARAC_ISARET)) return yukselt();
        tamponuBosalt();
        if (olay.session_id) oturumKaydet(sohbetId, olay.session_id);
        const token = tokenFark(sohbetId, olay, tokenKullanimi(olay));
        logla(`sonuç: toplam ${olay.duration_ms} ms, api ${olay.duration_api_ms} ms, tur ${olay.num_turns}, model ${Object.keys(olay.modelUsage || {}).join(',')}, token giriş ${token.giris} çıkış ${token.cikis}`);
        const oturumNo = olay.session_id || null;
        const sonuc = typeof olay.result === 'string' ? olay.result : '';
        const bitir = async () => {
          // Başka bir sohbet de aynı anda çalıştıysa kota sayacı karışır; yanlış sayı göstermemek için ölçülmez.
          const fark = gorev.karisik ? null : await kotaFarkBul(kotaOnce);
          if (fark != null && !gorev.karisik) token.kota = fark;
          logla(`kotadan düşen: ${fark == null ? 'ölçülemedi' + (gorev.karisik ? ' (eşzamanlı görev var)' : '') : fark} token (modelin işlediği: ${token.toplam})`);
          if (!yanitKaydedildi) {
            yanitKaydedildi = true;
            gecmisEkle(sohbetId, {
              rol: 'yzera',
              metin: (yanitMetni || sonuc).slice(0, 100000),
              sureMs: olay.duration_ms || 0,
              maliyet: olay.total_cost_usd || 0,
              token,
            });
          }
          gonder({
            t: 'son',
            metin: sonuc,
            hata: !!olay.is_error,
            sureMs: olay.duration_ms || 0,
            maliyet: olay.total_cost_usd || 0,
            token,
            oturum: oturumNo,
          });
        };
        bekleyen = bitir().catch((e) => logla('sonuç gönderilemedi: ' + (e && e.message ? e.message : e)));
      }
    }

    surec.on('error', (e) => {
      hataMetni += '\n' + e.message;
    });

    surec.on('close', async (kod) => {
      if (iptal) return;
      clearTimeout(zamanlayici);
      if (bekleyen) await bekleyen; // kota farkı hesaplanıp son olay gönderilmeden akış kapanmasın
      if (aktifler.get(sohbetId) !== surec) {
        // Kullanıcı durdurdu veya sohbeti sildi: yeniden deneme, hata mesajı yok.
        gorevKayitlari.delete(gorev);
        gonder({ t: 'bitti', kod });
        bitti = true;
        clearInterval(kalp);
        if (!res.writableEnded) res.end();
        return;
      }
      if (kod !== 0 && !ciktiVar && daraltildi && !bitti) {
        iptal = true;
        kisitliBozuk = true;
        logla(`--tools kısıtlaması ile süreç ${kod} koduyla kapandı, kısıtsız yeniden deneniyor: ${hataMetni.trim().slice(0, 200)}`);
        calistir(sira, kip);
        return;
      }
      if (kod !== 0 && !ciktiVar && !sonModel && !bitti) {
        iptal = true;
        logla(`model değişiyor: ${model} → ${zincir[sira + 1]} (süreç ${kod} koduyla kapandı: ${hataMetni.trim().slice(0, 200)})`);
        calistir(sira + 1, kip);
        return;
      }
      kayitSil(sohbetId, surec);
      gorevKayitlari.delete(gorev);
      if (kod !== 0 && !hataMetni.trim()) {
        hataMetni = `Claude süreci ${kod} koduyla kapandı.`;
      }
      if (kod !== 0) {
        gonder({ t: 'hata', mesaj: hataMetni.trim() });
        logla(`süreç hata verdi (${kod}): ` + hataMetni.trim().slice(0, 500));
      }
      gonder({ t: 'bitti', kod });
      bitti = true;
      clearInterval(kalp);
      res.end();
    });
  }
  logla(`kip: ${ilkKip}`);
  calistir(0, ilkKip);

  res.on('close', () => {
    if (!bitti) {
      logla('istemci ayrıldı, görev durduruldu');
      bitti = true; // süreç kapanınca başka modelle yeniden denenmesin
      gorevDurdurNesne(sohbetId, cocuk);
    }
    gorevKayitlari.delete(gorev);
    clearInterval(kalp);
  });
}

// ---- EVREN kota bilgisi ---------------------------------------------------
// Anahtar yalnızca burada (sunucu tarafında) kalır; arayüz /api/kota üzerinden okur.
// Tarayıcıdan (yzera://ac) başlatılan sunucuda ortam değişkeni olmayabilir;
// bu yüzden anahtar ve taban adres ~/.claude/settings*.json içinden de okunur.
// Başka servislerin anahtarları EVREN'e gönderilmesin: yalnızca evren_llm_ ile başlayanlar alınır.
const evrenMi = (k) => (String(k || '').startsWith('evren_llm_') ? k : '');

function evrenAyarlari() {
  let dosyaAnahtar = '';
  try {
    dosyaAnahtar = fs.readFileSync(path.join(DIZIN, '.evren_api_key'), 'utf8').split(/\r?\n/).map((x) => x.trim()).find((x) => x.startsWith('evren_llm_')) || '';
  } catch {}
  const ayar = {
    anahtar: (process.env.EVREN_LLM_API_KEY || '').trim() || dosyaAnahtar || evrenMi(process.env.ANTHROPIC_API_KEY) || evrenMi(process.env.ANTHROPIC_AUTH_TOKEN) || '',
    taban: process.env.ANTHROPIC_BASE_URL || '',
  };
  if (!ayar.anahtar || !ayar.taban) {
    const ev = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
    for (const ad of ['settings.local.json', 'settings.json']) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(ev, ad), 'utf8'));
        const e = (j && j.env) || {};
        if (!ayar.anahtar) ayar.anahtar = evrenMi(e.ANTHROPIC_API_KEY) || evrenMi(e.ANTHROPIC_AUTH_TOKEN) || '';
        if (!ayar.taban) ayar.taban = e.ANTHROPIC_BASE_URL || '';
      } catch {}
    }
  }
  const oTaban = ayarlar.apiTaban();
  if (oTaban) ayar.taban = oTaban;
  const oAnahtar = ayarlar.apiAnahtar();
  if (oAnahtar) ayar.anahtar = oAnahtar;
  if (!ayar.taban) ayar.taban = 'https://evren-llmapi.ssyz.org.tr';
  return ayar;
}
function ayarCevabi() {
  return {
    ok: true,
    dil: ayarlar.dil(),
    sehir: ayarlar.sehir(),
    model: HIZLI_MODEL,
    apiTaban: ayarlar.apiTaban(),
    apiAnahtarMaskeli: ayarlar.maskele(ayarlar.apiAnahtar()),
    apiAnahtarVar: !!ayarlar.apiAnahtar(),
    hazirApi: ayarlar.HAZIR_API,
    ekApi: Object.entries(ayarlar.ekApi()).map(([ad, k]) => ({ ad, anahtarMaskeli: ayarlar.maskele(k) })),
    proje: PROJE,
    port: PORT,
  };
}
const KOTA_TTL_MS = 10000;
let kotaOnbellek = { zaman: 0, veri: null };

async function kotaOku(taze) {
  const simdi = Date.now();
  if (!taze && kotaOnbellek.veri && simdi - kotaOnbellek.zaman < KOTA_TTL_MS) {
    return kotaOnbellek.veri;
  }
  const ayar = evrenAyarlari();
  if (!ayar.anahtar) return { hata: 'API anahtarı bulunamadı (ortam veya ~/.claude/settings.json)' };
  const adres = ayar.taban.replace(/\/+$/, '') + '/v1/quota';
  try {
    const y = await fetch(adres, {
      headers: { Authorization: 'Bearer ' + ayar.anahtar, Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!y.ok) throw new Error('HTTP ' + y.status);
    const v = await y.json();
    kotaOnbellek = { zaman: Date.now(), veri: v };
    return v;
  } catch (e) {
    if (kotaOnbellek.veri) return { ...kotaOnbellek.veri, bayat: true };
    return { hata: 'Kota alınamadı: ' + (e && e.message ? e.message : e) };
  }
}

// Bir yanıt turunda harcanan tokenlar (Claude Code result olayındaki modelUsage/usage).
function tokenKullanimi(olay) {
  let giris = 0, cikis = 0, onbellek = 0;
  const mu = olay && olay.modelUsage && typeof olay.modelUsage === 'object' ? olay.modelUsage : null;
  if (mu && Object.keys(mu).length) {
    for (const k of Object.keys(mu)) {
      const m = mu[k] || {};
      const onb = Number(m.cacheReadInputTokens) || 0;
      const olustur = Number(m.cacheCreationInputTokens) || 0;
      giris += (Number(m.inputTokens) || 0) + onb + olustur;
      cikis += Number(m.outputTokens) || 0;
      onbellek += onb;
    }
  } else if (olay && olay.usage && typeof olay.usage === 'object') {
    const u = olay.usage;
    const onb = Number(u.cache_read_input_tokens) || 0;
    const olustur = Number(u.cache_creation_input_tokens) || 0;
    giris = (Number(u.input_tokens) || 0) + onb + olustur;
    cikis = Number(u.output_tokens) || 0;
    onbellek = onb;
  }
  return { giris, cikis, onbellek, toplam: giris + cikis };
}

// Bir yanıtın EVREN kotasından gerçekte ne kadar düştüğü: yanıttan önceki ve sonraki günlük kullanım farkı.
// Sayaç gecikirse birkaç kez bakılır; ölçülemezse null döner.
function kotaKullanimi() {
  return kotaOku(true)
    .then((v) => (v && v.daily_used_tokens != null && !v.hata ? Number(v.daily_used_tokens) : null))
    .catch(() => null);
}

async function kotaFarkBul(oncekiSozu) {
  const once = await oncekiSozu;
  if (once == null || Number.isNaN(once)) return null;
  for (let i = 0; i < 3; i++) {
    const simdi = await kotaKullanimi();
    if (simdi == null || Number.isNaN(simdi)) return null;
    if (simdi - once > 0) return simdi - once;
    if (i < 2) await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

// Claude Code'un result olayı, devam eden oturumda sohbetin BAŞINDAN beri toplam token'ı verir.
// Her yanıt için harcananı bulmak için bir önceki toplam çıkarılır (sohbet dosyasında saklanır).
function tokenFark(id, olay, t) {
  const oturum = olay && olay.session_id ? olay.session_id : null;
  let sonuc = t;
  try {
    const d = sohbetOku(id);
    const on = d.tokenSon;
    if (on && oturum && on.oturum === oturum && t.giris >= on.giris && t.cikis >= on.cikis) {
      const giris = t.giris - on.giris;
      const cikis = t.cikis - on.cikis;
      sonuc = { giris, cikis, onbellek: Math.max(0, t.onbellek - (Number(on.onbellek) || 0)), toplam: giris + cikis };
    }
    if (oturum && kayitBul(id)) {
      d.tokenSon = { oturum, giris: t.giris, cikis: t.cikis, onbellek: t.onbellek };
      sohbetYaz(id, d);
    }
  } catch (e) {
    logla('token farkı hesaplanamadı: ' + e.message);
  }
  return sonuc;
}

function sunucuKur() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

    try {
      // Başka bir alan adı 127.0.0.1'e yönlendirilerek (DNS rebinding) sunucuya erişemesin
      if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) {
        res.writeHead(403);
        return res.end();
      }
      if (await gorselIstegi(req, res, url, { dizin: DIZIN, yetkili, govdeOku, cevapJson, logla })) return;

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        if (url.searchParams.get('g') === GIRIS) {
          res.writeHead(303, {
            'Set-Cookie': `yzera_giris=${GIRIS}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
            Location: '/',
            'Cache-Control': 'no-store',
          });
          return res.end();
        }
        if (!String(req.headers.cookie || '').split(';').some((c) => c.trim() === 'yzera_giris=' + GIRIS)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end('YZERA\u2019yı baslat.cmd ile açın.');
        }
        let html = fs.readFileSync(path.join(DIZIN, 'index.html'), 'utf8');
        html = html.replaceAll('__TOKEN__', TOKEN).replaceAll('__DIL_DEGERI__', ayarlar.dil());
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end(html);
      }

      if (req.method === 'GET' && ['/logo', '/logo-tam', '/logo-amblem'].includes(url.pathname)) {
        const adaylar = url.pathname === '/logo-amblem'
          ? ['yzera-amblem.png', 'yzera-amblem.svg']
          : ['yzera.png', 'yzera.jpg', 'yzera.jpeg', 'yzera.webp', 'yzera.svg', 'logo.png', 'logo.jpg'];
        const yerler = [DIZIN, PROJE];
        let tam = null;
        for (const yer of yerler) {
          for (const ad of adaylar) {
            const dene = path.join(yer, ad);
            if (fs.existsSync(dene)) { tam = dene; break; }
          }
          if (tam) break;
        }
        if (!tam) {
          res.writeHead(204);
          return res.end();
        }
        const uzanti = path.extname(tam).toLowerCase();
        const tur =
          uzanti === '.svg' ? 'image/svg+xml' :
          uzanti === '.png' ? 'image/png' :
          uzanti === '.webp' ? 'image/webp' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': tur, 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(tam));
      }

      if (req.method === 'GET' && url.pathname === '/yzera-kure.js') {
        const tam = path.join(DIZIN, 'yzera-kure.js');
        if (!fs.existsSync(tam)) { res.writeHead(204); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(tam));
      }

      if (req.method === 'GET' && url.pathname === '/yzera.mp4') {
        const tam = path.join(DIZIN, 'yzera.mp4');
        if (!fs.existsSync(tam)) { res.writeHead(204); return res.end(); }
        const boyut = fs.statSync(tam).size;
        const aralik = req.headers.range;
        if (aralik) {
          const m = /bytes=(\d*)-(\d*)/.exec(aralik);
          let bas = m && m[1] ? parseInt(m[1], 10) : 0;
          let son = m && m[2] ? parseInt(m[2], 10) : boyut - 1;
          if (!Number.isFinite(bas) || bas < 0) bas = 0;
          if (!Number.isFinite(son) || son >= boyut) son = boyut - 1;
          if (bas > son) { res.writeHead(416, { 'Content-Range': 'bytes */' + boyut }); return res.end(); }
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Content-Range': 'bytes ' + bas + '-' + son + '/' + boyut,
            'Accept-Ranges': 'bytes',
            'Content-Length': son - bas + 1,
            'Cache-Control': 'no-store',
          });
          return fs.createReadStream(tam, { start: bas, end: son }).pipe(res);
        }
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': boyut, 'Cache-Control': 'no-store' });
        return fs.createReadStream(tam).pipe(res);
      }

      if (req.method === 'GET' && url.pathname === '/favicon.ico') {
        const adaylar = [
          ['yzera.ico', 'image/x-icon'],
          ['yzera.png', 'image/png'],
          ['yzera-amblem.png', 'image/png'],
        ];
        for (const [ad, tur] of adaylar) {
          for (const yer of [DIZIN, PROJE]) {
            const tam = path.join(yer, ad);
            if (!fs.existsSync(tam)) continue;
            res.writeHead(200, { 'Content-Type': tur, 'Cache-Control': 'max-age=86400' });
            return res.end(fs.readFileSync(tam));
          }
        }
        res.writeHead(204);
        return res.end();
      }

      if (req.method === 'GET' && url.pathname === '/api/durum') {
        return cevapJson(res, 200, {
          ok: true,
          proje: PROJE,
          oturum: sohbetOku(indeks.aktif).oturum,
          sohbet: indeks.aktif,
          mesgul: aktifler.size > 0,
          gorevler: [...aktifler.keys()],
          surum: '1.0',
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/ayarlar') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        return cevapJson(res, 200, ayarCevabi());
      }

      if (req.method === 'POST' && url.pathname === '/api/ayarlar') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let veri;
        try { veri = await govdeOku(req); } catch (e) { return cevapJson(res, 400, { hata: e.message }); }
        const yama = {};
        if (veri.dil !== undefined) {
          if (!['tr', 'en'].includes(veri.dil)) return cevapJson(res, 400, { hata: 'Dil tr veya en olmalı' });
          yama.dil = veri.dil;
        }
        if (veri.sehir !== undefined) {
          const x = String(veri.sehir).trim();
          if (!x) return cevapJson(res, 400, { hata: 'Şehir boş olamaz' });
          yama.sehir = x;
        }
        if (veri.model !== undefined) {
          const x = String(veri.model).trim();
          if (!x) return cevapJson(res, 400, { hata: 'Model boş olamaz' });
          yama.model = x;
        }
        if (veri.apiTaban !== undefined) {
          const x = String(veri.apiTaban).trim().replace(/\/+$/, '').replace(/\/v1$/, '');
          if (!/^https?:\/\//.test(x)) return cevapJson(res, 400, { hata: 'EVREN API adresi http(s):// ile başlamalı' });
          yama.apiTaban = x;
        }
        if (veri.apiAnahtar !== undefined) {
          const x = String(veri.apiAnahtar).trim();
          if (x && !x.includes('…')) {
            if (x.length < 12) return cevapJson(res, 400, { hata: 'API anahtarı çok kısa görünüyor' });
            yama.apiAnahtar = x;
          }
        }
        if (veri.apiAnahtarTemizle === true) yama.apiAnahtar = '';
        // Ek API anahtarları: { AD: "deger" } ve silinecekler: ["AD"]
        const ekYama = {};
        if (veri.ekApi && typeof veri.ekApi === 'object' && !Array.isArray(veri.ekApi)) {
          for (const [ad, v] of Object.entries(veri.ekApi)) {
            const x = String(v == null ? '' : v).trim();
            if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(ad)) return cevapJson(res, 400, { hata: 'Geçersiz API adı: ' + ad });
            if (x.includes('…')) continue; // maskeli değer geri gönderildiyse dokunma
            ekYama[ad] = x;
          }
        }
        const ekSil = Array.isArray(veri.ekApiSil) ? veri.ekApiSil.filter((x) => typeof x === 'string') : [];
        if (Object.keys(ekYama).length || ekSil.length) ayarlar.ekApiGuncelle(ekYama, ekSil);
        ayarlar.guncelle(yama);
        HIZLI_MODEL = ayarlar.model();
        GUCLU_ZINCIR = [HIZLI_MODEL];
        logla('ayarlar güncellendi: ' + ([...Object.keys(yama), ...Object.keys(ekYama), ...ekSil.map((x) => '-' + x)].join(', ') || 'değişiklik yok'));
        return cevapJson(res, 200, ayarCevabi());
      }

      if (req.method === 'GET' && url.pathname === '/api/kota') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        return cevapJson(res, 200, await kotaOku(url.searchParams.get('taze') === '1'));
      }

      if (req.method === 'GET' && url.pathname === '/api/gecmis') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        const id = url.searchParams.get('id') || indeks.aktif;
        if (!kayitBul(id)) return cevapJson(res, 404, { hata: 'Sohbet bulunamadı' });
        return cevapJson(res, 200, sohbetOku(id).gecmis);
      }

      if (req.method === 'GET' && url.pathname === '/api/sohbetler') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        const liste = [...indeks.liste].sort((a, b) => String(b.guncelleme).localeCompare(String(a.guncelleme)));
        return cevapJson(res, 200, { aktif: indeks.aktif, mesgul: aktifler.size > 0, gorevler: [...aktifler.keys()], liste });
      }

      if (req.method === 'POST' && url.pathname === '/api/sohbetler/yeni') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        return cevapJson(res, 200, { ok: true, id: yeniSohbet() });
      }

      if (req.method === 'POST' && url.pathname === '/api/sohbetler/sec') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let veri = {};
        try {
          veri = await govdeOku(req);
        } catch {}
        if (!kayitBul(veri.id)) return cevapJson(res, 404, { hata: 'Sohbet bulunamadı' });
        if (veri.id !== indeks.aktif) {
          // Önceki sohbetin görevi çalışmaya devam eder.
          indeks.aktif = veri.id;
          indeksKaydet();
        }
        return cevapJson(res, 200, { ok: true, id: indeks.aktif });
      }

      if (req.method === 'POST' && url.pathname === '/api/sohbetler/sil') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let veri = {};
        try {
          veri = await govdeOku(req);
        } catch {}
        if (!kayitBul(veri.id)) return cevapJson(res, 404, { hata: 'Sohbet bulunamadı' });
        gorevDurdur(veri.id);
        indeks.liste = indeks.liste.filter((k) => k.id !== veri.id);
        try {
          fs.unlinkSync(sohbetDosyasi(veri.id));
        } catch {}
        if (!indeks.liste.length) indeks.aktif = sohbetOlustur();
        else if (!kayitBul(indeks.aktif)) indeks.aktif = enYeniId();
        indeksKaydet();
        logla('sohbet silindi: ' + veri.id);
        return cevapJson(res, 200, { ok: true, aktif: indeks.aktif });
      }

      if (req.method === 'POST' && url.pathname === '/api/dosya') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });

        let veri;
        try {
          veri = await govdeOkuHam(req);
        } catch (e) {
          return cevapJson(res, 413, { hata: e.message });
        }
        if (!veri.length) return cevapJson(res, 400, { hata: 'Boş dosya' });

        let ad = 'dosya';
        try {
          ad = decodeURIComponent(String(req.headers['x-dosya-adi'] || 'dosya'));
        } catch {}
        ad = path.basename(ad)
          .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
          .replace(/[. ]+$/, '')
          .trim();
        if (!ad) ad = 'dosya';
        if (ad.length > 120) {
          const uzanti = path.extname(ad).slice(0, 12);
          ad = ad.slice(0, 100) + uzanti;
        }

        const klasor = path.join(PROJE, 'gelen');
        fs.mkdirSync(klasor, { recursive: true });
        const parca = path.parse(ad);
        let hedef = path.join(klasor, ad);
        let sayac = 2;
        while (fs.existsSync(hedef)) {
          hedef = path.join(klasor, parca.name + '-' + sayac + parca.ext);
          sayac++;
        }

        try {
          fs.writeFileSync(hedef, veri);
        } catch (e) {
          return cevapJson(res, 500, { hata: 'Dosya kaydedilemedi: ' + e.message });
        }

        logla(`dosya alındı: ${hedef} (${veri.length} bayt)`);
        return cevapJson(res, 200, {
          ok: true,
          yol: hedef,
          ad: path.basename(hedef),
          boyut: veri.length,
        });
      }

      // ---- Ses: mikrofon kaydı → yazı (EVREN ASR) ----
      if (req.method === 'POST' && url.pathname === '/api/ses/yaz') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let ses;
        try {
          ses = await govdeOkuHam(req, 25 * 1024 * 1024);
        } catch (e) {
          return cevapJson(res, 413, { hata: e.message });
        }
        if (!ses.length) return cevapJson(res, 400, { hata: 'Boş kayıt' });
        const ayar = evrenAyarlari();
        if (!ayar.anahtar) return cevapJson(res, 500, { hata: 'API anahtarı bulunamadı' });
        const tur = String(req.headers['content-type'] || 'audio/wav').split(';')[0].trim();
        const uzanti = tur.includes('webm') ? 'webm' : tur.includes('ogg') ? 'ogg' : tur.includes('mp4') ? 'm4a' : 'wav';
        const adres = ayar.taban.replace(/\/+$/, '') + '/v1/audio/transcriptions';
        const dene = (dilli) => {
          const f = new FormData();
          f.append('file', new Blob([ses], { type: tur }), 'ses.' + uzanti);
          f.append('model', ASR_MODEL);
          if (dilli) f.append('language', 'tr');
          f.append('response_format', 'json');
          return fetch(adres, {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + ayar.anahtar },
            body: f,
            signal: AbortSignal.timeout(60000),
          });
        };
        try {
          let y = await dene(true);
          if (y.status === 400 || y.status === 422) y = await dene(false); // dil alanı kabul edilmezse onsuz dene
          const govde = await y.text();
          if (!y.ok) {
            logla(`ses tanıma hatası: HTTP ${y.status} ${govde.slice(0, 300)}`);
            return cevapJson(res, 502, { hata: `EVREN ses tanıma HTTP ${y.status}: ${govde.slice(0, 200)}` });
          }
          let metin = '';
          try {
            metin = String(JSON.parse(govde).text || '');
          } catch {
            metin = govde;
          }
          metin = metin.replace(/^\s*language\s+\S+\s*<asr_text>/i, '').replace(/<\/?asr_text>/gi, '').trim();
          logla(`ses tanıma: ${ses.length} bayt → ${metin.length} karakter`);
          return cevapJson(res, 200, { metin });
        } catch (e) {
          logla('ses tanıma hatası: ' + (e && e.message ? e.message : e));
          return cevapJson(res, 502, { hata: 'Ses tanıma çalışmadı: ' + (e && e.message ? e.message : e) });
        }
      }

      // ---- Ses: yazı → konuşma (EVREN TTS) ----
      if (req.method === 'POST' && url.pathname === '/api/ses/oku') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let veri;
        try {
          veri = await govdeOku(req, 50000);
        } catch (e) {
          return cevapJson(res, 400, { hata: e.message });
        }
        const metin = String(veri.metin || '').trim().slice(0, 4000);
        if (!metin) return cevapJson(res, 400, { hata: 'Boş metin' });
        const ayar = evrenAyarlari();
        if (!ayar.anahtar) return cevapJson(res, 500, { hata: 'API anahtarı bulunamadı' });
        try {
          const y = await fetch(ayar.taban.replace(/\/+$/, '') + '/v1/audio/speech', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + ayar.anahtar, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: TTS_MODEL, voice: SES_VARSAYILAN, input: metin, response_format: 'mp3' }),
            signal: AbortSignal.timeout(90000),
          });
          if (!y.ok) {
            const t = await y.text();
            logla(`seslendirme hatası: HTTP ${y.status} ${t.slice(0, 300)}`);
            return cevapJson(res, 502, { hata: `EVREN seslendirme HTTP ${y.status}: ${t.slice(0, 200)}` });
          }
          const tampon = Buffer.from(await y.arrayBuffer());
          res.writeHead(200, {
            'Content-Type': y.headers.get('content-type') || 'audio/mpeg',
            'Content-Length': tampon.length,
            'Cache-Control': 'no-store',
          });
          return res.end(tampon);
        } catch (e) {
          logla('seslendirme hatası: ' + (e && e.message ? e.message : e));
          return cevapJson(res, 502, { hata: 'Seslendirme çalışmadı: ' + (e && e.message ? e.message : e) });
        }
      }

      // ---- Doğrudan EVREN LLM (OpenAI uyumlu) çağrısı ----
      // gövde: { mesaj | mesajlar, model?, zincir?, thinking?, reasoningEffort?, maxTokens?, sicaklik?, topP?, sistem?, araclar? }
      if (req.method === 'POST' && url.pathname === '/api/llm') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let veri;
        try {
          veri = await govdeOku(req, 2000000);
        } catch (e) {
          return cevapJson(res, 400, { hata: e.message });
        }
        const istem = veri.mesajlar || (typeof veri.mesaj === 'string' ? veri.mesaj : '');
        if (!istem || (Array.isArray(istem) && !istem.length)) return cevapJson(res, 400, { hata: 'mesaj veya mesajlar alanı gerekli' });
        try {
          const r = await evrenSohbet(istem, {
            model: veri.model,
            zincir: veri.zincir,
            thinking: veri.thinking === true,
            reasoningEffort: veri.reasoningEffort,
            maxTokens: veri.maxTokens,
            sicaklik: veri.sicaklik,
            topP: veri.topP,
            sistem: veri.sistem,
            araclar: veri.araclar,
            yanitFormati: veri.yanitFormati,
            zamanAsimiMs: veri.zamanAsimiMs,
          });
          logla(`/api/llm: ${r.model} ${r.sureMs} ms · ${r.metin.length} karakter`);
          return cevapJson(res, 200, { ok: true, ...r });
        } catch (e) {
          logla('LLM çağrısı hatası: ' + (e && e.message ? e.message : e));
          return cevapJson(res, 502, { hata: e && e.message ? e.message : String(e), hatalar: (e && e.hatalar) || [] });
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/llm/modeller') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        try {
          return cevapJson(res, 200, { ok: true, modeller: await evrenModeller() });
        } catch (e) {
          return cevapJson(res, 502, { hata: e && e.message ? e.message : String(e) });
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/sohbet') {
        return sohbetBaslat(req, res);
      }

      if (req.method === 'POST' && url.pathname === '/api/durdur') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        let veri = {};
        try {
          veri = await govdeOku(req);
        } catch {}
        const hedef = idGecerli(veri.id) ? veri.id : indeks.aktif;
        if (gorevDurdur(hedef)) logla('görev kullanıcı tarafından durduruldu: ' + hedef);
        return cevapJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/kapat') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        logla('sunucu arayüzden kapatılıyor');
        hepsiniDurdur();
        cevapJson(res, 200, { ok: true });
        // Yanıt istemciye ulaşsın diye kısa bir gecikmeyle kapat
        setTimeout(() => process.exit(0), 400);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/yeni') {
        if (!yetkili(req)) return cevapJson(res, 403, { hata: 'Yetkisiz istek' });
        return cevapJson(res, 200, { ok: true, id: yeniSohbet() });
      }

      cevapJson(res, 404, { hata: 'Bulunamadı' });
    } catch (e) {
      logla('sunucu hatası: ' + (e && e.stack ? e.stack : e));
      if (!res.headersSent) cevapJson(res, 500, { hata: 'Sunucu hatası' });
      else res.end();
    }
  });
}

const sunucu = sunucuKur();

sunucu.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    // Zaten çalışan bir YZERA var; sessizce çekil.
    process.exit(0);
  }
  logla('dinleme hatası: ' + e.message);
  process.exit(1);
});

sunucu.listen(PORT, '127.0.0.1', () => {
  logla(`YZERA çevrimiçi — http://127.0.0.1:${PORT}`);
  console.log(`Arayüz: http://127.0.0.1:${PORT}/?g=${GIRIS}`); // yalnızca konsola, log dosyasına yazılmaz
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
