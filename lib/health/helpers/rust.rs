//! cState health helper for Rust apps on Tokio. Save it as `src/cstate_health.rs`.
//!
//! In `main`, after the runtime has started:
//!
//! ```ignore
//! mod cstate_health;
//! cstate_health::start(); // does nothing when CSTATE_HEALTH is not set
//! ```
//!
//! Start the app with `CSTATE_HEALTH=/run/search-health`. The process opens one socket in that folder.
//! A connection gets three numbers and nothing about your users.
//! It needs only `tokio` with the feature `rt`. The helper has its own thread, so it answers when the app is blocked.

use std::{
    fs,
    io::{self, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};
use tokio::runtime::Handle;

const EVERY: Duration = Duration::from_secs(5);
const LONGEST: Duration = Duration::from_secs(5);

/// Call it inside the Tokio runtime. Health never stops the app: an error is only printed.
pub fn start() {
    let Some(folder) = std::env::var_os("CSTATE_HEALTH").filter(|value| !value.is_empty()) else {
        return;
    };
    if let Err(error) = open(PathBuf::from(folder), Handle::current()) {
        eprintln!("cState health is off: {error}");
    }
}

fn open(folder: PathBuf, handle: Handle) -> io::Result<()> {
    fs::create_dir_all(&folder)?;
    remove_dead(&folder);
    let file = folder.join(format!("{}.sock", std::process::id()));
    let _ = fs::remove_file(&file);
    let listener = UnixListener::bind(&file)?;
    let (busy, lag) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));

    let numbers = (busy.clone(), lag.clone());
    thread::Builder::new().name("cstate-measure".into()).spawn(move || measure(&handle, &numbers.0, &numbers.1))?;
    thread::Builder::new().name("cstate-health".into()).spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
            let _ = write!(
                stream,
                r#"{{"runtime":"rust","pid":{},"busy":{},"lag_ms":{}}}"#,
                std::process::id(),
                busy.load(Ordering::Relaxed),
                lag.load(Ordering::Relaxed)
            );
        }
    })?;
    Ok(())
}

fn measure(handle: &Handle, busy: &AtomicU64, lag: &AtomicU64) {
    let metrics = handle.metrics();
    let workers = metrics.num_workers();
    let total = || (0..workers).map(|worker| metrics.worker_total_busy_duration(worker)).sum::<Duration>();
    let (mut before, mut since) = (total(), Instant::now());
    loop {
        thread::sleep(EVERY);
        // How long does a new task wait before a worker starts on it?
        let (sender, receiver) = mpsc::channel();
        let asked = Instant::now();
        handle.spawn(async move {
            let _ = sender.send(());
        });
        let _ = receiver.recv_timeout(LONGEST);
        lag.store(asked.elapsed().as_millis() as u64, Ordering::Relaxed);

        let (now, passed) = (total(), since.elapsed());
        let part = now.saturating_sub(before).as_secs_f64() / (passed.as_secs_f64() * workers as f64);
        busy.store((part * 100.0).round().min(100.0) as u64, Ordering::Relaxed);
        (before, since) = (now, Instant::now());
    }
}

/// Removes the sockets that a killed process left behind.
fn remove_dead(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        let socket = path.extension().is_some_and(|end| end == "sock");
        if socket && UnixStream::connect(&path).is_err_and(|error| error.kind() == io::ErrorKind::ConnectionRefused) {
            let _ = fs::remove_file(path);
        }
    }
}
