/**
 * 背景数据流：把「正在发生的日志」直接画在窗口背后。
 *
 * 不是随机字符雨：每一列优先吐最近的日志行（截成单字），日志空了才回落到十六进制噪声，
 * 所以背景里流过去的字，真的是启动器刚刚干过的事。
 * 性能：只在可见时跑，每秒最多 30 帧，字符画到离屏定尺寸的 canvas 上（跟随 devicePixelRatio）。
 */

const GLYPHS = '0123456789abcdefABCDEF/\\|<>[]{}()*+-=:%$#@';

export class DataStream {
  constructor(canvas, { columns = 46, fontSize = 12, fps = 30 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.fontSize = fontSize;
    this.fps = fps;
    this.columns = columns;
    this.drops = [];
    this.lines = [];
    this.running = false;
    this.lastFrame = 0;
    this.reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.stop();
      else this.start();
    });
    this.resize();
  }

  /** 往背景里注入一条真实日志（只留最近 24 条，按字符平均分摊到各列）。 */
  pushLine(text) {
    const clean = String(text || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return;
    this.lines.unshift(clean.slice(0, 120));
    if (this.lines.length > 24) this.lines.pop();
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    this.colWidth = this.fontSize * 0.92;
    this.colCount = Math.max(8, Math.floor(w / this.colWidth));
    this.rows = Math.ceil(h / this.fontSize);
    this.drops = Array.from({ length: this.colCount }, () => ({
      y: Math.random() * this.rows,
      speed: 0.28 + Math.random() * 0.62,
      seed: Math.random() * 1000,
    }));
    this.ctx.clearRect(0, 0, w, h);
  }

  _sampleGlyph(col, row) {
    if (this.lines.length) {
      const n = this.lines.length;
      // row 可能是负数（列刚重置到屏幕上方），所以取模要先翻正，否则索引会变成 undefined
      const line = this.lines[(((col + row + (col % 3)) % n) + n) % n];
      if (line && line.length) {
        const ch = line[(((row * 7 + col * 3) % line.length) + line.length) % line.length];
        if (ch && ch.trim()) return ch;
      }
    }
    return GLYPHS[(col * 31 + row * 17 + Math.floor(this._t || 0)) % GLYPHS.length];
  }

  start() {
    if (this.running || this.reduced) return;
    this.running = true;
    const loop = (ts) => {
      if (!this.running) return;
      this._t = ts / 1000;
      if (ts - this.lastFrame >= 1000 / this.fps) {
        this.lastFrame = ts;
        this.draw();
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  draw() {
    const ctx = this.ctx;
    // 拖尾：半透明覆盖而不是清屏
    ctx.fillStyle = 'rgba(4, 7, 10, 0.14)';
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.font = `${this.fontSize}px "JetBrains Mono", "Consolas", monospace`;
    ctx.textBaseline = 'top';

    for (let c = 0; c < this.colCount; c += 1) {
      const drop = this.drops[c];
      const y = Math.floor(drop.y);
      const x = c * this.colWidth + 2;
      const glyph = this._sampleGlyph(c, y);
      // 头部亮、尾部逐渐熄灭
      ctx.fillStyle = 'rgba(150, 255, 226, 0.55)';
      ctx.fillText(glyph, x, y * this.fontSize);
      ctx.fillStyle = 'rgba(62, 242, 179, 0.16)';
      ctx.fillText(this._sampleGlyph(c, y - 1), x, (y - 1) * this.fontSize);
      ctx.fillText(this._sampleGlyph(c, y - 2), x, (y - 2) * this.fontSize);

      drop.y += drop.speed;
      if (drop.y > this.rows + 6) {
        drop.y = -Math.random() * 8;
        drop.speed = 0.28 + Math.random() * 0.62;
      }
    }
  }

  dispose() {
    this.stop();
    window.removeEventListener('resize', this._onResize);
  }
}

/** 遥测栏的小折线（CPU / 内存历史）。 */
export class Sparkline {
  constructor(canvas, { capacity = 60 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.capacity = capacity;
    this.series = { cpu: [], mem: [] };
  }

  push(cpu, mem) {
    this.series.cpu.push(Math.max(0, Math.min(100, Number(cpu) || 0)));
    this.series.mem.push(Math.max(0, Math.min(100, Number(mem) || 0)));
    for (const key of ['cpu', 'mem']) {
      while (this.series[key].length > this.capacity) this.series[key].shift();
    }
    this.draw();
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || 220;
    const h = canvas.clientHeight || 56;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // 网格
    ctx.strokeStyle = 'rgba(62, 242, 179, 0.1)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i += 1) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
      ctx.stroke();
    }

    const paint = (data, color) => {
      if (data.length < 2) return;
      ctx.beginPath();
      data.forEach((v, i) => {
        const x = (i / (this.capacity - 1)) * w;
        const y = h - (v / 100) * (h - 4) - 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    };
    paint(this.series.mem, 'rgba(70, 200, 255, 0.65)');
    paint(this.series.cpu, 'rgba(62, 242, 179, 0.95)');
  }
}
