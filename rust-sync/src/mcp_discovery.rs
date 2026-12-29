pub(crate) use sanad_core::discovery::Discovery;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::to_bytes,
        http::{Method, StatusCode, header},
    };
    use serde_json::json;

    #[tokio::test]
    async fn matches_bun_discovery_and_methods() {
        let origin = "http://127.0.0.1:3000";
        let discovery = Discovery::new(origin).unwrap();
        for path in [
            "/.well-known/oauth-protected-resource",
            "/.well-known/oauth-protected-resource/mcp",
        ] {
            let response = discovery.handle(path, &Method::GET).unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "public, max-age=15, stale-while-revalidate=15, stale-if-error=86400"
            );
            let bytes = to_bytes(response.into_body(), 16 * 1024).await.unwrap();
            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(
                body,
                json!({"resource":format!("{origin}/mcp"),"authorization_servers":[format!("{origin}/api/auth")],"bearer_methods_supported":["header"],"dpop_signing_alg_values_supported":["EdDSA","ES256","ES512","PS256","RS256"],"scopes_supported":["mcp:read","mcp:write"]})
            );
            let head = discovery.handle(path, &Method::HEAD).unwrap();
            assert!(to_bytes(head.into_body(), 1024).await.unwrap().is_empty());
            let post = discovery.handle(path, &Method::POST).unwrap();
            assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
            assert_eq!(post.headers()[header::ALLOW], "GET, HEAD");
        }
        let provider = discovery
            .handle(
                "/.well-known/oauth-authorization-server/api/auth",
                &Method::GET,
            )
            .unwrap();
        let bytes = to_bytes(provider.into_body(), 16 * 1024).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["issuer"], format!("{origin}/api/auth"));
        assert_eq!(
            body["scopes_supported"],
            json!(["mcp:read", "mcp:write", "offline_access"])
        );
        assert_eq!(body["code_challenge_methods_supported"], json!(["S256"]));
        assert_eq!(body["client_id_metadata_document_supported"], true);
        assert_eq!(
            body["token_endpoint"],
            format!("{origin}/api/auth/oauth2/token")
        );
        assert_eq!(
            discovery
                .handle("/.well-known/oauth-authorization-server", &Method::GET)
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert!(discovery.handle("/other", &Method::GET).is_none());
    }

    #[test]
    fn origin_uses_only_configured_secure_or_local_authority() {
        assert!(Discovery::new("https://example.org").is_ok());
        assert!(Discovery::new("http://localhost:3000").is_ok());
        assert!(Discovery::new("http://example.org").is_err());
        assert!(Discovery::new("https://example.org/path").is_err());
        assert!(Discovery::new("https://user@example.org").is_err());
    }
}
