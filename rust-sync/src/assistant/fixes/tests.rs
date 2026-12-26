use axum::{
    body::{Body, to_bytes},
    http::HeaderValue,
};
use serde_json::json;
use tower::ServiceExt;

use super::*;
use crate::{api, auth_get_session};

const ORIGIN: &str = "http://assistant.test";
const HOST: &str = "assistant.test";
const SECRET: &str = "synthetic-secret-for-assistant-fix-tests";
const ID: &str = "d2cf83ba-e44b-4cbe-af46-2822137d2f3c";
const THREAD: &str = "e1226b6d-d05c-45e8-9d62-ee64b37fed28";
const MCP_THREAD: &str = "mcp:e1226b6d-d05c-45e8-9d62-ee64b37fed28";
const BRIEF: &str = "Keep the course filter visible after saving.\nUse synthetic examples.";

fn app(url: &str) -> (Pool, Router) {
    let api = api::create(url, ORIGIN, Arc::from(SECRET), None).unwrap();
    let pool = api.pool().clone();
    (pool.clone(), router(pool, ORIGIN, Arc::from(SECRET)))
}

fn browser_request(input: &Value, user: &str, session: &str) -> Request {
    let cookie = auth_get_session::signed_cookie("session_token", session, SECRET, false, false);
    Request::post(BROWSER_PATH)
        .header(header::HOST, HOST)
        .header(header::ORIGIN, ORIGIN)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::COOKIE, cookie.split(';').next().unwrap())
        .header("sec-fetch-site", "same-origin")
        .header("x-user-id", user)
        .body(Body::from(input.to_string()))
        .unwrap()
}

fn bridge_request(input: &Value, token: &str) -> Request {
    Request::post(BRIDGE_PATH)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::from(input.to_string()))
        .unwrap()
}

async fn send(route: &Router, request: Request, status: StatusCode) -> Value {
    let response = route.clone().oneshot(request).await.unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(response.status(), status);
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    if !status.is_success() {
        assert_eq!(body, json!({"error":"Assistant request failed"}));
    }
    body
}

#[test]
fn brief_filter_accepts_bounded_owner_text_and_rejects_private_or_spoofed_inputs() {
    assert!(valid_brief(BRIEF));
    assert!(valid_brief("أصلح ترتيب قائمة الدورات في الجوال"));
    assert!(valid_brief("Fix src/assistant.ts for 2026-12-26."));
    assert!(valid_brief(&"🛠".repeat(1000)));
    for rejected in [
        "    ",
        "Fix\t the title",
        "Fix\r the title",
        "Fix \u{202e}the title",
        "Fix \u{061c}the title",
        "Fix \u{2069}the title",
        "Call +١٢٣ ٤٥٦ ٧٨٩٠",
        "Phone 555.014.0000",
        "Call 555-0147",
        "هاتف: ١٢٣٤٥٦٧",
        "Open 127.0.0.1:8080",
        "Email demo@example.test",
        "Read git+ssh://example.invalid/repo",
        "Use https：／／example.invalid",
        "Open example.com/reset",
        "Review [link](/private)",
        "Use DATABASE_URL=fixture",
        "The verification code is 123456",
        concat!("-----BEGIN TEST ", "PRIVATE KEY-----"),
        &"🛠".repeat(1001),
        &"f".repeat(64),
    ] {
        assert!(!valid_brief(rejected), "accepted {rejected:?}");
    }
}

