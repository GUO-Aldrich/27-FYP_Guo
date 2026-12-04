/**
 * serial.js —— 串口通信层（Tauri / Rust 后端）
 *
 * 只负责调用后端命令：列出端口 / 连接 / 读取事件 / 写入 / 关闭。
 * 不包含界面逻辑，协议解析与波形绘制交给上层模块。
 *
 * 依赖：Tauri 1.x（tauri.conf.json 中 withGlobalTauri = true）
 *       window.__TAURI__.tauri.invoke / window.__TAURI__.event.listen
 */
class SerialLink {
  /**
   * @param {object} handlers
   * @param {(text: string, bytes: number) => void} handlers.onData  收到文本数据
   * @param {(err: Error) => void} handlers.onLost                   设备异常断开
   */
  constructor(handlers = {}) {
    this.onData = handlers.onData || function () {};
    this.onLost = handlers.onLost || function () {};

    this._decoder = new TextDecoder('utf-8');
    this._opened = false;
    this._unlisten = [];
    this._portName = '';
    this._baud = 115200;
  }

  static get supported() {
    return !!(window.__TAURI__ && window.__TAURI__.tauri);
  }

  get isOpen() {
    return this._opened;
  }

  /** 端口显示名（如 COM3） */
  get portLabel() {
    return this._portName;
  }

  /** 兼容旧接口：返回端口名，供 describePort 使用 */
  get port() {
    return this._portName || null;
  }

  static async listPorts() {
    if (!SerialLink.supported) return [];
    try {
      return await window.__TAURI__.tauri.invoke('list_ports');
    } catch (err) {
      console.warn('list_ports 失败', err);
      return [];
    }
  }

  /**
   * 连接串口
   * @param {object} options { baudRate, portName }
   */
  async connect(options = {}) {
    if (!SerialLink.supported) throw new Error('当前环境不支持串口后端（请使用 exe 版本）');
    if (this._opened) throw new Error('串口已经打开');

    const baudRate = Number(options.baudRate || 115200);
    const portName = options.portName || '';
    if (!portName) throw new Error('请先选择串口');

    const { invoke } = window.__TAURI__.tauri;
    const { listen } = window.__TAURI__.event;

    this._unlisten.push(
      await listen('serial://data', (evt) => {
        const bytes = new Uint8Array(evt.payload.bytes || []);
        if (bytes.length) {
          this.onData(this._decoder.decode(bytes, { stream: true }), bytes.length);
        }
      })
    );

    this._unlisten.push(
      await listen('serial://error', (evt) => {
        this._opened = false;
        this.onLost(new Error(typeof evt.payload === 'string' ? evt.payload : '串口读取错误'));
      })
    );

    this._unlisten.push(
      await listen('serial://closed', () => {
        if (!this._opened) return;
        this._opened = false;
        this.onLost(new Error('串口已关闭'));
      })
    );

    try {
      await invoke('connect_port', { port_name: portName, baud: baudRate });
      this._opened = true;
      this._portName = portName;
      this._baud = baudRate;
    } catch (err) {
      await this._cleanup();
      throw new Error(typeof err === 'string' ? err : String(err));
    }
  }

  /**
   * 发送文本
   * @returns {Promise<number>} 写入字节数
   */
  async write(text) {
    if (!this._opened) throw new Error('串口未打开');
    const bytes = Array.from(new TextEncoder().encode(text));
    await window.__TAURI__.tauri.invoke('write_bytes', { data: bytes });
    return bytes.length;
  }

  /** 发送一行（后端追加换行符） */
  async writeLine(text, ending = 'CR') {
    if (!this._opened) throw new Error('串口未打开');
    await window.__TAURI__.tauri.invoke('write_line', { text, ending });
    return text.length;
  }

  /** 直接写入原始字节（文本 / HEX 发送都走这里） */
  async writeBytes(bytes) {
    if (!this._opened) throw new Error('串口未打开');
    await window.__TAURI__.tauri.invoke('write_bytes', { data: Array.from(bytes) });
    return bytes.length;
  }

  /**
   * 开始录制接收数据
   * @param {'bin'|'txt'} format
   * @param {string} filename 文件名（不含目录）
   * @param {string} directory 目标目录，留空则使用 exe 同目录 logs
   * @returns {Promise<string>} 实际写入的完整路径
   */
  async startRecording(format, filename, directory = '') {
    if (!this._opened) throw new Error('串口未打开');
    return await window.__TAURI__.tauri.invoke('start_recording', { format, filename, directory });
  }

  async stopRecording() {
    if (!SerialLink.supported) return;
    try {
      await window.__TAURI__.tauri.invoke('stop_recording');
    } catch (_) {
      /* 忽略 */
    }
  }

  async stats() {
    if (!SerialLink.supported) return { connected: false, rx_bytes: 0, tx_bytes: 0 };
    try {
      return await window.__TAURI__.tauri.invoke('get_stats');
    } catch (_) {
      return { connected: false, rx_bytes: 0, tx_bytes: 0 };
    }
  }

  async disconnect() {
    if (!this._opened) {
      await this._cleanup();
      return;
    }
    try {
      await window.__TAURI__.tauri.invoke('disconnect_port');
    } catch (_) {}
    this._opened = false;
    this._portName = '';
    await this._cleanup();
  }

  async _cleanup() {
    for (const un of this._unlisten) {
      try { un(); } catch (_) {}
    }
    this._unlisten = [];
  }
}
