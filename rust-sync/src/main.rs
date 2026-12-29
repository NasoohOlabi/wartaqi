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
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use futures_util::StreamExt;
use sanad_core::{
    database,
    http::CompressibleJson,
    notifications::PostgresListener,
    runtime::{Backoff, shutdown_signal},
    transport::{self, SocketAuth, SocketGrant, SocketPolicy},
};
use socketioxide::SocketIo;
use tower::ServiceExt;

async fn mark_json_projection(req: Request, next: Next) -> Response {
    let projection = req.method() == axum::http::Method::GET
        && matches!(
            req.uri().path(),
            "/api/notebook" | "/api/admin" | "/api/student/attendance"
        );
    let mut response = next.run(req).await;
    if projection {
        response.extensions_mut().insert(CompressibleJson);
    }
    response
}

fn compress_json(app: Router) -> Router {
    sanad_core::http::compress_json(app.layer(middleware::from_fn(mark_json_projection)))
}

fn workspace_listener(
    database_url: &str,
    serverless: bool,
) -> Result<PostgresListener, Box<dyn std::error::Error>> {
    let mut config: tokio_postgres::Config = database_url.parse()?;
    if config.get_application_name().is_none() {
        config.application_name("wartaq-rust-workspace-listener");
    }
    if serverless {
        config.keepalives(false);
    }
    Ok(PostgresListener::new(
        config,
        &[
            "wartaq_workspace_changed",
            "wartaq_course_message",
            "wartaq_direct_message",
        ],
    )?)
}

async fn listen(
    listener: &PostgresListener,
    io: &SocketIo,
    hints: &messages::Hints,
    push: Option<&message_push::Push>,
) {
    let mut delay = Backoff::default();
    loop {
        if let Ok(mut notifications) = listener.subscribe_no_tls().await {
            delay.reset();
            // Repair all streams after LISTEN, including notifications lost while offline.
            let _ = io.emit("workspace:changed", &[(); 0]).await;
            let _ = hints.send(None);
            if let Some(push) = push {
                push.wake();
            }
            while let Some(Ok(notice)) = notifications.next().await {
                match notice.channel() {
                    "wartaq_workspace_changed" if notice.payload() == "ledger" => {
                        let _ = io.emit("workspace:changed", &"ledger").await;
                    }
                    "wartaq_workspace_changed" => {
                        let _ = hints.send(None);
                        let _ = io.emit("workspace:changed", &[(); 0]).await;
                    }
                    "wartaq_course_message" => {
                        if let Some(room) = messages::Room::from_notification(notice.payload()) {
                            let _ = hints.send(Some(messages::RoomChange::Course(room)));
                            if let Some(push) = push {
                                push.wake();
                            }
                        }
                    }
                    "wartaq_direct_message" => {
                        if let Some(pair) =
                            messages::RoomChange::direct_notification(notice.payload())
                        {
                            let recipients = pair.subjects().map(message_account_room);
                            let _ = hints.send(Some(messages::RoomChange::Direct(pair)));
                            let _ = io.to(recipients).emit("workspace:changed", &[(); 0]).await;
                        }
                    }
                    _ => {}
                }
            }
        }
        eprintln!("Workspace notification listener disconnected");
        tokio::time::sleep(delay.next_delay()).await;
    }
}

fn message_account_room(subject: &str) -> String {
    format!("direct-messages:{subject}")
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
    let (stop_streams, stream_shutdown) = tokio::sync::watch::channel(());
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
        stream_shutdown,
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
    let (stop_polls, shutdown) = tokio::sync::watch::channel(false);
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
        background.spawn(database::maintain_pool(
            pool.clone(),
            idle,
            Duration::from_secs(15),
            production,
            shutdown.clone(),
        ));
    }
    let notifications = workspace_listener(&database_url, serverless)?;
    let (activity, requests) = serverless
        .then(|| tokio::sync::watch::channel(None))
        .unzip();
    if let Some(requests) = &requests {
        background.spawn(serverless::maintain_on_request(
            pool.clone(),
            production,
            requests.clone(),
            push.clone(),
        ));
    } else {
        background.spawn(assistant::expire(pool.clone()));
        if production {
            background.spawn(production_db::maintain(pool.clone()));
        }
    }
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
    app = compress_json(app);
    if let Some(activity) = activity.clone() {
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
    let (app, io) = transport::attach(
        app,
        SocketPolicy::BrowserOnly,
        &origin,
        asset_version,
        shutdown,
        move |auth, headers| {
            let api = api.clone();
            let activity = activity.clone();
            async move {
                let SocketAuth::Browser { user_id } = auth else {
                    return None;
                };
                if !api.authorize_socket(&headers, &user_id).await {
                    return None;
                }
                // Socket traffic bypasses HTTP activity tracking. Wake the listener
                // only after the account has been verified.
                if let Some(activity) = activity {
                    activity.send_replace(Some(tokio::time::Instant::now()));
                }
                Some(SocketGrant {
                    rooms: vec![message_account_room(&user_id)],
                    ..Default::default()
                })
            }
        },
    )?;
    let relay = io.clone();
    if let Some(requests) = requests {
        background.spawn(serverless::listen_on_demand(
            notifications,
            relay,
            hints,
            requests,
            push,
        ));
    } else {
        background.spawn(async move { listen(&notifications, &relay, &hints, None).await });
    }
    println!("Listening on http://127.0.0.1:{}", address.port());
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal()
                .await
                .expect("install shutdown signal handler");
            background.abort_all();
            if let Some(task) = push_task {
                task.abort();
            }
            // Let pending polls consume their Engine.IO close packets before canceling them.
            let _ = tokio::time::timeout(Duration::from_secs(2), io.close()).await;
            stop_polls.send_replace(true);
            drop(stop_streams);
        })
        .await?;
    Ok(())
}