#[tokio::test]
async fn rejects_browser_and_bridge_boundary_violations_before_database_lookup() {
    let (_, route) = app("postgres://postgres@127.0.0.1:1/unreachable");
    let list = json!({"action": "list"});
    for name in [header::ORIGIN, header::HOST, header::COOKIE] {
        let expected = if name == header::COOKIE {
            StatusCode::UNAUTHORIZED
        } else {
            StatusCode::FORBIDDEN
        };
        let mut request = browser_request(&list, ID, "fixture");
        request.headers_mut().remove(name);
        send(&route, request, expected).await;
    }
    let mut request = browser_request(&list, ID, "fixture");
    request.headers_mut().insert(
        header::ORIGIN,
        HeaderValue::from_static("https://other.invalid"),
    );
    send(&route, request, StatusCode::FORBIDDEN).await;
    let mut request = browser_request(&list, ID, "fixture");
    request
        .headers_mut()
        .insert("sec-fetch-site", HeaderValue::from_static("same-site"));
    send(&route, request, StatusCode::FORBIDDEN).await;
    let mut request = browser_request(&list, ID, "fixture");
    *request.uri_mut() = "/api/assistant/fixes?brief=fixture".parse().unwrap();
    send(&route, request, StatusCode::FORBIDDEN).await;
    let mut request = browser_request(&list, ID, "fixture");
    *request.method_mut() = Method::GET;
    send(&route, request, StatusCode::METHOD_NOT_ALLOWED).await;
    let mut request = browser_request(&list, ID, "fixture");
    request.headers_mut().insert(
        header::COOKIE,
        HeaderValue::from_static("better-auth.session_token=forged"),
    );
    send(&route, request, StatusCode::UNAUTHORIZED).await;
    for input in [
        json!({"action":"list","history":[]}),
        json!({"action":"prepare","brief":BRIEF,"model":"synthetic"}),
        json!({"action":"claim"}),
    ] {
        send(
            &route,
            browser_request(&input, ID, "fixture"),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    let oversized = json!({"action":"prepare","brief":"x".repeat(17 * 1024)});
    send(
        &route,
        browser_request(&oversized, ID, "fixture"),
        StatusCode::PAYLOAD_TOO_LARGE,
    )
    .await;
    let token = "a".repeat(64);
    let claim = json!({"action":"claim"});
    for name in ["origin", "cookie", "referer", "sec-fetch-site", "x-user-id"] {
        let mut request = bridge_request(&claim, &token);
        request
            .headers_mut()
            .insert(name, HeaderValue::from_static(ORIGIN));
        send(&route, request, StatusCode::FORBIDDEN).await;
    }
    for invalid in ["", &"A".repeat(64), &"a".repeat(63), &"g".repeat(64)] {
        send(
            &route,
            bridge_request(&claim, invalid),
            StatusCode::UNAUTHORIZED,
        )
        .await;
    }
    let mut request = bridge_request(&claim, &token);
    request.headers_mut().append(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer fixture"),
    );
    send(&route, request, StatusCode::UNAUTHORIZED).await;
    for input in [
        json!({"action":"claim","ownerUserId":ID}),
        json!({"action":"authorize","id":"invalid"}),
        json!({"action":"finish","id":ID,"status":"failed"}),
        json!({"action":"finish","id":ID,"status":"started","threadId":null}),
        json!({"action":"finish","id":ID,"status":"started","threadId":"not-a-uuid"}),
        json!({"action":"finish","id":ID,"status":"started","threadId":format!("MCP:{THREAD}")}),
        json!({"action":"authorize","id":MCP_THREAD}),
        json!({"action":"finish","id":ID,"status":"cancelled","threadId":null}),
    ] {
        send(
            &route,
            bridge_request(&input, &token),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
}

struct Fixture {
    pool: Pool,
    route: Router,
}

struct Owner {
    user: String,
    session: String,
    bridge: String,
}

impl Fixture {
    fn migrated() -> Option<Self> {
        let url = std::env::var("TEST_RAILWAY_DATABASE_URL").ok()?;
        let (pool, route) = app(&url);
        Some(Self { pool, route })
    }

    async fn owner(&self, role: &str, access_mode: &str, allowlisted: bool) -> Owner {
        let db = self.pool.get().await.unwrap();
        let row = db
            .query_one(
                "SELECT gen_random_uuid()::text, replace(gen_random_uuid()::text, '-', '') ||
             replace(gen_random_uuid()::text, '-', '')",
                &[],
            )
            .await
            .unwrap();
        let user: String = row.get(0);
        let bridge: String = row.get(1);
        db.execute(
            r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Fix Fixture', $2)"#,
            &[&user, &format!("{user}@example.test")],
        ).await.unwrap();
        db.execute(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode)
             VALUES ($1::text::uuid, $1, 'Fix Fixture', $2)",
            &[&user, &access_mode],
        )
        .await
        .unwrap();
        db.execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)",
            &[&user, &role],
        ).await.unwrap();
        if allowlisted {
            let hash = digest(&SHA256, bridge.as_bytes());
            db.execute(
                "INSERT INTO public.assistant_fix_owners (owner_user_id, bridge_hash) VALUES ($1, $2)",
                &[&user, &hash.as_ref()],
            ).await.unwrap();
        }
        drop(db);
        let session = self.session(&user).await;
        Owner {
            user,
            session,
            bridge,
        }
    }

    async fn session(&self, user: &str) -> String {
        self.pool.get().await.unwrap().query_one(
            r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
               VALUES ($1::text::uuid, gen_random_uuid()::text, now() + interval '1 hour') RETURNING token"#,
            &[&user],
        ).await.unwrap().get(0)
    }

    async fn sql(&self, statement: &str, arg: &str) {
        self.pool
            .get()
            .await
            .unwrap()
            .execute(statement, &[&arg])
            .await
            .unwrap();
    }

    async fn clear(&self, owners: &[&Owner]) {
        for owner in owners {
            self.sql(
                "DELETE FROM app_accounts WHERE auth_user_id = $1",
                &owner.user,
            )
            .await;
            self.sql(
                "DELETE FROM teachers WHERE id = $1::text::uuid",
                &owner.user,
            )
            .await;
            self.sql(
                r#"DELETE FROM neon_auth."user" WHERE id = $1::text::uuid"#,
                &owner.user,
            )
            .await;
        }
    }

    async fn site(&self, owner: &Owner, input: Value, status: StatusCode) -> Value {
        send(
            &self.route,
            browser_request(&input, &owner.user, &owner.session),
            status,
        )
        .await
    }

    async fn bridge(&self, owner: &Owner, input: Value, status: StatusCode) -> Value {
        send(&self.route, bridge_request(&input, &owner.bridge), status).await
    }

    async fn prepare(&self, owner: &Owner) -> String {
        let preview = self
            .site(
                owner,
                json!({"action":"prepare","brief":BRIEF}),
                StatusCode::OK,
            )
            .await;
        let id = preview["id"].as_str().unwrap();
        assert!(ledger::valid_uuid(id));
        assert_eq!(preview, json!({"id":id,"brief":BRIEF}));
        id.to_owned()
    }

    async fn queue(&self, owner: &Owner) -> String {
        let id = self.prepare(owner).await;
        let result = self
            .site(owner, json!({"action":"confirm","id":id}), StatusCode::OK)
            .await;
        assert_eq!(result["requests"][0]["id"], id);
        assert_eq!(result["requests"][0]["status"], "queued");
        assert!(
            result["requests"][0]["createdAt"]
                .as_str()
                .unwrap()
                .ends_with('Z')
        );
        assert_eq!(result["requests"][0]["brief"], BRIEF);
        assert!(result["requests"][0]["threadId"].is_null());
        id
    }

    async fn claim(&self, owner: &Owner) -> Value {
        self.bridge(owner, json!({"action":"claim"}), StatusCode::OK)
            .await
    }

    async fn authorize(&self, owner: &Owner, id: &str, status: StatusCode) {
        let result = self
            .bridge(owner, json!({"action":"authorize","id":id}), status)
            .await;
        if status.is_success() {
            assert_eq!(result, json!({"ok":true}));
        }
    }
}

#[tokio::test]
async fn migrated_queue_confirms_only_an_allowlisted_full_admins_original_live_preview() {
    let Some(fixture) = Fixture::migrated() else {
        return;
    };
    let owner = fixture.owner("administrator", "read_write", true).await;
    let other = fixture.owner("administrator", "read_write", true).await;
    let disabled = fixture.owner("administrator", "read_write", false).await;
    let restricted = fixture.owner("administrator", "read_only", true).await;
    let teacher = fixture.owner("teacher", "read_write", true).await;
    for denied in [&disabled, &restricted, &teacher] {
        fixture
            .site(denied, json!({"action":"list"}), StatusCode::FORBIDDEN)
            .await;
    }
    fixture
        .bridge(
            &disabled,
            json!({"action":"claim"}),
            StatusCode::UNAUTHORIZED,
        )
        .await;
    send(
        &fixture.route,
        browser_request(&json!({"action":"list"}), &other.user, &owner.session),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    let id = fixture.prepare(&owner).await;
    let confirm = json!({"action":"confirm","id":id});
    assert_eq!(
        fixture
            .site(&owner, json!({"action":"list"}), StatusCode::OK)
            .await,
        json!({"requests":[]})
    );
    assert_eq!(fixture.claim(&owner).await, json!({"request":null}));
    assert_eq!(fixture.claim(&other).await, json!({"request":null}));
    fixture
        .site(&other, confirm.clone(), StatusCode::CONFLICT)
        .await;
    let new_session = fixture.session(&owner.user).await;
    send(
        &fixture.route,
        browser_request(&confirm, &owner.user, &new_session),
        StatusCode::CONFLICT,
    )
    .await;
    fixture.sql("UPDATE public.assistant_fix_requests SET prepared_at = now() - interval '6 minutes' WHERE id = $1::text::uuid", &id).await;
    fixture.site(&owner, confirm, StatusCode::CONFLICT).await;

    let id = fixture.queue(&owner).await;
    fixture
        .site(
            &owner,
            json!({"action":"confirm","id":id}),
            StatusCode::CONFLICT,
        )
        .await;
    assert_eq!(
        fixture
            .site(&other, json!({"action":"list"}), StatusCode::OK)
            .await,
        json!({"requests":[]})
    );
    fixture
        .site(
            &other,
            json!({"action":"cancel","id":id}),
            StatusCode::CONFLICT,
        )
        .await;
    let cancelled = fixture
        .site(&owner, json!({"action":"cancel","id":id}), StatusCode::OK)
        .await;
    assert_eq!(cancelled["requests"][0]["status"], "cancelled");
    assert_eq!(fixture.claim(&owner).await, json!({"request":null}));
    fixture
        .clear(&[&owner, &other, &disabled, &restricted, &teacher])
        .await;
}

#[tokio::test]
async fn migrated_queue_serializes_claim_and_authorization_and_keeps_final_status() {
    let Some(fixture) = Fixture::migrated() else {
        return;
    };
    let owner = fixture.owner("administrator", "read_write", true).await;
    let other = fixture.owner("administrator", "read_write", true).await;
    let id = fixture.queue(&owner).await;
    let (a, b) = tokio::join!(fixture.claim(&owner), fixture.claim(&owner));
    let claimed = json!({"request":{"id":id,"brief":BRIEF}});
    let empty = json!({"request": null});
    assert!((a == claimed && b == empty) || (a == empty && b == claimed));
    assert_eq!(fixture.claim(&owner).await, empty);

    fixture
        .site(
            &owner,
            json!({"action":"cancel","id":id}),
            StatusCode::CONFLICT,
        )
        .await;
    let finish = json!({"action":"finish","id":id,"status":"started","threadId":MCP_THREAD});
    fixture
        .bridge(&owner, finish.clone(), StatusCode::CONFLICT)
        .await;
    fixture.authorize(&other, &id, StatusCode::CONFLICT).await;
    let authorize = json!({"action":"authorize","id":id});
    let (a, b) = tokio::join!(
        fixture
            .route
            .clone()
            .oneshot(bridge_request(&authorize, &owner.bridge)),
        fixture
            .route
            .clone()
            .oneshot(bridge_request(&authorize, &owner.bridge)),
    );
    let mut replies = [a.unwrap(), b.unwrap()];
    replies.sort_by_key(|response| response.status());
    assert_eq!(
        replies.map(|response| response.status()),
        [StatusCode::OK, StatusCode::CONFLICT]
    );
    fixture.authorize(&owner, &id, StatusCode::CONFLICT).await;
    fixture
        .bridge(&other, finish.clone(), StatusCode::CONFLICT)
        .await;
    assert_eq!(
        fixture.bridge(&owner, finish.clone(), StatusCode::OK).await,
        json!({"ok":true})
    );
    assert_eq!(
        fixture.bridge(&owner, finish, StatusCode::OK).await,
        json!({"ok":true})
    );
    fixture
        .bridge(
            &owner,
            json!({"action":"finish","id":id,"status":"failed","threadId":null}),
            StatusCode::CONFLICT,
        )
        .await;
    let list = fixture
        .site(&owner, json!({"action":"list"}), StatusCode::OK)
        .await;
    assert_eq!(list["requests"][0]["threadId"], MCP_THREAD);
    assert_eq!(list["requests"][0]["status"], "started");
    assert_eq!(fixture.claim(&owner).await, empty);

    let declined = fixture.queue(&owner).await;
    assert_eq!(fixture.claim(&owner).await["request"]["id"], declined);
    assert_eq!(
        fixture
            .bridge(
                &owner,
                json!({"action":"finish","id":declined,"status":"declined","threadId":null}),
                StatusCode::OK
            )
            .await,
        json!({"ok":true})
    );
    fixture
        .authorize(&owner, &declined, StatusCode::CONFLICT)
        .await;

    let failed = fixture.queue(&owner).await;
    assert_eq!(fixture.claim(&owner).await["request"]["id"], failed);
    assert_eq!(
        fixture
            .bridge(
                &owner,
                json!({"action":"finish","id":failed,"status":"failed","threadId":THREAD}),
                StatusCode::OK
            )
            .await,
        json!({"ok":true})
    );
    let list = fixture
        .site(&owner, json!({"action":"list"}), StatusCode::OK)
        .await;
    assert_eq!(list["requests"][0]["threadId"], THREAD);
    assert_eq!(list["requests"][0]["status"], "failed");
    fixture.clear(&[&owner, &other]).await;
}

#[tokio::test]
async fn migrated_queue_rechecks_access_and_original_session_at_claim_and_authorization() {
    let Some(fixture) = Fixture::migrated() else {
        return;
    };
    let mut owner = fixture.owner("administrator", "read_write", true).await;
    let id = fixture.queue(&owner).await;
    fixture.sql(r#"UPDATE neon_auth.session SET "expiresAt" = now() - interval '1 second' WHERE token = $1"#, &owner.session).await;
    fixture
        .site(&owner, json!({"action":"list"}), StatusCode::UNAUTHORIZED)
        .await;
    owner.session = fixture.session(&owner.user).await;
    assert_eq!(fixture.claim(&owner).await, json!({"request":null}));
    let list = fixture
        .site(&owner, json!({"action":"list"}), StatusCode::OK)
        .await;
    assert_eq!(list["requests"][0]["id"], id);
    assert_eq!(list["requests"][0]["status"], "expired");

    fixture.queue(&owner).await;
    fixture.sql("UPDATE app_accounts SET expires_at = now() + interval '1 hour' WHERE auth_user_id = $1", &owner.user).await;
    assert_eq!(fixture.claim(&owner).await, json!({"request":null}));
    fixture.queue(&owner).await;
    fixture
        .sql(
            "UPDATE teachers SET access_mode = 'write_only' WHERE auth_user_id = $1",
            &owner.user,
        )
        .await;
    assert_eq!(fixture.claim(&owner).await, json!({"request":null}));
    fixture
        .sql(
            "UPDATE teachers SET access_mode = 'read_write' WHERE auth_user_id = $1",
            &owner.user,
        )
        .await;

    let id = fixture.queue(&owner).await;
    assert_eq!(fixture.claim(&owner).await["request"]["id"], id);
    fixture
        .sql(
            "DELETE FROM neon_auth.session WHERE token = $1",
            &owner.session,
        )
        .await;
    owner.session = fixture.session(&owner.user).await;
    fixture.authorize(&owner, &id, StatusCode::CONFLICT).await;
    assert_eq!(fixture.claim(&owner).await, json!({"request":null}));

    let id = fixture.queue(&owner).await;
    assert_eq!(fixture.claim(&owner).await["request"]["id"], id);
    fixture
        .sql(
            "UPDATE app_accounts SET active = false WHERE auth_user_id = $1",
            &owner.user,
        )
        .await;
    fixture.authorize(&owner, &id, StatusCode::FORBIDDEN).await;
    fixture
        .sql(
            "UPDATE app_accounts SET active = true WHERE auth_user_id = $1",
            &owner.user,
        )
        .await;
    fixture.sql("UPDATE public.assistant_fix_requests SET claimed_at = now() - interval '11 minutes' WHERE id = $1::text::uuid", &id).await;
    fixture.authorize(&owner, &id, StatusCode::CONFLICT).await;
    storage::cleanup(&fixture.pool.get().await.unwrap()).await;
    let list = fixture
        .site(&owner, json!({"action":"list"}), StatusCode::OK)
        .await;
    assert_eq!(list["requests"][0]["status"], "expired");
    fixture
        .sql(
            "DELETE FROM public.assistant_fix_owners WHERE owner_user_id = $1",
            &owner.user,
        )
        .await;
    fixture
        .authorize(&owner, &id, StatusCode::UNAUTHORIZED)
        .await;
    fixture.clear(&[&owner]).await;
}

#[tokio::test]
async fn migrated_queue_enforces_three_pending_preparation_rate_and_expiration() {
    let Some(fixture) = Fixture::migrated() else {
        return;
    };
    let owner = fixture.owner("administrator", "read_write", true).await;
    let oldest = fixture.queue(&owner).await;
    fixture.queue(&owner).await;
    fixture.queue(&owner).await;
    let overflow = fixture.prepare(&owner).await;
    let confirm = json!({"action":"confirm","id":overflow});
    fixture
        .site(&owner, confirm.clone(), StatusCode::CONFLICT)
        .await;
    fixture.sql("UPDATE public.assistant_fix_requests SET confirmed_at = now() - interval '25 hours' WHERE id = $1::text::uuid", &oldest).await;
    fixture.site(&owner, confirm, StatusCode::OK).await;
    let result = fixture
        .site(&owner, json!({"action":"list"}), StatusCode::OK)
        .await;
    assert_eq!(result["requests"][3]["id"], oldest);
    assert_eq!(result["requests"][3]["status"], "expired");
    assert_eq!(result["requests"][0]["id"], overflow);
    assert_ne!(fixture.claim(&owner).await["request"]["id"], oldest);
    fixture.prepare(&owner).await;
    fixture.prepare(&owner).await;
    fixture
        .site(
            &owner,
            json!({"action":"prepare","brief":BRIEF}),
            StatusCode::TOO_MANY_REQUESTS,
        )
        .await;
    fixture.clear(&[&owner]).await;
}
