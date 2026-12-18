use crate::error::{Fault, sha256_b64url};
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

/// Private atomic file storage partitioned into `auth/` (credentials, proxy) and `data/` (hashed business keys).
#[derive(Debug, Clone)]
pub struct Vault {
    root: PathBuf,
}

impl Vault {
    /// Resolves the app-private data directory:
    /// 1. `KIVIO_NSH_DATA_DIR` environment override (used by tests & custom deployments)
    /// 2. `nsh_core::app_dirs::data_dir()` when running inside the NSH engine
    /// 3. Platform Application Support / XDG data directory (`kivio-nsh`)
    pub fn default_app() -> Self {
        let base = std::env::var_os("KIVIO_NSH_DATA_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(nsh_core::data_dir)
            .unwrap_or_else(platform_default_data_dir);
        Self::with_base(base)
    }

    pub fn with_base(base: PathBuf) -> Self {
        Self {
            root: base.join("KivioTransport"),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn ensure_private_dir(&self, dir: &Path) -> Result<(), Fault> {
        fs::create_dir_all(dir).map_err(|_| Fault::new("STORAGE"))?;
        #[cfg(unix)]
        {
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
                .map_err(|_| Fault::new("STORAGE"))?;
        }
        Ok(())
    }

    fn auth_location(&self, name: &str) -> Result<PathBuf, Fault> {
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(Fault::new("INVALID"));
        }
        let dir = self.root.join("auth");
        self.ensure_private_dir(&self.root)?;
        self.ensure_private_dir(&dir)?;
        Ok(dir.join(format!("{name}.json")))
    }

    fn data_location(&self, key: &str) -> Result<PathBuf, Fault> {
        let dir = self.root.join("data");
        self.ensure_private_dir(&self.root)?;
        self.ensure_private_dir(&dir)?;
        let hashed = sha256_b64url(key.as_bytes());
        Ok(dir.join(format!("{hashed}.json")))
    }

    fn read_file(&self, file: &Path) -> Result<Option<String>, Fault> {
        if !file.exists() {
            return Ok(None);
        }
        #[cfg(unix)]
        {
            fs::set_permissions(file, fs::Permissions::from_mode(0o600))
                .map_err(|_| Fault::new("STORAGE"))?;
        }
        let content = fs::read_to_string(file).map_err(|_| Fault::new("STORAGE"))?;
        Ok(Some(content))
    }

    fn write_file(&self, file: &Path, value: Option<&str>) -> Result<(), Fault> {
        let dir = file.parent().ok_or_else(|| Fault::new("STORAGE"))?;
        let tmp = file.with_extension("json.new");
        let _ = fs::remove_file(&tmp);

        match value {
            Some(content) => {
                let mut opts = OpenOptions::new();
                opts.write(true).create_new(true);
                #[cfg(unix)]
                {
                    opts.mode(0o600);
                    opts.custom_flags(libc::O_NOFOLLOW);
                }
                let write_res = (|| -> std::io::Result<()> {
                    let mut f = opts.open(&tmp)?;
                    f.write_all(content.as_bytes())?;
                    f.sync_all()?;
                    drop(f);
                    #[cfg(unix)]
                    {
                        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
                    }
                    fs::rename(&tmp, file)?;
                    Ok(())
                })();
                if write_res.is_err() {
                    let _ = fs::remove_file(&tmp);
                    return Err(Fault::new("STORAGE"));
                }
            }
            None => match fs::remove_file(file) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(Fault::new("STORAGE")),
            },
        }

        // Fsync parent directory so the rename/unlink metadata is durable.
        if let Ok(parent) = File::open(dir) {
            let _ = parent.sync_all();
        }
        Ok(())
    }

    /// Reads the primary authorization vault (`auth/authorizations.json`).
    pub fn read_authorizations(&self) -> Result<Option<String>, Fault> {
        self.read_file(&self.auth_location("authorizations")?)
    }

    /// Atomically writes or deletes the primary authorization vault (`auth/authorizations.json`).
    pub fn write_authorizations(&self, value: Option<&str>) -> Result<(), Fault> {
        self.write_file(&self.auth_location("authorizations")?, value)
    }

    /// Reads a named auth file (e.g. `network-proxy`).
    pub fn read_auth_file(&self, name: &str) -> Result<Option<String>, Fault> {
        self.read_file(&self.auth_location(name)?)
    }

    /// Atomically writes or deletes a named auth file (e.g. `network-proxy`).
    pub fn write_auth_file(&self, name: &str, value: Option<&str>) -> Result<(), Fault> {
        self.write_file(&self.auth_location(name)?, value)
    }

    /// Reads a business data file addressed by SHA-256 hash of `key`.
    pub fn read_data(&self, key: &str) -> Result<Option<String>, Fault> {
        self.read_file(&self.data_location(key)?)
    }

    /// Atomically writes a business data file addressed by SHA-256 hash of `key`.
    pub fn write_data(&self, key: &str, value: &str) -> Result<(), Fault> {
        self.write_file(&self.data_location(key)?, Some(value))
    }

    /// Removes a business data file addressed by SHA-256 hash of `key`.
    pub fn remove_data(&self, key: &str) -> Result<(), Fault> {
        self.write_file(&self.data_location(key)?, None)
    }

    /// Returns the hashed file path for a business key (for verification/testing).
    pub fn data_path_for_key(&self, key: &str) -> PathBuf {
        let hashed = sha256_b64url(key.as_bytes());
        self.root.join("data").join(format!("{hashed}.json"))
    }
}

fn platform_default_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("kivio-nsh");
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(local).join("kivio-nsh");
        }
    }
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(xdg).join("kivio-nsh");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("kivio-nsh");
    }
    std::env::temp_dir().join("kivio-nsh")
}
