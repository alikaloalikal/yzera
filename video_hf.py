# -*- coding: utf-8 -*-
"""YZERA — Hugging Face (Lightricks LTX) ile görselden video. gorsel.js tarafından çağrılır.
Kullanım: python video_hf.py <kaynak.jpg> <cikti_dosyasi> "<hareket tarifi>"
Gerekli: pip install gradio_client   +   HF_TOKEN
Çıkış kodu: 0 başarılı, 3 kota dolu, 1 diğer hatalar. Mesaj stdout'a yazılır.
"""
import os
import shutil
import sys
import time

SPACE = os.environ.get("HF_SPACE", "Lightricks/LTX-2-3")
SURE = float(os.environ.get("HF_SURE", "2"))
BOYUT = int(os.environ.get("HF_BOYUT", "768"))
BEKLE = 900  # sn


def kota_hatasi(m):
    m = m.lower()
    return any(k in m for k in ("quota", "zerogpu", "exceeded", "runs limit", "rate limit", "too many"))


def tek(jpg, cikti, istem, tok):
    from gradio_client import Client, handle_file
    try:
        c = Client(SPACE, token=tok)
    except TypeError:  # eski gradio_client sürümü
        c = Client(SPACE, hf_token=tok)
    job = c.submit(input_image=handle_file(jpg), prompt=istem, duration=SURE, enhance_prompt=False,
                   seed=10, randomize_seed=True, height=BOYUT, width=BOYUT, api_name="/generate_video")
    bas = time.time()
    while not job.done():
        if time.time() - bas > BEKLE:
            job.cancel()
            raise RuntimeError("Hugging Face %d sn içinde yanıt vermedi" % BEKLE)
        time.sleep(1)
    sonuc = job.result()
    v = sonuc[0] if isinstance(sonuc, (list, tuple)) else sonuc
    if isinstance(v, dict):
        v = v.get("video") or v.get("path")
        if isinstance(v, dict):
            v = v.get("path")
    if not v or not os.path.exists(v):
        raise RuntimeError("video dosyası dönmedi: " + str(sonuc)[:200])
    shutil.copy(v, cikti)


def main():
    if len(sys.argv) < 4:
        print("kullanım: video_hf.py kaynak.jpg cikti istem")
        return 1
    jpg, cikti, istem = sys.argv[1], sys.argv[2], " ".join(sys.argv[3:])
    try:
        import gradio_client  # noqa: F401
    except ImportError:
        print("gradio_client kurulu değil. Çalıştır:  pip install gradio_client")
        return 1
    tok = os.environ.get("HF_TOKEN", "").strip() or None
    if tok is None:
        print("UYARI: HF_TOKEN yok, anonim kota çok az")
    try:
        print("HF videosu isteniyor (%s, %g sn)" % (SPACE, SURE))
        tek(jpg, cikti, istem, tok)
        print("TAMAM")
        return 0
    except Exception as e:  # noqa: BLE001
        m = str(e)
        if kota_hatasi(m):
            print("quota: Hugging Face kotası dolu. " + m[:160])
            return 3
        print("hata: " + m[:300])
        return 1


if __name__ == "__main__":
    sys.exit(main())
