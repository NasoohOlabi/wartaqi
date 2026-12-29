use crate::{oauth, oauth_private_jwt};
use axum::http::HeaderMap;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use sanad_core::auth::{jws::verify_jws, oauth::one_header as bounded_header};
use serde_json::Value;
use tokio_postgres::GenericClient;
use url::Url;

pub(crate) use sanad_core::auth::oauth::thumbprint;

pub(crate) fn one_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max: usize,
) -> Result<Option<&'a str>, oauth::Error> {
    bounded_header(headers, name, max)
        .map_err(|_| oauth::Error::bad("invalid_request", "Invalid request header"))
}

pub(crate) fn authorization(value: &str) -> Option<(&str, &str)> {
    let (scheme, raw) = value.trim().split_once(char::is_whitespace)?;
    let token = raw.trim();
    (!token.is_empty()
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~+/=".contains(&b)))
    .then_some((scheme, token))
}

pub(crate) fn jkt(confirmation: &Value) -> Option<&str> {
    confirmation
        .get("jkt")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

pub(crate) struct Proof {
    pub(crate) jkt: String,
    key: String,
    expires: f64,
}

fn target(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    if url.fragment().is_some_and(|s| !s.is_empty()) || !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    Some(format!(
        "{}{}",
        url.origin().ascii_serialization(),
        url.path()
    ))
}

// Keep the provider's target normalization and proof lifetime with its existing replay rows.
pub(crate) fn verify(
    raw: &str,
    method: &str,
    url: &str,
    expected_jkt: Option<&str>,
    access_token: Option<&str>,
) -> Option<Proof> {
    let (signed, signature) = raw.rsplit_once('.')?;
    let (header, body) = signed.split_once('.')?;
    let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header).ok()?).ok()?;
    let body: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
    let algorithm = header.get("alg")?.as_str()?;
    if header.get("typ")?.as_str()? != "dpop+jwt"
        || !matches!(algorithm, "EdDSA" | "ES256" | "ES512" | "PS256" | "RS256")
        || header.get("crit").is_some()
    {
        return None;
    }
    let jwk = header.get("jwk")?;
    let jkt = thumbprint(jwk)?;
    let now = oauth::now_seconds() as f64;
    let iat = body.get("iat")?.as_f64()?;
    let jti = body.get("jti")?.as_str()?;
    let method = method.to_ascii_uppercase();
    let htu = target(url)?;
    if jti.is_empty()
        || jti.encode_utf16().count() > 512
        || !body.get("htm")?.as_str()?.eq_ignore_ascii_case(&method)
        || target(body.get("htu")?.as_str()?)? != htu
        || iat > now + 5.0
        || now - iat > 300.0
        || body
            .get("exp")
            .is_some_and(|v| v.as_f64().is_none_or(|exp| exp <= now))
        || body
            .get("nbf")
            .is_some_and(|v| v.as_f64().is_none_or(|nbf| nbf > now))
        || expected_jkt.is_some_and(|key| key != jkt)
        || access_token.is_some_and(|token| {
            let expected = oauth::hash(token.as_bytes());
            body.get("ath").and_then(Value::as_str) != Some(&expected)
        })
        || !verify_jws(
            algorithm,
            jwk,
            signed.as_bytes(),
            &URL_SAFE_NO_PAD.decode(signature).ok()?,
        )
    {
        return None;
    }
    Some(Proof {
        key: oauth::hash(format!("{jkt}\n{method}\n{htu}\n{jti}").as_bytes()),
        jkt,
        expires: iat + 300.0,
    })
}

impl Proof {
    pub(crate) async fn reserve(
        &self,
        db: &impl GenericClient,
    ) -> Result<bool, tokio_postgres::Error> {
        let identifier = format!("dpop-proof:{}", self.key);
        let id = oauth_private_jwt::replay_id("reserve", &identifier);
        Ok(db
            .execute(
                "INSERT INTO neon_auth.verification (id, identifier, value, \"expiresAt\")
             VALUES ($1::text::uuid, $2, $3, to_timestamp($4)) ON CONFLICT (id) DO NOTHING",
                &[&id, &identifier, &self.key, &self.expires],
            )
            .await?
            == 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use serde_json::json;

    #[test]
    fn dpop_verification_preserves_token_binding_and_replay_identity() {
        let key = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        let public = URL_SAFE_NO_PAD.encode(key.public_key().as_ref());
        let target = "https://relay.example/mcp";
        let token = "synthetic-existing-access-token";
        let now = oauth::now_seconds();
        let header = json!({
            "alg":"EdDSA", "typ":"dpop+jwt", "jwk":{"kty":"OKP","crv":"Ed25519","x":public}
        });
        let claims = json!({
            "jti":"legacy-proof", "iat":now, "htm":"GET", "htu":target,
            "ath":oauth::hash(token.as_bytes())
        });
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let raw = format!(
            "{input}.{}",
            URL_SAFE_NO_PAD.encode(key.sign(input.as_bytes()))
        );
        let jkt = "--6IM5l0OosLj9yWskISYhUA3n_3CURQkmrYMSha_ck";
        let proof = verify(&raw, "GET", target, Some(jkt), Some(token)).unwrap();
        assert_eq!(proof.jkt, jkt);
        assert_eq!(proof.key, "KGaRq5jWeoQdfv6Ep0_atnPHYB2dXt2TbanvZDrvoV0");
        assert_eq!(
            oauth_private_jwt::replay_id("reserve", &format!("dpop-proof:{}", proof.key)),
            "b44be403-1129-54dd-b823-023967a890bb"
        );
        let shared = sanad_core::auth::oauth::verify_dpop(
            &raw,
            "GET",
            target,
            Some(jkt),
            Some(token),
            now as f64,
        )
        .unwrap();
        assert_eq!(shared.replay_key, proof.key);
        assert_eq!(shared.expires_at, proof.expires);
        assert!(verify(&raw, "POST", target, Some(jkt), Some(token)).is_none());
        assert!(verify(&raw, "GET", target, Some(jkt), Some("another-token")).is_none());
    }
}
