use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent, Url};
use tauri_plugin_shell::process::CommandChild;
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

fn wait_for_server_health(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    let request = format!(
        "GET /api/govee/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );

    while start.elapsed() < timeout {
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

            // Drain sidecar stdout/stderr continuously so OS pipe buffers never block
            tauri::async_runtime::spawn(async move {
                while let Some(_event) = rx.recv().await {}
            });

            if let Ok(mut guard) = app.state::<ServerChild>().0.lock() {
                *guard = Some(child);
            }

            let handle = app.handle().clone();
            std::thread::spawn(move || {
                wait_for_server_health(port, Duration::from_secs(15));
                if let Some(window) = handle.get_webview_window("main") {
                    if let Ok(url) = Url::parse(&format!("http://127.0.0.1:{port}")) {
                        let _ = window.navigate(url);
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
