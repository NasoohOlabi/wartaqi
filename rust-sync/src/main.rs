mod access;
mod admin_accounts;
mod api;
mod assets;
mod assistant;
mod attendance_enrollment;
mod auth_browser;
mod auth_get_session;
mod auth_invitation_profile;
mod auth_invite_link;
mod auth_profile;
mod auth_sign_in;
mod catalog;
mod catalog_legacy;
mod credentials;
mod device_sessions;
mod google_contacts;
mod grade_sync;
mod ledger;
mod ledger_writes;
mod mcp_consent;
mod mcp_courses;
mod mcp_discovery;
mod mcp_http;
mod mcp_notebook;
mod mcp_operations;
mod mcp_tools;
mod mcp_workbook;
mod message_push;
mod messages;
mod notebook_focus;
mod notebook_history;
mod notebook_student;
mod notebook_summary;
mod oauth;
mod oauth_client;
mod oauth_dpop;
mod oauth_grant;
mod oauth_private_jwt;
mod operation_receipts;
mod production_db;
mod roster_accounts;
mod roster_admin;
mod serverless;
mod session_identity;
mod sheets_reconciliation;
mod staff_reads;
mod student_identity;
mod student_writes;
mod telegram_conversations;
mod telegram_student;
mod telegram_teacher;
mod whatsapp;
mod whatsapp_contact;
mod writes;

