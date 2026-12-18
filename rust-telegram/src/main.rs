use wartaq_telegram::worker::{Config, Worker};

#[tokio::main]
async fn main() -> std::process::ExitCode {
    match run().await {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(_) => {
            eprintln!("Telegram worker could not start or serve");
            std::process::ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // A retired diagnostic invocation must never start a live worker.
    if std::env::args_os().nth(1).is_some() {
        return Err("unexpected worker argument".into());
    }
    let config = Config::from_env()?;
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", config.port)).await?;
    Worker::new(config)?.run(listener).await
}
