//! Generates TypeScript contracts into `apps/desktop/src/types/generated/`.
//! Run with: `cargo test -p margin-domain --test export_bindings`

use margin_domain::*;
use std::fs;
use std::path::PathBuf;
use ts_rs::{Config, TS};

#[test]
fn export_ts_contract_bindings() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/src/types/generated");
    fs::create_dir_all(&dir).expect("create generated dir");
    for entry in fs::read_dir(&dir).unwrap() {
        let p = entry.unwrap().path();
        if p.extension().and_then(|e| e.to_str()) == Some("ts") {
            let _ = fs::remove_file(p);
        }
    }
    let cfg = Config::new().with_out_dir(&dir).with_large_int("number");
    Template::export_all(&cfg).expect("export Template");
    SceneRequest::export_all(&cfg).expect("export SceneRequest");
    SolvedLayout::export_all(&cfg).expect("export SolvedLayout");
    ResolvedText::export_all(&cfg).expect("export ResolvedText");
    BrandLogoRequest::export_all(&cfg).expect("export BrandLogoRequest");
    CustomLogoRequest::export_all(&cfg).expect("export CustomLogoRequest");

    let files: Vec<_> = fs::read_dir(&dir).unwrap().collect();
    assert!(files.len() >= 20, "expected many generated contracts, got {}", files.len());
    println!("Exported {} TS contract files to {}", files.len(), dir.display());
}
