use crate::error::{Fault, b64url_encode, now_secs, sha256_b64url, uuid_v4};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::pkcs8::EncodePublicKey;
use rand_core::OsRng;
use serde_json::{Map, Value, json};
use url::Url;

const B64URL_ALPHABET: &[u8] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const VERIFICATION_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/// P-256 (secp256r1) DPoP proof keypair with canonical RFC 7638 JWK thumbprint and RFC 9449 JWT signing.
#[derive(Clone)]
pub struct ProofKey {
    signing_key: SigningKey,
    x: String,
    y: String,
    thumbprint: String,
    verification_code: String,
}

impl ProofKey {
    /// Generates a fresh P-256 keypair using OS CSPRNG.
    pub fn generate() -> Result<Self, Fault> {
        let signing_key = SigningKey::random(&mut OsRng);
        Self::from_signing_key(signing_key)
    }

    /// Restores a P-256 keypair from its persisted 32-byte raw standard Base64 representation.
    pub fn from_stored(stored_b64: &str) -> Result<Self, Fault> {
        let raw = STANDARD
            .decode(stored_b64.trim())
            .map_err(|_| Fault::new("STORAGE"))?;
        let signing_key = SigningKey::from_slice(&raw).map_err(|_| Fault::new("STORAGE"))?;
        Self::from_signing_key(signing_key)
    }

