#[tauri::command]
async fn download_and_install_update(url: String, filename: String) -> Result<String, String> {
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
        let ps_script = format!(
            "$ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest -Uri '{}' -OutFile '{}' -UseBasicParsing; Start-Process -FilePath '{}'",
            url.replace('\'', "''"),
            dest_str.replace('\'', "''"),
            dest_str.replace('\'', "''")
        );

        let status = Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &ps_script])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status()
            .map_err(|e| format!("Failed to launch Windows updater: {e}"))?;

        if !status.success() {
            return Err("Failed to download or launch Windows installer.".to_string());
        }
        return Ok(format!("Launched installer: {final_name}"));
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
        let _ = (url, final_name);
        Err("DIRECT_DOWNLOAD_FALLBACK".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![download_and_install_update])
        .run(tauri::generate_context!())
        .expect("error while running Power of Simple");
}
