use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, Url};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

struct ServerChild(Mutex<Option<CommandChild>>);

/// Strip Windows extended-length path prefix (`\\?\`) so Node/Bun fs APIs resolve paths cleanly.
fn clean_path_string(path: &Path) -> String {
    let raw = path.to_string_lossy().into_owned();
    #[cfg(target_os = "windows")]
    {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        raw
    }
}

/// Prefer port 3000 so mobile browsers on the same Wi-Fi can also reach Eave Studio;
/// fall back to any OS-assigned free port if 3000 is already occupied.
fn pick_server_port() -> u16 {
    if let Ok(listener) = TcpListener::bind(("0.0.0.0", 3000)) {
        drop(listener);
        return 3000;
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr().map(|a| a.port()))
        .unwrap_or(3000)
}

fn append_log_line(log_buf: &Arc<Mutex<Vec<String>>>, log_file_path: &Path, line: String) {
    if let Ok(mut guard) = log_buf.lock() {
        guard.push(line.clone());
        if guard.len() > 60 {
            let excess = guard.len() - 60;
            guard.drain(0..excess);
        }
    }
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_file_path)
    {
        let _ = writeln!(file, "{line}");
    }
}

fn wait_for_server_health(port: u16, timeout: Duration, exited: &Arc<AtomicBool>) -> bool {
    let start = Instant::now();
    let request = format!(
        "GET /api/govee/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );

    while start.elapsed() < timeout {
        if exited.load(Ordering::Relaxed) {
            return false;
        }
        if let Ok(mut stream) =
            TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(250))
        {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
            let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
            if stream.write_all(request.as_bytes()).is_ok() {
                let mut buf = [0u8; 64];
                if let Ok(n) = stream.read(&mut buf) {
                    if n > 0 && std::str::from_utf8(&buf[..n]).unwrap_or("").contains("200") {
                        return true;
                    }
                }
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(ServerChild(Mutex::new(None)))
        .setup(|app| {
            let port = pick_server_port();

            // Persist presets, combos, palette, device IP, and schedules in the OS user data folder
            let data_dir = app.path().app_data_dir()?.join("data");
            let _ = fs::create_dir_all(&data_dir);
            let log_file_path = data_dir.join("server.log");
            let _ = fs::write(&log_file_path, "");

            // Resolve the bundled Vite production frontend directory
            let static_dir = app
                .path()
                .resolve("dist", tauri::path::BaseDirectory::Resource)?;

            let data_dir_str = clean_path_string(&data_dir);
            let static_dir_str = clean_path_string(&static_dir);

            let sidecar_cmd = app
                .shell()
                .sidecar("eave-server")?
                .env("NODE_ENV", "production")
                .env("PORT", port.to_string())
                .env("HOST", "0.0.0.0")
                .env("DATA_DIR", data_dir_str)
                .env("STATIC_DIR", static_dir_str);

            let (mut rx, child) = sidecar_cmd.spawn()?;

            let log_buf: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let sidecar_exited = Arc::new(AtomicBool::new(false));

            // Drain sidecar stdout/stderr continuously so OS pipe buffers never block,
            // and record logs for startup diagnostics.
            let log_buf_clone = Arc::clone(&log_buf);
            let exited_clone = Arc::clone(&sidecar_exited);
            let log_file_clone = log_file_path.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(bytes) => {
                            let line = String::from_utf8_lossy(&bytes).trim().to_string();
                            if !line.is_empty() {
                                append_log_line(&log_buf_clone, &log_file_clone, line);
                            }
                        }
                        CommandEvent::Stderr(bytes) => {
                            let line = String::from_utf8_lossy(&bytes).trim().to_string();
                            if !line.is_empty() {
                                append_log_line(
                                    &log_buf_clone,
                                    &log_file_clone,
                                    format!("[stderr] {line}"),
                                );
                            }
                        }
                        CommandEvent::Error(err) => {
                            append_log_line(
                                &log_buf_clone,
                                &log_file_clone,
                                format!("[spawn error] {err}"),
                            );
                            exited_clone.store(true, Ordering::Relaxed);
                        }
                        CommandEvent::Terminated(payload) => {
                            append_log_line(
                                &log_buf_clone,
                                &log_file_clone,
                                format!("[exited] code={:?} signal={:?}", payload.code, payload.signal),
                            );
                            exited_clone.store(true, Ordering::Relaxed);
                        }
                        _ => {}
                    }
                }
            });

            if let Ok(mut guard) = app.state::<ServerChild>().0.lock() {
                *guard = Some(child);
            }

            let handle = app.handle().clone();
            let log_buf_wait = Arc::clone(&log_buf);
            let exited_wait = Arc::clone(&sidecar_exited);
            let log_path_display = clean_path_string(&log_file_path);

            std::thread::spawn(move || {
                let healthy = wait_for_server_health(port, Duration::from_secs(15), &exited_wait);
                if let Some(window) = handle.get_webview_window("main") {
                    if healthy {
                        if let Ok(url) = Url::parse(&format!("http://127.0.0.1:{port}")) {
                            let _ = window.navigate(url);
                        }
                    } else {
                        let logs = log_buf_wait
                            .lock()
                            .map(|g| g.join("\n"))
                            .unwrap_or_default();
                        let msg = format!(
                            "The bundled Eave Studio server did not respond on 127.0.0.1:{port}. Full log saved at: {log_path_display}"
                        );
                        let msg_json =
                            serde_json::to_string(&msg).unwrap_or_else(|_| "\"Startup failed\"".to_string());
                        let logs_json =
                            serde_json::to_string(&logs).unwrap_or_else(|_| "\"\"".to_string());
                        let script = format!("window.showStartupError({msg_json}, {logs_json});");
                        let _ = window.eval(&script);
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Eave Studio");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<ServerChild>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        }
    });
}
