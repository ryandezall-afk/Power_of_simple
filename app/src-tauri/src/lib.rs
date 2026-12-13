fn is_valid_release_url(url: &str) -> bool {
    const PREFIX: &str = "https://github.com/ryandezall-afk/Power_of_simple/releases/download/";
    if !url.starts_with(PREFIX) || url.len() <= PREFIX.len() {
        return false;
    }
    !url.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(c, '\'' | '"' | '`' | '$' | ';' | '&' | '|' | '<' | '>' | '\\')
    })
}

#[tauri::command]
async fn download_and_install_update(app: tauri::AppHandle, url: String, filename: String) -> Result<String, String> {
    if !is_valid_release_url(&url) {
        return Err("Invalid update URL: must be an official GitHub Releases HTTPS URL.".to_string());
    }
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

        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x01000000;

        let temp_dir = std::env::temp_dir();
        let dest = temp_dir.join(&final_name);
        let dest_str = dest.to_string_lossy().to_string();
        let url_clone = url.clone();
        let dest_clone = dest.clone();
        let dest_str_clone = dest_str.clone();

        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let download_script = format!(
                "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '{}' -OutFile '{}' -UseBasicParsing",
                url_clone.replace('\'', "''"),
                dest_str_clone.replace('\'', "''")
            );

            let output = Command::new("powershell")
                .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &download_script])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| format!("Failed to download Windows update: {e}"))?;

            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(if stderr.is_empty() {
                    "Failed to download Windows installer.".to_string()
                } else {
                    format!("Failed to download Windows installer: {stderr}")
                });
            }

            let meta = std::fs::metadata(&dest_clone)
                .map_err(|_| "Downloaded Windows installer was not found.".to_string())?;
            if meta.len() == 0 {
                let _ = std::fs::remove_file(&dest_clone);
                return Err("Downloaded Windows installer was empty.".to_string());
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("Update download task failed: {e}"))??;

        let pid = std::process::id();
        let current_exe = std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let is_msi = final_name.to_ascii_lowercase().ends_with(".msi");
        let install_stmt = if is_msi {
            format!(
                "Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', '{}', '/passive', '/norestart') -Wait",
                dest_str.replace('\'', "''")
            )
        } else {
            format!(
                "Start-Process -FilePath '{}' -ArgumentList '/S' -Wait",
                dest_str.replace('\'', "''")
            )
        };

        let log_path = temp_dir.join("pos-updater.log");
        let ps1_path = temp_dir.join("pos-updater.ps1");
        let script_body = format!(
            "$ErrorActionPreference = 'Continue'\r\n\
             $log = '{}'\r\n\
             try {{\r\n\
               Wait-Process -Id {} -Timeout 20 -ErrorAction SilentlyContinue\r\n\
               Get-Process -Name 'power-of-simple' -ErrorAction SilentlyContinue | Wait-Process -Timeout 5 -ErrorAction SilentlyContinue\r\n\
               Start-Sleep -Milliseconds 500\r\n\
               {}\r\n\
               $exe = @(\"$env:LOCALAPPDATA\\Power of Simple\\*.exe\", \"$env:ProgramFiles\\Power of Simple\\*.exe\") | ForEach-Object {{ Get-Item $_ -ErrorAction SilentlyContinue }} | Where-Object {{ $_.Name -notlike '*uninstall*' }} | Select-Object -First 1 -ExpandProperty FullName\r\n\
               if (-not $exe) {{ $exe = '{}' }}\r\n\
               if ($exe -and (Test-Path $exe)) {{ Start-Process -FilePath $exe }}\r\n\
             }} catch {{\r\n\
               $_ | Out-String | Set-Content -Path $log -Encoding UTF8\r\n\
             }}\r\n",
            log_path.to_string_lossy().replace('\'', "''"),
            pid,
            install_stmt,
            current_exe.replace('\'', "''")
        );

        std::fs::write(&ps1_path, script_body)
            .map_err(|e| format!("Failed to write Windows updater script: {e}"))?;

        let ps1_str = ps1_path.to_string_lossy().to_string();
        let spawn_updater = |flags: u32| {
            Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-WindowStyle",
                    "Hidden",
                    "-File",
                    &ps1_str,
                ])
                .creation_flags(flags)
                .spawn()
        };

        spawn_updater(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
            .or_else(|_| spawn_updater(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW))
            .map_err(|e| format!("Failed to launch Windows installer: {e}"))?;

        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            app.exit(0);
        });

        return Ok(format!("Closing app and installing update: {final_name}"));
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

const SECRET_SERVICE: &str = "com.powerofsimple.app";

#[tauri::command]
fn get_secret(key: String) -> Result<Option<String>, String> {
    #[cfg(not(target_os = "android"))]
    {
        let entry = keyring::Entry::new(SECRET_SERVICE, &key)
            .map_err(|e| format!("KEYRING_UNAVAILABLE: {e}"))?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("KEYRING_UNAVAILABLE: {e}")),
        }
    }
    #[cfg(target_os = "android")]
    {
        let _ = key;
        Err("USE_ANDROID_BRIDGE".to_string())
    }
}

#[tauri::command]
fn set_secret(key: String, value: String) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let entry = keyring::Entry::new(SECRET_SERVICE, &key)
            .map_err(|e| format!("KEYRING_UNAVAILABLE: {e}"))?;
        entry
            .set_password(&value)
            .map_err(|e| format!("KEYRING_UNAVAILABLE: {e}"))
    }
    #[cfg(target_os = "android")]
    {
        let _ = (key, value);
        Err("USE_ANDROID_BRIDGE".to_string())
    }
}

#[tauri::command]
fn delete_secret(key: String) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let entry = keyring::Entry::new(SECRET_SERVICE, &key)
            .map_err(|e| format!("KEYRING_UNAVAILABLE: {e}"))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("KEYRING_UNAVAILABLE: {e}")),
        }
    }
    #[cfg(target_os = "android")]
    {
        let _ = key;
        Err("USE_ANDROID_BRIDGE".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            download_and_install_update,
            get_secret,
            set_secret,
            delete_secret
        ])
        .run(tauri::generate_context!())
        .expect("error while running Power of Simple");
}
