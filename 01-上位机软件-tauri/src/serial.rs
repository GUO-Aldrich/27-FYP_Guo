//! 串口管理器（Tauri v1）
//!
//! 后端持有串口句柄，数据到达时通过 tauri 事件推送给前端。

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

use anyhow::{Context, Result};
use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Clone)]
pub struct DataEvent {
    pub bytes: Vec<u8>,
}

pub struct SerialManager {
    writer: Arc<Mutex<Option<Box<dyn serialport::SerialPort>>>>,
    stop: Arc<AtomicBool>,
    worker: Arc<Mutex<Option<JoinHandle<()>>>>,
    rx_bytes: Arc<AtomicU64>,
    tx_bytes: Arc<AtomicU64>,
    app: AppHandle,
    record: Arc<Mutex<Option<RecordSink>>>,
}

/// 接收数据落盘
pub struct RecordSink {
    file: std::fs::File,
}

impl SerialManager {
    pub fn new(app: AppHandle) -> Self {
        Self {
            writer: Arc::new(Mutex::new(None)),
            stop: Arc::new(AtomicBool::new(false)),
            worker: Arc::new(Mutex::new(None)),
            rx_bytes: Arc::new(AtomicU64::new(0)),
            tx_bytes: Arc::new(AtomicU64::new(0)),
            app,
            record: Arc::new(Mutex::new(None)),
        }
    }

    pub fn rx_bytes(&self) -> u64 {
        self.rx_bytes.load(Ordering::Relaxed)
    }

    pub fn tx_bytes(&self) -> u64 {
        self.tx_bytes.load(Ordering::Relaxed)
    }

    pub fn is_connected(&self) -> bool {
        self.writer.lock().is_some()
    }

    /// 开始把接收数据写入指定目录，留空则用 exe 同目录 logs，返回完整路径
    pub fn start_recording(
        &self,
        _format: &str,
        filename: &str,
        directory: &str,
    ) -> Result<String> {
        let dir = if directory.trim().is_empty() {
            std::env::current_exe()?
                .parent()
                .map(|p| p.join("logs"))
                .ok_or_else(|| anyhow::anyhow!("无法定位程序目录"))?
        } else {
            std::path::PathBuf::from(directory.trim())
        };
        std::fs::create_dir_all(&dir).context("创建记录目录失败")?;

        // 只保留安全字符，避免路径穿越
        let safe: String = filename
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
            .collect();
        if safe.is_empty() {
            anyhow::bail!("文件名无效");
        }

        let path = dir.join(safe);
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .with_context(|| format!("无法创建文件 {}", path.display()))?;

        *self.record.lock() = Some(RecordSink { file });
        Ok(path.display().to_string())
    }

    pub fn stop_recording(&self) {
        if let Some(mut sink) = self.record.lock().take() {
            let _ = sink.file.flush();
        }
    }

    pub fn connect(&mut self, port_name: &str, baud: u32) -> Result<()> {
        self.disconnect();

        let port = serialport::new(port_name, baud)
            .data_bits(serialport::DataBits::Eight)
            .stop_bits(serialport::StopBits::One)
            .parity(serialport::Parity::None)
            .flow_control(serialport::FlowControl::None)
            .timeout(std::time::Duration::from_millis(50))
            .open()
            .with_context(|| format!("无法打开串口 {}", port_name))?;

        let mut reader = port
            .try_clone()
            .context("无法克隆串口句柄（读通道）")?;

        *self.writer.lock() = Some(port);
        self.stop.store(false, Ordering::SeqCst);

        let stop = self.stop.clone();
        let rx = self.rx_bytes.clone();
        let rec = self.record.clone();
        let app = self.app.clone();
        let name = port_name.to_string();

        let handle = std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                match reader.read(&mut buf) {
                    Ok(0) => continue,
                    Ok(n) => {
                        rx.fetch_add(n as u64, Ordering::Relaxed);
                        // 同步落盘（bin 存原始字节，txt 即 UTF-8 原始字节）
                        if let Some(sink) = rec.lock().as_mut() {
                            let _ = sink.file.write_all(&buf[..n]);
                        }
                        let payload = DataEvent {
                            bytes: buf[..n].to_vec(),
                        };
                        let _ = app.emit_all("serial://data", payload);
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => continue,
                    Err(e) => {
                        let _ = app.emit_all(
                            "serial://error",
                            format!("{} 读取失败: {}", name, e),
                        );
                        let _ = app.emit_all("serial://closed", ());
                        break;
                    }
                }
            }
        });

        *self.worker.lock() = Some(handle);
        Ok(())
    }

    pub fn disconnect(&mut self) {
        self.stop_recording();
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.worker.lock().take() {
            let _ = h.join();
        }
        *self.writer.lock() = None;
    }

    pub fn write_bytes(&self, data: &[u8]) -> Result<()> {
        let mut guard = self.writer.lock();
        let w = guard.as_mut().ok_or_else(|| anyhow::anyhow!("串口未连接"))?;
        w.write_all(data).context("写入串口失败")?;
        w.flush().ok();
        self.tx_bytes
            .fetch_add(data.len() as u64, Ordering::Relaxed);
        Ok(())
    }

    pub fn write_line(&self, text: &str, ending: &str) -> Result<()> {
        let eol = match ending {
            "LF" => "\n",
            "CRLF" => "\r\n",
            _ => "\r",
        };
        let mut s = String::with_capacity(text.len() + 2);
        s.push_str(text);
        s.push_str(eol);
        self.write_bytes(s.as_bytes())
    }
}
