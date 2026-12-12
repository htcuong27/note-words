fn main() {
    println!("cargo:rerun-if-changed=src/services.m");
    println!("cargo:rerun-if-changed=Info.plist");
    cc::Build::new()
        .file("src/services.m")
        .flag("-fobjc-arc")
        .compile("nw_services");
    tauri_build::build()
}
