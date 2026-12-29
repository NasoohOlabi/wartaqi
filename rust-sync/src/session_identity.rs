use axum::http::HeaderMap;
use sanad_core::auth::cookie;
use tokio_postgres::types::Type;

pub(crate) fn token(headers: &HeaderMap, secret: &str, secure: bool) -> Option<String> {
    cookie::verify(
        headers,
        &cookie::better_auth_name("session_token", secure),
        secret.as_bytes(),
    )
}

pub(crate) async fn user_id(
    db: &impl tokio_postgres::GenericClient,
    token: &str,
) -> Result<Option<String>, tokio_postgres::Error> {
    Ok(db.query_typed_opt(
        "SELECT s.\"userId\"::text FROM neon_auth.session s JOIN neon_auth.\"user\" u ON u.id = s.\"userId\" WHERE s.token = $1 AND s.\"expiresAt\" > statement_timestamp()",
        &[(&token, Type::TEXT)],
    ).await?.map(|row| row.get(0)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderValue, header::COOKIE};
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    #[test]
    fn verifies_bun_hmac_cookie_and_rejects_invalid_inputs() {
        let mut headers = HeaderMap::new();
        // Raw signature from Bun Web Crypto for the synthetic key and token below.
        let signature = STANDARD.encode([
            0x63, 0x5c, 0x1a, 0x9f, 0xff, 0x2c, 0x0c, 0xfe, 0x3f, 0x52, 0x40, 0xc9, 0x39, 0x2e,
            0xf3, 0x9e, 0xee, 0x5e, 0x27, 0x3b, 0xa0, 0x09, 0x65, 0x47, 0x3d, 0xa4, 0x65, 0x04,
            0xe9, 0xa5, 0xe1, 0xb8,
        ]);
        let escaped: String = url::form_urlencoded::byte_serialize(signature.as_bytes()).collect();
        let cookie = format!("better-auth.session_token=fixture-token.{escaped}");
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("other=x; {cookie}")).unwrap(),
        );
        let secret = "synthetic-secret-for-session-fixture";
        assert_eq!(
            token(&headers, secret, false).as_deref(),
            Some("fixture-token")
        );
        assert_eq!(token(&headers, "wrong", false), None);
        assert_eq!(token(&headers, secret, true), None);

        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!(
                "__Secure-better-auth.session_token=\"fixture-token.{escaped}\""
            ))
            .unwrap(),
        );
        assert_eq!(
            token(&headers, secret, true).as_deref(),
            Some("fixture-token")
        );
        assert_eq!(token(&headers, secret, false), None);

        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("better-auth.session_token=bad; {cookie}")).unwrap(),
        );
        assert_eq!(token(&headers, secret, false), None);
    }
}
