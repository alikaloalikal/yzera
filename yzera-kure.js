// Kullanım: <yzera-kure boyut="60"></yzera-kure>
// Durum:    document.querySelector('yzera-kure').setAttribute('durum','dusunuyor')
//           (bekliyor | dinliyor | dusunuyor | konusuyor)
customElements.define('yzera-kure', class extends HTMLElement {
  connectedCallback() {
    const b = Number(this.getAttribute('boyut')) || 60;
    const d = window.devicePixelRatio || 1;
    let c = this.querySelector('canvas');
    if (!c) c = this.appendChild(document.createElement('canvas'));
    c.width = c.height = b * d;
    c.style.cssText = `width:${b}px;height:${b}px;display:block;border-radius:50%`;
    this.style.display = 'inline-block';
    const g = c.getContext('2d');
    g.setTransform(b * d / 100, 0, 0, b * d / 100, 0, 0);   // 100x100 birim
    const N = 90;
    const nokta = Array.from({length: N}, (_, i) => {
      const y = 1 - 2 * (i + .5) / N, r = Math.sqrt(1 - y * y), a = i * 2.39996;
      return [r * Math.cos(a), y, r * Math.sin(a)];
    });
    const sabit = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let aci = 0, once = 0;
    const ciz = t => {
      const s = this.getAttribute('durum') || 'bekliyor';
      aci += Math.min(t - once, 50) * ({dinliyor: .0012, dusunuyor: .004, konusuyor: .0015}[s] || .0006);
      once = t;
      const nabiz = s === 'konusuyor' ? 1 + .1 * Math.sin(t / 80)
                  : s === 'dinliyor' ? 1 + .07 * Math.sin(t / 180)
                  : 1 + .03 * Math.sin(t / 700);
      g.fillStyle = '#04201f';
      g.fillRect(0, 0, 100, 100);
      const isik = g.createRadialGradient(50, 50, 0, 50, 50, 30);
      isik.addColorStop(0, '#1de9c6aa'); isik.addColorStop(1, '#1de9c600');
      g.fillStyle = isik; g.fillRect(0, 0, 100, 100);
      const p = nokta.map(([x, y, z]) => {
        const x1 = x * Math.cos(aci) + z * Math.sin(aci);
        const z1 = z * Math.cos(aci) - x * Math.sin(aci);
        return [50 + x1 * 40 * nabiz, 50 + (y * .94 - z1 * .34) * 40 * nabiz, y * .34 + z1 * .94];
      });
      g.strokeStyle = '#1de9c6'; g.lineWidth = .9;
      for (let i = 0; i < N - 8; i++) {          // sinir ağı çizgileri
        g.globalAlpha = .12 + .2 * (p[i][2] + 1) / 2;
        g.beginPath(); g.moveTo(p[i][0], p[i][1]); g.lineTo(p[i + 8][0], p[i + 8][1]); g.stroke();
      }
      g.fillStyle = '#8fffe9';
      for (const [x, y, z] of p) {
        g.globalAlpha = .25 + .75 * (z + 1) / 2;
        g.beginPath(); g.arc(x, y, 1.2 + 1.3 * (z + 1) / 2, 0, 7); g.fill();
      }
      g.globalAlpha = 1;
      if (!sabit && this.isConnected) this.kare = requestAnimationFrame(ciz);
    };
    cancelAnimationFrame(this.kare);
    this.kare = requestAnimationFrame(ciz);
  }
  disconnectedCallback() { cancelAnimationFrame(this.kare); }
});
