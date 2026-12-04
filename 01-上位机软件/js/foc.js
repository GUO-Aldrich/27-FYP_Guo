/**
 * foc.js —— Simulink 风格 FOC 多子图 Scope
 *
 * 扩展协议（每行一条，大小写不敏感）：
 *   FOC ia=0.12 ib=-0.05 ic=-0.07 ud=3.2 uq=-1.1 theta=127.3
 *           omega=312 vbus=48.2 temp=36.5 [t=123456]
 *
 * 所有字段可选，至少要有一个才会被解析。
 */
(function () {
  'use strict';

  const MAX_WINDOW_MS = 20 * 1000;
  const TEMP_MIN_WINDOW_MS = 5 * 1000;
  const MAX_SCOPE_POINTS = 8000;
  const MAX_TEMP_POINTS = 4000;

  /* 波形配色（终端青绿系） */
  const COLORS = {
    ia:     '#35d6a4',
    ib:     '#5b9dff',
    ic:     '#f0a44a',
    ud:     '#ff99cc',
    uq:     '#cc66ff',
    theta:  '#ffee55',
    omega:  '#66ffcc',
    vbus:   '#ffaa00',
    temp:   '#ff8f6b',
  };

  /** 解析一行 FOC 数据，返回 null 或 { t, ia, ib, ic, ud, uq, theta, omega, vbus, temp } */
  function parseFocLine(line) {
    const text = line.trim();
    if (!/^foc\b/i.test(text)) return null;
    if (!text.includes('=')) return null;

    const sample = {
      t: null, ia: null, ib: null, ic: null,
      ud: null, uq: null,
      theta: null, omega: null,
      vbus: null, temp: null,
    };

    for (const token of text.replace(/^foc\s*[:\-]?\s*/i, '').split(/[\s,;]+/)) {
      const eq = token.indexOf('=');
      if (eq <= 0) continue;
      const key = token.slice(0, eq).toLowerCase();
      const value = Number(token.slice(eq + 1));
      if (!Number.isFinite(value)) continue;

      if (key === 't')                 sample.t = value;
      else if (key === 'ia')           sample.ia = value;
      else if (key === 'ib')           sample.ib = value;
      else if (key === 'ic')           sample.ic = value;
      else if (key === 'ud')           sample.ud = value;
      else if (key === 'uq')           sample.uq = value;
      else if (key === 'theta' || key === 'th') sample.theta = value;
      else if (key === 'omega' || key === 'om') sample.omega = value;
      else if (key === 'vbus' || key === 'vb')  sample.vbus = value;
      else if (key === 'temp' || key === 'temperature') sample.temp = value;
    }

    // 必须至少有一个有效变量
    if (Object.keys(sample).every((k) => k === 't' || sample[k] === null)) return null;
    return sample;
  }

  function tempWindowLabel(ms) {
    const sec = Math.round(ms / 1000);
    if (sec < 60) return sec + ' s';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s === 0 ? m + ' min' : m + ' min ' + s + ' s';
  }

  /** 一个子图 Scope 的绘制配置 */
  const PANES = [
    { id: 'scopeIaCanvas',   title: 'Ia',   unit: 'A',  single: 'ia',   pair: null,       paneValId: 'paneIa',   colors: { ia: COLORS.ia } },
    { id: 'scopeIbCanvas',   title: 'Ib',   unit: 'A',  single: 'ib',   pair: null,       paneValId: 'paneIb',   colors: { ib: COLORS.ib } },
    { id: 'scopeIcCanvas',   title: 'Ic',   unit: 'A',  single: 'ic',   pair: null,       paneValId: 'paneIc',   colors: { ic: COLORS.ic } },
    { id: 'scopeUdqCanvas',  title: 'Ud/Uq',unit: 'V',  single: null,   pair: ['ud','uq'],paneValId: 'paneUdq',  colors: { ud: COLORS.ud, uq: COLORS.uq } },
    { id: 'scopeThetaCanvas',title: 'θ/ω',  unit: '·',  single: null,   pair: ['theta','omega'], paneValId: 'paneTheta', colors: { theta: COLORS.theta, omega: COLORS.omega } },
    { id: 'scopeBusCanvas',  title: 'Vbus/Temp', unit: '·', single: null, pair: ['vbus','temp'], paneValId: 'paneBus', colors: { vbus: COLORS.vbus, temp: COLORS.temp } },
  ];

  class FocMonitor {
    constructor() {
      // 每个变量独立缓存
      const allVars = ['ia','ib','ic','ud','uq','theta','omega','vbus','temp'];
      this.points = {};
      this.latest = {};
      for (const v of allVars) { this.points[v] = []; this.latest[v] = null; }

      this.tempPoints = [];     // 温度专用（用于自适应时间窗统计）
      this.count = 0;
      this.arrivals = [];

      this.view = 'scope';
      this.pageVisible = false;
      this.viewVisible = false;  // 当前视图（scope / temp）是否激活
      this.frozen = false;
      this.simRunning = false;   // 运行状态：仅影响工具栏 UI，不影响接收

      // 循环绘图
      this.loopRaf = null;
      this.lastDrawTs = 0;
      this.lastArrival = 0;
      this.timeOffset = null;

      // Scope 配置
      this.scopeWindowMs = 5000;
      this.scopeRangeAbs = null;       // null = 自动；number = ±abs
      this.scopeRateMs = 33;           // 刷新间隔 ms
      this.udqRange = 15;              // Ud/Uq 图幅值 ±15 V
      this.thetaRange = 180;           // θ 图 ±180°
      this.omegaRange = 5000;          // ω 图 ±5000 RPM
      this.vbusRange = 60;             // Vbus 图 0~60 V
      this.tempRange = 100;            // 温度图 0~100 °C

      // 预获取 DOM
      this.canvasRefs = {};
      for (const p of PANES) {
        this.canvasRefs[p.id] = document.getElementById(p.id);
      }
      this.els = {};
      for (const p of PANES) {
        this.els[p.paneValId] = document.getElementById(p.paneValId);
      }
      this.els.focStream   = document.getElementById('focStream');
      this.els.tempNow     = document.getElementById('tempNow');
      this.els.tempMin     = document.getElementById('tempMin');
      this.els.tempAvg     = document.getElementById('tempAvg');
      this.els.tempMax     = document.getElementById('tempMax');
      this.els.tempWindow  = document.getElementById('tempWindow');
      this.els.btnSimRun   = document.getElementById('btnSimRun');
      this.els.btnFreeze   = document.getElementById('btnScopeFreeze');
      this.els.btnClear    = document.getElementById('btnScopeClear');

      window.addEventListener('resize', () => this.draw());
    }

    /* ========== 入站数据 ========== */
    ingestLine(line) {
      const sample = parseFocLine(line);
      if (!sample) return;

      const now = performance.now();
      let t;
      if (sample.t !== null) {
        if (this.timeOffset === null) this.timeOffset = now - sample.t;
        t = sample.t + this.timeOffset;
      } else {
        t = now;
      }
      this.lastArrival = now;

      // 存入各变量缓存
      for (const v of Object.keys(this.points)) {
        if (sample[v] === null) continue;
        this.latest[v] = sample[v];
        const pts = this.points[v];
        pts.push({ t, v: sample[v] });
        if (pts.length > MAX_SCOPE_POINTS) pts.splice(0, pts.length - MAX_SCOPE_POINTS);
        while (pts.length && pts[0].t < t - MAX_WINDOW_MS) pts.shift();
      }

      if (sample.temp !== null) {
        this.tempPoints.push({ t, v: sample.temp });
        if (this.tempPoints.length > MAX_TEMP_POINTS) {
          this.tempPoints.splice(0, this.tempPoints.length - MAX_TEMP_POINTS);
        }
        while (this.tempPoints.length && this.tempPoints[0].t < t - 10 * 60 * 1000) {
          this.tempPoints.shift();
        }
      }

      this.count++;
      this.arrivals.push(now);
      if (this.arrivals.length > 20) this.arrivals.shift();

      if (!this.frozen) this.schedule();
      this.updateReadouts();
    }

    /* ========== 视图切换 ========== */
    setPageVisible(visible) {
      this.pageVisible = visible;
      this.viewVisible = false;
      if (visible) this.startLoop();
      else if (this.loopRaf !== null) {
        cancelAnimationFrame(this.loopRaf);
        this.loopRaf = null;
      }
    }

    setView(view) {
      this.view = view;
      this.viewVisible = true;
      if (view === 'scope') {
        if (this.pageVisible) this.startLoop();
      } else if (this.loopRaf !== null) {
        cancelAnimationFrame(this.loopRaf);
        this.loopRaf = null;
      }
      this.draw(); // 温度视图也要画一下
    }

    /* ========== 配置 ========== */
    setScopeWindow(ms) { this.scopeWindowMs = ms; this.draw(); }
    setScopeRange(abs)  { this.scopeRangeAbs = abs; this.draw(); }
    setScopeRate(ms)    { this.scopeRateMs = ms; }

    /* ========== 仿真运行状态（仅控制 UI 高亮） ========== */
    toggleSimRun() {
      this.simRunning = !this.simRunning;
      if (this.els.btnSimRun) {
        this.els.btnSimRun.textContent = this.simRunning ? '■ 停止' : '▶ 运行';
        this.els.btnSimRun.classList.toggle('is-running', this.simRunning);
      }
      // 同时发送命令到固件（如果连接了）
      const cmd = this.simRunning ? 'FOC_RUN 1' : 'FOC_RUN 0';
      if (window.__serialCommand) window.__serialCommand(cmd);
    }

    toggleFreeze() {
      this.frozen = !this.frozen;
      if (this.els.btnFreeze) {
        this.els.btnFreeze.classList.toggle('is-frozen', this.frozen);
      }
      if (!this.frozen) {
        this.lastArrival = performance.now(); // 防止 resume 后立即被认为停流
        this.startLoop();
      }
    }

    clearScope() {
      for (const v of Object.keys(this.points)) this.points[v].length = 0;
      for (const v of Object.keys(this.latest)) this.latest[v] = null;
      this.tempPoints.length = 0;
      this.count = 0;
      this.arrivals.length = 0;
      this.draw();
      this.updateReadouts();
    }

    /* ========== 绘图循环 ========== */
    schedule() {
      if (!this.pageVisible || !this.viewVisible) return;
      if (this.view === 'scope') this.startLoop();
    }

    startLoop() {
      if (this.loopRaf !== null || !this.pageVisible || this.view !== 'scope') return;
      const step = (ts) => {
        this.loopRaf = null;
        if (!this.pageVisible || this.view !== 'scope') return;

        if (this.lastDrawTs === 0 || ts - this.lastDrawTs >= this.scopeRateMs) {
          this.lastDrawTs = ts;
          this.draw();
        }

        // 只要有数据流就持续滚
        if (performance.now() - this.lastArrival < 900 || this.frozen) {
          this.loopRaf = requestAnimationFrame(step);
        }
      };
      this.loopRaf = requestAnimationFrame(step);
    }

    /* ========== 多子图 Scope 绘制 ========== */
    draw() {
      // 示波器 6 个子图
      if (this.view === 'scope' || this.view === undefined) {
        for (const p of PANES) this.drawPane(p);
      }

      // 温度视图独立 canvas
      const tempCanvas = document.getElementById('tempCanvas');
      if (this.view === 'temp' && tempCanvas) {
        this.drawTempChart(tempCanvas);
      }
    }

    drawPane(paneDef) {
      const canvas = this.canvasRefs[paneDef.id];
      if (!canvas) return;

      const series = [];
      if (paneDef.single) {
        const v = paneDef.single;
        if (this.points[v]?.length) {
          series.push({ name: v, color: paneDef.colors[v] || COLORS[v], points: this.points[v] });
        }
      } else if (paneDef.pair) {
        for (const v of paneDef.pair) {
          if (this.points[v]?.length) {
            series.push({ name: v, color: paneDef.colors[v] || COLORS[v], points: this.points[v] });
          }
        }
      }
      if (!series.length) return;

      // 决定 yRange
      let yRange = null;
      if (this.scopeRangeAbs && paneDef.single === 'ia') {
        yRange = { min: -this.scopeRangeAbs, max: this.scopeRangeAbs };
      } else if (paneDef.id === 'scopeUdqCanvas') {
        yRange = { min: -this.udqRange, max: this.udqRange };
      } else if (paneDef.id === 'scopeThetaCanvas') {
        // 角度用周期范围 ±180°；ω 自动缩放
        // 让 drawTimeChart 自动处理 omega，theta 固定 ±180
        const hasTheta  = this.points.theta?.length > 0;
        const hasOmega  = this.points.omega?.length > 0;
        if (hasTheta && !hasOmega) yRange = { min: -this.thetaRange, max: this.thetaRange };
        else if (!hasTheta && hasOmega) yRange = null;  // omega 自动
        else yRange = null;  // 混合自动
      } else if (paneDef.id === 'scopeBusCanvas') {
        yRange = { min: 0, max: this.vbusRange };
      } else if (paneDef.single === 'ib' || paneDef.single === 'ic') {
        // 跟随 Ia 的固定幅值设置
        if (this.scopeRangeAbs) yRange = { min: -this.scopeRangeAbs, max: this.scopeRangeAbs };
      }

      window.drawTimeChart(canvas, {
        series,
        xMax: this.frozen ? this._freezeXMax || performance.now() : performance.now(),
        windowMs: this.scopeWindowMs,
        yRange,
        unit: paneDef.unit,
        emptyText: '',
      });
    }

    drawTempChart(canvas) {
      if (!canvas) return;
      const pts = this.tempPoints;
      if (!pts.length) {
        window.drawTimeChart(canvas, {
          series: [],
          xMax: performance.now(),
          windowMs: TEMP_WINDOW_MS,
          yRange: { min: -20, max: 120 },
          unit: '°C',
          emptyText: '等待温度数据',
        });
        return;
      }
      const xMax = performance.now();
      const span = xMax - pts[0].t;
      const tempWindowMs = Math.min(
        10 * 60 * 1000,
        Math.max(TEMP_MIN_WINDOW_MS, span * 1.06)
      );
      if (this.els.tempWindow) {
        this.els.tempWindow.textContent = '最近 ' + tempWindowLabel(tempWindowMs);
      }
      window.drawTimeChart(canvas, {
        series: [{ name: 'temp', color: COLORS.temp, points: pts }],
        xMax,
        windowMs: tempWindowMs,
        unit: '°C',
        emptyText: '',
      });
    }

    /* ========== 实时读值面板 ========== */
    updateReadouts() {
      const now = performance.now();

      // Scope 子图右上角数值
      const fmtA = (v) => v === null ? '—' : v.toFixed(3);
      const fmtV = (v) => v === null ? '—' : v.toFixed(2);
      const fmtDeg = (v) => v === null ? '—' : v.toFixed(1);
      const fmtRPM = (v) => v === null ? '—' : Math.round(v).toString();

      this._set(this.els.paneIa,    fmtA(this.latest.ia));
      this._set(this.els.paneIb,    fmtA(this.latest.ib));
      this._set(this.els.paneIc,    fmtA(this.latest.ic));
      this._set(this.els.paneUdq,   fmtV(this.latest.ud) + ' / ' + fmtV(this.latest.uq));
      this._set(this.els.paneTheta, fmtDeg(this.latest.theta) + ' / ' + fmtRPM(this.latest.omega));
      this._set(this.els.paneBus,   fmtV(this.latest.vbus) + ' / ' + fmtDeg(this.latest.temp));

      // 顶栏 stream 速率
      if (this.els.focStream) {
        if (this.count === 0) {
          this.els.focStream.textContent = '等待 FOC 数据…';
        } else {
          let rate = 0;
          if (this.arrivals.length > 1) {
            const span = this.arrivals[this.arrivals.length - 1] - this.arrivals[0];
            if (span > 0) rate = ((this.arrivals.length - 1) * 1000) / span;
          }
          const nowSec = (now - this.arrivals[this.arrivals.length - 1]) / 1000;
          const state = this.frozen ? '已冻结' : (nowSec > 1.0 ? '已停流' : '运行中');
          this.els.focStream.textContent =
            `${state} · ${rate.toFixed(rate >= 100 ? 0 : 1)} 点/s · 共 ${this.count} 点`;
        }
      }

      // 温度视图面板（如果存在）
      if (this.tempPoints.length) {
        let min = Infinity, max = -Infinity, sum = 0;
        for (const p of this.tempPoints) {
          if (p.v < min) min = p.v;
          if (p.v > max) max = p.v;
          sum += p.v;
        }
        if (this.els.tempNow) this.els.tempNow.textContent = (this.latest.temp ?? min).toFixed(1);
        if (this.els.tempMin) this.els.tempMin.textContent = min.toFixed(1) + ' °C';
        if (this.els.tempAvg) this.els.tempAvg.textContent = (sum / this.tempPoints.length).toFixed(1) + ' °C';
        if (this.els.tempMax) this.els.tempMax.textContent = max.toFixed(1) + ' °C';
      } else if (this.els.tempNow) {
        this.els.tempNow.textContent = '—';
      }
    }

    _set(el, text) { if (el) el.textContent = text; }
  }

  window.FocMonitor = FocMonitor;
  window.parseFocLine = parseFocLine;
})();
