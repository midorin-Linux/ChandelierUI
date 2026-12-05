fn main() {
    println!("cargo:rerun-if-changed=migrations");
    // `bundle.resources` maps `resources/` (where `just licenses` writes generated notices).
    // Ensure the directory exists on fresh checkouts so `tauri-build` succeeds before generation.
    let _ = std::fs::create_dir_all("resources");
    tauri_build::build()
}
