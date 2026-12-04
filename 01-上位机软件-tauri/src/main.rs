#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod serial;

use std::sync::Arc;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{Manager, State};

use serial::SerialManager;

#[derive(Serialize, Clone)]
pub struct PortInfo {
    pub name: String,
    pub description: String,
    pub manufacturer: String,
}

#[derive(Serialize)]
pub struct Stats {
    pub connected: bool,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
}

pub struct AppState {
    pub serial: Arc<Mutex<SerialManager>>,
}

#[tauri::command]
fn list_ports() -> Result<Vec<PortInfo>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports
        .into_iter()
        .map(|p| match p.port_type {
            serialport::SerialPortType::UsbPort(info) => PortInfo {
                name: p.port_name,
                description: info.product.unwrap_or_default(),
                manufacturer: info.manufacturer.unwrap_or_default(),
            },
            _ => PortInfo {
                name: p.port_name,
                description: String::new(),
                manufacturer: String::new(),
            },
        })
        .collect())
}

#[tauri::command(rename_all = "snake_case")]
fn connect_port(
    state: State<'_, AppState>,
    port_name: String,
    baud: u32,
) -> Result<(), String> {
    state
        .serial
        .lock()
        .connect(&port_name, baud)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn disconnect_port(state: State<'_, AppState>) {
    state.serial.lock().disconnect();
}

#[tauri::command]
fn write_line(state: State<'_, AppState>, text: String, ending: String) -> Result<(), String> {
    state
        .serial
        .lock()
        .write_line(&text, &ending)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn write_bytes(state: State<'_, AppState>, data: Vec<u8>) -> Result<(), String> {
    state
        .serial
        .lock()
        .write_bytes(&data)
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
fn start_recording(
    state: State<'_, AppState>,
    format: String,
    filename: String,
    directory: String,
) -> Result<String, String> {
    state
        .serial
        .lock()
        .start_recording(&format, &filename, &directory)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn stop_recording(state: State<'_, AppState>) {
    state.serial.lock().stop_recording();
}

#[tauri::command]
fn get_stats(state: State<'_, AppState>) -> Stats {
    let s = state.serial.lock();
    Stats {
        connected: s.is_connected(),
        rx_bytes: s.rx_bytes(),
        tx_bytes: s.tx_bytes(),
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle();
            app.manage(AppState {
                serial: Arc::new(Mutex::new(SerialManager::new(handle))),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_ports,
            connect_port,
            disconnect_port,
            write_line,
            write_bytes,
            start_recording,
            stop_recording,
            get_stats,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
