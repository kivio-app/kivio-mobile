use serde_json::{Map, Value};
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4};
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;

pub const SERVICE_TYPE: &str = "_kivio._tcp.local.";
const MDNS_MULTICAST_V4: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);
const MDNS_PORT: u16 = 5353;

const TYPE_A: u16 = 1;
const TYPE_PTR: u16 = 12;
const TYPE_TXT: u16 = 16;
const TYPE_AAAA: u16 = 28;
const TYPE_SRV: u16 = 33;

#[derive(Debug, Default, Clone)]
pub struct ServiceRecord {
    pub instance_name: String,
    pub txt: HashMap<String, String>,
    pub target: Option<String>,
    pub port: Option<u16>,
    pub ipv4: Option<Ipv4Addr>,
    pub ipv6: Option<Ipv6Addr>,
}

/// Discovers Kivio hosts advertised on the local network via `_kivio._tcp.local.` mDNS.
/// Clamps `timeout_ms` to `500..=5000ms` (default 1600ms) and returns sorted `DiscoveredLanHost[]`.
pub async fn discover_lan_hosts(timeout_ms: u64) -> Vec<Value> {
    let clamped = timeout_ms.clamp(500, 5000);
    let deadline = Instant::now() + Duration::from_millis(clamped);

    let mut collector = MdnsCollector::default();
    let sockets = open_mdns_sockets();
    if sockets.is_empty() {
        return Vec::new();
    }

    let query_qu = encode_ptr_query(SERVICE_TYPE, true);
    let query_qm = encode_ptr_query(SERVICE_TYPE, false);
    let dest = SocketAddr::V4(SocketAddrV4::new(MDNS_MULTICAST_V4, MDNS_PORT));

    // Send initial PTR queries (both QU for unicast reply and QM for multicast reply).
    for sock in &sockets {
        let _ = sock.send_to(&query_qu, dest).await;
        let _ = sock.send_to(&query_qm, dest).await;
    }

    let mut second_query_sent = false;
    let resend_at = Instant::now() + Duration::from_millis((clamped / 3).max(200));

    let mut bufs: Vec<Vec<u8>> = sockets.iter().map(|_| vec![0u8; 4096]).collect();

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        if !second_query_sent && now >= resend_at {
            second_query_sent = true;
            for sock in &sockets {
                let _ = sock.send_to(&query_qu, dest).await;
            }
        }
        let remaining = deadline.saturating_duration_since(now).min(Duration::from_millis(120));
        let mut received_any = false;
        for (i, sock) in sockets.iter().enumerate() {
            match tokio::time::timeout(remaining, sock.recv_from(&mut bufs[i])).await {
                Ok(Ok((n, _peer))) if n >= 12 => {
                    collector.ingest_packet(&bufs[i][..n]);
                    received_any = true;
                }
                _ => {}
            }
        }
        if !received_any && Instant::now() >= deadline {
            break;
        }
    }

    collector.into_sorted_hosts()
}

fn open_mdns_sockets() -> Vec<UdpSocket> {
    let mut out = Vec::new();

    // 1. Ephemeral unicast UDP socket (always works even when port 5353 is busy, receives QU replies).
    if let Ok(sock) = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)) {
        let _ = sock.set_nonblocking(true);
        let _ = sock.set_multicast_ttl_v4(255);
        if sock
            .bind(&SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0).into())
            .is_ok()
            && let Ok(std_sock) = std::net::UdpSocket::from(sock).try_clone()
            && let Ok(tokio_sock) = UdpSocket::from_std(std_sock)
        {
            out.push(tokio_sock);
        }
    }

    // 2. Shared multicast listener on 224.0.0.251:5353 (receives standard QM multicast replies).
    if let Ok(sock) = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)) {
        let _ = sock.set_reuse_address(true);
        #[cfg(all(unix, not(target_os = "solaris")))]
        {
            let _ = sock.set_reuse_port(true);
        }
        let _ = sock.set_nonblocking(true);
        let _ = sock.set_multicast_ttl_v4(255);
        if sock
            .bind(&SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, MDNS_PORT).into())
            .is_ok()
            && sock
                .join_multicast_v4(&MDNS_MULTICAST_V4, &Ipv4Addr::UNSPECIFIED)
                .is_ok()
        {
            let std_sock: std::net::UdpSocket = sock.into();
            if let Ok(tokio_sock) = UdpSocket::from_std(std_sock) {
                out.push(tokio_sock);
            }
        }
    }

    out
}

/// Encodes a standard mDNS PTR query packet for `service_name` (e.g. `_kivio._tcp.local.`).
pub fn encode_ptr_query(service_name: &str, unicast_response: bool) -> Vec<u8> {
    let mut buf = Vec::with_capacity(64);
    // DNS Header: ID=0, Flags=0, QDCOUNT=1, ANCOUNT=0, NSCOUNT=0, ARCOUNT=0
    buf.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    encode_dns_name(service_name, &mut buf);
    buf.extend_from_slice(&TYPE_PTR.to_be_bytes());
    let qclass: u16 = if unicast_response { 0x8001 } else { 0x0001 };
    buf.extend_from_slice(&qclass.to_be_bytes());
    buf
}

