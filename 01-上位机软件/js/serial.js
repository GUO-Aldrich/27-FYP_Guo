/**
 * serial.js —— 串口通信层
 *
 * 只负责与 Web Serial API 交互：打开 / 读取 / 写入 / 关闭。
 * 不包含任何界面逻辑，后续新增协议解析、波形绘制等模块时可复用本层。
 *
 * 依赖：浏览器 Web Serial API（Chrome / Edge 桌面版，且需在 localhost 或 https 下运行）
 */
class SerialLink {
  /**
   * @param {object} handlers
   * @param {(text: string, bytes: number) => void} handlers.onData  收到文本数据
   * @param {(err: Error) => void} handlers.onLost                   设备意外断开（拔线等）
   */
  constructor(handlers = {}) {
    this.onData = handlers.onData || function () {};
    this.onLost = handlers.onLost || function () {};

    this.port = null;
    this._reader = null;
    this._writer = null;
    this._decoder = new TextDecoder('utf-8');
    this._readPromise = null;
    this._keepReading = false;
  }

  static get supported() {
    return 'serial' in navigator;
  }

  get isOpen() {
    return !!(this.port && this.port.readable && this.port.writable);
  }

  /**
   * 弹出浏览器端口选择框并打开串口
   * @param {object} options 例如 { baudRate: 115200 }
   */
  async connect(options = {}) {
    if (this.port) throw new Error('串口已经打开');

    const port = await navigator.serial.requestPort();
    await port.open({
      baudRate: 115200,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      bufferSize: 4096,
      flowControl: 'none',
      ...options,
    });

    this.port = port;
    try {
      this._writer = port.writable.getWriter();
      this._startReadLoop();
    } catch (err) {
      // 初始化失败时释放端口，避免设备被占用
      this._writer = null;
      try { await port.close(); } catch (_) {}
      this.port = null;
      throw err;
    }
  }

  _startReadLoop() {
    const reader = this.port.readable.getReader();
    this._reader = reader;
    this._keepReading = true;

    this._readPromise = (async () => {
      try {
        while (this._keepReading) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.length) {
            this.onData(this._decoder.decode(value, { stream: true }), value.length);
          }
        }
      } catch (err) {
        // 主动断开时不回调；否则视为设备丢失
        if (this._keepReading) {
          this._keepReading = false;
          this.onLost(err);
        }
      } finally {
        try { reader.releaseLock(); } catch (_) {}
        this._reader = null;
      }
    })();
  }

  /**
   * 发送文本
   * @returns {Promise<number>} 实际写入的字节数
   */
  async write(text) {
    if (!this.port || !this._writer) throw new Error('串口未打开');
    const bytes = new TextEncoder().encode(text);
    await this._writer.write(bytes);
    return bytes.length;
  }

  async disconnect() {
    if (!this.port) return;

    this._keepReading = false;
    try { if (this._reader) await this._reader.cancel(); } catch (_) {}
    try { await this._readPromise; } catch (_) {}
    try { if (this._writer) this._writer.releaseLock(); } catch (_) {}
    this._writer = null;
    try { await this.port.close(); } catch (_) {}

    this.port = null;
  }
}
