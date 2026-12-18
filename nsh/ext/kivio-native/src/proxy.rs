use crate::error::{Fault, Row, RowExt};
use percent_encoding::percent_decode_str;
use serde_json::{Value, json};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::str::FromStr;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetworkProxyConfig {
    pub mode: String,
    pub url: String,
    pub bypass: String,
}

impl Default for NetworkProxyConfig {
    fn default() -> Self {
        Self::system()
    }
}

impl NetworkProxyConfig {
    pub fn system() -> Self {
        Self {
            mode: "system".to_owned(),
            url: String::new(),
            bypass: String::new(),
        }
    }

    pub fn to_value(&self) -> Value {
        json!({
            "mode": self.mode,
            "url": self.url,
            "bypass": self.bypass,
        })
    }

    pub fn from_row(row: &Row) -> Result<Self, Fault> {
        let mode = row
            .opt_str("mode")
            .unwrap_or("system")
            .trim()
            .to_owned();
        if !matches!(mode.as_str(), "system" | "none" | "custom") {
            return Err(Fault::new("INVALID"));
        }
        let url = row.opt_str("url").unwrap_or("").trim().to_owned();
        let bypass = row.opt_str("bypass").unwrap_or("").trim().to_owned();
        if mode == "custom" && ParsedProxy::parse(&url).is_none() {
            return Err(Fault::new("INVALID"));
        }
        Ok(Self { mode, url, bypass })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedProxy {
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
}

impl ParsedProxy {
    pub fn parse(raw: &str) -> Option<Self> {
        let mut trimmed = raw.trim().to_owned();
        if trimmed.is_empty()
            || trimmed
                .chars()
                .any(|c| c.is_whitespace() || (c as u32) < 32 || c == '?' || c == '#')
        {
            return None;
        }
        if trimmed.ends_with('/') {
            trimmed.pop();
        }
        let sep = trimmed.find("://")?;
        let scheme = trimmed[..sep].to_ascii_lowercase();
        if !matches!(scheme.as_str(), "http" | "https" | "socks5" | "socks5h") {
            return None;
        }
        let mut authority = trimmed[sep + 3..].to_owned();
        if authority.is_empty() || authority.contains('/') {
            return None;
        }

        let mut username: Option<String> = None;
        let mut password: Option<String> = None;
        if let Some(at) = authority.rfind('@') {
            let user_info = authority[..at].to_owned();
            authority = authority[at + 1..].to_owned();
            if authority.is_empty() {
                return None;
            }
            if let Some(colon) = user_info.find(':') {
                let u_raw = &user_info[..colon];
                let p_raw = &user_info[colon + 1..];
                let u = percent_decode_str(u_raw).decode_utf8().ok()?.into_owned();
                let p = percent_decode_str(p_raw).decode_utf8().ok()?.into_owned();
                username = Some(u);
                password = Some(p);
            } else {
                let u = percent_decode_str(&user_info)
                    .decode_utf8()
                    .ok()?
                    .into_owned();
                username = Some(u);
            }
        }

        let (host, port_str) = if authority.starts_with('[') {
            let close = authority.find(']')?;
            let host = authority[1..close].to_ascii_lowercase();
            let rest = &authority[close + 1..];
            let port_str = if rest.is_empty() {
                ""
            } else if let Some(stripped) = rest.strip_prefix(':') {
                stripped
            } else {
                return None;
            };
            parse_ipv6_bytes(&host)?;
            (host, port_str.to_owned())
        } else {
            let (host, port_str) = if let Some(colon) = authority.rfind(':') {
                (
                    authority[..colon].to_ascii_lowercase(),
                    authority[colon + 1..].to_owned(),
                )
            } else {
                (authority.to_ascii_lowercase(), String::new())
            };
            if host.is_empty()
                || host.starts_with('.')
                || host.ends_with('.')
                || host.contains("..")
                || !host
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
            {
                return None;
            }
            (host, port_str)
        };

        let default_port: u16 = match scheme.as_str() {
            "http" => 80,
            "https" => 443,
            _ => 1080,
        };
        let port = if port_str.is_empty() {
            default_port
        } else {
            if port_str.len() > 5 || !port_str.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let parsed: u32 = port_str.parse().ok()?;
            if !(1..=65535).contains(&parsed) {
                return None;
            }
            parsed as u16
        };

        Some(Self {
            scheme,
            host,
            port,
            username,
            password,
        })
    }

    /// Formats the proxy URL with any credentials redacted (safe for logs/diagnostics).
    pub fn redacted_url(&self) -> String {
        let host_part = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        if self.username.is_some() {
            format!("{}://***@{}:{}", self.scheme, host_part, self.port)
        } else {
            format!("{}://{}:{}", self.scheme, host_part, self.port)
        }
    }

    /// Builds a `reqwest::Proxy` for all schemes, applying credentials when configured.
    pub fn to_reqwest_proxy(&self) -> Result<reqwest::Proxy, Fault> {
        let host_part = if self.host.contains(':') {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        let endpoint = format!("{}://{}:{}", self.scheme, host_part, self.port);
        let mut proxy = reqwest::Proxy::all(&endpoint).map_err(|_| Fault::new("INVALID"))?;
        if let Some(ref user) = self.username
            && !user.is_empty()
        {
            proxy = proxy.basic_auth(user, self.password.as_deref().unwrap_or(""));
        }
        Ok(proxy)
    }
}

pub fn parse_ipv4_bytes(input: &str) -> Option<[u8; 4]> {
    Ipv4Addr::from_str(input.trim()).ok().map(|a| a.octets())
}

pub fn parse_ipv6_bytes(input: &str) -> Option<[u8; 16]> {
    let mut clean = input.trim().to_ascii_lowercase();
    if clean.starts_with('[') && clean.ends_with(']') {
        clean = clean[1..clean.len() - 1].to_owned();
    }
    if let Some(zone) = clean.find('%') {
        clean.truncate(zone);
    }
    Ipv6Addr::from_str(&clean).ok().map(|a| a.octets())
}

fn match_cidr(ip: &[u8], base: &[u8], prefix: usize) -> bool {
    if ip.len() != base.len() || prefix > ip.len() * 8 {
        return false;
    }
    let full_bytes = prefix / 8;
    let rem_bits = prefix % 8;
    for i in 0..full_bytes {
        if ip[i] != base[i] {
            return false;
        }
    }
    if rem_bits > 0 {
        let mask = !0u8 << (8 - rem_bits);
        if (ip[full_bytes] & mask) != (base[full_bytes] & mask) {
            return false;
        }
    }
    true
}

pub fn is_loopback_host(raw_host: &str) -> bool {
    let mut host = raw_host.trim().to_ascii_lowercase();
    if host.starts_with('[') && host.ends_with(']') {
        host = host[1..host.len() - 1].to_owned();
    }
    if host.is_empty() {
        return false;
    }
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    if let Some(v4) = parse_ipv4_bytes(&host) {
        return v4[0] == 127;
    }
    if let Some(v6) = parse_ipv6_bytes(&host) {
        if v6 == [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] {
            return true;
        }
        if v6[..12] == [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff] && v6[12] == 127 {
            return true;
        }
    }
    false
}

/// Evaluates whether a target host should bypass the configured custom proxy.
/// Always bypasses loopback hosts, then checks comma/semicolon/whitespace-separated rules:
/// `*`, IPv4/IPv6 CIDR, `*.suffix`, `.domain`, or exact hostname/IP (with optional `:port`).
pub fn should_bypass_proxy(raw_host: Option<&str>, bypass: &str) -> bool {
    let Some(raw_host) = raw_host else {
        return false;
    };
    let mut host = raw_host.trim().to_ascii_lowercase();
    if host.starts_with('[') && host.ends_with(']') {
        host = host[1..host.len() - 1].to_owned();
    }
    if host.is_empty() {
        return false;
    }
    if is_loopback_host(&host) {
        return true;
    }

    let rules: Vec<String> = bypass
        .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .collect();
    if rules.is_empty() {
        return false;
    }

    let host_v4 = parse_ipv4_bytes(&host);
    let host_v6 = if host_v4.is_none() {
        parse_ipv6_bytes(&host)
    } else {
        None
    };

    for raw_rule in rules {
        if raw_rule == "*" {
            return true;
        }
        if let Some(slash) = raw_rule.find('/') {
            let addr = &raw_rule[..slash];
            let prefix_str = &raw_rule[slash + 1..];
            let Ok(prefix) = prefix_str.parse::<usize>() else {
                continue;
            };
            if let (Some(v4), Some(base)) = (host_v4, parse_ipv4_bytes(addr))
                && match_cidr(&v4, &base, prefix)
            {
                return true;
            }
            if let (Some(v6), Some(base)) = (host_v6, parse_ipv6_bytes(addr))
                && match_cidr(&v6, &base, prefix)
            {
                return true;
            }
            continue;
        }

        let mut rule = raw_rule;
        if rule.starts_with('[') && rule.ends_with(']') {
            rule = rule[1..rule.len() - 1].to_owned();
        } else if !rule.contains("::")
            && let Some(colon) = rule.find(':')
        {
            let suffix = &rule[colon + 1..];
            if !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
                rule.truncate(colon);
            }
        }

        if let Some(suffix) = rule.strip_prefix('*') {
            // `*.example.com` -> suffix is `.example.com`
            if suffix.starts_with('.') && suffix.len() > 1 && host.ends_with(suffix) {
                return true;
            }
        } else if let Some(bare) = rule.strip_prefix('.') {
            if !bare.is_empty() && (host == bare || host.ends_with(&rule)) {
                return true;
            }
        } else if host == rule {
            return true;
        }
    }
    false
}