pub fn encode_dns_name(name: &str, out: &mut Vec<u8>) {
    for label in name.trim_end_matches('.').split('.') {
        if label.is_empty() {
            continue;
        }
        let bytes = label.as_bytes();
        let len = bytes.len().min(63);
        out.push(len as u8);
        out.extend_from_slice(&bytes[..len]);
    }
    out.push(0);
}

fn read_dns_name(packet: &[u8], mut offset: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut jumped = false;
    let mut next_offset = offset;
    let mut depth = 0;

    while offset < packet.len() {
        depth += 1;
        if depth > 64 {
            return None;
        }
        let len = packet[offset];
        if len == 0 {
            if !jumped {
                next_offset = offset + 1;
            }
            break;
        }
        if (len & 0xC0) == 0xC0 {
            if offset + 1 >= packet.len() {
                return None;
            }
            let ptr = (((len & 0x3F) as usize) << 8) | (packet[offset + 1] as usize);
            if ptr >= packet.len() {
                return None;
            }
            if !jumped {
                next_offset = offset + 2;
                jumped = true;
            }
            offset = ptr;
            continue;
        }
        let label_len = len as usize;
        offset += 1;
        if offset + label_len > packet.len() {
            return None;
        }
        let label = String::from_utf8_lossy(&packet[offset..offset + label_len]).into_owned();
        labels.push(label);
        offset += label_len;
        if !jumped {
            next_offset = offset;
        }
    }

    Some((labels.join("."), next_offset))
}

fn parse_txt_rdata(rdata: &[u8]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut i = 0;
    while i < rdata.len() {
        let len = rdata[i] as usize;
        i += 1;
        if len == 0 || i + len > rdata.len() {
            break;
        }
        let entry = &rdata[i..i + len];
        i += len;
        if let Some(eq) = entry.iter().position(|&b| b == b'=') {
            let key = String::from_utf8_lossy(&entry[..eq]).trim().to_ascii_lowercase();
            let val = String::from_utf8_lossy(&entry[eq + 1..]).trim().to_owned();
            if !key.is_empty() {
                map.insert(key, val);
            }
        }
    }
    map
}

#[derive(Debug, Default)]
pub struct MdnsCollector {
    services: HashMap<String, ServiceRecord>,
    host_v4: HashMap<String, Ipv4Addr>,
    host_v6: HashMap<String, Ipv6Addr>,
}

impl MdnsCollector {
    pub fn ingest_packet(&mut self, packet: &[u8]) {
        if packet.len() < 12 {
            return;
        }
        let flags = u16::from_be_bytes([packet[2], packet[3]]);
        // Only inspect responses (QR bit set).
        if (flags & 0x8000) == 0 {
            return;
        }
        let qdcount = u16::from_be_bytes([packet[4], packet[5]]) as usize;
        let ancount = u16::from_be_bytes([packet[6], packet[7]]) as usize;
        let nscount = u16::from_be_bytes([packet[8], packet[9]]) as usize;
        let arcount = u16::from_be_bytes([packet[10], packet[11]]) as usize;

        let mut offset = 12;
        for _ in 0..qdcount {
            let Some((_, next)) = read_dns_name(packet, offset) else {
                return;
            };
            if next + 4 > packet.len() {
                return;
            }
            offset = next + 4;
        }

        let total_rrs = ancount.saturating_add(nscount).saturating_add(arcount);
        for _ in 0..total_rrs {
            let Some((name, next)) = read_dns_name(packet, offset) else {
                return;
            };
            if next + 10 > packet.len() {
                return;
            }
            let rtype = u16::from_be_bytes([packet[next], packet[next + 1]]);
            let rdlength = u16::from_be_bytes([packet[next + 8], packet[next + 9]]) as usize;
            let rdata_start = next + 10;
            let rdata_end = rdata_start + rdlength;
            if rdata_end > packet.len() {
                return;
            }
            let rdata = &packet[rdata_start..rdata_end];
            let lower_name = name.to_ascii_lowercase();

            match rtype {
                TYPE_PTR => {
                    if lower_name == "_kivio._tcp.local"
                        && let Some((target, _)) = read_dns_name(packet, rdata_start)
                    {
                        let key = target.to_ascii_lowercase();
                        let short = strip_service_suffix(&target);
                        self.services.entry(key).or_insert_with(|| ServiceRecord {
                            instance_name: short,
                            ..Default::default()
                        });
                    }
                }
                TYPE_TXT => {
                    if lower_name.ends_with("._kivio._tcp.local") {
                        let txt = parse_txt_rdata(rdata);
                        let short = strip_service_suffix(&name);
                        let entry = self.services.entry(lower_name).or_insert_with(|| {
                            ServiceRecord {
                                instance_name: short,
                                ..Default::default()
                            }
                        });
                        for (k, v) in txt {
                            entry.txt.insert(k, v);
                        }
                    }
                }
                TYPE_SRV => {
                    if lower_name.ends_with("._kivio._tcp.local") && rdlength >= 6 {
                        let port = u16::from_be_bytes([rdata[4], rdata[5]]);
                        if let Some((target, _)) = read_dns_name(packet, rdata_start + 6) {
                            let short = strip_service_suffix(&name);
                            let entry = self.services.entry(lower_name).or_insert_with(|| {
                                ServiceRecord {
                                    instance_name: short,
                                    ..Default::default()
                                }
                            });
                            entry.port = Some(port);
                            entry.target = Some(target.to_ascii_lowercase());
                        }
                    }
                }
                TYPE_A => {
                    if rdlength == 4 {
                        let ip = Ipv4Addr::new(rdata[0], rdata[1], rdata[2], rdata[3]);
                        self.host_v4.insert(lower_name, ip);
                    }
                }
                TYPE_AAAA => {
                    if rdlength == 16 {
                        let mut octets = [0u8; 16];
                        octets.copy_from_slice(rdata);
                        self.host_v6.insert(lower_name, Ipv6Addr::from(octets));
                    }
                }
                _ => {}
            }
            offset = rdata_end;
        }
    }