use std::{env, path::PathBuf, sync::Arc, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::Request,
    http::{Extensions, HeaderMap, StatusCode, Version, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use futures_util::future::poll_fn;
use serde::Deserialize;
use socketioxide::{
    SocketIo,
    extract::{SocketRef, TryData},
    handler::ConnectHandler,
};
use tokio_postgres::{AsyncMessage, NoTls};
use tower::ServiceExt;
use tower_http::compression::{
    CompressionLayer, CompressionLevel,
    predicate::{Predicate, SizeAbove},
};

#[derive(Clone)]
struct PrivateProjection;

async fn mark_private_projection(req: Request, next: Next) -> Response {
    let projection = req.method() == axum::http::Method::GET
        && matches!(
            req.uri().path(),
            "/api/notebook" | "/api/admin" | "/api/student/attendance"
        );
    let mut response = next.run(req).await;
    if projection && response.status() == StatusCode::OK {
        response.extensions_mut().insert(PrivateProjection);
    }
    response
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Auth {
    user_id: String,
}

async fn gate(
    req: Request,
    next: Next,
    origin: String,
    mut shutdown: tokio::sync::watch::Receiver<()>,
) -> Response {
    if req.uri().path().starts_with("/socket.io") && req.uri().path() != "/socket.io/" {
        return StatusCode::NOT_FOUND.into_response();
    }
    if req.uri().path() == "/socket.io/" {
        let h = req.headers();
        if h.get(header::ORIGIN)
            .is_some_and(|v| !v.is_empty() && v.as_bytes() != origin.as_bytes())
            || h.get("sec-fetch-site")
                .is_some_and(|v| !v.is_empty() && v.as_bytes() != b"same-origin")
        {
            return (StatusCode::FORBIDDEN, "Forbidden").into_response();
        }
        if !h.contains_key(header::COOKIE) {
            return (
                StatusCode::FORBIDDEN,
                axum::Json(serde_json::json!({"code": 4, "message": {}})),
            )
                .into_response();
        }
        if req.method() == axum::http::Method::GET {
            // A pending Engine.IO poll can outlive its disconnected Socket.IO namespace.
            return tokio::select! {
                response = next.run(req) => response,
                _ = shutdown.changed() => StatusCode::SERVICE_UNAVAILABLE.into_response(),
            };
        }
    }
    next.run(req).await
}

async fn listen(
    database_url: &str,
    io: &SocketIo,
    hints: &messages::Hints,
    serverless: bool,
    push: Option<&message_push::Push>,
) {
    let mut delay = 250;
    loop {
        let result = async {
            let mut config: tokio_postgres::Config = database_url.parse()?;
            let url = url::Url::parse(database_url)?;
            if !url.query_pairs().any(|(key, _)| key == "application_name") {
                config.application_name("wartaq-rust-workspace-listener");
            }
            if serverless {
                config.keepalives(false);
            }
            let (client, mut connection) =
                tokio::time::timeout(Duration::from_secs(10), config.connect(NoTls)).await??;
            let startup = async {
                let query = client.batch_execute(
                    "LISTEN wartaq_workspace_changed; LISTEN wartaq_course_message; LISTEN wartaq_direct_message",
                );
                tokio::pin!(query);
                loop {
                    tokio::select! {
                        result = &mut query => break result.map_err(|_| "LISTEN failed"),
                        message = poll_fn(|cx| connection.poll_message(cx)) => {
                            if !matches!(message, Some(Ok(_))) { break Err("listener disconnected"); }
                        }
                    }
                }
            };
            tokio::time::timeout(Duration::from_secs(10), startup).await??;
            delay = 250;
            let _ = io.emit("workspace:changed", &[(); 0]).await;
            let _ = hints.send(None);
            if let Some(push) = push {
                push.wake();
            }
            while let Some(message) = poll_fn(|cx| connection.poll_message(cx)).await {
                match message {
                    Ok(AsyncMessage::Notification(n)) if n.channel() == "wartaq_workspace_changed" => {
                        if n.payload() == "ledger" {
                            let _ = io.emit("workspace:changed", &"ledger").await;
                        } else {
                            let _ = hints.send(None);
                            let _ = io.emit("workspace:changed", &[(); 0]).await;
                        }
                    }
                    Ok(AsyncMessage::Notification(n)) if n.channel() == "wartaq_course_message" => {
                        if let Some(room) = messages::Room::from_notification(n.payload()) {
                            let _ = hints.send(Some(messages::RoomChange::Course(room)));
                            if let Some(push) = push {
                                push.wake();
                            }
                        }
                    }
                    Ok(AsyncMessage::Notification(n)) if n.channel() == "wartaq_direct_message" => {
                        if let Some(pair) = messages::RoomChange::direct_notification(n.payload()) {
                            let recipients = pair.subjects().map(message_account_room);
                            let _ = hints.send(Some(messages::RoomChange::Direct(pair)));
                            let _ = io.to(recipients).emit("workspace:changed", &[(); 0]).await;
                        }
                    }
                    Ok(_) => {},
                    Err(_) => break,
                }
            }
            Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
        }
        .await;
        let _ = result;
        eprintln!("Workspace notification listener disconnected");
        tokio::time::sleep(Duration::from_millis(delay)).await;
        delay = (delay * 2).min(10_000);
    }
}

fn message_account_room(subject: &str) -> String {
    format!("direct-messages:{subject}")
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("signal handler");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = terminate.recv() => {} }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port: u16 = env::var("PORT").unwrap_or_else(|_| "3001".into()).parse()?;
    let public_url = env::var("BETTER_AUTH_URL").ok();
    let production = public_url.is_some();
    let origin = match public_url {
        Some(url) => url::Url::parse(&url)?.origin().ascii_serialization(),
        None => env::var("WORKSPACE_ORIGIN")?,
    };
    let database_url = env::var("DATABASE_URL")?;
    let serverless = serverless::enabled();
    let secret = Arc::<str>::from(env::var("BETTER_AUTH_SECRET")?);
    let telegram_secret = env::var("TELEGRAM_WORKER_SECRET").ok();
    let api = api::create(
        &database_url,
        &origin,
        secret.clone(),
        telegram_secret.clone(),
    )?;
    let routes = api.router();
    let pool = api.pool().clone();
    let assistant = wartaq_agent::Agent::from_env().unwrap_or_else(|_| {
        eprintln!("Assistant provider configuration unavailable; using built-in responses");
        wartaq_agent::Agent::without_model()
    });
    let (hints, _) = tokio::sync::broadcast::channel(256);
    let (stop_polls, shutdown) = tokio::sync::watch::channel(());
    let push = message_push::Push::from_env(serverless)?;
    let push_task = push
        .clone()
        .map(|settings| tokio::spawn(message_push::run(pool.clone(), settings)));
    let message_routes = messages::router(
        pool.clone(),
        origin.parse()?,
        secret.clone(),
        origin.starts_with("https://"),
        hints.clone(),
        shutdown.clone(),
        push.clone(),
    );
    let asset_root = env::var_os("ASSET_DIR")
        .map(|root| PathBuf::from(root).canonicalize())
        .transpose()?;
    if asset_root.as_ref().is_some_and(|root| !root.is_dir()) {
        return Err("ASSET_DIR must be a directory".into());
    }
    let asset_version = asset_root
        .as_deref()
        .and_then(assets::build_version)
        .map(Arc::<str>::from);
    let assistant_build = env::var("RAILWAY_GIT_COMMIT_SHA")
        .ok()
        .filter(|value| {
            value.len() == 40
                && value
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
        .map(Arc::<str>::from)
        .or_else(|| asset_version.clone());
    let assistant_routes = assistant::router(
        pool.clone(),
        &origin,
        secret.clone(),
        assistant,
        assistant_build,
    );
    let (socket_service, io) = SocketIo::builder().max_payload(4096).build_svc();
    io.ns(
        "/",
        (move |socket: SocketRef| async move {
            if let Some(version) = asset_version {
                let _ = socket.emit("app:version", version.as_ref());
            }
        })
        .with(move |socket: SocketRef, TryData(auth): TryData<Auth>| {
            let api = api.clone();
            async move {
                let auth = auth.map_err(|_| "Unauthorized")?;
                if !(1..=128).contains(&auth.user_id.encode_utf16().count()) {
                    return Err("Unauthorized");
                }
                if !api
                    .authorize_socket(&socket.req_parts().headers, &auth.user_id)
                    .await
                {
                    return Err("Unauthorized");
                }
                socket.join(message_account_room(&auth.user_id));
                Ok(())
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    let address = listener.local_addr()?;
    let mut background = tokio::task::JoinSet::new();
    let sheets_activity = sheets_reconciliation::configured().and_then(|sync| {
        if serverless {
            let (activity, requests) = tokio::sync::watch::channel(());
            background.spawn(sheets_reconciliation::run(
                pool.clone(),
                sync,
                Some(requests),
            ));
            Some(activity)
        } else {
            background.spawn(sheets_reconciliation::run(pool.clone(), sync, None));
            None
        }
    });
    if production || serverless {
        let idle = if serverless {
            serverless::IDLE_TIMEOUT
        } else {
            Duration::from_secs(120)
        };
        background.spawn(production_db::maintain_pool(pool.clone(), idle, production));
    }
    let activity = if serverless {
        let (activity, requests) = tokio::sync::watch::channel(None);
        background.spawn(serverless::listen_on_demand(
            database_url,
            io.clone(),
            hints,
            requests.clone(),
            push.clone(),
        ));
        background.spawn(serverless::maintain_on_request(
            pool.clone(),
            production,
            requests,
            push,
        ));
        Some(activity)
    } else {
        let io = io.clone();
        background.spawn(async move { listen(&database_url, &io, &hints, false, None).await });
        background.spawn(assistant::expire(pool.clone()));
        if production {
            background.spawn(production_db::maintain(pool.clone()));
        }
        None
    };
    let mut app = Router::new()
        .merge(routes)
        .merge(message_routes)
        .merge(assistant::fixes::router(
            pool.clone(),
            &origin,
            secret.clone(),
        ))
        .merge(assistant_routes);
    let oauth_routes = oauth::router(
        pool.clone(),
        origin.parse()?,
        secret.clone(),
        origin.starts_with("https://"),
    );
    let public_mcp = {
        let pool = pool.clone();
        let origin = origin.clone();
        let secret = secret.clone();
        move |request: Request| {
            let (pool, origin, secret) = (pool.clone(), origin.clone(), secret.clone());
            async move { mcp_http::public(&pool, &origin, Some(&secret), request).await }
        }
    };
    let page = move |request: Request| {
        let secret = secret.clone();
        async move { mcp_consent::page(request, &secret).await }
    };
    app = app
        .merge(oauth_routes.clone())
        .route("/mcp", any(public_mcp))
        .route("/mcp/login", any(page.clone()))
        .route("/mcp/consent", any(page));
    let discovery = Arc::new(mcp_discovery::Discovery::new(&origin)?);
    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-authorization-server/api/auth",
    ] {
        let discovery = discovery.clone();
        app = app.route(
            path,
            any(move |request: Request| async move {
                discovery
                    .handle(request.uri().path(), request.method())
                    .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
            }),
        );
    }
    let tg_pool = pool.clone();
    let tg_origin = origin.clone();
    let tg_secret = telegram_secret.map(Arc::<str>::from);
    app = app.route(
        "/api/telegram/teacher-mcp",
        any(move |request: Request| {
            let (pool, origin, secret) = (tg_pool.clone(), tg_origin.clone(), tg_secret.clone());
            async move { mcp_http::telegram(&pool, &origin, secret.as_deref(), request).await }
        }),
    );
    if production {
        app = app.route(
            "/health",
            get(move || async move { production_db::health(&pool).await }),
        );
    } else {
        app = app.route(
            "/health",
            get(|| async { axum::Json(serde_json::json!({"ok": true})) }),
        );
    }
    if let Some(root) = asset_root {
        let root = Arc::new(root);
        let static_files = Router::new().fallback(move |request: Request| {
            let root = root.clone();
            async move {
                let path = request.uri().path();
                if path.starts_with("/api/")
                    || path.starts_with("/.well-known/")
                    || path == "/mcp"
                    || path.starts_with("/mcp/")
                {
                    return StatusCode::NOT_FOUND.into_response();
                }
                let path = path.to_owned();
                let method = request.method().clone();
                let headers = request.into_parts().0.headers;
                tokio::task::spawn_blocking(move || assets::serve(&root, &method, &path, &headers))
                    .await
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
            }
        });
        app = app.merge(
            static_files
                .layer(tower_http::compression::CompressionLayer::new())
                .layer(middleware::from_fn(assets::require_acceptable_encoding)),
        );
    }
    app = app.layer(middleware::from_fn(move |request: Request, next: Next| {
        let routes = oauth_routes.clone();
        async move {
            let mut response = next.run(request).await;
            let Some(continuation) = response
                .extensions_mut()
                .remove::<auth_browser::OAuthContinuation>()
            else {
                return response;
            };
            let mut authorize = Request::new(Body::empty());
            *authorize.uri_mut() = continuation.uri;
            authorize
                .headers_mut()
                .insert(header::COOKIE, continuation.cookie);
            authorize.headers_mut().insert(
                header::ACCEPT,
                axum::http::HeaderValue::from_static("application/json"),
            );
            let Ok(mut result) = routes.oneshot(authorize).await;
            if result.status().is_success() {
                for cookie in response.headers().get_all(header::SET_COOKIE) {
                    result
                        .headers_mut()
                        .append(header::SET_COOKIE, cookie.clone());
                }
            }
            result
        }
    }));
    app = app
        .layer(middleware::from_fn(mark_private_projection))
        .layer(
            CompressionLayer::new()
                .quality(CompressionLevel::Fastest)
                .compress_when(SizeAbove::new(1024).and(
                    |_: StatusCode, _: Version, _: &HeaderMap, extensions: &Extensions| {
                        extensions.get::<PrivateProjection>().is_some()
                    },
                )),
        );
    let mut app = app.route_service("/socket.io/", socket_service);
    if let Some(activity) = activity {
        app = app.layer(middleware::from_fn(move |req, next: Next| {
            activity.send_replace(Some(tokio::time::Instant::now()));
            next.run(req)
        }));
    }
    if let Some(activity) = sheets_activity {
        app = app.layer(middleware::from_fn(move |req: Request, next: Next| {
            let activity = activity.clone();
            async move {
                let path = req.uri().path();
                let workspace_request = path.starts_with("/api/") || path == "/mcp";
                let response = next.run(req).await;
                if workspace_request {
                    // A snapshot started before an attendance write commits can miss that write.
                    activity.send_replace(());
                }
                response
            }
        }));
    }
    let app = app.layer(middleware::from_fn(move |req, next| {
        gate(req, next, origin.clone(), shutdown.clone())
    }));
    println!("Listening on http://127.0.0.1:{}", address.port());
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            background.abort_all();
            if let Some(task) = push_task {
                task.abort();
            }
            // Let pending polls consume their Engine.IO close packets before canceling them.
            let _ = tokio::time::timeout(Duration::from_secs(2), io.close()).await;
            drop(stop_polls);
        })
        .await?;
    Ok(())
}
