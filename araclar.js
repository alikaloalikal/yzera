'use strict';
/*
  YZERA — jenerik günlük araçlar (model çalışmadan yanıtlanır):
  günlük özet, hava durumu, döviz, namaz vakitleri, son depremler,
  hatırlatmalar, yapılacaklar listesi, Windows ayarları / hesap makinesi, bilgisayar durumu.
  Ayarlar ayarlar.js üzerinden okunur (dil, şehir).
  Hatırlatma ve yapılacaklar yalnızca bu bilgisayardaki notlar.json dosyasında tutulur.
*/
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const ayarlar = require('./ayarlar');

const NOT_DOSYA = path.join(__dirname, 'notlar.json');
const en = () => ayarlar.dil() === 'en';
const kucuk = (x) => String(x).toLocaleLowerCase('tr');
const basHarf = (x) => String(x).charAt(0).toLocaleUpperCase('tr') + String(x).slice(1);
const tr = (n) => Number(n).toLocaleString('tr-TR', { maximumFractionDigits: 2 });
const zamanYaz = (t) => new Date(t).toLocaleString(en() ? 'en-GB' : 'tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const derece = (x) => `${Math.round(x)}°`;

// ---- Kapalı bölümler ---------------------------------------------------------
// Bu sürümde üçüncü taraf veri kaynağı yoktur; bölümler yalnızca bilgi notu gösterir.
const BOLUM = {
  ozet: ['Günlük özet', 'Daily summary'],
  hava: ['Hava durumu', 'Weather', 'https://www.mgm.gov.tr/'],
  namaz: ['Namaz vakitleri', 'Prayer times', 'https://namazvakitleri.diyanet.gov.tr/'],
  haber: ['Haberler', 'News'],
  deprem: ['Son depremler', 'Recent earthquakes', 'https://deprem.afad.gov.tr/'],
  doviz: ['Döviz ve altın', 'Exchange rates and gold', 'https://www.tcmb.gov.tr/'],
};
function kapali(ad) {
  const [trAd, enAd, adres] = BOLUM[ad];
  const e = en();
  return Promise.resolve([
    `### ${e ? enAd : trAd}`,
    e ? 'This section is turned off in this release. No data source is bundled, so that no third-party data is used without permission.'
      : 'Bu bölüm bu sürümde kapalıdır. Üçüncü taraf verileri izinsiz kullanılmasın diye hazır bir veri kaynağı eklenmemiştir.',
    '',
    e ? 'You can connect your own source, one whose terms you have accepted, in `araclar.js`.'
      : 'Kullanım şartlarını kabul ettiğiniz kendi veri kaynağınızı `araclar.js` dosyasından bağlayabilirsiniz.',
    ...(adres ? ['', `${e ? 'Official site' : 'Resmî site'}: [${new URL(adres).hostname}](${adres})`] : []),
  ].join('\n'));
}
const hava = () => kapali('hava');
const namaz = () => kapali('namaz');
const haber = () => kapali('haber');
const deprem = () => kapali('deprem');
const doviz = () => kapali('doviz');
const ozet = () => kapali('ozet');

// ---- Hatırlatmalar ve yapılacaklar (yerel notlar.json) ----------------------
function oku() {
  try {
    const d = JSON.parse(fs.readFileSync(NOT_DOSYA, 'utf8'));
    return { liste: Array.isArray(d.liste) ? d.liste : [], hatirlat: Array.isArray(d.hatirlat) ? d.hatirlat : [] };
  } catch (e) {
    if (e.code === 'ENOENT') return { liste: [], hatirlat: [] };
    throw e;
  }
}
const yaz = (d) => fs.writeFileSync(NOT_DOSYA, JSON.stringify(d, null, 2), 'utf8');
function hatirlatEkle(metin, zaman) {
  const d = oku();
  d.hatirlat.push({ metin, zaman });
  yaz(d);
  return en() ? `OK: **${metin}**, ${zamanYaz(zaman)}.` : `Tamam: **${metin}**, ${zamanYaz(zaman)}.`;
}
// Süresi gelen hatırlatmalar, sunucu açıkken açılır pencereyle gösterilir (yalnızca Windows).
if (process.platform === 'win32') {
  setInterval(() => {
    try {
      const d = oku();
      const gelen = d.hatirlat.filter((h) => h.zaman <= Date.now());
      if (!gelen.length) return;
      d.hatirlat = d.hatirlat.filter((h) => !gelen.includes(h));
      yaz(d);
      for (const h of gelen) {
        execFile('powershell.exe', ['-NoProfile', '-Command',
          "(New-Object -ComObject WScript.Shell).Popup($env:NOT, 0, 'YZERA hatırlatma', 4160)"],
        { env: { ...process.env, NOT: h.metin }, windowsHide: true }, () => {});
      }
    } catch (e) { console.error('hatırlatma:', e.message); }
  }, 20000).unref();
}

// ---- Windows araçları -------------------------------------------------------
function ac(hedef, ad) {
  const [program, arg] = hedef.startsWith('http')
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', hedef]]
    : hedef === 'calc.exe' ? ['calc.exe', []] : ['explorer.exe', [hedef]];
  const s = spawn(program, arg, { detached: true, stdio: 'ignore' });
  s.on('error', (e) => console.error('açılamadı:', e.message));
  s.unref();
  return hedef.startsWith('http') ? `${ad} ${en() ? 'is opening' : 'açılıyor'}. [${en() ? 'If it does not open, click here' : 'Açılmazsa tıklayın'}](${hedef})` : `${ad} ${en() ? 'is opening' : 'açılıyor'}.`;
}
function durum() {
  if (process.platform !== 'win32') return Promise.resolve(en() ? 'System status is only supported on Windows.' : "Bilgisayar durumu yalnızca Windows'ta desteklenir.");
  const e = en();
  const komut = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" +
    "$o=Get-CimInstance Win32_OperatingSystem;$c=Get-CimInstance Win32_Processor;" +
    `'- ${e ? 'CPU load' : 'İşlemci yükü'}: %'+($c|Measure-Object LoadPercentage -Average).Average;` +
    `'- ${e ? 'Memory' : 'Bellek'}: {0:N1} / {1:N1} GB ${e ? 'used' : 'dolu'}' -f (($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)/1MB),($o.TotalVisibleMemorySize/1MB);` +
    `Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3'|%{'- {0} {1:N0} GB ${e ? 'free' : 'boş'} / {2:N0} GB' -f $_.DeviceID,($_.FreeSpace/1GB),($_.Size/1GB)};` +
    "Get-PhysicalDisk|%{'- {0}: {1}' -f $_.FriendlyName,$_.HealthStatus}";
  return new Promise((tamam, hata) => execFile('powershell.exe', ['-NoProfile', '-Command', komut],
    { windowsHide: true, timeout: 20000 }, (err, cikti) => (err ? hata(err) : tamam((e ? '### System status\n' : '### Bilgisayar durumu\n') + cikti.trim()))));
}

// ---- Komut tanıma (Türkçe + English) ---------------------------------------
function tani(mesaj) {
  const ham = String(mesaj || '').trim().replace(/^uygula:\s*/i, '').replace(/[.!?]+$/, '').replace(/’/g, "'");
  const m = ham.toLocaleLowerCase('tr');
  const me = ham.toLocaleLowerCase('en');
  let e;
  // --- hatırlatma ekleme ---
  if ((e = ham.match(/^(\d+)\s*(dakika|dk|saat) sonra (.+?) hatırlat$/i))) {
    return () => hatirlatEkle(e[3], Date.now() + e[1] * (e[2].toLowerCase() === 'saat' ? 36e5 : 6e4));
  }
  if ((e = me.match(/^remind me in (\d+)\s*(minutes?|mins?|hours?|hrs?) (?:to )?(.+)$/))) {
    return () => hatirlatEkle(e[3], Date.now() + e[1] * (/^h/.test(e[2]) ? 36e5 : 6e4));
  }
  if ((e = ham.match(/^(yarın )?(?:saat )?([01]?\d|2[0-3])[:.]([0-5]\d)(?:'?[dt][ea])? (.+?) hatırlat$/i))) {
    return () => { const t = new Date(); t.setHours(Number(e[2]), Number(e[3]), 0, 0); if (e[1] || t <= new Date()) t.setDate(t.getDate() + 1); return hatirlatEkle(e[4], t.getTime()); };
  }
  if ((e = me.match(/^remind me (tomorrow )?(?:at )?([01]?\d|2[0-3])[:.]([0-5]\d) (?:to )?(.+)$/))) {
    return () => { const t = new Date(); t.setHours(Number(e[2]), Number(e[3]), 0, 0); if (e[1] || t <= new Date()) t.setDate(t.getDate() + 1); return hatirlatEkle(e[4], t.getTime()); };
  }
  if (/^hatırlat(ma|ıcı)(lar|ları)( göster)?$/.test(m) || /^(my )?reminders?( list)?$/.test(me)) {
    return () => oku().hatirlat.map((h) => `- ${h.metin}, ${zamanYaz(h.zaman)}`).join('\n') || (en() ? 'No pending reminders.' : 'Bekleyen hatırlatma yok.');
  }
  // --- liste ---
  if ((e = ham.match(/^listeye (.+) ekle$/i))) {
    return () => { const d = oku(); d.liste.push(e[1]); yaz(d); return (en() ? 'Added to the list: ' : 'Listeye eklendi: ') + '**' + e[1] + '**'; };
  }
  if ((e = me.match(/^add (.+?) to (the |my )?(to-?do |todo )?list$/))) {
    return () => { const d = oku(); d.liste.push(e[1]); yaz(d); return (en() ? 'Added to the list: ' : 'Listeye eklendi: ') + '**' + e[1] + '**'; };
  }
  if ((e = m.match(/^listeden (.+) (sil|çıkar)$/))) {
    return () => { const d = oku(); const n = d.liste.length; d.liste = d.liste.filter((x) => kucuk(x) !== e[1]); yaz(d); return n === d.liste.length ? (en() ? 'Not found in the list.' : 'Listede bulunamadı.') : (en() ? 'Removed from the list.' : 'Listeden silindi.'); };
  }
  if ((e = me.match(/^remove (.+?) from (the |my )?(to-?do |todo )?list$/))) {
    return () => { const d = oku(); const n = d.liste.length; d.liste = d.liste.filter((x) => kucuk(x) !== e[1]); yaz(d); return n === d.liste.length ? (en() ? 'Not found in the list.' : 'Listede bulunamadı.') : (en() ? 'Removed from the list.' : 'Listeden silindi.'); };
  }
  if (/^(liste|listem|listeyi göster|yapılacaklar)$/.test(m) || /^(my )?(to-?do list|todo|list)$/.test(me)) {
    return () => oku().liste.map((x) => `- ${x}`).join('\n') || (en() ? 'The list is empty.' : 'Liste boş.');
  }
  // --- bilgiler ---
  if (/^günlük (özet|bilgiler|bilgi)( ver| göster)?$/.test(m) || /^(daily summary|summary of the day|daily brief|overview)$/.test(me)) return ozet;
  if (/^(hava durumu|hava nasıl|hava|hava raporu)$/.test(m) || /^(weather|weather report|forecast)$/.test(me)) return () => hava(ayarlar.sehir());
  const hv = ham.match(/^(.+?)\s+(hava durumu|hava|hava raporu)$/i);
  if (hv && hv[1].trim() && !/^(bugün|şu an|güncel|bana)$/i.test(hv[1].trim())) return () => hava(hv[1].trim());
  const hve = ham.match(/^(?:weather|forecast)\s+(?:in\s+)?([A-Za-zÇĞİÖŞÜçğıöşü\s]+)$/i);
  if (hve && hve[1].trim()) return () => hava(hve[1].trim());
  if (/^(namaz vakitleri|namaz vakti|namaz|ezan kaçta|ezan vakti|ezan)$/.test(m) || /^(prayer times|prayer time|salah times|namaz times)$/.test(me)) return () => namaz(ayarlar.sehir());
  const nv = ham.match(/^(.+?)\s+(namaz vakitleri|ezan kaçta|namaz vakti)$/i);
  if (nv && nv[1].trim() && !/^(bugün|şu an|güncel|bana)$/i.test(nv[1].trim())) return namaz;
  if (/^(haberler|haber|son dakika|gündem)$/.test(m) || /^(news|headlines|latest news)$/.test(me)) return haber;
  if (/^(altın|altin|gram altın|altın fiyatı|altın fiyatları)( kaç| ne kadar)?$/.test(m) || /^gold( price)?$/.test(me)) return doviz;
  if (/^(son )?deprem(ler)?$/.test(m) || /^(recent )?earthquakes?$/.test(me)) return deprem;
  if (/^(dolar|euro|döviz)( kuru)?( kaç| ne kadar| fiyatı)?$/.test(m) || /^(exchange rates?|usd|eur|dollar|euro)$/.test(me)) return doviz;
  // --- Windows araçları ---
  if (/^(windows )?ayarlar(ı)?( aç)?$/.test(m) || /^(windows )?settings$/.test(me)) return () => ac('ms-settings:', en() ? 'Settings' : 'Ayarlar');
  if (/^ekran ayarları(nı)?( aç)?$/.test(m) || /^display settings$/.test(me)) return () => ac('ms-settings:display', en() ? 'Display settings' : 'Ekran ayarları');
  if (/^hesap makinesi(ni)?( aç)?$/.test(m) || /^(open )?calculator$/.test(me)) return () => ac('calc.exe', en() ? 'Calculator' : 'Hesap makinesi');
  if (/^(bilgisayar|sistem) durumu$/.test(m) || /^durumu göster$/.test(m) || /^(system status|show status|system info)$/.test(me)) return durum;
  return null;
}

function aracIslem(mesaj) {
  const is = tani(mesaj);
  return is ? Promise.resolve().then(is).catch((e) => (en() ? 'Failed: ' : 'Yapılamadı: ') + e.message) : null;
}

module.exports = { aracIslem, oku };
