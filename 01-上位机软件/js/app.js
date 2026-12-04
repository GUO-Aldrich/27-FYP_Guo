/**
 * app.js —— 界面逻辑
 * 负责界面状态、日志渲染、按钮事件，属于与串口通信层（serial.js）之间的胶水层。
 */
(function () {
  'use strict';

  const MAX_LINES = 5000;
  const LINE_ENDINGS = { cr: '\r', lf: '\n', crlf: '\r\n' };
  const PRESET_KEY = 'serial.presets.v1';

  const els = {
    banner: document.getElementById('unsupported'),
    baudRate: document.getElementById('baudRate'),
    btnConnect: document.getElementById('btnConnect'),
    btnDisconnect: document.getElementById('btnDisconnect'),
    statusDot: document.getElementById('statusDot'),
    statusText: document.getElementById('statusText'),
    statusPill: document.getElementById('statusPill'),
    log: document.getElementById('log'),
    logLines: document.getElementById('logLines'),
    logEmpty: document.getElementById('logEmpty'),
    showTimestamp: document.getElementById('showTimestamp'),
    autoScroll: document.getElementById('autoScroll'),
    btnClear: document.getElementById('btnClear'),
    sendInput: document.getElementById('sendInput'),
    lineEnding: document.getElementById('lineEnding'),
    btnSend: document.getElementById('btnSend'),
    rxBytes: document.getElementById('rxBytes'),
    txBytes: document.getElementById('txBytes'),
    hint: document.getElementById('hint'),
    modeTabs: Array.from(document.querySelectorAll('.mode-tab')),
    wsTabs: Array.from(document.querySelectorAll('.ws-tab')),
    pages: Array.from(document.querySelectorAll('.page')),
    presetList: document.getElementById('presetList'),
    btnAddPreset: document.getElementById('btnAddPreset'),
    presetInput: document.getElementById('presetInput'),
    focTabs: Array.from(document.querySelectorAll('.seg[data-foc-view]')),
    focPanels: Array.from(document.querySelectorAll('.foc-view')),
    scopeRange: document.getElementById('scopeRange'),
    scopeWindow: document.getElementById('scopeWindow'),
    scopeRate: document.getElementById('scopeRate'),
    btnSimRun: document.getElementById('btnSimRun'),
    btnScopeFreeze: document.getElementById('btnScopeFreeze'),
    btnScopeClear: document.getElementById('btnScopeClear'),
  };

  const foc = new FocMonitor();

  let link = null;
  let pending = '';          // 尚未收到换行的半行内容
  let partialEl = null;      // 半行渲染节点
  let rxTotal = 0;
  let txTotal = 0;

  let page = 'serial';       // serial = 串口调试，foc = FOC 数据
  let focView = 'scope';     // scope = 示波器，temp = 温度
  let mode = 'cli';          // cli = 命令行模式，monitor = 数据监视模式
  const history = [];        // 命令历史（仅命令行模式）
  let historyIndex = -1;     // -1 表示不在历史浏览状态
  let historyDraft = '';     // 进入历史浏览前尚未提交的输入
  let inputText = '';        // 命令行模式下正在编辑的命令
  let cursor = 0;            // 命令内的光标位置

  let portInfo = null;       // 当前端口的 USB 标识 { vid, pid }
  let portLabel = '';        // 用户为该端口设置的备注（如 COM3）
  let presets = loadPresets();

  /* ---------------- 工具函数 ---------------- */

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function timestamp() {
    const d = new Date();
    const pad = (v, n = 2) => String(v).padStart(n, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  }

  function hex(id) {
    return '0x' + String(id).toLowerCase().padStart(4, '0');
  }

  function showError(message) {
    els.hint.textContent = message;
    els.hint.classList.add('error');
  }

  function clearError() {
    els.hint.textContent = 'Chrome / Edge · Web Serial';
    els.hint.classList.remove('error');
  }

  /* ---------------- 日志渲染 ---------------- */

  function scrollToBottom() {
    if (els.autoScroll.checked) els.log.scrollTop = els.log.scrollHeight;
  }

  function trimLines() {
    while (els.logLines.childElementCount > MAX_LINES) {
      els.logLines.firstElementChild.remove();
    }
  }

  function appendLine(text) {
    if (partialEl) {
      partialEl.remove();
      partialEl = null;
    }

    const row = document.createElement('div');
    row.className = 'line';

    if (els.showTimestamp.checked) {
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = timestamp();
      row.appendChild(time);
    }

    const body = document.createElement('span');
    body.className = 'text';
    body.textContent = text;
    row.appendChild(body);

    els.logLines.appendChild(row);
    trimLines();
  }

  function renderPartial() {
    const showInput = mode === 'cli' && !!link;
    els.log.classList.toggle('is-ready', showInput);

    if (!pending && !showInput) {
      if (partialEl) {
        partialEl.remove();
        partialEl = null;
      }
      return;
    }

    if (!partialEl) {
      partialEl = document.createElement('div');
      partialEl.className = 'line line-partial';
      els.logLines.appendChild(partialEl);
    }
    partialEl.textContent = '';

    if (pending) {
      const promptText = document.createElement('span');
      promptText.className = 'partial-text';
      promptText.textContent = pending;
      partialEl.appendChild(promptText);
    }

    if (!showInput) return;

    // 光标在命令中间时，把输入拆成光标前 / 光标后两段
    const before = inputText.slice(0, cursor);
    const after = inputText.slice(cursor);

    if (before) {
      const el = document.createElement('span');
      el.className = 'typed';
      el.textContent = before;
      partialEl.appendChild(el);
    }

    const caret = document.createElement('span');
    caret.className = 'caret';
    partialEl.appendChild(caret);

    if (after) {
      const el = document.createElement('span');
      el.className = 'typed';
      el.textContent = after;
      partialEl.appendChild(el);
    }
  }

  function handleData(text, bytes) {
    rxTotal += bytes;
    els.rxBytes.textContent = formatBytes(rxTotal);

    els.log.classList.add('has-data');
    pending += text;
    const parts = pending.split(/\r\n|\r|\n/);
    pending = parts.pop();
    for (const line of parts) {
      appendLine(line);
      foc.ingestLine(line);
    }

    renderPartial();
    scrollToBottom();
  }

  function clearLog() {
    pending = '';
    partialEl = null;
    els.logLines.textContent = '';
    els.log.classList.remove('has-data');
    rxTotal = 0;
    txTotal = 0;
    els.rxBytes.textContent = '0 B';
    els.txBytes.textContent = '0 B';
    clearError();
    renderPartial();
    if (mode === 'cli' && link) els.log.focus();
  }

  /* ---------------- 模式切换与命令历史 ---------------- */

  function setMode(next) {
    mode = next;
    document.body.classList.toggle('mode-cli', mode === 'cli');

    els.modeTabs.forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.mode === mode);
    });

    // 命令行模式下只关心交互，不显示逐行时间戳
    els.showTimestamp.disabled = mode === 'cli';

    els.logEmpty.querySelector('small').textContent = mode === 'cli'
      ? '连接串口后，点击此处即可输入命令'
      : '连接串口后，shell 输出会显示在这里';

    renderPartial();

    if (!link) return;
    if (mode === 'cli') els.log.focus();
    else els.sendInput.focus();
  }

  function pushHistory(cmd) {
    if (history.length === 0 || history[history.length - 1] !== cmd) {
      history.push(cmd);
      if (history.length > 50) history.shift();
    }
    historyIndex = -1;
    historyDraft = '';
  }

  function browseHistory(direction) {
    if (history.length === 0) return;

    if (direction < 0) {
      if (historyIndex === -1) {
        historyDraft = inputText;
        historyIndex = history.length - 1;
      } else if (historyIndex > 0) {
        historyIndex--;
      }
      inputText = history[historyIndex];
    } else {
      if (historyIndex === -1) return;
      historyIndex++;
      if (historyIndex >= history.length) {
        historyIndex = -1;
        inputText = historyDraft;
      } else {
        inputText = history[historyIndex];
      }
    }

    cursor = inputText.length;
    redrawInput();
  }

  /* ---------------- 命令行行内编辑 ---------------- */

  function redrawInput() {
    renderPartial();
    scrollToBottom();
  }

  function resetInput() {
    inputText = '';
    cursor = 0;
    historyIndex = -1;
    redrawInput();
  }

  function insertText(text) {
    inputText = inputText.slice(0, cursor) + text + inputText.slice(cursor);
    cursor += text.length;
    historyIndex = -1;
    redrawInput();
  }

  async function writeLine(text, remember = false) {
    if (!link) {
      showError('串口未连接，无法发送');
      return false;
    }

    try {
      const bytes = await link.write(text + LINE_ENDINGS[els.lineEnding.value]);
      txTotal += bytes;
      els.txBytes.textContent = formatBytes(txTotal);
      if (remember && text) pushHistory(text);
      return true;
    } catch (err) {
      showError('发送失败：' + err.message);
      return false;
    }
  }

  async function submitCommand() {
    if (!link) return;

    const command = inputText;
    const sent = await writeLine(command, true);
    if (!sent) return;

    inputText = '';
    cursor = 0;
    historyIndex = -1;
    redrawInput();
  }

  /** 终端式按键：编辑的是显示在日志区的命令，而不是下方输入框 */
  function handleLogKeydown(e) {
    if (mode !== 'cli' || !link) return;

    if (e.ctrlKey) {
      const key = e.key.toLowerCase();
      if (key === 'l') { e.preventDefault(); clearLog(); return; }
      if (key === 'c') { e.preventDefault(); resetInput(); return; }
      if (key === 'a') { e.preventDefault(); cursor = 0; redrawInput(); return; }
      if (key === 'e') { e.preventDefault(); cursor = inputText.length; redrawInput(); return; }
      return;
    }

    switch (e.key) {
      case 'Enter':
        e.preventDefault();
        submitCommand();
        return;
      case 'Backspace':
        e.preventDefault();
        if (cursor > 0) {
          inputText = inputText.slice(0, cursor - 1) + inputText.slice(cursor);
          cursor--;
          historyIndex = -1;
          redrawInput();
        }
        return;
      case 'Delete':
        e.preventDefault();
        if (cursor < inputText.length) {
          inputText = inputText.slice(0, cursor) + inputText.slice(cursor + 1);
          historyIndex = -1;
          redrawInput();
        }
        return;
      case 'ArrowLeft':
        e.preventDefault();
        if (cursor > 0) { cursor--; redrawInput(); }
        return;
      case 'ArrowRight':
        e.preventDefault();
        if (cursor < inputText.length) { cursor++; redrawInput(); }
        return;
      case 'Home':
        e.preventDefault();
        cursor = 0;
        redrawInput();
        return;
      case 'End':
        e.preventDefault();
        cursor = inputText.length;
        redrawInput();
        return;
      case 'ArrowUp':
        e.preventDefault();
        browseHistory(-1);
        return;
      case 'ArrowDown':
        e.preventDefault();
        browseHistory(1);
        return;
      case 'Escape':
        e.preventDefault();
        resetInput();
        return;
      default:
        break;
    }

    // 普通可见字符直接插入
    if (e.key.length === 1 && !e.altKey && !e.metaKey) {
      e.preventDefault();
      insertText(e.key);
    }
  }

  function handlePaste(e) {
    if (mode !== 'cli' || !link) return;
    const text = (e.clipboardData || window.clipboardData).getData('text');
    if (!text) return;
    e.preventDefault();
    insertText(text.replace(/\r\n|\r|\n/g, ' '));
  }

  /* ---------------- 页面切换 ---------------- */

  function setPage(next) {
    page = next;
    els.wsTabs.forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.page === page);
    });
    els.pages.forEach((p) => {
      p.hidden = p.dataset.page !== page;
    });

    foc.setPageVisible(page === 'foc');

    if (page === 'serial' && mode === 'cli' && link) els.log.focus();
  }

  function setFocView(view) {
    focView = view;
    els.focTabs.forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.focView === focView);
    });
    els.focPanels.forEach((panel) => {
      panel.hidden = panel.dataset.focPanel !== focView;
    });
    foc.setView(view);
  }

  /* ---------------- 预设命令 ---------------- */

  function loadPresets() {
    try {
      const raw = localStorage.getItem(PRESET_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list)
        ? list.filter((item) => typeof item === 'string' && item.trim()).slice(0, 30)
        : [];
    } catch (_) {
      return [];
    }
  }

  function savePresets() {
    try {
      localStorage.setItem(PRESET_KEY, JSON.stringify(presets));
    } catch (_) {
      /* 本地存储不可用时忽略 */
    }
  }

  function renderPresets() {
    els.presetList.textContent = '';

    if (presets.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'preset-empty';
      empty.textContent = '暂无预设，点击「+ 新增」保存常用命令';
      els.presetList.appendChild(empty);
      return;
    }

    presets.forEach((cmd, index) => {
      const chip = document.createElement('div');
      chip.className = 'chip';

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'chip-send';
      sendBtn.textContent = cmd;
      sendBtn.title = '发送：' + cmd;
      sendBtn.addEventListener('click', () => sendPreset(cmd));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'chip-del';
      delBtn.textContent = '×';
      delBtn.title = '删除预设';
      delBtn.addEventListener('click', () => {
        presets.splice(index, 1);
        savePresets();
        renderPresets();
      });

      chip.append(sendBtn, delBtn);
      els.presetList.appendChild(chip);
    });
  }

  function openPresetEditor() {
    els.presetInput.hidden = false;
    els.presetInput.value = '';
    els.btnAddPreset.hidden = true;
    els.presetInput.focus();
  }

  function closePresetEditor() {
    els.presetInput.hidden = true;
    els.presetInput.value = '';
    els.btnAddPreset.hidden = false;
  }

  function commitPreset() {
    const cmd = els.presetInput.value.trim();
    if (cmd && !presets.includes(cmd)) {
      presets.push(cmd);
      if (presets.length > 30) presets.shift();
      savePresets();
      renderPresets();
    }
    closePresetEditor();
  }

  async function sendPreset(cmd) {
    await writeLine(cmd, true);
  }

  /* ---------------- 端口信息 ---------------- */

  function portKey(info) {
    if (!info || !info.usbVendorId) return null;
    return 'serial.portLabel:' + hex(info.usbVendorId) + ':' + hex(info.usbProductId || 0);
  }

  function readPortLabel(info) {
    const key = portKey(info);
    if (!key) return '';
    try {
      return localStorage.getItem(key) || '';
    } catch (_) {
      return '';
    }
  }

  function storePortLabel(info, label) {
    const key = portKey(info);
    if (!key) return;
    try {
      if (label) localStorage.setItem(key, label);
      else localStorage.removeItem(key);
    } catch (_) {
      /* 忽略 */
    }
  }

  function statusTextOf() {
    if (!portInfo) return '已连接';
    const ids = hex(portInfo.vid) + ':' + hex(portInfo.pid);
    return portLabel ? '已连接 · ' + portLabel + ' · ' + ids : '已连接 · ' + ids;
  }

  function describePort(port) {
    const info = port && port.getInfo ? port.getInfo() : {};
    portInfo = info && info.usbVendorId
      ? { vid: info.usbVendorId, pid: info.usbProductId || 0 }
      : null;
    portLabel = readPortLabel(portInfo);
    return statusTextOf();
  }

  function handleStatusClick() {
    if (!link) return;
    const input = window.prompt(
      '浏览器无法直接读取 COM 端口号，可手动填写（例如 COM3），留空则清除：',
      portLabel
    );
    if (input === null) return;

    portLabel = input.trim();
    storePortLabel(portInfo, portLabel);
    els.statusText.textContent = statusTextOf();
  }

  /* ---------------- 连接状态 ---------------- */

  function setConnected(connected, label) {
    els.statusDot.classList.toggle('on', connected);
    els.statusText.textContent = connected ? label : '未连接';
    els.btnConnect.disabled = connected;
    els.btnDisconnect.disabled = !connected;
    els.sendInput.disabled = !connected;
    els.btnSend.disabled = !connected;
    els.baudRate.disabled = connected;
    document.body.classList.toggle('is-connected', connected);
    renderPartial();
    if (!connected || page !== 'serial') return;
    if (mode === 'cli') els.log.focus();
    else els.sendInput.focus();
  }

  /* ---------------- 事件处理 ---------------- */

  async function handleConnect() {
    clearError();
    if (!SerialLink.supported) {
      showError('当前浏览器不支持 Web Serial，请使用桌面版 Chrome / Edge');
      return;
    }

    els.btnConnect.disabled = true;

    try {
      link = new SerialLink({
        onData: handleData,
        onLost: handleLost,
      });
      await link.connect({ baudRate: Number(els.baudRate.value) });
      setConnected(true, describePort(link.port));
    } catch (err) {
      link = null;
      setConnected(false);
      // 用户在浏览器端口选择框点了取消
      if (err && err.name === 'NotFoundError') return;
      showError('连接失败：' + (err && err.message ? err.message : err));
    }
  }

  async function handleDisconnect() {
    if (!link) return;
    try {
      await link.disconnect();
    } catch (err) {
      showError('断开异常：' + err.message);
    }
    link = null;
    setConnected(false);
  }

  /** 设备被拔出 / 串口异常关闭 */
  async function handleLost(err) {
    showError('串口连接已断开：' + (err && err.message ? err.message : '设备已移除'));
    try { await link.disconnect(); } catch (_) {}
    link = null;
    setConnected(false);
  }

  async function handleSend() {
    if (!link) return;
    const text = els.sendInput.value;
    if (!text) return;

    const sent = await writeLine(text);
    if (!sent) return;

    els.sendInput.value = '';
    els.sendInput.focus();
  }

  /* ---------------- 初始化 ---------------- */

  function init() {
    if (!SerialLink.supported) {
      els.banner.hidden = false;
      els.btnConnect.disabled = true;
    }

    els.btnConnect.addEventListener('click', handleConnect);
    els.btnDisconnect.addEventListener('click', handleDisconnect);
    els.btnClear.addEventListener('click', clearLog);
    els.btnSend.addEventListener('click', handleSend);
    els.modeTabs.forEach((tab) => {
      tab.addEventListener('click', () => setMode(tab.dataset.mode));
    });

    els.sendInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSend();
      }
    });

    // 命令行模式：直接聚焦在日志显示区里输入
    els.log.addEventListener('keydown', handleLogKeydown);
    els.log.addEventListener('paste', handlePaste);

    els.wsTabs.forEach((tab) => {
      tab.addEventListener('click', () => setPage(tab.dataset.page));
    });
    els.focTabs.forEach((tab) => {
      tab.addEventListener('click', () => setFocView(tab.dataset.focView));
    });

    els.scopeRange.addEventListener('change', () => {
      const value = els.scopeRange.value;
      foc.setScopeRange(value === 'auto' ? null : Number(value));
    });
    els.scopeWindow.addEventListener('change', () => {
      foc.setScopeWindow(Number(els.scopeWindow.value) * 1000);
    });

    if (els.scopeRate) {
      els.scopeRate.addEventListener('change', () => {
        foc.setScopeRate(Number(els.scopeRate.value));
      });
    }

    if (els.btnSimRun) {
      els.btnSimRun.addEventListener('click', () => foc.toggleSimRun());
    }
    if (els.btnScopeFreeze) {
      els.btnScopeFreeze.addEventListener('click', () => foc.toggleFreeze());
    }
    if (els.btnScopeClear) {
      els.btnScopeClear.addEventListener('click', () => foc.clearScope());
    }

    els.btnAddPreset.addEventListener('click', openPresetEditor);
    els.presetInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitPreset();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePresetEditor();
      }
    });
    els.presetInput.addEventListener('blur', () => {
      if (!els.presetInput.hidden) closePresetEditor();
    });

    els.statusPill.addEventListener('click', handleStatusClick);

    renderPresets();
    setFocView('scope');
    setPage('serial');
    setMode('cli');
  }

  init();
})();
