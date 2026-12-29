use std::{env, time::Duration};

use deadpool_postgres::Pool;
use sanad_core::{
    notifications::PostgresListener,
    runtime::{self, RequestCadence},
};
use socketioxide::SocketIo;
use tokio::{sync::watch, time::Instant};

use crate::{assistant, listen, message_push::Push, messages::Hints, production_db};

pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub(crate) fn enabled() -> bool {
    env::var("WARTAQI_SERVERLESS").as_deref() == Ok("true")
}

pub(crate) async fn listen_on_demand(
    listener: PostgresListener,
    io: SocketIo,
    hints: Hints,
    requests: watch::Receiver<Option<Instant>>,
    push: Option<Push>,
) {
    runtime::listen_on_demand(
        requests,
        IDLE_TIMEOUT,
        || has_sockets(&io),
        || listen(&listener, &io, &hints, push.as_ref()),
    )
    .await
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
    let mut push_due = RequestCadence::default();
    let mut assistant_due = RequestCadence::default();
    let mut database_due = RequestCadence::default();
    while requests.changed().await.is_ok() {
        let Some(at) = *requests.borrow_and_update() else {
            continue;
        };
        // Compare with the time of the request. Slow cleanup must not make an older
        // request count as a new wakeup after an interval has passed.
        if push_due.take_due(at, IDLE_TIMEOUT)
            && let Some(push) = &push
        {
            push.wake();
        }
        if assistant_due.take_due(at, assistant::CLEANUP_INTERVAL) {
            assistant::cleanup(&pool).await;
        }
        if production && database_due.take_due(at, production_db::CLEANUP_INTERVAL) {
            production_db::cleanup(&pool).await;
        }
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
        let (activity, mut requests) = watch::channel(None);
        assert!(
            runtime::wait_for_idle(&mut requests, IDLE_TIMEOUT, &|| has_sockets(&io))
                .now_or_never()
                .is_some()
        );

        activity.send_replace(Some(Instant::now()));
        assert!(
            runtime::wait_for_idle(&mut requests, IDLE_TIMEOUT, &|| has_sockets(&io))
                .now_or_never()
                .is_none()
        );

        activity.send_replace(Some(Instant::now() - IDLE_TIMEOUT));
        assert!(
            runtime::wait_for_idle(&mut requests, IDLE_TIMEOUT, &|| has_sockets(&io))
                .now_or_never()
                .is_some()
        );
    }
}
