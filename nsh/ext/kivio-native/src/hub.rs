use crate::crypto::ProofKey;
use crate::error::{
    ActionResult, Fault, Row, RowExt, now_secs, parse_object, uuid_v4,
};
use crate::mdns::discover_lan_hosts;
use crate::proxy::NetworkProxyConfig;
use crate::stream::{
    FrameBus, HeartbeatTick, LISTEN_EVENTS, Parts, StreamSession, build_workspace_watch_frame,
    is_forwarded_frame, probe_frame_json,
};
use crate::vault::Vault;
use crate::wire::{Wire, is_valid_pairing_code, secure_base};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tokio::sync::{Mutex, mpsc};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

const DEFAULT_LINK: &str = "https://link.kivio-desktop.xyz";

fn link_route(base: &str, env: &str) -> Result<String, Fault> {
    if env.is_empty()
        || env.len() > 128
        || !env
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(Fault::new("INVALID"));
    }
    Ok(format!("{base}/t/{env}"))
}

fn endpoint_matches(row: &Row, expected: &str) -> Result<(), Fault> {
    let route = row.obj("endpoint")?;
    let ws = format!("wss://{}", &expected[8..]);
    let http_base = secure_base(&route.text("httpBaseUrl")?)?;
    let ws_base = route.text("wsBaseUrl")?;
    if http_base != expected || (ws_base != ws && ws_base != format!("{ws}/")) {
        return Err(Fault::new("MISMATCH"));
    }
    Ok(())
}

fn bind_identity(hosts: &HashMap<String, Row>, env: &str, pin: Option<&str>) -> Result<(), Fault> {
    for host in hosts.values() {
        if host.opt_str("environmentId") == Some(env)
            && let Some(known) = host.opt_str("hostKeyId")
            && Some(known) != pin
        {
            return Err(Fault::new("MISMATCH"));
        }
    }
    Ok(())
}

