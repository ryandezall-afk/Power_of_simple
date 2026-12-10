#[tauri::command]
async fn download_and_install_update(app: tauri::AppHandle, url: String, filename: String) -> Result<String, String> {
    let safe_name: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' '))
        .collect();
    let final_name = if safe_name.trim().is_empty() {
        "PowerOfSimple-update.bin".to_string()
    } else {
        safe_name
    };

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        let dest = std::env::temp_dir().join(&final_name);
        let dest_str = dest.to_string_lossy().to_string();
        let download_script = format!(
            "$ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest -Uri '{}' -OutFile '{}' -UseBasicParsing",
            url.replace('\'', "''"),
            dest_str.replace('\'', "''")
        );

        let status = Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &download_script])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status()
            .map_err(|e| format!("Failed to download Windows update: {e}"))?;

        if !status.success() || !dest.exists() {
            return Err("Failed to download Windows installer.".to_string());
        }

        let pid = std::process::id();
        let launch_script = format!(
            "Wait-Process -Id {} -Timeout 15 -ErrorAction SilentlyContinue; for ($i=0; $i -lt 15; $i++) {{ Remove-Item -Recurse -Force \"$env:LOCALAPPDATA\\Power of Simple\" -ErrorAction SilentlyContinue; if (-not (Test-Path \"$env:LOCALAPPDATA\\Power of Simple\")) {{ break }}; Start-Sleep -Milliseconds 300 }}; Remove-Item \"HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Power of Simple\" -Force -ErrorAction SilentlyContinue; Start-Process -FilePath '{}' -ArgumentList '/S' -Wait; Start-Process -FilePath \"$env:LOCALAPPDATA\\Power of Simple\\power-of-simple.exe\"",
            pid,
            dest_str.replace('\'', "''")
        );

        Command::new("powershell")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &launch_script,
            ])
            .creation_flags(0x00000200 | 0x00000008 | 0x08000000) // CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS | CREATE_NO_WINDOW
            .spawn()
            .map_err(|e| format!("Failed to launch Windows installer: {e}"))?;

        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(150));
            app.exit(0);
        });

        return Ok(format!("Closing app and launching installer: {final_name}"));
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Command;

        let dest = std::env::temp_dir().join(&final_name);
        let dest_str = dest.to_string_lossy().to_string();
        let status = Command::new("sh")
            .arg("-c")
            .arg(format!("curl -fsSL \"$1\" -o \"$2\" && open \"$2\""))
            .arg("--")
            .arg(&url)
            .arg(&dest_str)
            .status()
            .map_err(|e| format!("Failed to launch macOS updater: {e}"))?;

        if !status.success() {
            return Err("Failed to download or open macOS DMG.".to_string());
        }
        return Ok(format!("Opened installer: {final_name}"));
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (app, url, final_name);
        Err("DIRECT_DOWNLOAD_FALLBACK".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![download_and_install_update])
        .run(tauri::generate_context!())
        .expect("error while running Power of Simple");
}
