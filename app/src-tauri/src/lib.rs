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
        let current_exe = std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let launch_script = format!(
            "Wait-Process -Id {} -Timeout 15 -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 400; Start-Process -FilePath '{}' -Wait; $exe = @(\"$env:LOCALAPPDATA\\Power of Simple\\*.exe\", \"$env:ProgramFiles\\Power of Simple\\*.exe\") | ForEach-Object {{ Get-Item $_ -ErrorAction SilentlyContinue }} | Where-Object {{ $_.Name -notlike '*uninstall*' }} | Select-Object -First 1 -ExpandProperty FullName; if (-not $exe) {{ $exe = '{}' }}; if ($exe -and (Test-Path $exe)) {{ Start-Process -FilePath $exe }}",
            pid,
            dest_str.replace('\'', "''"),
            current_exe.replace('\'', "''")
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
