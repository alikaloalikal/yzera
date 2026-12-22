# YZERA — Yapay Zeka Ajanı · AI Agent

**[🇹🇷 Türkçe](#-türkçe) · [🇬🇧 English](#-english)**

Tarayıcıda açılan sade bir sohbet arayüzü + bilgisayarınızda çalışan yerel bir köprü sunucusu.
Model tarafı EVREN LLM API'sinde çalışır; istenirse bilgisayarda komut çalıştırıp dosya okuyup yazabilir.

> **Kodlama bilgisi olmadan ve tek satır kod yazmadan %100 ORGANİK yapay zeka araçları ile geliştirilmiş olup, arayüz ve eklentiler vs. vs. YZERA ile geliştirilmiştir.**
>
> *Built without any coding knowledge and without writing a single line of code, developed with 100% ORGANIC AI tools; its interface, add-ons, etc. were developed with YZERA.*

![YZERA ana sayfa](screenshots/01-main-tr.png)

![YZERA sohbet](screenshots/02-main-tr.png)

---

## 🇹🇷 Türkçe

### ✨ Ne yapar?
- 💬 **Sohbet asistanı:** akışlı yanıt, Markdown, kod blokları, tıklanabilir onay düğmeleri (`[[düğme: ...]]`), sohbet geçmişi.
- 🧰 **Hazır araçlar:** Hatırlatmalar, Yapılacaklar, Hesap Makinesi, Windows Ayarları, Sistem Durumu. Günlük Özet, Hava Durumu, Namaz Vakitleri, Haberler, Son Depremler ve Döviz/Altın bölümleri bu sürümde kapalıdır; tıklanınca bilgi notu gösterir.
- ⚙️ **Ayarlar penceresi:** Dil (Türkçe/English — anında tüm arayüzü çevirir), Şehir, Varsayılan model, EVREN API adresi ve anahtarı.
- ➕ **Ek API'ler:** **＋ Ekle** ile Görsel üretimi (NVIDIA FLUX), Video (Hugging Face LTX) veya kendi özel API anahtarınızı ekleyin.
- 🎙️ **Ses:** konuşmayı yazıya çevirme (mikrofon) ve yanıtı seslendirme.
- 🖼️ **Görsel / video:** NVIDIA ile görsel üretimi, görselden video (Cosmos / Hugging Face).
- 🌐 **İki dil:** tek tıkla Türkçe ⇄ English; seçim otomatik kaydedilir.
- 🔒 **Yerel sunucu:** yalnızca `127.0.0.1` üzerinde çalışır; ayarlar bu bilgisayarda `ayarlar.json` dosyasında kalır. Mesajlarınız yanıt üretilmesi için EVREN API'ye gönderilir.

### 🛠️ Nasıl geliştirildi?
- Tamamen **yapay zeka araçlarıyla**, tek satır kod yazmadan; arayüz, sunucu ve eklentiler **YZERA** ile geliştirildi.
- Sohbet ve araç çağrıları **EVREN LLM API** (OpenAI uyumlu uç nokta) üzerinden çalışır; araçlı görevler Claude Code CLI ile yürütülür.
- Arayüz tek bir HTML dosyasıdır (harici kütüphane yok); sunucu Node.js ile yazılmıştır.

### 🚀 Neler yapabilirsiniz?
- Kendi **veri setinizi / modelinizi** EVREN'de eğitip buraya bağlamak.
- **＋ Ekle** ile yeni API modülleri (görsel, video, ses, özel servisler) eklemek.
- Yeni **araç komutları** yazmak (hatırlatma, yapılacaklar gibi hazır yanıtlar).
- **Dil paketi** eklemek (şu an Türkçe ve English).
- Arayüzü kendi markanıza göre özelleştirmek.

> Gerekli API anahtarları tanımlandıktan sonra gerisi tamamen sizin hayal gücünüze kalır: YZERA'yı kendi iş akışınıza, kendi araçlarınıza ve kendi fikirlerinize göre dilediğiniz gibi genişletebilirsiniz.

### ⚡ Kurulum
1. Klasörü bir yere kopyalayın (örn. `%USERPROFILE%\yzera`; başkalarının okuyamayacağı kendi kullanıcı klasörünüz olsun), içinde terminal açın.
2. EVREN API anahtarınızı girin: `.evren_api_key` dosyasına yalnızca `evren_llm_...` yazın ya da `EVREN_LLM_API_KEY` ortam değişkenini kullanın.
3. Claude Code CLI'yi EVREN'e yönlendirin: `ANTHROPIC_BASE_URL=https://evren-llmapi.ssyz.org.tr` ve `ANTHROPIC_AUTH_TOKEN=evren_llm_...` (ortam değişkeni ya da `~/.claude/settings.json`).
4. `baslat.cmd` dosyasına çift tıklayın (ya da `node sunucu.js` çalıştırın) → YZERA ayrı bir Edge penceresinde açılır (elle başlattıysanız konsolda yazan `?g=...` içeren adresi açın). `baslat.cmd`, arayüzdeki **aç** düğmesi için kullanıcı hesabınıza `yzera://` bağlantısını kaydeder.
5. İsteğe bağlı: NVIDIA görsel / Hugging Face video için anahtarları **Ayarlar → ＋ Ekle** bölümünden ekleyin.

**Gereksinimler:** Windows 10/11, Node.js 18+, Claude Code CLI, EVREN LLM API anahtarı.
İsteğe bağlı: video için Python + `pip install gradio_client`; Chrome bağlantısı için `YZERA_CHROME=1` ve `npm install -g chrome-devtools-mcp@1.14.0`.

### 📁 Dosyalar
| Dosya | Görev |
|---|---|
| `baslat.cmd`, `baslat.ps1` | Tek tıkla başlatma |
| `index.html` | Tek dosyalık arayüz (TR/EN) |
| `sunucu.js` | Yerel köprü sunucusu: sohbet akışı, araçlar, ayarlar, ses |
| `ayarlar.js` | Kalıcı ayarlar ve ek API anahtarları (`ayarlar.json`) |
| `araclar.js` | Hatırlatma, yapılacaklar, Windows araçları, kapalı bölüm notları |
| `evren_llm.js` | EVREN LLM API istemcisi (OpenAI uyumlu) |
| `gorsel.js`, `video_hf.py` | Görsel ve video üretimi (isteğe bağlı) |
| `yzera-kure.js`, `yzera.mp4` | Üst logo küresi ve açılış videosu |

### ⚠️ Güvenlik
Sunucu yalnızca `127.0.0.1` dinler; anahtarlar kaynak koda gömülmez. Araçlı çalışma Claude Code CLI'yi `--dangerously-skip-permissions` ile çalıştırır — yani komutlar **onay sorulmadan** çalışır ve Windows hesabınızın erişebildiği tüm dosyalara erişebilir. Chrome bağlantısı varsayılan olarak kapalıdır; `YZERA_CHROME=1` ile açarsanız model açık Chrome tarayıcınıza erişebilir. Web'den okunan kötü niyetli içerikler modeli yönlendirebilir; yalnızca güvendiğiniz bir makinede ve riskini bilerek kullanın. Arayüz, kullanıcı klasörünüzdeki `.yzera-giris` anahtarıyla açılır; bu dosyayı ve `?g=` içeren adresi paylaşmayın. EVREN LLM API kullanım şartlarına tabidir.

### 📄 Lisans
MIT — ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.

---

## 🇬🇧 English

### ✨ What can it do?
- 💬 **Chat assistant:** streaming replies, Markdown, code blocks, clickable confirm buttons (`[[düğme: ...]]`), chat history.
- 🧰 **Built-in tools:** Reminders, To-Do List, Calculator, Windows Settings, System Status. Daily Summary, Weather, Prayer Times, News, Recent Earthquakes and Exchange Rates/Gold are turned off in this release and only show a notice.
- ⚙️ **Settings window:** Language (Türkçe/English — switches the whole UI instantly), City, Default model, EVREN API address and key.
- ➕ **Extra APIs:** add Image generation (NVIDIA FLUX), Video (Hugging Face LTX) or your own custom API key with **＋ Add**.
- 🎙️ **Voice:** speech to text (microphone) and read replies aloud.
- 🖼️ **Image / video:** generate images with NVIDIA, turn an image into video (Cosmos / Hugging Face).
- 🌐 **Two languages:** one-click Türkçe ⇄ English; the choice is saved automatically.
- 🔒 **Local server:** runs only on `127.0.0.1`; settings are stored on your computer in `ayarlar.json`. Your messages are sent to the EVREN API to generate replies.

### 🛠️ How was it built?
- Entirely with **AI tools, without writing a single line of code**; the interface, server and add-ons were developed with **YZERA**.
- Chat and tool calls run through the **EVREN LLM API** (OpenAI-compatible endpoint); tool-using tasks are handled by the Claude Code CLI.
- The interface is a single HTML file (no external libraries); the server is written in Node.js.

### 🚀 What can you do with it?
- Train your own **dataset / model** on EVREN and plug it in.
- Add new API modules (image, video, audio, custom services) via **＋ Add**.
- Write new **tool commands** (like the built-in reminders and to-do list).
- Add **language packs** (currently Turkish and English).
- Customise the interface for your own brand.

> Once the required API keys are in place, the rest is limited only by your imagination: extend YZERA however you like to fit your own workflow, your own tools and your own ideas.

### ⚡ Setup
1. Copy the folder somewhere (e.g. `%USERPROFILE%\yzera`, a folder inside your own user profile) and open a terminal in it.
2. Add your EVREN API key: put only `evren_llm_...` in `.evren_api_key`, or use the `EVREN_LLM_API_KEY` environment variable.
3. Point Claude Code CLI to EVREN: `ANTHROPIC_BASE_URL=https://evren-llmapi.ssyz.org.tr` and `ANTHROPIC_AUTH_TOKEN=evren_llm_...` (environment variables or `~/.claude/settings.json`).
4. Double-click `baslat.cmd` (or run `node sunucu.js`) → YZERA opens in its own Edge window (if started manually, open the `?g=...` address printed in the console). `baslat.cmd` registers a `yzera://` link for your user account so the **open** button in the UI works.
5. Optional: add NVIDIA image / Hugging Face video keys from **Settings → ＋ Add**.

**Requirements:** Windows 10/11, Node.js 18+, Claude Code CLI, EVREN LLM API key.
Optional: Python + `pip install gradio_client` for video; `YZERA_CHROME=1` and `npm install -g chrome-devtools-mcp@1.14.0` for the Chrome connection.

### 📁 Files
| File | Purpose |
|---|---|
| `baslat.cmd`, `baslat.ps1` | One-click start |
| `index.html` | Single-file interface (TR/EN) |
| `sunucu.js` | Local bridge server: chat stream, tools, settings, voice |
| `ayarlar.js` | Persistent settings and extra API keys (`ayarlar.json`) |
| `araclar.js` | Reminders, to-do, Windows tools, notices for disabled sections |
| `evren_llm.js` | EVREN LLM API client (OpenAI-compatible) |
| `gorsel.js`, `video_hf.py` | Image and video generation (optional) |
| `yzera-kure.js`, `yzera.mp4` | Header logo sphere and intro video |

### ⚠️ Security
The server listens on `127.0.0.1` only; keys are never hard-coded. Tool-using mode runs Claude Code CLI with `--dangerously-skip-permissions` — so commands run **without asking for confirmation** and can access every file your Windows account can access. The Chrome connection is off by default; if you enable it with `YZERA_CHROME=1`, the model can access your open Chrome browser. Malicious content read from the web could steer the model; use it only on a machine you trust and at your own risk. The interface opens with the key in `.yzera-giris` in your user folder; do not share that file or the `?g=` address. Subject to the EVREN LLM API terms of service.

---

## 🔎 Veri, üçüncü taraf hizmetler ve haklar · Data, third parties and rights

**Verileriniz nereye gider?** Mesajlar, ekler ve ses kayıtları EVREN API'ye; görsel/video istemleri ve kaynak görseller NVIDIA ve Hugging Face'e (yalnızca kullanırsanız). Araçlı modda model web'de arama yapabilir ve sayfa okuyabilir.

**Where does your data go?** Messages, attachments and voice recordings go to the EVREN API; image/video prompts and source images to NVIDIA and Hugging Face (only if you use them). In tool mode the model can search and read the web.

**Claude Code:** Anthropic, Claude Code'un Claude dışı modellere yönlendirilmesini desteklemez; kullanım şartları sizin sorumluluğunuzdadır. · Anthropic does not support routing Claude Code to non-Claude models; complying with its terms is your responsibility.

**Veri kaynakları · Data sources:** Bu sürümde hazır hava, namaz, haber, deprem veya döviz veri kaynağı yoktur. · This release bundles no weather, prayer time, news, earthquake or exchange rate data source.

---

### 📄 License
MIT — see [LICENSE](LICENSE)

MIT lisansı kaynak kod içindir; YZERA adı, logo, simge ve video kapsam dışıdır. · The MIT license covers the source code; the YZERA name, logo, icon and video are excluded.