    pub fn into_sorted_hosts(self) -> Vec<Value> {
        let mut by_key: HashMap<String, Map<String, Value>> = HashMap::new();

        for mut svc in self.services.into_values() {
            if let Some(ref target) = svc.target {
                if svc.ipv4.is_none() {
                    svc.ipv4 = self.host_v4.get(target).copied();
                }
                if svc.ipv6.is_none() {
                    svc.ipv6 = self.host_v6.get(target).copied();
                }
            }
            let env_id = svc
                .txt
                .get("env_id")
                .map(|s| s.trim())
                .unwrap_or("");
            let service_name = svc.instance_name.trim();
            let key = if !env_id.is_empty() {
                env_id
            } else {
                service_name
            };
            if key.is_empty() {
                continue;
            }
            let label = svc
                .txt
                .get("label")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or(if !service_name.is_empty() {
                    service_name
                } else {
                    key
                });

            let ts_raw = svc
                .txt
                .get("ts_https")
                .map(|s| s.trim().trim_end_matches('/'))
                .unwrap_or("");
            let ts_https = if ts_raw.starts_with("https://") {
                ts_raw
            } else {
                ""
            };

            let mut row = Map::new();
            row.insert(
                "environmentId".into(),
                Value::String(if env_id.is_empty() { key } else { env_id }.to_owned()),
            );
            row.insert("label".into(), Value::String(label.to_owned()));
            row.insert(
                "source".into(),
                Value::String(
                    if ts_https.is_empty() {
                        "lan"
                    } else {
                        "lan+tailscale"
                    }
                    .to_owned(),
                ),
            );
            if !ts_https.is_empty() {
                row.insert(
                    "tailscaleHttpsUrl".into(),
                    Value::String(ts_https.to_owned()),
                );
            }
            if let Some(port) = svc.port
                && port > 0
            {
                if let Some(v4) = svc.ipv4 {
                    row.insert("lanAddress".into(), Value::String(format!("http://{v4}:{port}")));
                } else if let Some(v6) = svc.ipv6 {
                    row.insert(
                        "lanAddress".into(),
                        Value::String(format!("http://[{v6}]:{port}")),
                    );
                }
            }
            for (txt_key, json_key) in [("os", "os"), ("machine", "machine"), ("version", "version")]
            {
                if let Some(val) = svc.txt.get(txt_key).map(|s| s.trim()).filter(|s| !s.is_empty())
                {
                    row.insert(json_key.into(), Value::String(val.to_owned()));
                }
            }
            by_key.insert(key.to_owned(), row);
        }

        let mut list: Vec<Map<String, Value>> = by_key.into_values().collect();
        list.sort_by(|a, b| {
            let a_ts = a
                .get("tailscaleHttpsUrl")
                .and_then(Value::as_str)
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            let b_ts = b
                .get("tailscaleHttpsUrl")
                .and_then(Value::as_str)
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            b_ts.cmp(&a_ts).then_with(|| {
                let a_label = a
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let b_label = b
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                a_label.cmp(&b_label)
            })
        });
        list.into_iter().map(Value::Object).collect()
    }
}

fn strip_service_suffix(full_name: &str) -> String {
    let lower = full_name.to_ascii_lowercase();
    let suffix = "._kivio._tcp.local";
    if lower.ends_with(suffix) && full_name.len() > suffix.len() {
        full_name[..full_name.len() - suffix.len()].to_owned()
    } else {
        full_name.to_owned()
    }
}
