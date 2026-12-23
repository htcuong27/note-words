fn load_env_override(key: &str) {
    if std::env::var(key).ok().filter(|v| !v.trim().is_empty()).is_some() {
        return;
    }
    let env_path = std::path::Path::new("../.env");
    if let Ok(content) = std::fs::read_to_string(env_path) {
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim() == key {
                    let val = v.trim().trim_matches('"').trim_matches('\'');
                    if !val.is_empty() {
                        println!("cargo:rustc-env={key}={val}");
                    }
                    break;
                }
            }
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=src/services.m");
    println!("cargo:rerun-if-changed=Info.plist");
    println!("cargo:rerun-if-changed=../.env");
    load_env_override("NOTEWORDS_SYNC_API_URL");
    load_env_override("NOTEWORDS_PROFILE_API_URL");
    cc::Build::new()
        .file("src/services.m")
        .flag("-fobjc-arc")
        .compile("nw_services");
    tauri_build::build()
}
