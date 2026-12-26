//! Reconciles TUN with current Core and Service availability.

use crate::core::notify::NoticeStatus;

use std::{
    mem::DropGuard,
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering},
    },
};

use clash_verge_logging::{Type, logging};
use clash_verge_task::scheduled_task::{self, CoalescingJob};

use crate::{
    config::{Config, IVerge},
    core::{
        CoreManager,
        handle::Handle,
        manager::RunningMode,
        runstate::{RUN_STATE, ServiceHealth},
    },
    process::AsyncHandler,
};
use std::time::Duration;
use tokio::time::{sleep, timeout};

/// How often the service is asked whether it is back.
const SERVICE_LOOK: Duration = Duration::from_secs(10);
const SERVICE_ANSWER: Duration = Duration::from_secs(5);
/// A service that answers and then fails to start the core costs a restart of the core each time.
const FIRST_REST: Duration = Duration::from_secs(30);
const LONGEST_REST: Duration = Duration::from_secs(600);
const MAX_REFUSALS: u32 = 3;

trait TunReturn {
    fn waits(&self) -> impl Future<Output = bool> + Send;
    fn is_service_back(&self) -> impl Future<Output = bool> + Send;
    /// Moves the core under the service; false when it did not get there.
    fn run_by_service(&self) -> impl Future<Output = bool> + Send;
    fn turn_on(&self) -> impl Future<Output = bool> + Send;
}

/// OrigamiVPN: the app turns the TUN off when its service fails, and one failure may be a moment.
/// Watches for the service and puts the VPN back the way the person had left it.
pub async fn bring_tun_back() {
    watch_for_service(&RealReturn).await;
}

async fn watch_for_service<R: TunReturn + Sync>(app: &R) {
    let mut rest = FIRST_REST;
    let mut refusals = 0;
    loop {
        if !app.waits().await || !app.is_service_back().await {
            refusals = 0;
            sleep(SERVICE_LOOK).await;
            continue;
        }
        // It answers and will not start the core: only a service that went away and came back, or
        // the next start of the app, gives it another chance.
        if refusals >= MAX_REFUSALS {
            sleep(SERVICE_LOOK).await;
            continue;
        }
        if app.run_by_service().await && app.turn_on().await {
            logging!(info, Type::Core, "the service is back, TUN mode is on again");
            // It may fail again at once, so the rest grows here too, and shrinks after a quiet time.
            sleep(rest).await;
            rest = if app.waits().await { longer(rest) } else { FIRST_REST };
        } else {
            logging!(
                warn,
                Type::Core,
                "the service is back but the core did not start with it"
            );
            refusals += 1;
            sleep(rest).await;
            rest = longer(rest);
        }
    }
}

fn longer(rest: Duration) -> Duration {
    (rest * 2).min(LONGEST_REST)
}

struct RealReturn;

impl TunReturn for RealReturn {
    async fn waits(&self) -> bool {
        let verge = Config::verge().await.data_arc();
        verge.origami_tun_waits.unwrap_or(false)
            && !verge.enable_tun_mode.unwrap_or(false)
            && !Handle::global().is_exiting()
    }

    async fn is_service_back(&self) -> bool {
        // While it runs someone else's core it is not back for this person.
        let is_sidecar = matches!(*CoreManager::global().get_running_mode(), RunningMode::Sidecar);
        timeout(SERVICE_ANSWER, RUN_STATE.is_service_back())
            .await
            .unwrap_or(false)
            && (is_sidecar || !crate::core::service::another_user_has_the_core().await)
    }

    async fn run_by_service(&self) -> bool {
        let is_there = || matches!(*CoreManager::global().get_running_mode(), RunningMode::Service);
        if is_there() {
            return true;
        }
        if RUN_STATE.state().op_in_flight {
            return false;
        }
        RUN_STATE.observe(ServiceHealth::Ready);
        if let Err(error) = CoreManager::global().restart_core().await {
            logging!(warn, Type::Core, "the core did not restart with the service: {error:#}");
        }
        // The core that ran without the service was stopped for this.
        if matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning)
            && let Err(error) = CoreManager::global().go_back_to_sidecar().await
        {
            logging!(error, Type::Core, "no core without the service either: {error:#}");
        }
        is_there()
    }

    async fn turn_on(&self) -> bool {
        // The person may have chosen something else while the core was restarting.
        if !self.waits().await {
            return true;
        }
        let patch = IVerge {
            enable_tun_mode: Some(true),
            ..IVerge::default()
        };
        if let Err(error) = super::patch_verge(&patch, false).await {
            logging!(error, Type::Core, "failed to turn TUN mode back on: {error:#}");
            return false;
        }
        Handle::refresh_verge();
        let is_on = Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false);
        if is_on {
            Handle::notice(NoticeStatus::Info, "origami.vpnIsBack");
        }
        is_on
    }
}

/// Prevents recursive runtime disable writes.
static DISABLING_TUN: AtomicBool = AtomicBool::new(false);

/// The VPN was on, and the startup turned it off: said once a window can say it.
static TURNED_OFF_AT_START: AtomicBool = AtomicBool::new(false);

pub fn take_turned_off_at_start() -> bool {
    TURNED_OFF_AT_START.swap(false, Ordering::AcqRel)
}

