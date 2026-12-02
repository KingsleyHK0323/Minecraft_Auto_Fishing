//! Player settings, kept in `%APPDATA%\<identifier>\settings.json` (see [`crate::paths`]).
use std::fs;
use std::path::{Path, PathBuf};

use crate::paths;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Write the event log to files (off unless the player turns it on).
    pub save_logs: bool,
    /// Ask GitHub for a newer release when the app starts.
    pub check_updates: bool,
    /// The first-run notice has been shown.
    pub intro_seen: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            save_logs: false,
            check_updates: true,
            intro_seen: false,
        }
    }
}

fn file() -> Option<PathBuf> {
    Some(paths::config_dir()?.join("settings.json"))
}

/// Where versions before 0.1.0-alpha.2 kept the settings.
fn old_file() -> Option<PathBuf> {
    Some(
        PathBuf::from(std::env::var_os("APPDATA")?)
            .join(paths::OLD_NAME)
            .join("settings.json"),
    )
}

/// First start after the update: copy the settings an older version saved. The old file stays.
// Updated by: OpenAI-Codex
fn carry_over(old: &Path, new: &Path) {
    let _ = paths::copy_file_if_missing(old, new);
}

/// Only a missing settings file represents a fresh installation.
pub fn load() -> Result<Settings, String> {
    let path = file().ok_or("APPDATA is not set")?;
    if let Some(old) = old_file() {
        carry_over(&old, &path);
    }
    read_settings(&path)
}

fn read_settings(path: &Path) -> Result<Settings, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("Invalid JSON in {}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(format!("Could not read {}: {e}", path.display())),
    }
}

pub fn save(settings: &Settings) -> Result<(), String> {
    let path = file().ok_or("APPDATA is not set")?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    // Write a temporary file first so a crash never leaves half a settings file.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_file_uses_defaults_and_invalid_file_is_preserved() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/test-tmp");
        fs::create_dir_all(&root).unwrap();
        let dir = root.join(format!("read_settings_{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("settings.json");

        assert_eq!(read_settings(&file).unwrap(), Settings::default());
        assert!(!file.exists());
        let broken = br#"{"saveLogs":true,"checkUpdates":"#;
        fs::write(&file, broken).unwrap();
        let error = read_settings(&file).unwrap_err();
        assert!(error.contains(&file.display().to_string()), "{error}");
        assert!(error.contains("line 1"), "{error}");
        assert_eq!(fs::read(&file).unwrap(), broken);
        let error = read_settings(&dir).unwrap_err();
        assert!(error.contains(&dir.display().to_string()), "{error}");

        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        let s: Settings = serde_json::from_str(r#"{"saveLogs":true}"#).unwrap();
        assert_eq!(
            s,
            Settings {
                save_logs: true,
                check_updates: true,
                intro_seen: false
            }
        );
        assert!(!Settings::default().save_logs);
    }

    /// A fresh folder under the workspace's `target`, so tests never write outside the project.
    fn scratch(name: &str) -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/test-tmp")
            .join(name);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn old_settings_are_copied_once_and_kept() {
        let dir = scratch("carry_over_copies");
        let (old, new) = (dir.join("old/settings.json"), dir.join("new/settings.json"));
        fs::create_dir_all(old.parent().unwrap()).unwrap();
        fs::write(&old, r#"{"saveLogs":true}"#).unwrap();

        carry_over(&old, &new);
        assert_eq!(fs::read_to_string(&new).unwrap(), r#"{"saveLogs":true}"#);
        assert!(old.exists());

        // A newer file is never overwritten by the old one.
        fs::write(&new, r#"{"saveLogs":false}"#).unwrap();
        carry_over(&old, &new);
        assert_eq!(fs::read_to_string(&new).unwrap(), r#"{"saveLogs":false}"#);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nothing_to_carry_over_creates_nothing() {
        let dir = scratch("carry_over_none");
        let new = dir.join("new/settings.json");
        carry_over(&dir.join("missing.json"), &new);
        assert!(!new.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
