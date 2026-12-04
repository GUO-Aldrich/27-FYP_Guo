/**
 * charts.js —— 轻量 Canvas 时序图（无第三方依赖）
 * 供 FOC 示波器、温度窗口复用。
 */
(function () {
  'use strict';

  function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function niceValue(v) {
    if (!Number.isFinite(v)) return '—';
    const abs = Math.abs(v);
    if (abs >= 100) return v.toFixed(0);
    if (abs >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }

  /** 时间轴标签：<60 s 显示秒，≥60 s 显示 mm:ss */
  function formatTimeLabel(sec, decimals) {
    const abs = Math.abs(sec);
    if (abs < 0.05) return '0';
    if (abs >= 60) {
      const total = Math.round(abs);
      const m = Math.floor(total / 60);
      const s = total % 60;
      return (sec < 0 ? '-' : '') + m + ':' + String(s).padStart(2, '0');
    }
    return (sec < 0 ? '-' : '') + abs.toFixed(decimals) + 's';
  }

  /**
   * 绘制滚动时序图
   * @param {HTMLCanvasElement} canvas
   * @param {object} opts
   * @param {Array<{name:string,color:string,points:Array<{t:number,v:number}>}>} opts.series
   * @param {number} opts.xMax 右端时间（ms）
   * @param {number} opts.windowMs 时间窗宽度（ms）
   * @param {string} opts.unit y 轴单位
   * @param {string} opts.emptyText 无数据时的提示
   */
  function drawTimeChart(canvas, opts) {
    const { series = [], xMax = 0, windowMs = 5000, unit = '', emptyText = '等待数据' } = opts;
    const { ctx, w, h } = fitCanvas(canvas);

    const pad = { l: 50, r: 14, t: 12, b: 24 };
    const plotW = Math.max(1, w - pad.l - pad.r);
    const plotH = Math.max(1, h - pad.t - pad.b);
    const xMin = xMax - windowMs;
    const xSpan = Math.max(1, xMax - xMin);

    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px "Cascadia Mono", Consolas, monospace';
    ctx.textBaseline = 'middle';

    // 可见点
    const visible = series.map((s) => ({
      ...s,
      points: s.points.filter((p) => p.t >= xMin && p.t <= xMax),
    }));

    let yMin = Infinity;
    let yMax = -Infinity;
    for (const s of visible) {
      for (const p of s.points) {
        if (p.v < yMin) yMin = p.v;
        if (p.v > yMax) yMax = p.v;
      }
    }

    const hasData = Number.isFinite(yMin) && Number.isFinite(yMax);

    if (opts.yRange) {
      // 手动幅值：固定 ±范围
      yMin = opts.yRange.min;
      yMax = opts.yRange.max;
    } else if (hasData) {
      if (yMin === yMax) {
        const delta = Math.max(0.5, Math.abs(yMin) * 0.1);
        yMin -= delta;
        yMax += delta;
      } else {
        const span = yMax - yMin;
        yMin -= span * 0.12;
        yMax += span * 0.12;
      }
    } else {
      yMin = -1;
      yMax = 1;
    }

    const mapX = (t) => pad.l + ((t - xMin) / xSpan) * plotW;
    const mapY = (v) => pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    // 网格
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#5d6f82';

    const yDiv = 4;
    ctx.textAlign = 'right';
    for (let i = 0; i <= yDiv; i++) {
      const value = yMin + ((yMax - yMin) * i) / yDiv;
      const y = mapY(value);
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(pad.l + plotW, y);
      ctx.stroke();
      ctx.fillText(niceValue(value) + (i === yDiv ? ' ' + unit : ''), pad.l - 8, y);
    }

    const xDiv = 4;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= xDiv; i++) {
      const t = xMin + (xSpan * i) / xDiv;
      const x = mapX(t);
      ctx.beginPath();
      ctx.moveTo(x, pad.t);
      ctx.lineTo(x, pad.t + plotH);
      ctx.stroke();
      const sec = (t - xMax) / 1000;
      const label = formatTimeLabel(sec, windowMs >= 10000 ? 0 : 1);
      ctx.fillText(label, x, pad.t + plotH + 6);
    }

    // 数据折线
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    for (const s of visible) {
      if (s.points.length < 2) continue;
      ctx.strokeStyle = s.color;
      ctx.beginPath();
      for (let i = 0; i < s.points.length; i++) {
        const p = s.points[i];
        const x = mapX(p.t);
        const y = mapY(p.v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }

    if (!hasData) {
      ctx.fillStyle = '#4a5a6b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '13px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.fillText(emptyText, pad.l + plotW / 2, pad.t + plotH / 2);
    }
  }

  window.drawTimeChart = drawTimeChart;
})();