    fn from_signing_key(signing_key: SigningKey) -> Result<Self, Fault> {
        let verifying_key = signing_key.verifying_key();
        let point = verifying_key.to_encoded_point(false);
        let x_bytes = point.x().ok_or_else(|| Fault::new("STORAGE"))?;
        let y_bytes = point.y().ok_or_else(|| Fault::new("STORAGE"))?;
        if x_bytes.len() != 32 || y_bytes.len() != 32 {
            return Err(Fault::new("STORAGE"));
        }
        let x = b64url_encode(&x_bytes[..]);
        let y = b64url_encode(&y_bytes[..]);

        // RFC 7638 canonical JWK representation: lexicographically sorted keys, no whitespace or escaped slashes.
        let canonical = format!(r#"{{"crv":"P-256","kty":"EC","x":"{x}","y":"{y}"}}"#);
        let thumbprint = sha256_b64url(canonical.as_bytes());
        let verification_code = derive_verification_code(&thumbprint);

        Ok(Self {
            signing_key,
            x,
            y,
            thumbprint,
            verification_code,
        })
    }

    /// Raw 32-byte private key encoded as standard Base64 (matching Swift/Kotlin vault format).
    pub fn stored(&self) -> String {
        STANDARD.encode(self.signing_key.to_bytes())
    }

    /// Public EC P-256 JWK object (`crv`, `kty`, `x`, `y`).
    pub fn jwk_value(&self) -> Value {
        json!({
            "crv": "P-256",
            "kty": "EC",
            "x": self.x,
            "y": self.y,
        })
    }

    /// RFC 7638 JWK SHA-256 thumbprint (`subjectId`).
    pub fn thumbprint(&self) -> &str {
        &self.thumbprint
    }

    /// Human-readable `XXXX-XXXX` verification code derived from `thumbprint`.
    pub fn verification_code(&self) -> &str {
        &self.verification_code
    }

    /// SPKI DER SHA-256 fingerprint of the public key (`spki:<b64url>`).
    pub fn spki_sha256_pin(&self) -> Result<String, Fault> {
        let spki = self
            .signing_key
            .verifying_key()
            .to_public_key_der()
            .map_err(|_| Fault::new("STORAGE"))?;
        Ok(format!("p256:{}", sha256_b64url(spki.as_bytes())))
    }

    pub fn verifying_key(&self) -> &VerifyingKey {
        self.signing_key.verifying_key()
    }

    /// Signs an RFC 9449 `dpop+jwt` proof header for `url` and HTTP `method`, binding `ath` if `token` is provided.
    pub fn sign_dpop(&self, url: &Url, method: &str, token: Option<&str>) -> Result<String, Fault> {
        let mut target = url.clone();
        target.set_query(None);
        target.set_fragment(None);
        let htu = target.as_str().to_owned();

        let header = json!({
            "typ": "dpop+jwt",
            "alg": "ES256",
            "jwk": self.jwk_value(),
        });
        let mut payload = Map::new();
        payload.insert("htu".into(), Value::String(htu));
        payload.insert("htm".into(), Value::String(method.to_owned()));
        payload.insert("iat".into(), Value::from(now_secs()));
        payload.insert("jti".into(), Value::String(uuid_v4()));
        if let Some(tok) = token {
            payload.insert("ath".into(), Value::String(sha256_b64url(tok.as_bytes())));
        }

        let header_json = serde_json::to_string(&header).map_err(|_| Fault::new("INVALID"))?;
        let payload_json =
            serde_json::to_string(&Value::Object(payload)).map_err(|_| Fault::new("INVALID"))?;

        let signing_input = format!(
            "{}.{}",
            b64url_encode(header_json.as_bytes()),
            b64url_encode(payload_json.as_bytes())
        );
        // p256::ecdsa::Signature::to_bytes() returns raw 64-byte IEEE P1363 (r || s), matching RFC 7515 ES256.
        let sig: Signature = self.signing_key.sign(signing_input.as_bytes());
        Ok(format!(
            "{}.{}",
            signing_input,
            b64url_encode(&sig.to_bytes()[..])
        ))
    }
}

/// Derives `XXXX-XXXX` verification code from the first 8 characters of a Base64URL thumbprint.
pub fn derive_verification_code(thumbprint: &str) -> String {
    let letters: Vec<char> = thumbprint
        .bytes()
        .take(8)
        .map(|b| {
            let idx = B64URL_ALPHABET
                .iter()
                .position(|&c| c == b)
                .unwrap_or(0);
            VERIFICATION_ALPHABET[idx % 32] as char
        })
        .collect();
    let first: String = letters.iter().take(4).collect();
    let second: String = letters.iter().skip(4).take(4).collect();
    format!("{first}-{second}")
}

/// Validates a host's 87-char Base64URL uncompressed P-256 public key (from `device_push_key`)
/// and computes the pinned `hostKeyId` (`"p256:" + b64url(sha256(publicKey))`), matching iOS/Android wire spec.
pub fn pin_host_public_key(public_key_b64url: &str) -> Result<String, Fault> {
    if public_key_b64url.len() != 87 {
        return Err(Fault::new("MISMATCH"));
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(public_key_b64url.as_bytes())
        .map_err(|_| Fault::new("MISMATCH"))?;
    if bytes.len() != 65 || b64url_encode(&bytes) != public_key_b64url {
        return Err(Fault::new("MISMATCH"));
    }
    // Validate it is a valid uncompressed point on P-256.
    VerifyingKey::from_sec1_bytes(&bytes).map_err(|_| Fault::new("MISMATCH"))?;
    Ok(format!("p256:{}", sha256_b64url(public_key_b64url.as_bytes())))
}

/// Verifies a DPoP JWT signature against its embedded JWK (used in tests and verification).
pub fn verify_dpop_jwt(jwt: &str) -> Result<(Value, Value), Fault> {
    let parts: Vec<&str> = jwt.split('.').collect();
    if parts.len() != 3 {
        return Err(Fault::new("PROOF"));
    }
    let header_bytes = URL_SAFE_NO_PAD
        .decode(parts[0].as_bytes())
        .map_err(|_| Fault::new("PROOF"))?;
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(parts[1].as_bytes())
        .map_err(|_| Fault::new("PROOF"))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(parts[2].as_bytes())
        .map_err(|_| Fault::new("PROOF"))?;

    let header: Value = serde_json::from_slice(&header_bytes).map_err(|_| Fault::new("PROOF"))?;
    let payload: Value = serde_json::from_slice(&payload_bytes).map_err(|_| Fault::new("PROOF"))?;

    let jwk = header.get("jwk").ok_or_else(|| Fault::new("PROOF"))?;
    let x_b64 = jwk
        .get("x")
        .and_then(Value::as_str)
        .ok_or_else(|| Fault::new("PROOF"))?;
    let y_b64 = jwk
        .get("y")
        .and_then(Value::as_str)
        .ok_or_else(|| Fault::new("PROOF"))?;
    let x = URL_SAFE_NO_PAD
        .decode(x_b64.as_bytes())
        .map_err(|_| Fault::new("PROOF"))?;
    let y = URL_SAFE_NO_PAD
        .decode(y_b64.as_bytes())
        .map_err(|_| Fault::new("PROOF"))?;
    if x.len() != 32 || y.len() != 32 {
        return Err(Fault::new("PROOF"));
    }

    let mut sec1 = Vec::with_capacity(65);
    sec1.push(0x04);
    sec1.extend_from_slice(&x);
    sec1.extend_from_slice(&y);
    let vk = VerifyingKey::from_sec1_bytes(&sec1).map_err(|_| Fault::new("PROOF"))?;
    let sig = Signature::from_slice(&sig_bytes).map_err(|_| Fault::new("PROOF"))?;
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    vk.verify(signing_input.as_bytes(), &sig)
        .map_err(|_| Fault::new("PROOF"))?;

    Ok((header, payload))
}