static TUN_RECONCILE: LazyLock<CoalescingJob> = LazyLock::new(|| {
    AsyncHandler::start_driver(scheduled_task::coalescing(reconcile_tun_availability, || {
        logging!(error, Type::Core, "TUN reconciliation panicked");
    }))
});

pub(crate) fn request_tun_reconciliation() {
    // The internal disable can publish Run State as part of its own effects.
    if !DISABLING_TUN.load(Ordering::Acquire) {
        TUN_RECONCILE.request();
    }
}

/// Turn TUN off when startup confirms the Service is absent, so the Core can start on Sidecar.
///
/// Runs before the runtime config is generated.
pub async fn reconcile_startup_tun_availability() {
    // Read fresh state after prior config writes complete.
    let _config_write = Config::lock_config_write().await;
    let tun_enabled = Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false);
    if !RUN_STATE.state().startup_tun_should_be_disabled(tun_enabled) {
        return;
    }

    logging!(
        info,
        Type::Setup,
        "Service is not installed; turning TUN mode off so the Core can start on Sidecar"
    );
    // Write the preference only: a patch would reach update_config_checked, which with no Core to
    // reload starts one ahead of the rest of startup, and rolls the write back if that fails.
    TURNED_OFF_AT_START.store(true, Ordering::Release);
    if let Err(error) = Config::disable_tun_and_persist(true).await {
        logging!(error, Type::Setup, "failed to turn TUN mode off at startup: {error:#}");
    }
}

/// Disable TUN when the current settled Run State cannot support it.
pub async fn reconcile_tun_availability() {
    if DISABLING_TUN.load(Ordering::Acquire) {
        return;
    }

    // Re-read state and committed config after prior writes complete.
    let config_write = Config::lock_config_write().await;
    let state = RUN_STATE.state();

    // Startup uses the narrower path above, before a Core is running.
    if matches!(state.mode, RunningMode::NotRunning) {
        return;
    }

    // Legacy writers may still hold an uncommitted draft.
    let tun_enabled = Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false);
    if !state.tun_should_be_disabled(tun_enabled) {
        return;
    }

    // Suppress recursive requests while the config lock serializes writers.
    DISABLING_TUN.store(true, Ordering::Release);
    let _disabling_tun = DropGuard::new((), |()| {
        DISABLING_TUN.store(false, Ordering::Release);
    });

    logging!(
        info,
        Type::Core,
        "TUN mode cannot work in the current run state; turning it off"
    );
    let patch = IVerge {
        enable_tun_mode: Some(false),
        origami_tun_waits: Some(true),
        ..IVerge::default()
    };

    // Skip recursive reconciliation for this internal patch.
    match super::apply_verge_patch_locked(&config_write, &patch, false).await {
        Ok(()) => Handle::notice(NoticeStatus::TunModeAutoDisabled, ""),
        Err(error) => {
            logging!(error, Type::Core, "failed to turn TUN mode off: {error:#}");
            Handle::notice(NoticeStatus::TunModeAutoDisableFailed, "");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_REFUSALS, TunReturn, watch_for_service};
    use parking_lot::Mutex;
    use std::time::Duration;
    use tokio::time::{Instant, timeout};

    /// `fails`: how many times in a row the core does not start with the service.
    struct Fake {
        started: Instant,
        service_from: Duration,
        state: Mutex<State>,
    }

    struct State {
        waits: bool,
        fails: u32,
        restarts: Vec<Duration>,
    }

    impl Fake {
        fn new(waits: bool, service_from: u64, fails: u32) -> Self {
            Self {
                started: Instant::now(),
                service_from: Duration::from_secs(service_from),
                state: Mutex::new(State {
                    waits,
                    fails,
                    restarts: Vec::new(),
                }),
            }
        }

        fn restarts(&self) -> Vec<Duration> {
            self.state.lock().restarts.clone()
        }

        async fn watch_for(&self, minutes: u64) {
            let _ = timeout(Duration::from_secs(minutes * 60), watch_for_service(self)).await;
        }
    }

    impl TunReturn for Fake {
        async fn waits(&self) -> bool {
            self.state.lock().waits
        }

        async fn is_service_back(&self) -> bool {
            self.started.elapsed() >= self.service_from
        }

        async fn run_by_service(&self) -> bool {
            let mut state = self.state.lock();
            state.restarts.push(self.started.elapsed());
            state.fails = state.fails.saturating_sub(1);
            state.fails == 0
        }

        async fn turn_on(&self) -> bool {
            self.state.lock().waits = false;
            true
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_vpn_comes_back_soon_after_its_service() {
        let app = Fake::new(true, 60, 0);
        app.watch_for(10).await;
        assert!(!app.waits().await, "the VPN stayed off");
        let restarts = app.restarts();
        assert_eq!(restarts.len(), 1);
        assert!(restarts[0] <= Duration::from_secs(75), "{restarts:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_vpn_the_person_turned_off_stays_off() {
        let app = Fake::new(false, 0, 0);
        app.watch_for(60).await;
        assert!(app.restarts().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_service_that_will_not_start_the_core_is_left_alone() {
        let app = Fake::new(true, 0, u32::MAX);
        app.watch_for(60).await;
        let restarts = app.restarts();
        assert_eq!(restarts.len(), MAX_REFUSALS as usize, "{restarts:?}");
    }
}
