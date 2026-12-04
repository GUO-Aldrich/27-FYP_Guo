/**
 * app.js —— 界面逻辑
 * 负责界面状态、日志渲染、按钮事件，属于与串口通信层（serial.js）之间的胶水层。
 */
(function () {
  'use strict';

  const MAX_LINES = 5000;
  const LINE_ENDINGS = { none: '', cr: '\r', lf: '\n', crlf: '\r\n' };
  const PRESET_KEY = 'serial.presets.v1';
  const THEME_KEY = 'serial.termTheme.v1';
  const RECORD_DIR_KEY = 'serial.recordDir.v1';
  const PORT_POLL_MS = 2000;

  const els = {
    banner: document.getElementById('unsupported'),
    portSelect: document.getElementById('portSelect'),
    btnRefreshPorts: document.getElementById('btnRefreshPorts'),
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
    termTheme: document.getElementById('termTheme'),
    consoleTitle: document.getElementById('consoleTitle'),
    recordMode: document.getElementById('recordMode'),
    recordState: document.getElementById('recordState'),
    recordSep: document.getElementById('recordSep'),
    recordFile: document.getElementById('recordFile'),
    sendInput: document.getElementById('sendInput'),
    sendFormat: document.getElementById('sendFormat'),
    sendTimer: document.getElementById('sendTimer'),
    sendInterval: document.getElementById('sendInterval'),
    lineEnding: document.getElementById('lineEnding'),
    btnSend: document.getElementById('btnSend'),
    recordDir: document.getElementById('recordDir'),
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
  let portList = [];         // 最近一次枚举到的完整端口信息
  let portSignature = '';    // 端口列表指纹，用于判断是否需要重绘下拉框
  let portTimer = null;      // 端口自动刷新定时器
  let recording = false;     // 是否正在保存接收数据
  let sendFormat = 'text';   // text = UTF-8，hex = 十六进制
  let sendTimerId = null;    // 定时发送定时器
  let tsPreference = false;  // 串口模式的时间戳偏好（命令行模式强制关闭）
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
    els.hint.textContent = 'Rust · Tauri 原生串口';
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

    if (els.showTimestamp.checked && mode !== 'cli') {
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = timestamp() + '：';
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

    if (els.consoleTitle) {
      els.consoleTitle.textContent = mode === 'cli' ? '命令行' : '串口调试';
      document.body.classList.toggle('is-cli', mode === 'cli');
    }

    // 命令行模式不显示时间戳；切回串口模式时恢复原偏好
    if (mode === 'cli') {
      tsPreference = els.showTimestamp.checked;
      els.showTimestamp.checked = false;
      els.showTimestamp.disabled = true;
    } else {
      els.showTimestamp.disabled = false;
      els.showTimestamp.checked = tsPreference;
    }

    els.logEmpty.querySelector('small').textContent = mode === 'cli'
      ? '连接串口后，点击此处即可输入命令'
      : '连接串口后，设备输出会显示在这里';

    // 串口模式与命令行模式各自使用独立的配色
    applyTheme(loadTheme(mode));

    syncRail();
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
    els.pages.forEach((p) => {
      p.hidden = p.dataset.page !== page;
    });
    syncRail();

    foc.setPageVisible(page === 'foc');

    if (page === 'serial' && mode === 'cli' && link) els.log.focus();
  }

  /** 左侧功能栏高亮：同时考虑页面、FOC 子视图与串口模式 */
  function syncRail() {
    els.wsTabs.forEach((tab) => {
      let match = tab.dataset.page === page;
      if (match && tab.dataset.mode) match = tab.dataset.mode === mode;
      if (match && tab.dataset.focView) match = tab.dataset.focView === focView;
      tab.classList.toggle('is-active', match);
    });
  }

  function setFocView(view) {
    focView = view;
    els.focTabs.forEach((tab) => {
      tab.classList.toggle('is-active', tab.dataset.focView === focView);
    });
    els.focPanels.forEach((panel) => {
      panel.hidden = panel.dataset.focPanel !== focView;
    });
    syncRail();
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

  function findPortInfo(name) {
    return portList.find((p) => p.name === name) || null;
  }

  /** 端口来源描述：设备名 · 厂商 */
  function portSource(info) {
    if (!info) return '';
    return [info.description, info.manufacturer].filter(Boolean).join(' · ');
  }

  /** 下拉里的简短设备名，避免过长撑开顶栏 */
  function shortDevice(info) {
    const raw = info.description || info.manufacturer || '';
    if (!raw) return '';
    const clean = raw.replace(/\(.*?\)/g, '').trim();
    return clean.length > 16 ? clean.slice(0, 16) + '…' : clean;
  }

  /** 完整端口信息（悬停提示用） */
  function portDetail(info) {
    return [
      `端口：${info.name}`,
      `设备：${info.description || '未知'}`,
      `厂商：${info.manufacturer || '未知'}`,
    ].join('\n');
  }

  function updatePortTitle() {
    const info = findPortInfo(els.portSelect.value);
    els.portSelect.title = info ? portDetail(info) : '未选择端口';
  }

  function describePort(port) {
    // Tauri 后端可直接拿到端口名（如 COM3），无需手动填写
    const name = (link && link.portLabel) || (typeof port === 'string' ? port : '');
    portInfo = name ? findPortInfo(name) : null;
    portLabel = name;
    if (!name) return '已连接';
    const src = portSource(portInfo);
    return src ? '已连接 · ' + name + ' · ' + src : '已连接 · ' + name;
  }

  function handleStatusClick() {
    if (!link) return;
    // 原生后端可直接拿到端口号，点击只做信息展示
    const name = link.portLabel || '未知端口';
    const src = portSource(portInfo) || '未识别设备';
    els.hint.classList.remove('error');
    els.hint.textContent = `串口 ${name} · ${src} · 波特率 ${els.baudRate.value}`;
  }

  /* ---------------- 连接状态 ---------------- */

  function setConnected(connected, label) {
    els.statusDot.classList.toggle('on', connected);
    els.statusText.textContent = connected ? label : '未连接';
    els.statusPill.title = connected ? label : '未连接';
    els.btnConnect.disabled = connected;
    els.btnDisconnect.disabled = !connected;
    els.sendInput.disabled = !connected;
    els.btnSend.disabled = !connected;
    els.sendTimer.disabled = !connected;
    els.baudRate.disabled = connected;
    document.body.classList.toggle('is-connected', connected);
    renderPartial();
    if (!connected) {
      stopSendTimer();
      stopRecording();
      refreshPorts();
      return;
    }
    startRecording();
    syncSendTimer();
    if (page !== 'serial') return;
    if (mode === 'cli') els.log.focus();
    else els.sendInput.focus();
  }

  /* ---------------- 事件处理 ---------------- */

  /** 刷新串口列表；force=true 时忽略指纹强制重绘 */
  async function refreshPorts(force = false) {
    if (!els.portSelect) return;
    // 已连接时端口列表无意义，跳过自动刷新
    if (link && !force) return;

    const ports = await SerialLink.listPorts();
    const signature = JSON.stringify(ports);
    if (!force && signature === portSignature) return;

    portSignature = signature;
    portList = ports;

    const current = els.portSelect.value || (link && link.portLabel) || '';
    els.portSelect.innerHTML = '';

    if (!ports.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '（未检测到串口，插入设备后会自动出现）';
      els.portSelect.appendChild(opt);
      updatePortTitle();
      return;
    }

    for (const p of ports) {
      const opt = document.createElement('option');
      opt.value = p.name;
      const dev = shortDevice(p);
      opt.textContent = dev ? `${p.name} · ${dev}` : p.name;
      opt.title = portDetail(p);
      els.portSelect.appendChild(opt);
    }

    if (current && ports.some((p) => p.name === current)) {
      els.portSelect.value = current;
    } else if (!els.portSelect.value) {
      els.portSelect.selectedIndex = 0;
    }
    updatePortTitle();
  }

  /** 轮询端口热插拔：未连接时每 2 秒检查一次 */
  function startPortPolling() {
    if (portTimer !== null) return;
    portTimer = setInterval(() => {
      if (!link) refreshPorts();
    }, PORT_POLL_MS);
  }

  async function handleConnect() {
    clearError();
    if (!SerialLink.supported) {
      showError('未检测到 Tauri 后端，请通过 exe 启动上位机');
      return;
    }

    if (!els.portSelect.value) {
      showError('未检测到可用串口，请插入设备后点击 ⟳ 刷新');
      return;
    }

    els.btnConnect.disabled = true;

    try {
      link = new SerialLink({
        onData: handleData,
        onLost: handleLost,
      });
      await link.connect({
        baudRate: Number(els.baudRate.value),
        portName: els.portSelect.value,
      });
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

  /** 解析十六进制字符串为字节数组 */
  function parseHex(text) {
    const clean = text.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
    if (clean.length % 2 !== 0) throw new Error('HEX 字符数必须为偶数');
    const out = [];
    for (let i = 0; i < clean.length; i += 2) {
      out.push(parseInt(clean.slice(i, i + 2), 16));
    }
    return out;
  }

  function bytesToHex(bytes) {
    return bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
  }

  /** 按当前发送格式（文本 / HEX）编码输入内容并追加尾缀 */
  async function sendInputContent(raw) {
    if (!link) {
      showError('串口未连接，无法发送');
      return false;
    }

    const ending = LINE_ENDINGS[els.lineEnding.value] || '';
    let bytes;
    try {
      if (sendFormat === 'hex') {
        bytes = parseHex(raw).concat(Array.from(new TextEncoder().encode(ending)));
      } else {
        bytes = Array.from(new TextEncoder().encode(raw + ending));
      }
    } catch (err) {
      showError('内容格式错误：' + err.message);
      return false;
    }

    if (!bytes.length) {
      showError('没有可发送的数据');
      return false;
    }

    try {
      await link.writeBytes(bytes);
      txTotal += bytes.length;
      els.txBytes.textContent = formatBytes(txTotal);
      return true;
    } catch (err) {
      showError('发送失败：' + (err && err.message ? err.message : err));
      return false;
    }
  }

  /** 发送输入框内容；auto=true 表示定时发送（不清空输入框） */
  async function handleSend(auto = false) {
    if (!link) return;
    const raw = els.sendInput.value;
    if (!raw) return;

    const sent = await sendInputContent(raw);
    if (!sent) return;

    if (!auto) {
      els.sendInput.value = '';
      els.sendInput.focus();
    }
  }

  /** 切换发送格式时，自动转换输入框内容 */
  function convertSendValue(from, to) {
    if (from === to) return;
    const text = els.sendInput.value;
    if (!text.trim()) return;

    if (to === 'hex') {
      const bytes = Array.from(new TextEncoder().encode(text));
      els.sendInput.value = bytesToHex(bytes);
    } else {
      try {
        const bytes = parseHex(text);
        els.sendInput.value = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
      } catch (err) {
        showError('HEX 转换失败：' + err.message);
      }
    }
  }

  /* ---------------- 定时发送 ---------------- */

  function stopSendTimer() {
    if (sendTimerId !== null) {
      clearInterval(sendTimerId);
      sendTimerId = null;
    }
  }

  function syncSendTimer() {
    const on = !!els.sendTimer.checked;
    els.sendInterval.disabled = !on || !link;
    stopSendTimer();
    if (!on || !link) return;

    const ms = Math.max(50, Number(els.sendInterval.value) || 1000);
    sendTimerId = setInterval(() => {
      handleSend(true);
    }, ms);
  }

  /* ---------------- 命令行配色主题（按模式独立保存） ---------------- */

  function themeKey(forMode) {
    return THEME_KEY + '.' + forMode;
  }

  function loadTheme(forMode) {
    try {
      return localStorage.getItem(themeKey(forMode)) || 'default';
    } catch (_) {
      return 'default';
    }
  }

  function applyTheme(value) {
    const theme = value || 'default';
    if (theme === 'default') document.body.removeAttribute('data-term');
    else document.body.setAttribute('data-term', theme);
    if (els.termTheme) els.termTheme.value = theme;
  }

  function saveTheme(forMode, value) {
    try {
      localStorage.setItem(themeKey(forMode), value);
    } catch (_) {
      /* 忽略 */
    }
  }

  /* ---------------- 记录目录 ---------------- */

  function loadRecordDir() {
    try {
      return localStorage.getItem(RECORD_DIR_KEY) || '';
    } catch (_) {
      return '';
    }
  }

  function saveRecordDir(value) {
    try {
      if (value) localStorage.setItem(RECORD_DIR_KEY, value);
      else localStorage.removeItem(RECORD_DIR_KEY);
    } catch (_) {
      /* 忽略 */
    }
  }

  /* ---------------- 接收数据录制 ---------------- */

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function recordFileName(ext) {
    const d = new Date();
    return `foc-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-`
      + `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.${ext}`;
  }

  async function startRecording() {
    if (recording || !link) return;
    const format = els.recordMode.value;
    if (format === 'off') return;

    try {
      const format = els.recordMode.value;
      const dir = els.recordDir ? els.recordDir.value.trim() : '';
      const path = await link.startRecording(format, recordFileName(format), dir);
      recording = true;
      els.recordState.hidden = false;
      els.recordSep.hidden = false;
      els.recordFile.textContent = path;
      els.recordState.title = '正在写入：' + path;
    } catch (err) {
      showError('开始记录失败：' + (err && err.message ? err.message : err));
    }
  }

  async function stopRecording() {
    if (!recording) return;
    recording = false;
    if (link) {
      try { await link.stopRecording(); } catch (_) {}
    }
    els.recordState.hidden = true;
    els.recordSep.hidden = true;
    els.recordFile.textContent = '—';
  }

  /* ---------------- 初始化 ---------------- */

  function init() {
    if (!SerialLink.supported) {
      els.banner.hidden = false;
      els.btnConnect.disabled = true;
    }

    refreshPorts(true);
    if (els.btnRefreshPorts) {
      els.btnRefreshPorts.addEventListener('click', () => refreshPorts(true));
    }
    els.portSelect.addEventListener('change', updatePortTitle);

    if (els.recordMode) {
      els.recordMode.addEventListener('change', async () => {
        if (!link) return;
        await stopRecording();
        await startRecording();
      });
    }

    if (els.recordDir) {
      els.recordDir.value = loadRecordDir();
      const saveDir = () => saveRecordDir(els.recordDir.value.trim());
      els.recordDir.addEventListener('change', saveDir);
      els.recordDir.addEventListener('blur', saveDir);
    }

    if (els.sendFormat) {
      els.sendFormat.addEventListener('change', () => {
        const next = els.sendFormat.value;
        convertSendValue(sendFormat, next);
        sendFormat = next;
      });
    }

    if (els.sendTimer) {
      els.sendTimer.addEventListener('change', syncSendTimer);
    }
    if (els.sendInterval) {
      els.sendInterval.addEventListener('change', () => {
        if (sendTimerId !== null) syncSendTimer();
      });
    }

    els.btnConnect.addEventListener('click', handleConnect);
    els.btnDisconnect.addEventListener('click', handleDisconnect);
    els.btnClear.addEventListener('click', clearLog);
    els.btnSend.addEventListener('click', () => handleSend(false));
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
      tab.addEventListener('click', () => {
        setPage(tab.dataset.page);
        if (tab.dataset.mode) setMode(tab.dataset.mode);
        if (tab.dataset.focView) setFocView(tab.dataset.focView);
      });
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

    if (els.termTheme) {
      els.termTheme.addEventListener('change', () => {
        applyTheme(els.termTheme.value);
        saveTheme(mode, els.termTheme.value);
      });
    }

    renderPresets();
    setFocView('scope');
    setPage('serial');
    setMode('monitor');
    startPortPolling();
  }

  init();
})();