fn is_valid_user_code(code: &str) -> bool {
    (4..=40).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

struct HubState {
    loaded: bool,
    account: Option<Row>,
    devices: HashMap<String, Row>,
    pending: Option<Row>,
    auth_epoch: String,
    discovery: String,
    sessions: HashMap<String, Arc<StreamSession>>,
    host_rotate_locks: HashMap<String, Arc<Mutex<()>>>,
}

impl Default for HubState {
    fn default() -> Self {
        Self {
            loaded: false,
            account: None,
            devices: HashMap::new(),
            pending: None,
            auth_epoch: uuid_v4(),
            discovery: uuid_v4(),
            sessions: HashMap::new(),
            host_rotate_locks: HashMap::new(),
        }
    }
}

/// Core serialized transport hub implementing all Kivio Link, Direct, WebSocket, Proxy, mDNS, and Vault actions.
pub struct Hub {
    vault: Vault,
    wire: Arc<Wire>,
    bus: Arc<FrameBus>,
    state: Mutex<HubState>,
    link_refresh_lock: Mutex<()>,
}

impl Hub {
    pub fn new(vault: Vault, wire: Wire) -> Arc<Self> {
        Arc::new(Self {
            vault,
            wire: Arc::new(wire),
            bus: Arc::new(FrameBus::new()),
            state: Mutex::new(HubState::default()),
            link_refresh_lock: Mutex::new(()),
        })
    }

    pub fn default_app() -> Arc<Self> {
        Self::new(Vault::default_app(), Wire::default())
    }

    pub fn bus(&self) -> &Arc<FrameBus> {
        &self.bus
    }

    pub fn vault(&self) -> &Vault {
        &self.vault
    }

    async fn ensure_loaded(&self) -> Result<(), Fault> {
        let mut st = self.state.lock().await;
        if st.loaded {
            return Ok(());
        }
        if let Some(saved) = self.vault.read_authorizations()? {
            let value = parse_object(&saved)?;
            if value.int("schema")? != 1 {
                return Err(Fault::new("STORAGE"));
            }
            let hosts_obj = value.obj("hosts")?;
            let mut devices = HashMap::new();
            for (k, v) in hosts_obj {
                let row = v.as_object().ok_or_else(|| Fault::new("STORAGE"))?;
                devices.insert(k.clone(), row.clone());
            }
            st.devices = devices;
            st.account = value.get("link").and_then(Value::as_object).cloned();
        }
        if let Ok(Some(proxy_raw)) = self.vault.read_auth_file("network-proxy")
            && let Ok(proxy_obj) = parse_object(&proxy_raw)
            && let Ok(proxy_cfg) = NetworkProxyConfig::from_row(&proxy_obj)
        {
            let _ = self.wire.configure_proxy(proxy_cfg);
        }
        st.loaded = true;
        Ok(())
    }

    fn persist_state(
        vault: &Vault,
        devices: &HashMap<String, Row>,
        account: &Option<Row>,
    ) -> Result<(), Fault> {
        let mut hosts_map = Map::new();
        for (k, v) in devices {
            hosts_map.insert(k.clone(), Value::Object(v.clone()));
        }
        let mut record = Map::new();
        record.insert("schema".into(), Value::from(1));
        record.insert("hosts".into(), Value::Object(hosts_map));
        if let Some(acc) = account {
            record.insert("link".into(), Value::Object(acc.clone()));
        }
        let encoded =
            serde_json::to_string(&Value::Object(record)).map_err(|_| Fault::new("STORAGE"))?;
        vault.write_authorizations(Some(&encoded))
    }

    async fn update<F>(&self, edit: F) -> Result<(), Fault>
    where
        F: FnOnce(&mut HashMap<String, Row>, &mut Option<Row>) -> Result<(), Fault>,
    {
        let mut st = self.state.lock().await;
        let mut next_devices = st.devices.clone();
        let mut next_account = st.account.clone();
        edit(&mut next_devices, &mut next_account)?;
        Self::persist_state(&self.vault, &next_devices, &next_account)?;
        st.devices = next_devices;
        st.account = next_account;
        Ok(())
    }

    async fn get_device(&self, id: &str) -> Result<Row, Fault> {
        let st = self.state.lock().await;
        st.devices
            .get(id)
            .cloned()
            .ok_or_else(|| Fault::new("STALE"))
    }

    fn create_host(kind: &str, base: &str, env: &str, label: &str) -> Result<Row, Fault> {
        let proof = ProofKey::generate()?;
        let mut row = Map::new();
        row.insert("id".into(), Value::String(uuid_v4()));
        row.insert("kind".into(), Value::String(kind.to_owned()));
        row.insert("base".into(), Value::String(base.to_owned()));
        row.insert("environmentId".into(), Value::String(env.to_owned()));
        row.insert("label".into(), Value::String(label.to_owned()));
        row.insert("proof".into(), Value::String(proof.stored()));
        Ok(row)
    }

    fn exposed(host: &Row) -> Result<Value, Fault> {
        let mut out = Map::new();
        for key in [
            "id",
            "environmentId",
            "label",
            "kind",
            "base",
            "platform",
            "hostKeyId",
        ] {
            if let Some(val) = host.get(key)
                && !val.is_null()
            {
                out.insert(key.into(), val.clone());
            }
        }
        let proof = ProofKey::from_stored(&host.text("proof")?)?;
        out.insert("subjectId".into(), Value::String(proof.thumbprint().to_owned()));
        out.insert(
            "verificationCode".into(),
            Value::String(proof.verification_code().to_owned()),
        );
        Ok(Value::Object(out))
    }

    async fn catalog(&self) -> Result<Value, Fault> {
        let st = self.state.lock().await;
        let mut hosts = Vec::with_capacity(st.devices.len());
        for host in st.devices.values() {
            hosts.push(Self::exposed(host)?);
        }
        let account_val = match &st.account {
            Some(acc) => json!({
                "email": acc.text("email")?,
                "relay": acc.text("relay")?,
            }),
            None => Value::Null,
        };
        Ok(json!({
            "account": account_val,
            "hosts": hosts,
        }))
    }

    async fn reset_auth(&self) -> String {
        let mut st = self.state.lock().await;
        st.auth_epoch = uuid_v4();
        st.pending = None;
        st.auth_epoch.clone()
    }

    async fn link_status(&self, base: &str) -> Result<Value, Fault> {
        let data = self
            .wire
            .json(base, "/api/v1/status", None, None, None, true, 30)
            .await?;
        if !data.flag("ok") {
            return Err(Fault::new("INVALID"));
        }
        let providers: Vec<Value> = data
            .get("oauthProviders")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_object)
                    .filter(|p| p.flag("enabled"))
                    .filter_map(|p| p.opt_str("id"))
                    .filter(|id| matches!(*id, "github" | "google"))
                    .map(|id| Value::String(id.to_owned()))
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({
            "passwordAuthEnabled": data.flag("passwordAuthEnabled"),
            "providers": providers,
        }))
    }

    async fn start_device_auth(&self, base: &str) -> Result<Value, Fault> {
        let epoch = self.reset_auth().await;
        let mut body = Map::new();
        body.insert("client_id".into(), Value::String("kivio-mobile".into()));
        body.insert(
            "scope".into(),
            Value::String("environment:connect environment:status".into()),
        );
        let data = self
            .wire
            .json(base, "/oauth/device", Some(&body), None, None, true, 30)
            .await?;
        let user_code = data.text("user_code")?;
        let verification_uri = data.text("verification_uri_complete")?;
        let ttl = data.int("expires_in")?;
        let interval = data.int("interval")?.max(1);
        let device_code = data.text("device_code")?;

        if !is_valid_user_code(&user_code)
            || verification_uri != format!("{base}/device?user_code={user_code}")
            || !(1..=3600).contains(&ttl)
            || interval > ttl
        {
            return Err(Fault::new("INVALID"));
        }

        let id = uuid_v4();
        let mut st = self.state.lock().await;
        if st.auth_epoch != epoch {
            return Err(Fault::new("STALE"));
        }
        let now = now_secs();
        let mut pend = Map::new();
        pend.insert("id".into(), Value::String(id.clone()));
        pend.insert("code".into(), Value::String(device_code));
        pend.insert("expires".into(), Value::from(now + ttl));
        pend.insert("next".into(), Value::from(now + interval));
        pend.insert("interval".into(), Value::from(interval));
        pend.insert("base".into(), Value::String(base.to_owned()));
        pend.insert("busy".into(), Value::Bool(false));
        st.pending = Some(pend);

        Ok(json!({
            "id": id,
            "userCode": user_code,
            "verificationUriComplete": verification_uri,
            "expiresIn": ttl,
            "interval": interval,
        }))
    }

    async fn poll_device_auth(&self, id: &str) -> Result<Value, Fault> {
        let (epoch, base, code, mut interval) = {
            let mut st = self.state.lock().await;
            let epoch = st.auth_epoch.clone();
            let Some(ref mut pend) = st.pending else {
                return Err(Fault::new("EXPIRED"));
            };
            if pend.text("id")? != id || pend.int("expires")? <= now_secs() {
                return Err(Fault::new("EXPIRED"));
            }
            if pend.int("next")? > now_secs() || pend.flag("busy") {
                return Ok(Value::String("pending".into()));
            }
            pend.insert("busy".into(), Value::Bool(true));
            (
                epoch,
                pend.text("base")?,
                pend.text("code")?,
                pend.int("interval")?,
            )
        };

        let mut body = Map::new();
        body.insert(
            "grant_type".into(),
            Value::String("urn:ietf:params:oauth:grant-type:device_code".into()),
        );
        body.insert("device_code".into(), Value::String(code));

        let outcome = async {
            let token = self
                .wire
                .json(&base, "/oauth/token", Some(&body), None, None, true, 30)
                .await?;
            let access = token.text("access_token")?;
            let me = self
                .wire
                .json(&base, "/api/v1/auth/me", None, None, Some(&access), true, 30)
                .await?;
            let user = me
                .get("user")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or(me);
            self.install_account(&epoch, &base, &user, &token).await?;
            Ok::<&str, Fault>("approved")
        }
        .await;

        let result = match outcome {
            Ok(status) => Ok(Value::String(status.into())),
            Err(err) if err.code == "SLOW" => {
                interval += 5;
                Ok(Value::String("slow_down".into()))
            }
            Err(err) if err.code == "PENDING" => Ok(Value::String("pending".into())),
            Err(err) => Err(err),
        };

        let mut st = self.state.lock().await;
        if st.auth_epoch == epoch
            && let Some(ref mut pend) = st.pending
        {
            pend.insert("next".into(), Value::from(now_secs() + interval));
            pend.insert("interval".into(), Value::from(interval));
            pend.insert("busy".into(), Value::Bool(false));
        }

        result
    }

    async fn login(&self, base: &str, params: &Row) -> Result<(), Fault> {
        let epoch = self.reset_auth().await;
        let status = self.link_status(base).await?;
        if status.get("passwordAuthEnabled").and_then(Value::as_bool) != Some(true) {
            return Err(Fault::new("DENIED"));
        }
        let mut body = Map::new();
        body.insert(
            "email".into(),
            Value::String(params.text("email")?.trim().to_owned()),
        );
        body.insert("password".into(), Value::String(params.text("password")?));
        let token = self
            .wire
            .json(base, "/api/v1/auth/login", Some(&body), None, None, true, 30)
            .await?;
        let user = token.obj("user")?.clone();
        self.install_account(&epoch, base, &user, &token).await
    }

    async fn install_account(
        &self,
        epoch: &str,
        base: &str,
        user: &Row,
        token: &Row,
    ) -> Result<(), Fault> {
        let owner = user.text("id")?;
        let email = user.text("email")?;
        let access = if token.contains_key("access_token") {
            token.text("access_token")?
        } else {
            token.text("accessToken")?
        };
        let mut next = Map::new();
        next.insert("id".into(), Value::String(uuid_v4()));
        next.insert("user".into(), Value::String(owner.clone()));
        next.insert("relay".into(), Value::String(base.to_owned()));
        next.insert("email".into(), Value::String(email));
        next.insert("access".into(), Value::String(access));
        next.insert("ignored".into(), Value::Array(Vec::new()));
        if token.contains_key("refresh_token") && !token["refresh_token"].is_null() {
            next.insert(
                "refresh".into(),
                Value::String(token.text("refresh_token")?),
            );
            next.insert(
                "expires".into(),
                Value::from(now_secs() + token.int("expires_in")?),
            );
        }

        let to_close = {
            let mut st = self.state.lock().await;
            if st.auth_epoch != epoch {
                return Err(Fault::new("STALE"));
            }
            let retain = st
                .account
                .as_ref()
                .map(|a| {
                    a.opt_str("user") == Some(owner.as_str())
                        && a.opt_str("relay") == Some(base)
                })
                .unwrap_or(false);
            let old_link_ids: Vec<String> = st
                .devices
                .iter()
                .filter(|(_, h)| h.opt_str("kind") == Some("link"))
                .map(|(k, _)| k.clone())
                .collect();

            let mut next_devices = st.devices.clone();
            if !retain {
                for id in &old_link_ids {
                    next_devices.remove(id);
                }
            }
            let next_account = Some(next);
            Self::persist_state(&self.vault, &next_devices, &next_account)?;
            st.devices = next_devices;
            st.account = next_account;
            st.auth_epoch = uuid_v4();
            st.pending = None;

            let mut closed = Vec::new();
            for id in old_link_ids {
                if let Some(s) = st.sessions.remove(&id) {
                    closed.push(s);
                }
            }
            closed
        };
        for s in to_close {
            s.cancel();
        }
        Ok(())
    }

    async fn logout(&self) -> Result<(), Fault> {
        let to_close = {
            let mut st = self.state.lock().await;
            st.auth_epoch = uuid_v4();
            st.pending = None;
            let old_link_ids: Vec<String> = st
                .devices
                .iter()
                .filter(|(_, h)| h.opt_str("kind") == Some("link"))
                .map(|(k, _)| k.clone())
                .collect();
            let mut next_devices = st.devices.clone();
            for id in &old_link_ids {
                next_devices.remove(id);
            }
            Self::persist_state(&self.vault, &next_devices, &None)?;
            st.devices = next_devices;
            st.account = None;
            let mut closed = Vec::new();
            for id in old_link_ids {
                if let Some(s) = st.sessions.remove(&id) {
                    closed.push(s);
                }
            }
            closed
        };
        for s in to_close {
            s.cancel();
        }
        Ok(())
    }

    async fn identity(&self) -> Result<Row, Fault> {
        let _refresh_guard = self.link_refresh_lock.lock().await;
        let owner = {
            let st = self.state.lock().await;
            st.account.clone().ok_or_else(|| Fault::new("LOGIN"))?
        };
        let id = owner.text("id")?;
        let needs_refresh = owner.get("refresh").and_then(Value::as_str).is_some()
            && owner.int("expires").unwrap_or(0) < now_secs() + 120;
        if !needs_refresh {
            return Ok(owner);
        }

        let mut body = Map::new();
        body.insert("grant_type".into(), Value::String("refresh_token".into()));
        body.insert(
            "refresh_token".into(),
            Value::String(owner.text("refresh")?),
        );
        let token = self
            .wire
            .json(
                &owner.text("relay")?,
                "/oauth/token",
                Some(&body),
                None,
                None,
                true,
                30,
            )
            .await?;

        let new_refresh = token.text("refresh_token")?;
        let new_access = token.text("access_token")?;
        let new_expires = now_secs() + token.int("expires_in")?;

        let mut updated_owner = None;
        self.update(|_, acc| {
            let Some(current) = acc.as_mut() else {
                return Err(Fault::new("STALE"));
            };
            if current.opt_str("id") != Some(id.as_str()) {
                return Err(Fault::new("STALE"));
            }
            current.insert("refresh".into(), Value::String(new_refresh));
            current.insert("access".into(), Value::String(new_access));
            current.insert("expires".into(), Value::from(new_expires));
            updated_owner = Some(current.clone());
            Ok(())
        })
        .await?;
        updated_owner.ok_or_else(|| Fault::new("STALE"))
    }

    async fn refresh_link(&self) -> Result<Value, Fault> {
        let disc_token = {
            let mut st = self.state.lock().await;
            if st.account.is_none() {
                drop(st);
                return self.catalog().await;
            }
            let tok = uuid_v4();
            st.discovery = tok.clone();
            tok
        };

        let owner = self.identity().await?;
        let owner_id = owner.text("id")?;
        let base = owner.text("relay")?;
        let result = self
            .wire
            .json(
                &base,
                "/api/v1/environments",
                None,
                None,
                Some(&owner.text("access")?),
                true,
                30,
            )
            .await?;

        let entries = result
            .get("environments")
            .and_then(Value::as_array)
            .ok_or_else(|| Fault::new("INVALID"))?;
        if result.flag("partial")
            || result.flag("hasMore")
            || !result.opt_str("nextCursor").unwrap_or("").is_empty()
            || result.get("ok").and_then(Value::as_bool) == Some(false)
        {
            return Err(Fault::new("INVALID"));
        }

        let gone_sessions = {
            let mut st = self.state.lock().await;
            if st.discovery != disc_token
                || st.account.as_ref().and_then(|a| a.opt_str("id")) != Some(owner_id.as_str())
            {
                return Err(Fault::new("STALE"));
            }

            let mut known: HashMap<String, Row> = HashMap::new();
            for row in st.devices.values() {
                if row.opt_str("kind") == Some("link") {
                    known.insert(row.text("environmentId")?, row.clone());
                }
            }
            let ignored: HashSet<String> = st
                .account
                .as_ref()
                .and_then(|a| a.get("ignored"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();

            let mut visible = HashSet::new();
            let mut next_devices = st.devices.clone();

            for entry_val in entries {
                let entry = entry_val
                    .as_object()
                    .ok_or_else(|| Fault::new("INVALID"))?;
                let env = entry.text("environmentId")?;
                let label = entry.text("label")?;
                let route = link_route(&base, &env)?;
                let status = entry.text("status")?;
                if !visible.insert(env.clone()) || !matches!(status.as_str(), "online" | "offline")
                {
                    return Err(Fault::new("INVALID"));
                }
                endpoint_matches(entry, &route)?;
                let descriptor = entry.get("descriptor").and_then(Value::as_object);
                if let Some(desc) = descriptor
                    && desc.text("environmentId")? != env
                {
                    return Err(Fault::new("MISMATCH"));
                }
                if ignored.contains(&env) {
                    continue;
                }
                let mut host = match known.get(&env) {
                    Some(existing) => existing.clone(),
                    None => Self::create_host("link", &route, &env, &label)?,
                };
                host.insert("label".into(), Value::String(label));
                if let Some(platform) = descriptor
                    .and_then(|d| d.get("platform"))
                    .and_then(Value::as_object)
                {
                    let mut clean_plat = Map::new();
                    for k in ["os", "arch", "machine"] {
                        if let Some(v) = platform.get(k).and_then(Value::as_str) {
                            clean_plat.insert(k.into(), Value::String(v.to_owned()));
                        }
                    }
                    host.insert("platform".into(), Value::Object(clean_plat));
                }
                let host_id = host.text("id")?;
                next_devices.insert(host_id, host);
            }

            let mut gone_ids = Vec::new();
            for (env, row) in known {
                if !visible.contains(&env) {
                    let key = row.text("id")?;
                    next_devices.remove(&key);
                    gone_ids.push(key);
                }
            }

            Self::persist_state(&self.vault, &next_devices, &st.account)?;
            st.devices = next_devices;

            let mut closed = Vec::new();
            for id in gone_ids {
                if let Some(s) = st.sessions.remove(&id) {
                    closed.push(s);
                }
            }
            closed
        };

        for s in gone_sessions {
            s.cancel();
        }
        self.catalog().await
    }

    async fn pair(&self, params: &Row) -> Result<Value, Fault> {
        let origin = secure_base(&params.text("base")?)?;
        let env = params.text("expectedEnvironmentId")?;
        let code = params.text("code")?.trim().to_owned();
        if !is_valid_pairing_code(&code) {
            return Err(Fault::new("PAIRING"));
        }

        let descriptor = self.wire.probe(&origin, Some(&env)).await?;
        let mut entry = Self::create_host("direct", &origin, &env, &descriptor.text("label")?)?;
        if let Some(plat) = descriptor.get("platform") {
            entry.insert("platform".into(), plat.clone());
        }
        let grant = self.wire.issue(&entry, &code, false).await?;
        entry.insert("grant".into(), Value::Object(grant));
        let pin = self.wire.host_key(&entry).await?;
        if let Some(ref p) = pin {
            entry.insert("hostKeyId".into(), Value::String(p.clone()));
        }

        let entry_id = entry.text("id")?;
        let replaced_sessions = {
            let mut st = self.state.lock().await;
            let previous_ids: Vec<String> = st
                .devices
                .iter()
                .filter(|(_, h)| {
                    h.opt_str("kind") == Some("direct")
                        && h.opt_str("environmentId") == Some(env.as_str())
                        && h.opt_str("base") == Some(origin.as_str())
                })
                .map(|(k, _)| k.clone())
                .collect();

            let mut next_devices = st.devices.clone();
            bind_identity(&next_devices, &env, pin.as_deref())?;
            for id in &previous_ids {
                next_devices.remove(id);
            }
            next_devices.insert(entry_id.clone(), entry.clone());
            Self::persist_state(&self.vault, &next_devices, &st.account)?;
            st.devices = next_devices;

            let mut closed = Vec::new();
            for id in previous_ids {
                if let Some(s) = st.sessions.remove(&id) {
                    closed.push(s);
                }
            }
            closed
        };

        for s in replaced_sessions {
            s.cancel();
        }
        Self::exposed(&entry)
    }

    async fn forget(&self, id: &str) -> Result<Row, Fault> {
        let (host, session) = {
            let mut st = self.state.lock().await;
            let host = st
                .devices
                .get(id)
                .cloned()
                .ok_or_else(|| Fault::new("STALE"))?;
            let session = st.sessions.remove(id);
            let mut next_devices = st.devices.clone();
            let mut next_account = st.account.clone();
            if host.opt_str("kind") == Some("link")
                && let Some(ref mut acc) = next_account
            {
                let env_id = host.text("environmentId")?;
                let mut ignored = acc
                    .get("ignored")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if !ignored.iter().any(|v| v.as_str() == Some(env_id.as_str())) {
                    ignored.push(Value::String(env_id));
                }
                acc.insert("ignored".into(), Value::Array(ignored));
            }
            next_devices.remove(id);
            Self::persist_state(&self.vault, &next_devices, &next_account)?;
            st.devices = next_devices;
            st.account = next_account;
            (host, session)
        };
        if let Some(s) = session {
            s.cancel();
        }
        Ok(host)
    }

    async fn remove(&self, id: &str, revoke: bool) -> Result<Value, Fault> {
        let old = self.forget(id).await?;
        if !revoke {
            return Ok(Value::Bool(false));
        }
        let ok = if let (Ok(base), Ok(proof_raw), Ok(grant)) =
            (old.text("base"), old.text("proof"), old.obj("grant"))
            && let (Ok(key), Ok(access)) = (ProofKey::from_stored(&proof_raw), grant.text("access"))
        {
            let empty = Map::new();
            self.wire
                .json(
                    &base,
                    "/api/v1/auth/logout",
                    Some(&empty),
                    Some(&key),
                    Some(&access),
                    false,
                    15,
                )
                .await
                .map(|r| r.flag("ok"))
                .unwrap_or(false)
        } else {
            false
        };
        Ok(Value::Bool(ok))
    }

    async fn check_session(&self, session: &Arc<StreamSession>) -> Result<(), Fault> {
        let st = self.state.lock().await;
        match st.sessions.get(&session.host_id) {
            Some(current) if current.uid == session.uid => Ok(()),
            _ => Err(Fault::new("STALE")),
        }
    }

    async fn close_session(&self, host_id: &str) {
        let removed = {
            let mut st = self.state.lock().await;
            st.sessions.remove(host_id)
        };
        if let Some(s) = removed {
            s.cancel();
        }
    }

    async fn ended(&self, session: &Arc<StreamSession>, revoked: bool) {
        let should_notify = {
            let mut st = self.state.lock().await;
            match st.sessions.get(&session.host_id) {
                Some(current) if current.uid == session.uid => {
                    let was_ready = session.is_ready();
                    st.sessions.remove(&session.host_id);
                    was_ready
                }
                _ => return,
            }
        };
        session.cancel();
        if revoked {
            let _ = self.forget(&session.host_id).await;
        }
        if should_notify {
            let ty = if revoked {
                "session_revoked"
            } else {
                "disconnected"
            };
            self.bus.emit(
                &session.host_id,
                &session.generation,
                &format!(r#"{{"type":"{ty}"}}"#),
            );
        }
    }

    async fn issue_link(&self, host: &Row, session: &Arc<StreamSession>) -> Result<Row, Fault> {
        let owner = self.identity().await?;
        let base = owner.text("relay")?;
        let env = host.text("environmentId")?;
        let key = ProofKey::from_stored(&host.text("proof")?)?;
        let expected = link_route(&base, &env)?;
        if host.text("base")? != expected {
            return Err(Fault::new("MISMATCH"));
        }
        self.check_session(session).await?;

        let mut body = Map::new();
        body.insert(
            "clientProofKeyThumbprint".into(),
            Value::String(key.thumbprint().to_owned()),
        );
        let resp = self
            .wire
            .json(
                &base,
                &format!("/api/v1/environments/{env}/connect"),
                Some(&body),
                Some(&key),
                Some(&owner.text("access")?),
                true,
                30,
            )
            .await?;
        if resp.text("environmentId")? != env {
            return Err(Fault::new("MISMATCH"));
        }
        endpoint_matches(&resp, &expected)?;
        self.check_session(session).await?;
        self.wire.issue(host, &resp.text("credential")?, false).await
    }

    async fn fresh(&self, session: &Arc<StreamSession>, force: bool) -> Result<Row, Fault> {
        self.check_session(session).await?;
        let host_id = &session.host_id;

        // Fast path without taking per-host rotation lock.
        if !force {
            let host = self.get_device(host_id).await?;
            if let Ok(prev) = host.obj("grant")
                && prev.int("expires").unwrap_or(0) > now_secs() + 120
            {
                return Ok(host);
            }
        }

        let rotate_lock = {
            let mut st = self.state.lock().await;
            st.host_rotate_locks
                .entry(host_id.clone())
                .or_insert_with(|| Arc::new(Mutex::new(())))
                .clone()
        };
        let _guard = rotate_lock.lock().await;
        self.check_session(session).await?;

        let host = self.get_device(host_id).await?;
        let prev = host.get("grant").and_then(Value::as_object).cloned();
        if !force
            && let Some(ref p) = prev
            && p.int("expires").unwrap_or(0) > now_secs() + 120
        {
            return Ok(host);
        }

        let is_link = host.opt_str("kind") == Some("link");
        let next_grant = if is_link {
            self.issue_link(&host, session).await
        } else {
            let access = prev
                .as_ref()
                .ok_or_else(|| Fault::new("SESSION"))?
                .text("access")?;
            self.wire.issue(&host, &access, true).await
        };

        let next = match next_grant {
            Ok(g) => g,
            Err(err) if err.code == "REVOKED" || (!is_link && err.code == "SESSION") => {
                self.ended(session, true).await;
                return Err(Fault::with_status("REVOKED", err.status));
            }
            Err(err) => return Err(err),
        };

        let expected_proof = host.opt_str("proof").map(str::to_owned);
        if !is_link
            && prev.as_ref().and_then(|p| p.opt_str("sessionId")) != next.opt_str("sessionId")
        {
            return Err(Fault::new("MISMATCH"));
        }

        self.update(|hosts, _| {
            let current = hosts
                .get_mut(host_id)
                .ok_or_else(|| Fault::new("STALE"))?;
            if current.opt_str("proof").map(str::to_owned) != expected_proof {
                return Err(Fault::new("STALE"));
            }
            current.insert("grant".into(), Value::Object(next.clone()));
            Ok(())
        })
        .await?;

        self.check_session(session).await?;
        let session_changed = prev.as_ref().and_then(|p| p.opt_str("sessionId"))
            != next.opt_str("sessionId")
            || prev.as_ref().and_then(|p| p.get("scopes")) != next.get("scopes");
        if session.is_ready() && session_changed {
            self.ended(session, false).await;
            return Err(Fault::new("STALE"));
        }
        self.get_device(host_id).await
    }

    async fn ws_ticket(&self, host: &Row) -> Result<String, Fault> {
        let key = ProofKey::from_stored(&host.text("proof")?)?;
        let access = host.obj("grant")?.text("access")?;
        let empty = Map::new();
        let resp = self
            .wire
            .json(
                &host.text("base")?,
                "/api/v1/auth/ws-ticket",
                Some(&empty),
                Some(&key),
                Some(&access),
                false,
                30,
            )
            .await?;
        resp.text("ticket")
    }

    async fn connect(self: &Arc<Self>, id: &str, generation: &str) -> Result<Value, Fault> {
        self.close_session(id).await;
        let session = StreamSession::new(id.to_owned(), generation.to_owned());
        {
            let mut st = self.state.lock().await;
            st.sessions.insert(id.to_owned(), session.clone());
        }

        let res = self.connect_inner(&session).await;
        if res.is_err() {
            let mut st = self.state.lock().await;
            if st
                .sessions
                .get(id)
                .map(|s| s.uid == session.uid)
                .unwrap_or(false)
            {
                st.sessions.remove(id);
            }
            drop(st);
            session.cancel();
        }
        res
    }

    async fn connect_inner(
        self: &Arc<Self>,
        session: &Arc<StreamSession>,
    ) -> Result<Value, Fault> {
        let id = &session.host_id;
        let initial = self.get_device(id).await?;
        let env = initial.text("environmentId")?;
        let mut descriptor = self.wire.probe(&initial.text("base")?, Some(&env)).await?;

        let mut host = self.fresh(session, false).await?;
        let ticket = match self.ws_ticket(&host).await {
            Ok(t) => t,
            Err(err) if err.code == "SESSION" => {
                self.check_session(session).await?;
                host = self.fresh(session, true).await?;
                self.ws_ticket(&host).await?
            }
            Err(err) => return Err(err),
        };
        self.check_session(session).await?;

        let grant = host.obj("grant")?.clone();
        let pin = self.wire.host_key(&host).await?;
        self.check_session(session).await?;

        if let Some(ref p) = pin {
            descriptor.insert("hostKeyId".into(), Value::String(p.clone()));
        }
        let subject_id = ProofKey::from_stored(&host.text("proof")?)?
            .thumbprint()
            .to_owned();
        descriptor.insert("subjectId".into(), Value::String(subject_id));

        let mut ws = self.wire.connect_ws(&host, &ticket).await?;

        // Wait up to 14s for verified `hello` frame.
        let hello_msg = tokio::time::timeout(Duration::from_secs(14), ws.next())
            .await
            .map_err(|_| Fault::new("NETWORK"))?
            .ok_or_else(|| Fault::new("NETWORK"))?
            .map_err(|_| Fault::new("NETWORK"))?;
        self.check_session(session).await?;

        let hello_text = match hello_msg {
            Message::Text(t) => t.to_string(),
            _ => return Err(Fault::new("INVALID")),
        };
        let hello = parse_object(&hello_text)?;
        if hello.text("type")? != "hello"
            || hello.text("environmentId")? != env
            || hello.text("sessionId")? != grant.text("sessionId")?
        {
            return Err(Fault::new("MISMATCH"));
        }
        if hello.int("protocolVersion")? != 1 {
            return Err(Fault::new("UPGRADE"));
        }

        // Subscribe to all 7 server events immediately after hello.
        for event in LISTEN_EVENTS {
            let listen_json = json!({ "type": "listen", "event": event }).to_string();
            ws.send(Message::Text(listen_json.into()))
                .await
                .map_err(|_| Fault::new("NETWORK"))?;
        }
        self.check_session(session).await?;

        let is_link = initial.opt_str("kind") == Some("link");
        let desc_platform = descriptor.get("platform").cloned();
        let desc_label = descriptor.get("label").cloned();
        self.update(|hosts, _| {
            bind_identity(hosts, &env, pin.as_deref())?;
            if let Some(h) = hosts.get_mut(id) {
                if let Some(ref p) = pin {
                    h.insert("hostKeyId".into(), Value::String(p.clone()));
                }
                if let Some(ref plat) = desc_platform {
                    h.insert("platform".into(), plat.clone());
                }
                if !is_link
                    && let Some(ref lbl) = desc_label
                {
                    h.insert("label".into(), lbl.clone());
                }
            }
            Ok(())
        })
        .await?;

        session.start_heartbeat(&hello, is_link);
        descriptor.insert(
            "workspaceWatch".into(),
            Value::Bool(session.has_workspace_watch()),
        );
        if let Some(scopes) = grant.get("scopes") {
            descriptor.insert("scopes".into(), scopes.clone());
        }
        session.ready.store(true, Ordering::Release);

        let (mut ws_sink, mut ws_stream) = ws.split();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
        session.attach_outbound(out_tx);

        // Writer task
        let hub_w = Arc::clone(self);
        let sess_w = Arc::clone(session);
        let writer_handle = tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                if ws_sink.send(Message::Text(msg.into())).await.is_err() {
                    hub_w.ended(&sess_w, false).await;
                    return;
                }
            }
            let _ = ws_sink.close().await;
        });
        session.add_task(writer_handle);

        // Reader task
        let hub_r = Arc::clone(self);
        let sess_r = Arc::clone(session);
        let reader_handle = tokio::spawn(async move {
            let mut parts = Parts::new();
            let mut revoked_close = false;
            while let Some(item) = ws_stream.next().await {
                let msg = match item {
                    Ok(m) => m,
                    Err(_) => break,
                };
                match msg {
                    Message::Text(text) => {
                        if hub_r.check_session(&sess_r).await.is_err() {
                            return;
                        }
                        let decoded = match parts.decode(&text) {
                            Ok(d) => d,
                            Err(_) => break,
                        };
                        sess_r.record_received(decoded.as_ref().map(|(r, _)| r));
                        let Some((frame, raw_data)) = decoded else {
                            continue;
                        };
                        let ty = frame.opt_str("type").unwrap_or("");
                        if ty == "session_revoked" {
                            let revoked = frame.opt_str("reason") != Some("session_expired");
                            hub_r.ended(&sess_r, revoked).await;
                            return;
                        }
                        if ty == "hello" {
                            break;
                        }
                        if is_forwarded_frame(&frame, sess_r.has_workspace_watch()) {
                            hub_r.bus.emit(&sess_r.host_id, &sess_r.generation, &raw_data);
                        }
                    }
                    Message::Close(close_frame) => {
                        if let Some(cf) = close_frame
                            && cf.code == CloseCode::Policy
                            && cf.reason == "session_revoked"
                        {
                            revoked_close = true;
                        }
                        break;
                    }
                    Message::Ping(_) | Message::Pong(_) => {
                        sess_r.record_received(None);
                    }
                    _ => break,
                }
            }
            hub_r.ended(&sess_r, revoked_close).await;
        });
        session.add_task(reader_handle);

        // Heartbeat & periodic token renewal task (5s cadence)
        let hub_hb = Arc::clone(self);
        let sess_hb = Arc::clone(session);
        let hb_handle = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if hub_hb.check_session(&sess_hb).await.is_err() {
                    return;
                }
                match sess_hb.tick_heartbeat(false) {
                    HeartbeatTick::Idle => {}
                    HeartbeatTick::Timeout => {
                        hub_hb.ended(&sess_hb, false).await;
                        return;
                    }
                    HeartbeatTick::Probe(probe_id) => {
                        if sess_hb.send_text(probe_frame_json(&probe_id)).is_err() {
                            hub_hb.ended(&sess_hb, false).await;
                            return;
                        }
                    }
                }
                if sess_hb.is_ready()
                    && hub_hb.fresh(&sess_hb, false).await.is_err()
                {
                    hub_hb.ended(&sess_hb, false).await;
                    return;
                }
            }
        });
        session.add_task(hb_handle);

        self.check_session(session).await?;
        Ok(Value::Object(descriptor))
    }

    async fn perform(
        &self,
        action: &str,
        params: &Row,
        session: &Arc<StreamSession>,
    ) -> Result<ActionResult, Fault> {
        self.check_session(session).await?;
        if action == "checkConnection" {
            match session.tick_heartbeat(true) {
                HeartbeatTick::Idle => {}
                HeartbeatTick::Timeout => self.ended(session, false).await,
                HeartbeatTick::Probe(probe_id) => {
                    if session.send_text(probe_frame_json(&probe_id)).is_err() {
                        self.ended(session, false).await;
                    }
                }
            }
            return Ok(ActionResult::null());
        }

        let resume = match params.get("resumeFrom") {
            None | Some(Value::Null) => None,
            Some(_) => {
                let n = params.int("resumeFrom")?;
                if n < 0 {
                    return Err(Fault::new("INVALID"));
                }
                Some(n)
            }
        };
        let include_all = params.flag("includeAll");

        if matches!(action, "ack" | "subscribe" | "workspaceWatch") {
            let frame = if action == "workspaceWatch" {
                build_workspace_watch_frame(session.has_workspace_watch(), params)?
            } else if action == "ack" {
                let mut f = Map::new();
                f.insert("type".into(), Value::String("shell_ack".into()));
                f.insert("sequence".into(), Value::from(params.int("sequence")?));
                f
            } else {
                let mut f = Map::new();
                f.insert("type".into(), Value::String("subscribe_shell".into()));
                f.insert("ackWindow".into(), Value::from(16));
                f.insert("chunkBytes".into(), Value::from(131072));
                if let Some(r) = resume {
                    f.insert("resumeFrom".into(), Value::from(r));
                    f.insert("afterSequence".into(), Value::from(r));
                }
                if include_all {
                    f.insert("omitOlderSettled".into(), Value::Bool(false));
                }
                f
            };
            let encoded =
                serde_json::to_string(&Value::Object(frame)).map_err(|_| Fault::new("INVALID"))?;
            if session.send_text(encoded).is_err() {
                self.ended(session, false).await;
                return Err(Fault::new("NETWORK"));
            }
            self.check_session(session).await?;
            return Ok(ActionResult::null());
        }

        // `shell` or `rpc` over HTTPS with DPoP
        let host = self.fresh(session, false).await?;
        let token = host.obj("grant")?.text("access")?;
        let key = ProofKey::from_stored(&host.text("proof")?)?;
        let base = host.text("base")?;

        let (path, payload) = if action == "shell" {
            let mut query = Vec::new();
            if let Some(r) = resume {
                query.push(format!("resumeFrom={r}"));
            }
            if include_all {
                query.push("omitOlderSettled=false".to_owned());
            }
            let p = if query.is_empty() {
                "/api/v1/shell".to_owned()
            } else {
                format!("/api/v1/shell?{}", query.join("&"))
            };
            (p, None)
        } else {
            let mut body = Map::new();
            body.insert("cmd".into(), Value::String(params.text("cmd")?));
            body.insert("args".into(), Value::Object(params.obj("args")?.clone()));
            if params.get("commandId").is_some_and(|v| !v.is_null()) {
                body.insert("commandId".into(), Value::String(params.text("commandId")?));
            }
            ("/api/v1/rpc".to_owned(), Some(body))
        };

        self.check_session(session).await?;
        match self
            .wire
            .request(
                &base,
                &path,
                payload.as_ref(),
                Some(&key),
                Some(&token),
                false,
                payload.is_some(),
                30,
            )
            .await
        {
            Ok(raw) => {
                self.check_session(session).await?;
                Ok(ActionResult::Raw(raw))
            }
            Err(err) if err.code == "SESSION" || err.code == "REVOKED" => {
                self.check_session(session).await?;
                let same_token = self
                    .get_device(&session.host_id)
                    .await
                    .ok()
                    .and_then(|d| d.obj("grant").ok().and_then(|g| g.text("access").ok()))
                    .as_deref()
                    == Some(token.as_str());
                if same_token {
                    let revoked = err.code == "REVOKED";
                    if !revoked {
                        let _ = self
                            .update(|hosts, _| {
                                if let Some(h) = hosts.get_mut(&session.host_id)
                                    && let Some(g) = h.get_mut("grant").and_then(Value::as_object_mut)
                                {
                                    g.insert("expires".into(), Value::from(0));
                                }
                                Ok(())
                            })
                            .await;
                    }
                    self.ended(session, revoked).await;
                    if revoked {
                        return Err(Fault::with_status("REVOKED", err.status));
                    }
                }
                Err(err)
            }
            Err(err) => Err(err),
        }
    }

    /// Top-level JSON-RPC bridge dispatcher matching `KivioTransportModule` / `Transport.swift`.
    pub async fn response(self: &Arc<Self>, action: &str, input: &str) -> String {
        match self.execute_raw(action, input).await {
            Ok(res) => res.into_response_json(),
            Err(fault) => fault.to_response_json(),
        }
    }

    async fn execute_raw(self: &Arc<Self>, action: &str, input: &str) -> Result<ActionResult, Fault> {
        let params = parse_object(input)?;
        self.execute(action, &params).await
    }

    pub async fn execute(
        self: &Arc<Self>,
        action: &str,
        p: &Row,
    ) -> Result<ActionResult, Fault> {
        // Vault file operations work without loading authorizations.
        match action {
            "read" => {
                let key = p.text("key")?;
                return match self.vault.read_data(&key)? {
                    Some(v) => Ok(ActionResult::Value(Value::String(v))),
                    None => Ok(ActionResult::null()),
                };
            }
            "write" => {
                let key = p.text("key")?;
                let value = p
                    .get("value")
                    .and_then(Value::as_str)
                    .ok_or_else(|| Fault::new("INVALID"))?;
                self.vault.write_data(&key, value)?;
                return Ok(ActionResult::null());
            }
            "removeFile" => {
                let key = p.text("key")?;
                self.vault.remove_data(&key)?;
                return Ok(ActionResult::null());
            }
            _ => self.ensure_loaded().await?,
        }

        let id = p.opt_str("id").unwrap_or("");
        let generation = p.opt_str("generation").unwrap_or("");

        match action {
            "catalog" => Ok(ActionResult::Value(self.catalog().await?)),
            "networkProxyGet" => Ok(ActionResult::Value(self.wire.current_proxy().to_value())),
            "networkProxySet" => {
                let next = NetworkProxyConfig::from_row(p)?;
                let encoded =
                    serde_json::to_string(&next.to_value()).map_err(|_| Fault::new("STORAGE"))?;
                self.vault
                    .write_auth_file("network-proxy", Some(&encoded))?;
                self.wire.configure_proxy(next.clone())?;
                let active: Vec<Arc<StreamSession>> = {
                    let st = self.state.lock().await;
                    st.sessions.values().cloned().collect()
                };
                for sess in active {
                    self.ended(&sess, false).await;
                }
                Ok(ActionResult::Value(next.to_value()))
            }
            "networkProxyTest" => {
                let candidate = NetworkProxyConfig::from_row(p)?;
                let probe_suffix = if p.opt_str("targetKind") == Some("direct") {
                    "/api/v1/descriptor"
                } else {
                    "/api/v1/status"
                };
                let target = if let Some(explicit) = p.opt_str("target")
                    && !explicit.trim().is_empty()
                {
                    format!("{}{}", secure_base(explicit)?, probe_suffix)
                } else {
                    let relay = {
                        let st = self.state.lock().await;
                        st.account
                            .as_ref()
                            .and_then(|a| a.opt_str("relay"))
                            .and_then(|r| secure_base(r).ok())
                    };
                    match relay {
                        Some(clean) => format!("{clean}/api/v1/status"),
                        None => format!("{DEFAULT_LINK}/api/v1/status"),
                    }
                };
                let latency_ms = self.wire.test_proxy(candidate, &target).await?;
                Ok(ActionResult::Value(json!({ "latencyMs": latency_ms })))
            }
            "fetchPreview" => {
                let base = secure_base(&p.text("base")?)?;
                let path = p.text("path")?;
                let html = self.wire.fetch_preview(&base, &path).await?;
                Ok(ActionResult::Value(Value::String(html)))
            }
            "discoverLanHosts" => {
                let timeout_ms = p
                    .get("timeoutMs")
                    .and_then(|v| v.as_u64().or_else(|| v.as_i64().map(|i| i.max(0) as u64)))
                    .unwrap_or(1600);
                let hosts = discover_lan_hosts(timeout_ms).await;
                Ok(ActionResult::Value(Value::Array(hosts)))
            }
            "verificationCode" => {
                let host = self.get_device(id).await?;
                let proof = ProofKey::from_stored(&host.text("proof")?)?;
                Ok(ActionResult::Value(Value::String(
                    proof.verification_code().to_owned(),
                )))
            }
            "probe" => {
                let base = secure_base(&p.text("base")?)?;
                let desc = self.wire.probe(&base, None).await?;
                Ok(ActionResult::Value(Value::Object(desc)))
            }
            "pair" => Ok(ActionResult::Value(self.pair(p).await?)),
            "remove" => Ok(ActionResult::Value(self.remove(id, p.flag("revoke")).await?)),
            "linkStatus" => {
                let base = secure_base(&p.text("base")?)?;
                Ok(ActionResult::Value(self.link_status(&base).await?))
            }
            "startDeviceAuth" => {
                let base = secure_base(&p.text("base")?)?;
                Ok(ActionResult::Value(self.start_device_auth(&base).await?))
            }
            "pollDeviceAuth" => Ok(ActionResult::Value(self.poll_device_auth(id).await?)),
            "cancelDeviceAuth" => {
                let should_reset = {
                    let st = self.state.lock().await;
                    st.pending.as_ref().and_then(|r| r.opt_str("id")) == Some(id)
                };
                if should_reset {
                    self.reset_auth().await;
                }
                Ok(ActionResult::null())
            }
            "login" => {
                let base = secure_base(&p.text("base")?)?;
                self.login(&base, p).await?;
                Ok(ActionResult::null())
            }
            "logout" => {
                self.logout().await?;
                Ok(ActionResult::null())
            }
            "refreshLink" => Ok(ActionResult::Value(self.refresh_link().await?)),
            "connect" => Ok(ActionResult::Value(self.connect(id, generation).await?)),
            "disconnect" => {
                let matches = {
                    let st = self.state.lock().await;
                    st.sessions
                        .get(id)
                        .map(|s| s.generation == generation)
                        .unwrap_or(false)
                };
                if matches {
                    self.close_session(id).await;
                }
                Ok(ActionResult::null())
            }
            "ack" | "subscribe" | "workspaceWatch" | "checkConnection" | "shell" | "rpc" => {
                let session = {
                    let st = self.state.lock().await;
                    match st.sessions.get(id) {
                        Some(s) if s.generation == generation && s.is_ready() => s.clone(),
                        _ => return Err(Fault::new("STALE")),
                    }
                };
                self.perform(action, p, &session).await
            }
            // Safe defaults for optional mobile push bridge actions.
            "pushState" => Ok(ActionResult::Value(json!({
                "distributors": [],
                "permitted": false,
                "asked": false,
                "hosts": {},
            }))),
            "pendingPush" => Ok(ActionResult::Value(Value::Array(Vec::new()))),
            "disablePush" => Ok(ActionResult::Value(Value::Bool(false))),
            "resolvePush" => Ok(ActionResult::null()),
            _ => Err(Fault::new("INVALID")),
        }
    }
}
