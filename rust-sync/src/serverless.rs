use std::{env, time::Duration};

use deadpool_postgres::Pool;
use socketioxide::SocketIo;
use tokio::{sync::watch, time::Instant};

use crate::{assistant, listen, message_push::Push, messages::Hints, production_db};

const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub(crate) fn enabled() -> bool {
    env::var("WARTAQI_SERVERLESS").as_deref() == Ok("true")
}

pub(crate) async fn listen_on_demand(
    database_url: String,
    io: SocketIo,
    hints: Hints,
    mut requests: watch::Receiver<Option<Instant>>,
    push: Option<Push>,
) {
    loop {
        let last_request = *requests.borrow_and_update();
        if last_request.is_none_or(|at| at.elapsed() >= IDLE_TIMEOUT) && !has_sockets(&io) {
            if requests.changed().await.is_err() {
                return;
            }
            continue;
        }
        tokio::select! {
            _ = listen(&database_url, &io, &hints, true, push.as_ref()) => {},
            _ = wait_for_idle(&requests, &io) => {},
        }
    }
}

async fn wait_for_idle(requests: &watch::Receiver<Option<Instant>>, io: &SocketIo) {
    loop {
        let last_request = *requests.borrow();
        let until_idle = last_request
            .map(|at| IDLE_TIMEOUT.saturating_sub(at.elapsed()))
            .unwrap_or_default();
        if until_idle.is_zero() && !has_sockets(io) {
            return;
        }
        // A connected WebSocket has no HTTP requests of its own after upgrading.
        tokio::time::sleep(if until_idle.is_zero() {
            IDLE_TIMEOUT
        } else {
            until_idle
        })
        .await;
    }
}

fn has_sockets(io: &SocketIo) -> bool {
    io.of("/")
        .is_some_and(|namespace| !namespace.sockets().is_empty())
}

pub(crate) async fn maintain_on_request(
    pool: Pool,
    production: bool,
    mut requests: watch::Receiver<Option<Instant>>,
    push: Option<Push>,
) {
    let mut push_due = None;
    let mut assistant_due = None;
    let mut database_due = None;
    while requests.changed().await.is_ok() {
        let Some(at) = *requests.borrow_and_update() else {
            continue;
        };
        // Compare with the time of the request. Slow cleanup must not make an older
        // request count as a new wakeup after an interval has passed.
        if push_due.is_none_or(|due| at >= due) {
            if let Some(push) = &push {
                push.wake();
            }
            push_due = Some(at + IDLE_TIMEOUT);
        }
        if assistant_due.is_none_or(|due| at >= due) {
            assistant_due = Some(at + assistant::CLEANUP_INTERVAL);
            assistant::cleanup(&pool).await;
        }
        if production && database_due.is_none_or(|due| at >= due) {
            database_due = Some(at + production_db::CLEANUP_INTERVAL);
            production_db::cleanup(&pool).await;
        }
    }
}

pub(crate) async fn close_idle_connections(pool: Pool) {
    loop {
        tokio::time::sleep(IDLE_TIMEOUT).await;
        // Retaining pool entries is local. Dropping an idle entry closes its connection.
        pool.retain(|_, metrics| metrics.last_used() < IDLE_TIMEOUT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn listener_idles_when_no_recent_requests_or_sockets_remain() {
        let (_, io) = SocketIo::builder().build_svc();
        io.ns("/", || async {});
        let (activity, requests) = watch::channel(None);
        assert!(wait_for_idle(&requests, &io).now_or_never().is_some());

        activity.send_replace(Some(Instant::now()));
        assert!(wait_for_idle(&requests, &io).now_or_never().is_none());

        activity.send_replace(Some(Instant::now() - IDLE_TIMEOUT));
        assert!(wait_for_idle(&requests, &io).now_or_never().is_some());
    }
}
