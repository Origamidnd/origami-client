//! OrigamiVPN: keeps the VPN link working without the window.
//!
//! While the VPN is on this probes the link, tells the tray and the window what it found, and
//! recovers after a wake from sleep, a network change, and once shortly after start. It used to
//! live in the window, where a hidden window ran it on throttled timers and lightweight mode
//! stopped it altogether.

use std::{
    collections::HashSet,
    future::Future,
    net::Ipv4Addr,
    sync::atomic::{AtomicBool, AtomicU8, Ordering},
    time::{Duration, SystemTime},
};

use clash_verge_logging::{Type, logging};
use tokio::time::{self, Instant, MissedTickBehavior};

const TICK: Duration = Duration::from_secs(15);
// A tick that comes this late by the wall clock means the computer was asleep.
const SLEEP_GAP: Duration = Duration::from_secs(60);
// Let Wi-Fi and the adapter settle before checking.
const SETTLE: Duration = Duration::from_secs(5);
const MIN_INTERVAL: Duration = Duration::from_secs(30);
// One check soon after start: a core left over from an install over a running app, or one that
// came up dead (VM 18.11, 1-2 minutes without internet), passes no traffic until it is restarted.
const STARTUP_CHECK: Duration = Duration::from_secs(15);
// While the VPN is on the link is probed all the time; a failed probe is repeated soon, and only
// the second failure in a row changes what the app says.
const LINK_PROBE: Duration = Duration::from_secs(30);
const LINK_CONFIRM: Duration = Duration::from_secs(10);
const LINK_FAILS: u32 = 2;
// Failed system name lookups in a row, with the core fine, before saying another VPN is in the way.
const DNS_FAILS: u32 = 2;
const SYSTEM_DNS_HOSTS: [&str; 2] = ["www.gstatic.com", "cp.cloudflare.com"];
const SYSTEM_DNS_DEADLINE: Duration = Duration::from_secs(4);
// Restarting the core recreates the network adapter, which cuts the UDP of a running game until
// the game is restarted, so it is the last resort. A silent core gets it at once. With the internet
// there and the VPN silent it waits a while and tries once: the server is most likely down, and
// restarting again and again only cuts whatever goes past the VPN. With no internet at all it would
// not help, so only a very long outage gets it, in case the core has hung in a way that looks like
// one. The pause then doubles after each attempt that fails.
const VPN_SILENT_RESTART: Duration = Duration::from_secs(5 * 60);
const NO_INTERNET_RESTART: Duration = Duration::from_secs(30 * 60);
const HANG_RETRY: Duration = Duration::from_secs(5 * 60);
const HANG_RETRY_MAX: Duration = Duration::from_secs(30 * 60);

// The core tries to open its TUN three times, 15 s apart, and then goes on without it (a wintun device
// left by a killed core, VM 15.12): its servers answer, while the computer's traffic goes past the
// VPN. This long without the TUN is a failure, and the core is restarted to get it.
const TUN_WAIT: Duration = Duration::from_secs(35);
// How often the core is asked about its TUN: while it is missing the window must not say "Protected".
const TUN_POLL: Duration = Duration::from_secs(2);
// A core this many looks silent in a row is gone, and its adapter with it. A restart takes less.
const TUN_SILENT_LOOKS: u32 = 3;
// How often the VPN switch is looked at, and how soon after switching on the link is checked.
const SWITCH_POLL: Duration = Duration::from_secs(2);
const FIRST_CHECK: Duration = Duration::from_secs(3);
// While "no internet" is shown.
const INTERNET_POLL: Duration = Duration::from_secs(4);
// A restart that did not happen (the settings were being written) is tried again, a few times.
const RESTART_RETRY: Duration = Duration::from_secs(20);
const RESTART_RETRIES: u32 = 3;
// How many other servers are asked before a restart for a silent one.
const OTHER_SERVERS: usize = 6;

const PROBE_URL: &str = "https://www.gstatic.com/generate_204";
// A subscription limited to Telegram (the grace period after it ends) passes nothing else, and for
// it the VPN works when Telegram does. Tried only after the first one failed.
// Asked together with Telegram: trouble with Google alone is not "only Telegram".
const NEUTRAL_URL: &str = "https://cp.cloudflare.com/generate_204";
const TELEGRAM_URL: &str = "https://api.telegram.org";
// Google for most of the world, Yandex for a network where Google is cut.
const DIRECT_URLS: [&str; 2] = [PROBE_URL, "https://ya.ru"];
const PROBE_TIMEOUT_MS: u32 = 6000;
const API_DEADLINE: Duration = Duration::from_secs(4);
// The request itself may hang when the core is frozen.
const PROBE_DEADLINE: Duration = Duration::from_millis(PROBE_TIMEOUT_MS as u64 + 3000);
// Anything slower counts as unreachable, as on the home screen.
const FAILED_DELAY_MS: u32 = 10_000;

/// What the last checks found while the VPN is on: traffic goes, the internet itself is gone, or
/// the internet is there but the VPN passes nothing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LinkState {
    #[default]
    Ok,
    NoInternet,
    Down,
    /// Another VPN or virtual adapter takes the core's own traffic back into the TUN.
    Conflict,
    /// The whole computer should go through the VPN, but the core has no TUN (yet): the traffic goes
    /// past it, whatever the servers answer.
    NoTun,
    /// The VPN passes Telegram and nothing else: what is left after a subscription ends.
    OnlyTelegram,
    /// The core runs on settings without a way through the VPN (the subscription could not be read):
    /// everything goes direct, and every check passes.
    NoServers,
    /// Another user of this computer has the core: there is one for all of them.
    Taken,
    /// The VPN was just switched on and nothing has passed through it yet.
    Checking,
}

impl LinkState {
    const fn to_u8(self) -> u8 {
        match self {
            Self::Ok => 0,
            Self::NoInternet => 1,
            Self::Down => 2,
            Self::Conflict => 3,
            Self::NoTun => 4,
            Self::OnlyTelegram => 5,
            Self::NoServers => 6,
            Self::Taken => 7,
            Self::Checking => 8,
        }
    }

    const fn from_u8(value: u8) -> Self {
        match value {
            1 => Self::NoInternet,
            2 => Self::Down,
            3 => Self::Conflict,
            4 => Self::NoTun,
            5 => Self::OnlyTelegram,
            6 => Self::NoServers,
            7 => Self::Taken,
            8 => Self::Checking,
            _ => Self::Ok,
        }
    }
}

// Nothing is known until the first check: "protected" is said only about what was looked at.
static STATE: AtomicU8 = AtomicU8::new(LinkState::Checking.to_u8());
// Not ready until the core has said so.
static TUN_READY: AtomicBool = AtomicBool::new(false);
static HAS_SERVERS: AtomicBool = AtomicBool::new(true);
static TAKEN: AtomicBool = AtomicBool::new(false);
// The switch is being turned on: a look at it now may still see the old setting.
static TUN_SWITCHING: AtomicBool = AtomicBool::new(false);

/// What to show for the link found by the checks and the state of the TUN. Kept apart from the
/// checks: they take long, wait and restart the core, and the TUN goes away in the middle of it.
const fn shown(link: LinkState, tun_ready: bool, has_servers: bool, taken: bool) -> LinkState {
    match link {
        _ if taken => LinkState::Taken,
        _ if !has_servers => LinkState::NoServers,
        LinkState::NoInternet => link,
        _ if tun_ready => link,
        _ => LinkState::NoTun,
    }
}

/// The state the tray and a newly opened window show.
pub fn current() -> LinkState {
    shown(
        LinkState::from_u8(STATE.load(Ordering::Relaxed)),
        TUN_READY.load(Ordering::Relaxed),
        HAS_SERVERS.load(Ordering::Relaxed),
        TAKEN.load(Ordering::Relaxed),
    )
}

/// What passes through the VPN.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reach {
    Everything,
    OnlyTelegram,
    Nothing,
}

impl Reach {
    const fn passes(self) -> bool {
        !matches!(self, Self::Nothing)
    }
}

/// Why a probe failed: the core does not answer, nothing goes even directly, or only the VPN fails.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    CoreSilent,
    NoInternet,
    VpnSilent,
    /// The core refuses its own traffic as a loop: another VPN or virtual adapter is in the way.
    Conflict,
}

// How far back the core log is read, and how many loop refusals there must be in it: one can be a
// single program that points at the proxy port itself.
const LOG_WINDOW: usize = 300;
const LOOPBACK_LINES: usize = 3;

/// Another VPN or virtual adapter (other Wintun drivers, phone link apps, VMware) can route the
/// core's own connections back into the TUN; mihomo then refuses them as a loop and every server
/// looks dead (CVR #8632, FlClash #3009).
pub(crate) fn loopback_conflict(logs: &[String]) -> bool {
    logs.iter()
        .rev()
        .take(LOG_WINDOW)
        .filter(|line| line.contains("reject loopback"))
        .count()
        >= LOOPBACK_LINES
}

// The core's own outbounds that do not leave through a server.
const PAST_THE_VPN: [&str; 4] = ["DIRECT", "REJECT", "REJECT-DROP", "PASS"];

/// The subscription's own outbounds that do not lead to a server: its template sends direct sites
/// through one with a name of its own.
pub(crate) fn direct_names(config: &serde_yaml_ng::Mapping) -> HashSet<String> {
    crate::enhance::origami_routes::outbounds(config)
        .filter(|(_, is_server)| !is_server)
        .map(|(name, _)| name.to_owned())
        .collect()
}

pub(crate) async fn direct_names_now() -> HashSet<String> {
    let runtime = crate::config::Config::runtime().await.latest_arc();
    runtime.config.as_ref().map_or_else(HashSet::new, direct_names)
}

/// The chain starts at the outbound the connection leaves through, then the groups that chose it.
pub(crate) fn through_vpn(chains: &[String], direct: &HashSet<String>) -> bool {
    chains
        .first()
        .is_some_and(|outbound| !PAST_THE_VPN.contains(&outbound.as_str()) && !direct.contains(outbound))
}

struct Group<'a> {
    name: &'a str,
    is_selector: bool,
    is_visible: bool,
    now: Option<&'a str>,
}

/// The group the home screen shows: the first visible selector, else the first visible group. With
/// "no VPN" chosen in it a check through it says nothing about the servers the other groups use, so
/// one that leads to a server is taken then.
fn group_to_check<'a>(groups: &[Group<'a>], direct: &HashSet<String>) -> Option<&'a str> {
    let leads_to_server = |group: &Group<'a>| {
        let mut outbound = group.now;
        // As many steps as there are groups: they may point at each other.
        for _ in groups {
            let next = groups.iter().find(|group| Some(group.name) == outbound);
            match next {
                Some(next) => outbound = next.now,
                None => break,
            }
        }
        outbound.is_some_and(|name| !PAST_THE_VPN.contains(&name) && !direct.contains(name))
    };
    let main = groups
        .iter()
        .find(|group| group.is_visible && group.is_selector)
        .or_else(|| groups.iter().find(|group| group.is_visible))?;
    if leads_to_server(main) {
        return Some(main.name);
    }
    // GLOBAL takes no traffic in the usual mode.
    let other = groups
        .iter()
        .find(|group| group.name != "GLOBAL" && leads_to_server(group));
    Some(other.unwrap_or(main).name)
}

/// Up to `count` of the names, from all over the list: it goes country by country.
fn spread<T>(names: Vec<T>, count: usize) -> Vec<T> {
    let step = names.len().div_ceil(count).max(1);
    names.into_iter().step_by(step).collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Outcome {
    Ok,
    /// The VPN was switched off in the middle of it.
    Off,
    Restarted,
    /// The core refused the restart.
    NotRestarted,
    NoInternet,
    Failed,
    Conflict,
}

impl Outcome {
    const fn state(self) -> LinkState {
        match self {
            Self::Ok | Self::Off | Self::Restarted => LinkState::Ok,
            Self::NoInternet => LinkState::NoInternet,
            Self::Failed | Self::NotRestarted => LinkState::Down,
            Self::Conflict => LinkState::Conflict,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Reason {
    Network,
    Startup,
    Hang,
}

impl Reason {
    const fn restarted_notice(self) -> &'static str {
        match self {
            Self::Network => "origami.recovery.restarted",
            Self::Startup => "origami.recovery.restartedStartup",
            Self::Hang => "origami.recovery.restartedHang",
        }
    }
}

/// Everything the watch needs from the outside, so tests can drive it.
pub(crate) trait Env: Send + Sync + 'static {
    fn connected(&self) -> impl Future<Output = bool> + Send;
    /// Through the group most traffic takes: the rules may send the probe's own site past the VPN.
    fn probe(&self) -> impl Future<Output = Reach> + Send;
    /// Servers other than the chosen one: when some answer, the core itself works.
    fn other_servers_answer(&self) -> impl Future<Output = bool> + Send;
    /// Names resolve the way programs resolve them, through the system. True outside "whole
    /// computer" mode: there programs do not depend on our TUN for names.
    fn system_dns(&self) -> impl Future<Output = bool> + Send;
    /// False: the whole computer should go through the VPN, but the core runs without its TUN.
    /// None: the core does not answer, which is the other checks' business.
    fn tun(&self) -> impl Future<Output = Option<bool>> + Send;
    fn set_tun_ready(&self, ready: bool) -> impl Future<Output = ()> + Send;
    /// False: the core's settings have no way through the VPN at all.
    fn has_servers(&self) -> impl Future<Output = bool> + Send;
    fn set_has_servers(&self, has: bool) -> impl Future<Output = ()> + Send;
    /// Another user of this computer has the core. Nothing here restarts it then: the other one's
    /// app would do the same, and both would lose their connections once a minute.
    fn taken(&self) -> impl Future<Output = bool> + Send;
    fn set_taken(&self, taken: bool) -> impl Future<Output = ()> + Send;
    fn diagnose(&self) -> impl Future<Output = Verdict> + Send;
    /// Something answers past the VPN.
    fn internet(&self) -> impl Future<Output = bool> + Send;
    fn flush_dns(&self) -> impl Future<Output = ()> + Send;
    /// Only the connections through the VPN: the ones past it work on, games among them.
    fn close_connections(&self) -> impl Future<Output = ()> + Send;
    /// False: the core was not restarted.
    fn restart_core(&self) -> impl Future<Output = bool> + Send;
    fn publish(&self, state: LinkState) -> impl Future<Output = ()> + Send;
    fn notice(&self, key: &'static str);
    fn wall(&self) -> SystemTime;
    /// The computer's own IPv4 addresses, without the VPN adapter, sorted.
    fn network(&self) -> Vec<Ipv4Addr>;
    /// The names of the adapters that hold these addresses, for the log.
    fn adapters(&self, _addresses: &[Ipv4Addr]) -> Vec<String> {
        Vec::new()
    }
}

/// After a wake from sleep or a network change, DNS answers and old connections may point at the
/// previous network. This drops the DNS cache, and if the link through the core fails two checks
/// and the internet is there, closes the connections through the VPN (the ones past it go on),
/// checks again and restarts the core once.
/// Without internet it leaves everything alone: when the internet is back a running game goes on
/// by itself. `force` restarts the core anyway. With `vpn_silent_retry` off a silent VPN (internet
/// and core fine) is left alone: the full try was already made for this stretch.
async fn recover<E: Env>(env: &E, force: bool, vpn_silent_retry: bool) -> Outcome {
    // Only the DNS cache: fake-ip addresses do not depend on the network, are kept across restarts
    // (store-fake-ip), and a program that remembered one could no longer reach it after a flush.
    env.flush_dns().await;
    if env.probe().await.passes() {
        return Outcome::Ok;
    }
    let verdict = env.diagnose().await;
    if verdict == Verdict::NoInternet && !force {
        return Outcome::NoInternet;
    }
    // A loop can be the core's own lost interface binding (a restart cures it) or another VPN's
    // adapter (it comes back at once). One full try per stretch, as for a silent VPN.
    if verdict == Verdict::Conflict && !force && !vpn_silent_retry {
        return Outcome::Conflict;
    }
    if verdict == Verdict::VpnSilent && !force && !vpn_silent_retry {
        return Outcome::Failed;
    }
    if verdict != Verdict::CoreSilent {
        // A lossy line or a network still settling fails a single probe now and then, and cutting
        // every connection for it is what breaks the games (NECSTEL, 18.11). Checked once more first,
        // as the regular check does.
        if !force {
            time::sleep(LINK_CONFIRM).await;
            if env.probe().await.passes() {
                logging!(
                    info,
                    Type::Core,
                    "link watch: the VPN passed the second check, nothing cut"
                );
                return Outcome::Ok;
            }
        }
        logging!(
            info,
            Type::Core,
            "link watch: the VPN failed twice ({verdict:?}), closing its connections"
        );
        if !env.connected().await {
            return Outcome::Off;
        }
        env.close_connections().await;
        time::sleep(SETTLE).await;
        if env.probe().await.passes() {
            return Outcome::Ok;
        }
        // Only the chosen server is dead: a restart would not help, and it cuts what goes past the VPN.
        if verdict == Verdict::VpnSilent && !force && env.other_servers_answer().await {
            logging!(
                info,
                Type::Core,
                "link watch: other servers answer, the core is not restarted"
            );
            return Outcome::Failed;
        }
    }
    restart(env).await
}

async fn restart<E: Env>(env: &E) -> Outcome {
    if look_if_taken(env).await {
        return Outcome::Failed;
    }
    // Asked again: the checks before this took up to a minute.
    if !env.connected().await {
        return Outcome::Off;
    }
    let restarted = env.restart_core().await;
    time::sleep(SETTLE).await;
    if env.probe().await.passes() {
        return if restarted { Outcome::Restarted } else { Outcome::Ok };
    }
    match env.diagnose().await {
        Verdict::NoInternet => Outcome::NoInternet,
        _ if !restarted => Outcome::NotRestarted,
        Verdict::Conflict => Outcome::Conflict,
        Verdict::CoreSilent | Verdict::VpnSilent => Outcome::Failed,
    }
}

#[derive(Clone, Copy, Debug)]
struct Pending {
    at: Instant,
    reason: Reason,
    force: bool,
    vpn_silent_retry: bool,
}

/// The decisions, apart from the waiting and the calls.
#[derive(Debug)]
struct Planner {
    state: LinkState,
    last_run: Option<Instant>,
    fails: u32,
    hang_retry: Duration,
    next_hang_run: Option<Instant>,
    no_internet_since: Option<Instant>,
    vpn_silent_since: Option<Instant>,
    // One restart per stretch of a silent VPN; the link working again starts a new stretch.
    vpn_silent_restarted: bool,
    // Restarts in a row that the core refused.
    not_restarted: u32,
}

impl Planner {
    const fn new() -> Self {
        Self {
            state: LinkState::Checking,
            last_run: None,
            fails: 0,
            hang_retry: HANG_RETRY,
            next_hang_run: None,
            no_internet_since: None,
            vpn_silent_since: None,
            vpn_silent_restarted: false,
            not_restarted: 0,
        }
    }

    /// The core reaches its servers: whatever failed before is over, even if names do not resolve.
    const fn servers_reached(&mut self) {
        self.fails = 0;
        self.hang_retry = HANG_RETRY;
        self.next_hang_run = None;
        self.no_internet_since = None;
        self.vpn_silent_since = None;
        self.vpn_silent_restarted = false;
        self.not_restarted = 0;
    }

    /// Returns the new state when it changed.
    fn report(&mut self, state: LinkState) -> Option<LinkState> {
        if state == LinkState::Ok {
            self.servers_reached();
        }
        if state == self.state {
            return None;
        }
        self.state = state;
        Some(state)
    }

    // Decided now: the dead-server path marks the stretch right after scheduling its try.
    fn schedule(&self, reason: Reason, force: bool, now: Instant) -> Pending {
        Pending {
            at: now + SETTLE,
            reason,
            force,
            vpn_silent_retry: !self.vpn_silent_restarted,
        }
    }

    /// The moment to wait for when the last run was too recent.
    fn too_early(&mut self, now: Instant) -> Option<Instant> {
        let allowed = self.last_run.map(|last| last + MIN_INTERVAL);
        if allowed.is_some_and(|allowed| now < allowed) {
            return allowed;
        }
        self.last_run = Some(now);
        None
    }

    /// The same try once more after a restart that did not happen.
    fn once_more(&mut self, pending: Pending, now: Instant) -> Option<Pending> {
        self.not_restarted += 1;
        (self.not_restarted <= RESTART_RETRIES).then_some(Pending {
            at: now + RESTART_RETRY,
            ..pending
        })
    }

    const fn after_run(&mut self, outcome: Outcome) -> LinkState {
        // A full try that did not help: wake, network and start checks leave this stretch alone.
        if matches!(outcome, Outcome::Failed | Outcome::Conflict) {
            self.vpn_silent_restarted = true;
        }
        outcome.state()
    }

    /// True when this failure is confirmed and needs a diagnosis.
    const fn failed_probe(&mut self) -> bool {
        self.fails += 1;
        self.fails >= LINK_FAILS
    }

    fn try_hang_restart(&mut self, force: bool, now: Instant) -> Option<Pending> {
        if self.next_hang_run.is_some_and(|next| now < next) {
            return None;
        }
        self.next_hang_run = Some(now + self.hang_retry);
        self.hang_retry = (self.hang_retry * 2).min(HANG_RETRY_MAX);
        Some(self.schedule(Reason::Hang, force, now))
    }

    fn after_verdict(&mut self, verdict: Verdict, now: Instant) -> (LinkState, Option<Pending>) {
        match verdict {
            Verdict::NoInternet => {
                self.vpn_silent_since = None;
                let since = *self.no_internet_since.get_or_insert(now);
                let restart = if now.saturating_duration_since(since) >= NO_INTERNET_RESTART {
                    self.try_hang_restart(true, now)
                } else {
                    None
                };
                (LinkState::NoInternet, restart)
            }
            Verdict::CoreSilent => {
                self.no_internet_since = None;
                (LinkState::Down, self.try_hang_restart(false, now))
            }
            Verdict::Conflict => {
                self.no_internet_since = None;
                self.vpn_silent_since = None;
                let restart = if self.vpn_silent_restarted {
                    None
                } else {
                    self.try_hang_restart(false, now)
                };
                self.vpn_silent_restarted |= restart.is_some();
                // Until the restart had its say, it is an ordinary silent VPN: a loop it cures is
                // never shown as another VPN.
                let state = if restart.is_some() {
                    LinkState::Down
                } else {
                    LinkState::Conflict
                };
                (state, restart)
            }
            Verdict::VpnSilent => {
                self.no_internet_since = None;
                // Counted from here, so the VPN gets its time to come back after the internet does.
                let since = *self.vpn_silent_since.get_or_insert(now);
                let mut restart = None;
                if !self.vpn_silent_restarted && now.saturating_duration_since(since) >= VPN_SILENT_RESTART {
                    restart = self.try_hang_restart(false, now);
                    self.vpn_silent_restarted = restart.is_some();
                }
                (LinkState::Down, restart)
            }
        }
    }
}

/// What passes. The other addresses are tried only when the first fails, so a working link costs one
/// check, and at once, so a dead one is not found out any later.
async fn reach<F, Fut>(check: F) -> Reach
where
    F: Fn(&'static str) -> Fut,
    Fut: Future<Output = bool>,
{
    if check(PROBE_URL).await {
        return Reach::Everything;
    }
    match tokio::join!(check(NEUTRAL_URL), check(TELEGRAM_URL)) {
        (true, _) => Reach::Everything,
        (false, true) => Reach::OnlyTelegram,
        (false, false) => Reach::Nothing,
    }
}

async fn until(at: Option<Instant>) {
    match at {
        Some(at) => time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

#[derive(Debug, Default)]
struct TunWatch {
    missing_since: Option<Instant>,
    next_restart: Option<Instant>,
    pause: Option<Duration>,
    restarted: bool,
}

struct Watch<E> {
    env: E,
    planner: Planner,
    tun: TunWatch,
    dns_fails: u32,
    // Checks in a row that only Telegram passed.
    only_telegram: u32,
    was_connected: bool,
    // The next check comes right after switching on.
    just_connected: bool,
    // A quick look after the start, before the full check: it can only bring good news.
    first_look: Option<Instant>,
    pending: Option<Pending>,
    confirm: Option<Instant>,
    last_wall: SystemTime,
    network: Vec<Ipv4Addr>,
}

impl<E: Env> Watch<E> {
    async fn report(&mut self, state: LinkState) {
        if let Some(changed) = self.planner.report(state) {
            self.env.publish(changed).await;
        }
    }

    fn on_tick(&mut self) {
        let wall = self.env.wall();
        let slept = wall.duration_since(self.last_wall).is_ok_and(|gap| gap > SLEEP_GAP);
        self.last_wall = wall;
        // Like the browser's "online": an address that appeared, not one that went away. An adapter
        // that blinks (a virtual one, a second link) would otherwise send a check each time.
        let network = self.env.network();
        let added: Vec<Ipv4Addr> = network
            .iter()
            .copied()
            .filter(|address| !self.network.contains(address))
            .collect();
        self.network = network;
        if slept {
            logging!(info, Type::Core, "link watch: the computer woke from sleep");
        }
        if !added.is_empty() {
            let adapters = self.env.adapters(&added);
            logging!(
                info,
                Type::Core,
                "link watch: {} new address(es) on {:?}",
                added.len(),
                adapters
            );
        }
        if slept || !added.is_empty() {
            self.pending = Some(self.planner.schedule(Reason::Network, false, Instant::now()));
        }
    }

    /// The core reaches its servers, but programs may still be cut off: another VPN's TUN that took
    /// the default route breaks name lookups for them (Happ on Windows, 18.11). None while a first
    /// failed lookup waits for the next one: the state stays as it was.
    async fn servers_reached(&mut self) -> Option<LinkState> {
        self.planner.servers_reached();
        if !self.tun_is_up().await {
            self.dns_fails = 0;
            // The servers are fine; the missing TUN is shown by watch_tun.
            return Some(LinkState::Ok);
        }
        if self.env.system_dns().await {
            self.dns_fails = 0;
            return Some(if self.only_telegram >= LINK_FAILS {
                LinkState::OnlyTelegram
            } else {
                LinkState::Ok
            });
        }
        self.dns_fails += 1;
        if self.dns_fails < DNS_FAILS {
            return None;
        }
        logging!(warn, Type::Core, "link watch: the core works, system name lookups fail");
        Some(LinkState::Conflict)
    }

    /// False when the whole computer should go through the VPN and the core has no TUN for it. Then the
    /// core is restarted, with a growing pause between the tries.
    async fn tun_is_up(&mut self) -> bool {
        let now = Instant::now();
        // Without servers the settings have no TUN either, and a restart brings neither.
        if !self.env.has_servers().await {
            self.tun = TunWatch::default();
            return true;
        }
        if self.env.tun().await != Some(false) {
            if self.tun.restarted {
                self.env.notice(Reason::Startup.restarted_notice());
            }
            self.tun = TunWatch::default();
            return true;
        }
        self.confirm = Some(now + LINK_CONFIRM);
        let since = *self.tun.missing_since.get_or_insert(now);
        if now.saturating_duration_since(since) < TUN_WAIT {
            return true;
        }
        if self.tun.next_restart.is_none_or(|next| now >= next) {
            logging!(
                warn,
                Type::Core,
                "link watch: the core runs without its TUN, restarting it"
            );
            if self.env.restart_core().await {
                let pause = self.tun.pause.unwrap_or(HANG_RETRY);
                self.tun.next_restart = Some(now + pause);
                self.tun.pause = Some((pause * 2).min(HANG_RETRY_MAX));
                self.tun.restarted = true;
            } else {
                self.tun.next_restart = Some(now + RESTART_RETRY);
            }
        }
        false
    }

    /// The next connection starts from "checking", from its very first moment.
    async fn switched_off(&mut self) {
        self.planner.servers_reached();
        self.confirm = None;
        self.just_connected = false;
        self.dns_fails = 0;
        self.only_telegram = 0;
        self.tun = TunWatch::default();
        self.report(LinkState::Checking).await;
    }

    async fn look_early(&mut self) {
        self.first_look = None;
        if self.pending.is_none() || self.planner.state != LinkState::Checking || !self.env.connected().await {
            return;
        }
        if self.env.probe().await == Reach::Everything {
            self.report(LinkState::Ok).await;
        } else {
            self.first_look = Some(Instant::now() + FIRST_CHECK);
        }
    }

    /// What was found before the VPN was switched off or on says nothing about it now.
    async fn look_at_the_switch(&mut self) {
        let connected = self.env.connected().await;
        match (std::mem::replace(&mut self.was_connected, connected), connected) {
            (true, false) => self.switched_off().await,
            (false, true) => {
                self.just_connected = true;
                self.confirm = Some(Instant::now() + FIRST_CHECK);
                self.report(LinkState::Checking).await;
            }
            _ => {}
        }
    }

    async fn check_link(&mut self) {
        self.confirm = None;
        let just_connected = std::mem::take(&mut self.just_connected);
        if !self.env.connected().await {
            self.switched_off().await;
            return;
        }
        let reach = self.env.probe().await;
        self.only_telegram = if reach == Reach::OnlyTelegram {
            self.only_telegram + 1
        } else {
            0
        };
        // Asked only when something is wrong, and shown until the core is back.
        if reach.passes() {
            self.env.set_taken(false).await;
        } else if look_if_taken(&self.env).await {
            self.dns_fails = 0;
            self.tun = TunWatch::default();
            return;
        }
        if reach.passes() {
            if self.only_telegram == 1 {
                self.confirm = Some(Instant::now() + LINK_CONFIRM);
            }
            // The system may still be taking up the new DNS: a failed lookup now is no sign of another VPN.
            if just_connected {
                self.planner.servers_reached();
                if reach == Reach::Everything {
                    self.report(LinkState::Ok).await;
                }
                return;
            }
            if let Some(state) = self.servers_reached().await {
                self.report(state).await;
            }
            return;
        }
        self.dns_fails = 0;
        if !self.planner.failed_probe() {
            logging!(
                info,
                Type::Core,
                "link watch: a check through the VPN failed, again in 10 s"
            );
            self.confirm = Some(Instant::now() + LINK_CONFIRM);
            return;
        }
        let verdict = self.env.diagnose().await;
        // Once per stretch: in a long outage this would come every 30 s.
        if self.planner.fails == LINK_FAILS {
            logging!(
                info,
                Type::Core,
                "link watch: two checks through the VPN failed: {verdict:?}"
            );
        }
        let (state, restart) = self.planner.after_verdict(verdict, Instant::now());
        self.report(state).await;
        if restart.is_some() {
            self.pending = restart;
        }
    }

    async fn run_pending(&mut self, pending: Pending) {
        if !self.env.connected().await {
            return;
        }
        if let Some(at) = self.planner.too_early(Instant::now()) {
            self.pending = Some(Pending { at, ..pending });
            return;
        }
        let outcome = recover(&self.env, pending.force, pending.vpn_silent_retry).await;
        logging!(
            info,
            Type::Core,
            "link watch: {:?} check (force {}, retry {}) -> {outcome:?}",
            pending.reason,
            pending.force,
            pending.vpn_silent_retry
        );
        if outcome == Outcome::NotRestarted {
            self.pending = self.planner.once_more(pending, Instant::now());
        }
        if outcome == Outcome::Off {
            self.switched_off().await;
            return;
        }
        let state = self.planner.after_run(outcome);
        // A passed probe here is not the whole answer either: names may still fail for programs.
        let state = if state == LinkState::Ok {
            self.servers_reached().await
        } else {
            Some(state)
        };
        if let Some(state) = state {
            self.report(state).await;
        }
        if outcome == Outcome::Restarted {
            self.env.notice(pending.reason.restarted_notice());
        }
    }

    async fn run(mut self) {
        let start = Instant::now();
        let mut tick = time::interval_at(start + TICK, TICK);
        tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut probe = time::interval_at(start + LINK_PROBE, LINK_PROBE);
        probe.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut switch = time::interval_at(start + SWITCH_POLL, SWITCH_POLL);
        switch.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut internet = time::interval_at(start + INTERNET_POLL, INTERNET_POLL);
        internet.set_missed_tick_behavior(MissedTickBehavior::Delay);
        self.pending = Some(Pending {
            at: start + STARTUP_CHECK + SETTLE,
            reason: Reason::Startup,
            force: false,
            vpn_silent_retry: true,
        });
        self.first_look = Some(start + FIRST_CHECK);
        loop {
            let first_look_at = self.first_look;
            let pending_at = self.pending.map(|pending| pending.at);
            let confirm_at = self.confirm;
            // After a wake every timer fires at once. The clock gap is checked before any work, since
            // the work moves the baseline and a probe that ran first would hide the sleep.
            tokio::select! {
                _ = tick.tick() => {
                    self.on_tick();
                    // The sooner a lost TUN or a dead core is seen, the less goes past the VPN.
                    if self.confirm.is_none()
                        && self.env.connected().await
                        && self.env.tun().await != Some(true)
                    {
                        self.confirm = Some(Instant::now());
                    }
                    continue;
                }
                _ = switch.tick() => {
                    self.look_at_the_switch().await;
                    continue;
                }
                _ = internet.tick(), if self.planner.state == LinkState::NoInternet => {
                    if !self.env.internet().await {
                        continue;
                    }
                    self.on_tick();
                    self.check_link().await;
                }
                _ = probe.tick() => {
                    self.on_tick();
                    self.check_link().await;
                }
                () = until(first_look_at) => {
                    self.look_early().await;
                    continue;
                }
                () = until(confirm_at) => {
                    self.on_tick();
                    self.check_link().await;
                }
                () = until(pending_at) => {
                    let due = self.pending.take();
                    self.on_tick();
                    if let Some(due) = due {
                        self.run_pending(due).await;
                    }
                }
            }
            // A long check is not a sleep.
            self.last_wall = self.env.wall();
        }
    }
}

pub(crate) async fn watch<E: Env>(env: E) {
    let last_wall = env.wall();
    let network = env.network();
    Watch {
        env,
        planner: Planner::new(),
        tun: TunWatch::default(),
        dns_fails: 0,
        only_telegram: 0,
        // The start has a check of its own.
        was_connected: true,
        just_connected: false,
        first_look: None,
        pending: None,
        confirm: None,
        last_wall,
        network,
    }
    .run()
    .await;
}

/// Keeps what is shown about the TUN true, apart from the checks and their waits.
async fn watch_tun<E: Env>(env: E) {
    let mut poll = time::interval(TUN_POLL);
    poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut silent = 0;
    loop {
        poll.tick().await;
        silent = if look_at_tun(&env).await { 0 } else { silent + 1 };
        if silent == TUN_SILENT_LOOKS {
            env.set_tun_ready(false).await;
        }
    }
}

async fn look_if_taken<E: Env>(env: &E) -> bool {
    let taken = env.taken().await;
    env.set_taken(taken).await;
    taken
}

/// The service said that the core changed hands: shown at once, not at the next check.
pub async fn look_who_has_the_core() {
    look_if_taken(&real::CoreEnv).await;
}

/// False when the core says nothing, as while it is being restarted: what was shown stays.
async fn look_at_tun<E: Env>(env: &E) -> bool {
    env.set_has_servers(env.has_servers().await).await;
    let ready = env.tun().await;
    if let Some(ready) = ready {
        env.set_tun_ready(ready).await;
    }
    ready.is_some()
}

/// The network adapter is asked for and works, so all programs go through the core.
pub async fn is_tun_up() -> bool {
    let is_wanted = crate::config::Config::verge()
        .await
        .latest_arc()
        .enable_tun_mode
        .unwrap_or(false);
    is_wanted && crate::core::runstate::RUN_STATE.state().tun_capable() && TUN_READY.load(Ordering::Relaxed)
}

/// The TUN is about to be switched on: nothing is protected until the core confirms it.
pub async fn tun_requested() {
    TUN_SWITCHING.store(true, Ordering::Release);
    real::CoreEnv.set_tun_ready(false).await;
}

/// The TUN switch was handled: shows what came of it without waiting for the next look.
pub async fn tun_switched() {
    TUN_SWITCHING.store(false, Ordering::Release);
    look_at_tun(&real::CoreEnv).await;
}

// How often a clock warning looks whether the person has set the time right.
const CLOCK_RECHECK: Duration = Duration::from_secs(30);

const AI_CORE_LOOK: Duration = Duration::from_secs(5);
/// Two silent looks in a row, then once a minute while the core will not come up.
const AI_CORE_RETRY_LOOKS: u32 = 12;

const fn is_ai_core_restart_due(silent_looks: u32) -> bool {
    silent_looks % AI_CORE_RETRY_LOOKS == 2
}

/// With "AI only through the VPN" the core is needed with the VPN off as well, and the checks above
/// look at it only while the VPN is on.
async fn watch_core_for_ai() {
    let env = real::CoreEnv;
    let mut look = time::interval(AI_CORE_LOOK);
    look.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut silent = 0;
    loop {
        look.tick().await;
        if !env.is_core_only_for_ai().await || env.core_answers().await {
            silent = 0;
            continue;
        }
        silent += 1;
        if is_ai_core_restart_due(silent) && !look_if_taken(&env).await {
            env.restart_core().await;
        }
    }
}

/// Started once the core is up.
pub fn start() {
    crate::process::AsyncHandler::spawn(watch_core_for_ai);
    crate::process::AsyncHandler::spawn(|| watch(real::CoreEnv));
    crate::process::AsyncHandler::spawn(|| watch_tun(real::CoreEnv));
    crate::core::net_journal::start();
    crate::process::AsyncHandler::spawn(|| async {
        let mut every = time::interval(CLOCK_RECHECK);
        every.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            crate::config::recheck_clock_skew();
        }
    });
}

mod real {
    use super::{
        API_DEADLINE, DIRECT_URLS, Env, FAILED_DELAY_MS, Group, HAS_SERVERS, LinkState, OTHER_SERVERS, Ordering,
        PROBE_DEADLINE, PROBE_TIMEOUT_MS, PROBE_URL, Reach, STATE, SYSTEM_DNS_DEADLINE, SYSTEM_DNS_HOSTS, TAKEN,
        TUN_READY, TUN_SWITCHING, Verdict, current, direct_names_now, group_to_check, loopback_conflict, reach, spread,
        through_vpn,
    };
    use crate::{
        config::Config,
        core::{CoreManager, ai_guard, handle::Handle, notify::NoticeStatus},
    };
    use clash_verge_logging::{Type, logging};
    use network_interface::{Addr, NetworkInterface, NetworkInterfaceConfig as _};
    use std::{net::Ipv4Addr, time::SystemTime};
    use tokio::time;

    pub(super) struct CoreEnv;

    static SHOWING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Two tasks write what is shown; the tray and the window hear only about a change.
    async fn show_after(update: impl FnOnce() + Send) {
        let _one_at_a_time = SHOWING.lock().await;
        let before = current();
        update();
        let state = current();
        if state == before {
            return;
        }
        logging!(info, Type::Core, "link watch: link is now {state:?}");
        crate::core::tray::show_link_state().await;
        Handle::notify_link_state(state);
    }

    async fn passes(proxy: &str, url: &str) -> bool {
        matches!(
            time::timeout(
                PROBE_DEADLINE,
                Handle::mihomo().delay_proxy_by_name(proxy, url, PROBE_TIMEOUT_MS)
            )
            .await,
            Ok(Ok(result)) if result.delay > 0
        )
    }

    async fn main_group() -> Option<String> {
        let view = crate::cmd::get_proxy_view().await.ok()?;
        let groups: Vec<Group> = view
            .groups
            .iter()
            .map(|group| Group {
                name: &group.name,
                is_selector: group.proxy_type == "Selector",
                is_visible: !group.hidden.unwrap_or(false),
                now: group.now.as_deref(),
            })
            .collect();
        group_to_check(&groups, &direct_names_now().await).map(str::to_owned)
    }

    // The VPN adapter's own range (Mihomo's default 198.18.0.1/30 lies in it): it comes and goes
    // with every core restart, which is not a network change.
    const fn is_vpn_adapter(address: Ipv4Addr) -> bool {
        let [a, b, ..] = address.octets();
        a == 198 && (b & 0xfe) == 18
    }

    impl CoreEnv {
        pub(super) async fn core_answers(&self) -> bool {
            matches!(
                time::timeout(API_DEADLINE, Handle::mihomo().get_version()).await,
                Ok(Ok(_))
            )
        }

        /// The VPN is off, and AI sites still go through the core.
        pub(super) async fn is_core_only_for_ai(&self) -> bool {
            !Handle::global().is_exiting()
                && ai_guard::is_on(&Config::verge().await.latest_arc())
                && !self.connected().await
        }
    }

    impl Env for CoreEnv {
        async fn connected(&self) -> bool {
            // Nothing to watch, and above all nothing to restart, while the app is closing.
            if Handle::global().is_exiting() {
                return false;
            }
            let verge = Config::verge().await.latest_arc();
            let tun = verge.enable_tun_mode.unwrap_or(false) && crate::core::runstate::RUN_STATE.state().tun_capable();
            tun || verge.enable_system_proxy.unwrap_or(false)
        }

        async fn probe(&self) -> Reach {
            match main_group().await {
                Some(group) => reach(|url| passes(&group, url)).await,
                None => {
                    reach(|url| async move {
                        matches!(
                            crate::feat::test_delay(url.into()).await,
                            Ok(delay) if delay > 0 && delay < FAILED_DELAY_MS
                        )
                    })
                    .await
                }
            }
        }

        async fn other_servers_answer(&self) -> bool {
            let servers: Vec<String> = {
                let runtime = Config::runtime().await.latest_arc();
                runtime.config.as_ref().map_or_else(Vec::new, |config| {
                    crate::enhance::origami_routes::outbounds(config)
                        .filter(|(_, is_server)| *is_server)
                        .map(|(name, _)| name.to_owned())
                        .collect()
                })
            };
            let servers = spread(servers, OTHER_SERVERS);
            futures::future::join_all(servers.iter().map(|name| passes(name, PROBE_URL)))
                .await
                .contains(&true)
        }

        async fn tun(&self) -> Option<bool> {
            if TUN_SWITCHING.load(Ordering::Acquire) {
                return None;
            }
            let verge = Config::verge().await.latest_arc();
            let wanted =
                verge.enable_tun_mode.unwrap_or(false) && crate::core::runstate::RUN_STATE.state().tun_capable();
            if !wanted {
                return Some(true);
            }
            // The core reports the TUN as off until it has one, and once it gave up on it.
            match time::timeout(API_DEADLINE, Handle::mihomo().get_base_config()).await {
                Ok(Ok(config)) => {
                    Some(config.tun.enable && !crate::core::tun_release::was_taken_away(&config.tun.device))
                }
                _ => None,
            }
        }

        async fn set_tun_ready(&self, ready: bool) {
            show_after(|| TUN_READY.store(ready, Ordering::Relaxed)).await;
        }

        async fn has_servers(&self) -> bool {
            let runtime = Config::runtime().await.data_arc();
            // Not built yet says nothing about it.
            runtime.config.as_ref().is_none_or(crate::config::coverage::can_protect)
        }

        async fn set_has_servers(&self, has: bool) {
            show_after(|| HAS_SERVERS.store(has, Ordering::Relaxed)).await;
        }

        async fn taken(&self) -> bool {
            crate::core::service::is_core_taken().await
        }

        async fn set_taken(&self, taken: bool) {
            show_after(|| TAKEN.store(taken, Ordering::Relaxed)).await;
        }

        async fn system_dns(&self) -> bool {
            let verge = Config::verge().await.latest_arc();
            let tun = verge.enable_tun_mode.unwrap_or(false) && crate::core::runstate::RUN_STATE.state().tun_capable();
            if !tun {
                return true;
            }
            // Only where the system's lookups must go through our TUN: Windows with strict-route
            // blocks port 53 past it. Elsewhere (Linux resolved, strict-route off) the system may ask
            // the router's DNS directly, and the answer would say nothing about another VPN.
            if !cfg!(target_os = "windows") {
                return true;
            }
            let strict = Config::clash()
                .await
                .latest_arc()
                .0
                .get("tun")
                .and_then(|tun| tun.get("strict-route"))
                .and_then(serde_yaml_ng::Value::as_bool)
                .unwrap_or(false);
            if !strict {
                return true;
            }
            // Through getaddrinfo, as any program: with our TUN in charge the answer comes from the
            // core at once (fake-ip). Two names, so one blocked or slow name does not decide.
            for host in SYSTEM_DNS_HOSTS {
                if let Ok(Ok(addrs)) = time::timeout(SYSTEM_DNS_DEADLINE, tokio::net::lookup_host((host, 443u16))).await
                    && addrs.count() > 0
                {
                    return true;
                }
            }
            false
        }

        async fn diagnose(&self) -> Verdict {
            if !self.core_answers().await {
                return Verdict::CoreSilent;
            }
            // Before the direct check: in a loop the core's direct connections fail too, and that
            // would read as "no internet".
            let logs = CoreManager::global().get_clash_logs().await.unwrap_or_default();
            if loopback_conflict(&logs) {
                return Verdict::Conflict;
            }
            if self.internet().await {
                Verdict::VpnSilent
            } else {
                Verdict::NoInternet
            }
        }

        async fn internet(&self) -> bool {
            futures::future::join_all(DIRECT_URLS.iter().map(|url| passes("DIRECT", url)))
                .await
                .contains(&true)
        }

        async fn flush_dns(&self) {
            let _ = time::timeout(API_DEADLINE, Handle::mihomo().flush_dns()).await;
        }

        async fn close_connections(&self) {
            let mihomo = Handle::mihomo();
            let connections = match time::timeout(API_DEADLINE, mihomo.get_connections()).await {
                Ok(Ok(connections)) => connections.connections.unwrap_or_default(),
                _ => {
                    logging!(
                        warn,
                        Type::Core,
                        "link watch: could not read the connections, none closed"
                    );
                    return;
                }
            };
            let direct = direct_names_now().await;
            let through: Vec<&str> = connections
                .iter()
                .filter(|connection| through_vpn(&connection.chains, &direct))
                .map(|connection| connection.id.as_str())
                .collect();
            let _ = time::timeout(
                API_DEADLINE,
                futures::future::join_all(through.iter().map(|id| mihomo.close_connection(id))),
            )
            .await;
            logging!(
                info,
                Type::Core,
                "link watch: closed {} connections through the VPN, kept {} past it",
                through.len(),
                connections.len() - through.len()
            );
        }

        async fn restart_core(&self) -> bool {
            logging!(info, Type::Core, "link watch: restarting the core");
            match CoreManager::global().restart_core().await {
                Ok(()) => {
                    Handle::refresh_clash();
                    true
                }
                Err(error) => {
                    logging!(warn, Type::Core, "link watch: core restart failed: {error:#}");
                    false
                }
            }
        }

        async fn publish(&self, state: LinkState) {
            show_after(|| STATE.store(state.to_u8(), Ordering::Relaxed)).await;
        }

        fn notice(&self, key: &'static str) {
            Handle::notice(NoticeStatus::Info, key);
        }

        fn wall(&self) -> SystemTime {
            SystemTime::now()
        }

        fn network(&self) -> Vec<Ipv4Addr> {
            let mut addresses: Vec<Ipv4Addr> = NetworkInterface::show()
                .unwrap_or_default()
                .into_iter()
                .flat_map(|interface| interface.addr)
                .filter_map(|addr| match addr {
                    Addr::V4(v4) => Some(v4.ip),
                    Addr::V6(_) => None,
                })
                .filter(|ip| !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified() && !is_vpn_adapter(*ip))
                .collect();
            addresses.sort_unstable();
            addresses.dedup();
            addresses
        }

        fn adapters(&self, addresses: &[Ipv4Addr]) -> Vec<String> {
            let mut names: Vec<String> = NetworkInterface::show()
                .unwrap_or_default()
                .into_iter()
                .filter(|interface| {
                    interface
                        .addr
                        .iter()
                        .any(|addr| matches!(addr, Addr::V4(v4) if addresses.contains(&v4.ip)))
                })
                .map(|interface| interface.name)
                .collect();
            names.dedup();
            names
        }
    }

    #[cfg(test)]
    mod tests {
        use super::is_vpn_adapter;
        use std::net::Ipv4Addr;

        #[test]
        fn the_vpn_adapter_range_is_not_the_network() {
            assert!(is_vpn_adapter(Ipv4Addr::new(198, 18, 0, 1)));
            assert!(is_vpn_adapter(Ipv4Addr::new(198, 19, 255, 254)));
            assert!(!is_vpn_adapter(Ipv4Addr::new(198, 20, 0, 1)));
            assert!(!is_vpn_adapter(Ipv4Addr::new(192, 168, 1, 5)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use parking_lot::Mutex;
    use std::sync::Arc;

    const MIN: Duration = Duration::from_secs(60);

    // What answers right now: the VPN through the group, the internet through DIRECT, and the core.
    #[derive(Debug)]
    struct Net {
        vpn: bool,
        internet: bool,
        core: bool,
        conflict: bool,
        restart_clears_conflict: bool,
        system_dns: bool,
        tun_missing: bool,
        restart_fixes_tun: bool,
        connected: bool,
        // A restart brings these back.
        restart_fixes_vpn: bool,
        restart_fixes_core: bool,
        wall_offset: Duration,
        network: Vec<Ipv4Addr>,
        // The next probes that fail anyway, as on a lossy line.
        failing_probes: u32,
        only_telegram: bool,
        // The next restarts that the core refuses.
        refused_restarts: u32,
        // Servers other than the chosen one.
        others: bool,
        no_servers: bool,
    }

    #[derive(Debug, Default)]
    struct Calls {
        probes: u32,
        flushes: u32,
        restarts: u32,
        closes: u32,
        tun_ready: Vec<bool>,
        has_servers: bool,
        published: Vec<LinkState>,
        notices: Vec<&'static str>,
    }

    #[derive(Clone)]
    struct Fake {
        net: Arc<Mutex<Net>>,
        calls: Arc<Mutex<Calls>>,
        base: SystemTime,
        start: Instant,
    }

    impl Fake {
        fn new() -> Self {
            Self {
                net: Arc::new(Mutex::new(Net {
                    vpn: true,
                    internet: true,
                    core: true,
                    conflict: false,
                    restart_clears_conflict: false,
                    system_dns: true,
                    tun_missing: false,
                    restart_fixes_tun: false,
                    connected: true,
                    restart_fixes_vpn: false,
                    restart_fixes_core: false,
                    wall_offset: Duration::ZERO,
                    network: vec![Ipv4Addr::new(192, 168, 1, 5)],
                    failing_probes: 0,
                    only_telegram: false,
                    refused_restarts: 0,
                    others: false,
                    no_servers: false,
                })),
                calls: Arc::new(Mutex::new(Calls::default())),
                base: SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000),
                start: Instant::now(),
            }
        }

        fn spawn(&self) -> tokio::task::JoinHandle<()> {
            tokio::spawn(watch(self.clone()))
        }

        fn restarts(&self) -> u32 {
            self.calls.lock().restarts
        }

        fn state(&self) -> LinkState {
            self.calls
                .lock()
                .published
                .last()
                .copied()
                .unwrap_or(LinkState::Checking)
        }

        /// What the window and the tray show.
        fn seen(&self) -> LinkState {
            let ready = self.calls.lock().tun_ready.last().copied().unwrap_or_default();
            shown(self.state(), ready, !self.net.lock().no_servers, false)
        }
    }

    impl Env for Fake {
        async fn connected(&self) -> bool {
            self.net.lock().connected
        }

        async fn probe(&self) -> Reach {
            self.calls.lock().probes += 1;
            let mut net = self.net.lock();
            if net.failing_probes > 0 {
                net.failing_probes -= 1;
                return Reach::Nothing;
            }
            if !(net.core && net.vpn && net.internet) {
                Reach::Nothing
            } else if net.only_telegram {
                Reach::OnlyTelegram
            } else {
                Reach::Everything
            }
        }

        async fn other_servers_answer(&self) -> bool {
            let net = self.net.lock();
            net.core && net.internet && net.others
        }

        async fn system_dns(&self) -> bool {
            self.net.lock().system_dns
        }

        async fn tun(&self) -> Option<bool> {
            let net = self.net.lock();
            net.core.then_some(!net.tun_missing)
        }

        async fn set_tun_ready(&self, ready: bool) {
            self.calls.lock().tun_ready.push(ready);
        }

        async fn has_servers(&self) -> bool {
            !self.net.lock().no_servers
        }

        async fn set_has_servers(&self, has: bool) {
            self.calls.lock().has_servers = has;
        }

        async fn taken(&self) -> bool {
            false
        }

        async fn set_taken(&self, _taken: bool) {}

        async fn diagnose(&self) -> Verdict {
            let net = self.net.lock();
            if !net.core {
                Verdict::CoreSilent
            } else if net.conflict {
                Verdict::Conflict
            } else if net.internet {
                Verdict::VpnSilent
            } else {
                Verdict::NoInternet
            }
        }

        async fn flush_dns(&self) {
            self.calls.lock().flushes += 1;
        }

        async fn close_connections(&self) {
            self.calls.lock().closes += 1;
        }

        async fn internet(&self) -> bool {
            let net = self.net.lock();
            net.core && net.internet
        }

        async fn restart_core(&self) -> bool {
            self.calls.lock().restarts += 1;
            let mut net = self.net.lock();
            if net.refused_restarts > 0 {
                net.refused_restarts -= 1;
                return false;
            }
            if net.restart_fixes_vpn {
                net.vpn = true;
            }
            if net.restart_fixes_core {
                net.core = true;
            }
            if net.restart_fixes_tun {
                net.tun_missing = false;
            }
            if net.restart_clears_conflict {
                net.conflict = false;
            }
            true
        }

        async fn publish(&self, state: LinkState) {
            self.calls.lock().published.push(state);
        }

        fn notice(&self, key: &'static str) {
            self.calls.lock().notices.push(key);
        }

        fn wall(&self) -> SystemTime {
            self.base + Instant::now().duration_since(self.start) + self.net.lock().wall_offset
        }

        fn network(&self) -> Vec<Ipv4Addr> {
            self.net.lock().network.clone()
        }
    }

    async fn advance(duration: Duration) {
        time::sleep(duration).await;
    }

    /// Both watches of the app, as `start` runs them.
    fn spawn_both(fake: &Fake) -> [tokio::task::JoinHandle<()>; 2] {
        [fake.spawn(), tokio::spawn(watch_tun(fake.clone()))]
    }

    /// Seconds until `done`, at most `limit`.
    async fn seconds_until(limit: u64, done: impl Fn() -> bool) -> u64 {
        for second in 0..limit {
            if done() {
                return second;
            }
            advance(Duration::from_secs(1)).await;
        }
        limit
    }

    /// The worst case over the moments between two checks at which the trouble can begin.
    async fn worst<F, Fut>(run: F) -> u64
    where
        F: Fn(Fake, Duration) -> Fut,
        Fut: Future<Output = u64>,
    {
        let mut worst = 0;
        for offset in 0..30 {
            let fake = Fake::new();
            let tasks = spawn_both(&fake);
            worst = worst.max(run(fake, Duration::from_secs(120 + offset)).await);
            tasks.iter().for_each(tokio::task::JoinHandle::abort);
        }
        worst
    }

    #[tokio::test(start_paused = true)]
    async fn a_dead_core_does_not_read_as_protected_for_long() {
        let worst = worst(|fake, begin| async move {
            advance(begin).await;
            assert_eq!(fake.seen(), LinkState::Ok);
            fake.net.lock().core = false;
            seconds_until(200, || fake.seen() != LinkState::Ok).await
        })
        .await;
        assert!(worst <= 10, "read as protected for {worst} s");
    }

    #[tokio::test(start_paused = true)]
    async fn a_core_that_hangs_right_after_a_check_is_still_restarted_soon() {
        let worst = worst(|fake, begin| async move {
            fake.net.lock().restart_fixes_core = true;
            advance(begin).await;
            fake.net.lock().network = vec![Ipv4Addr::new(10, 0, 0, 7)];
            let flushes = fake.calls.lock().flushes;
            seconds_until(60, || fake.calls.lock().flushes > flushes).await;
            fake.net.lock().core = false;
            seconds_until(1200, || fake.restarts() > 0).await
        })
        .await;
        assert!(worst <= 60, "waited {worst} s for the restart");
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_restart_is_tried_again_soon_and_not_announced() {
        let fake = Fake::new();
        let tasks = spawn_both(&fake);
        advance(Duration::from_secs(121)).await;
        {
            let mut net = fake.net.lock();
            net.core = false;
            net.refused_restarts = 1;
            net.restart_fixes_core = true;
        }
        seconds_until(MIN.as_secs(), || fake.restarts() == 1).await;
        assert_eq!(fake.restarts(), 1);
        assert!(fake.calls.lock().notices.is_empty());
        advance(Duration::from_secs(45)).await;
        assert_eq!(fake.restarts(), 2);
        assert_eq!(fake.seen(), LinkState::Ok);
        assert_eq!(fake.calls.lock().notices, vec!["origami.recovery.restartedHang"]);
        tasks.iter().for_each(tokio::task::JoinHandle::abort);
    }

    #[test]
    fn a_group_that_leads_past_the_vpn_is_not_the_one_to_check() {
        let group = |name, now| Group {
            name,
            is_selector: true,
            is_visible: true,
            now: Some(now),
        };
        let direct = HashSet::from(["Без VPN".to_owned()]);
        let check = |groups: &[Group<'static>]| group_to_check(groups, &direct);
        assert_eq!(check(&[group("Main", "Auto"), group("Auto", "FI")]), Some("Main"));
        assert_eq!(check(&[group("Main", "Без VPN"), group("AI", "FI")]), Some("AI"));
        assert_eq!(check(&[group("GLOBAL", "DIRECT"), group("AI", "FI")]), Some("AI"));
        // Everything past the VPN, on purpose, and groups that only point at each other.
        assert_eq!(check(&[group("Main", "DIRECT"), group("AI", "Main")]), Some("Main"));
        assert_eq!(check(&[group("A", "B"), group("B", "A")]), Some("A"));
        assert_eq!(check(&[]), None);
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_cut_after_the_vpn_was_switched_off() {
        // Off at any moment of a recovery that is under way.
        for off_after in 0..25 {
            let fake = Fake::new();
            let tasks = spawn_both(&fake);
            advance(Duration::from_secs(121)).await;
            {
                let mut net = fake.net.lock();
                net.vpn = false;
                net.network = vec![Ipv4Addr::new(10, 0, 0, 7)];
            }
            let flushes = fake.calls.lock().flushes;
            seconds_until(60, || fake.calls.lock().flushes > flushes).await;
            advance(Duration::from_secs(off_after)).await;
            fake.net.lock().connected = false;
            let cut = |fake: &Fake| {
                let calls = fake.calls.lock();
                (calls.closes, calls.restarts)
            };
            let before = cut(&fake);
            advance(MIN).await;
            assert_eq!(cut(&fake), before, "off {off_after} s after the recovery began");
            assert_eq!(fake.state(), LinkState::Checking);
            tasks.iter().for_each(tokio::task::JoinHandle::abort);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_returned_internet_is_noticed_soon() {
        let worst = worst(|fake, begin| async move {
            advance(MIN * 2).await;
            fake.net.lock().internet = false;
            advance(begin).await;
            assert_eq!(fake.seen(), LinkState::NoInternet);
            fake.net.lock().internet = true;
            seconds_until(200, || fake.seen() == LinkState::Ok).await
        })
        .await;
        assert!(worst <= 6, "\"no internet\" stayed for {worst} s");
    }

    #[tokio::test(start_paused = true)]
    async fn switching_off_and_on_clears_the_old_trouble() {
        let worst = worst(|fake, begin| async move {
            fake.net.lock().vpn = false;
            advance(begin).await;
            assert_eq!(fake.seen(), LinkState::Down);
            fake.net.lock().connected = false;
            advance(Duration::from_secs(5)).await;
            assert_eq!(fake.seen(), LinkState::Checking);
            {
                let mut net = fake.net.lock();
                net.connected = true;
                net.vpn = true;
            }
            advance(Duration::from_secs(3)).await;
            seconds_until(200, || fake.seen() == LinkState::Ok).await
        })
        .await;
        assert!(worst <= 5, "the old trouble stayed for {worst} s");
    }

    #[tokio::test(start_paused = true)]
    async fn a_dead_server_does_not_read_as_protected_after_switching_on() {
        let worst = worst(|fake, begin| async move {
            {
                let mut net = fake.net.lock();
                net.connected = false;
                net.vpn = false;
            }
            advance(begin).await;
            fake.net.lock().connected = true;
            seconds_until(200, || fake.seen() != LinkState::Ok).await
        })
        .await;
        assert_eq!(worst, 0, "read as protected for {worst} s");
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_reads_as_protected_before_the_first_check() {
        let fake = Fake::new();
        fake.net.lock().vpn = false;
        let tasks = spawn_both(&fake);
        for _ in 0..60 {
            assert_ne!(fake.seen(), LinkState::Ok);
            advance(Duration::from_secs(1)).await;
        }
        tasks.iter().for_each(tokio::task::JoinHandle::abort);
    }

    #[tokio::test(start_paused = true)]
    async fn a_vpn_on_at_the_start_reads_as_protected_soon() {
        let fake = Fake::new();
        let tasks = spawn_both(&fake);
        let waited = seconds_until(60, || fake.seen() == LinkState::Ok).await;
        assert!((3..=5).contains(&waited), "waited {waited} s");
        tasks.iter().for_each(tokio::task::JoinHandle::abort);
    }

    #[test]
    fn a_core_kept_for_ai_is_restarted_after_ten_seconds_then_once_a_minute() {
        let due: Vec<u32> = (0..30).filter(|looks| is_ai_core_restart_due(*looks)).collect();
        assert_eq!(due, [2, 14, 26]);
    }

    #[tokio::test(start_paused = true)]
    async fn checks_soon_after_start_and_restarts_a_core_that_came_up_dead() {
        // The core sometimes starts without passing traffic (VM 18.11); every second of that is a
        // dead internet for the person, so the first check comes early.
        let fake = Fake::new();
        {
            let mut net = fake.net.lock();
            net.vpn = false;
            net.restart_fixes_vpn = true;
        }
        let task = fake.spawn();
        advance(Duration::from_secs(10)).await;
        assert_eq!(fake.restarts(), 0);
        // Start check at 20 s, a second probe 10 s later, then the cut and the restart.
        advance(Duration::from_secs(35)).await;
        assert_eq!(fake.restarts(), 1);
        assert_eq!(fake.calls.lock().notices, vec!["origami.recovery.restartedStartup"]);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_core_that_gave_up_on_its_tun_is_restarted() {
        // The servers answer, so every probe passes, but the computer goes past the VPN.
        let fake = Fake::new();
        {
            let mut net = fake.net.lock();
            net.tun_missing = true;
            net.restart_fixes_tun = true;
        }
        let task = fake.spawn();
        advance(Duration::from_secs(50)).await;
        assert_eq!(fake.restarts(), 0, "the core may still be opening it");
        advance(Duration::from_secs(10)).await;
        assert_eq!(fake.restarts(), 1);
        advance(Duration::from_secs(40)).await;
        assert_eq!(fake.calls.lock().notices, vec!["origami.recovery.restartedStartup"]);
        advance(MIN * 30).await;
        assert_eq!(fake.restarts(), 1);
        task.abort();
    }

    #[test]
    fn a_missing_tun_never_reads_as_fine() {
        assert_eq!(shown(LinkState::Ok, true, true, false), LinkState::Ok);
        assert_eq!(shown(LinkState::Ok, false, true, false), LinkState::NoTun);
        // The servers are not the trouble then, and picking another one would not help.
        assert_eq!(shown(LinkState::Down, false, true, false), LinkState::NoTun);
        assert_eq!(shown(LinkState::NoInternet, false, true, false), LinkState::NoInternet);
    }

    #[tokio::test(start_paused = true)]
    async fn tells_within_seconds_that_the_tun_went_away_and_that_it_is_back() {
        let fake = Fake::new();
        let task = tokio::spawn(watch_tun(fake.clone()));
        advance(Duration::from_secs(1)).await;
        assert_eq!(fake.calls.lock().tun_ready.last(), Some(&true));
        fake.net.lock().tun_missing = true;
        advance(Duration::from_secs(3)).await;
        assert_eq!(fake.calls.lock().tun_ready.last(), Some(&false));
        // A core that is being restarted says nothing, and that is not "back".
        fake.net.lock().core = false;
        fake.net.lock().tun_missing = false;
        advance(Duration::from_secs(10)).await;
        assert_eq!(fake.calls.lock().tun_ready.last(), Some(&false));
        fake.net.lock().core = true;
        advance(Duration::from_secs(3)).await;
        assert_eq!(fake.calls.lock().tun_ready.last(), Some(&true));
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_tun_lost_while_running_gets_the_restart_within_a_minute() {
        // Until then the traffic goes past the VPN (VM 22.12: 88 seconds).
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(121)).await;
        {
            let mut net = fake.net.lock();
            net.tun_missing = true;
            net.restart_fixes_tun = true;
        }
        advance(MIN).await;
        assert_eq!(fake.restarts(), 1);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn says_when_only_telegram_passes_and_not_for_a_single_check() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().only_telegram = true;
        advance(Duration::from_secs(25)).await;
        assert_eq!(fake.state(), LinkState::Ok, "one check may be a lost packet");
        advance(MIN).await;
        assert_eq!(fake.state(), LinkState::OnlyTelegram);
        // A network change runs the other check: the answer is the same.
        fake.net.lock().network = vec![Ipv4Addr::new(10, 0, 0, 7)];
        advance(MIN * 2).await;
        assert_eq!(
            fake.calls.lock().published,
            vec![LinkState::Ok, LinkState::OnlyTelegram]
        );
        assert_eq!(fake.restarts(), 0);
        fake.net.lock().only_telegram = false;
        advance(Duration::from_secs(40)).await;
        assert_eq!(fake.state(), LinkState::Ok);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_dead_server_does_not_restart_the_core_while_others_answer() {
        // The core works then, and the restart would only cut what goes past the VPN.
        let fake = Fake::new();
        let task = fake.spawn();
        advance(MIN).await;
        {
            let mut net = fake.net.lock();
            net.vpn = false;
            net.others = true;
            net.wall_offset = MIN * 60;
        }
        advance(MIN * 30).await;
        assert_eq!(fake.restarts(), 0);
        assert_eq!(fake.state(), LinkState::Down);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_tun_that_never_comes_back_stays_shown_and_is_retried_with_growing_pauses() {
        let fake = Fake::new();
        fake.net.lock().tun_missing = true;
        let task = fake.spawn();
        advance(MIN * 5).await;
        assert_eq!(fake.restarts(), 1);
        advance(MIN * 20).await;
        assert_eq!(fake.restarts(), 3);
        // The servers are fine: the missing TUN is what watch_tun says.
        assert_eq!(fake.calls.lock().published, vec![LinkState::Ok]);
        assert!(fake.calls.lock().notices.is_empty());
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn both_watches_together_show_the_missing_tun_and_nothing_else() {
        let fake = Fake::new();
        {
            let mut net = fake.net.lock();
            net.tun_missing = true;
            net.restart_fixes_tun = true;
        }
        let tasks = [fake.spawn(), tokio::spawn(watch_tun(fake.clone()))];
        for _ in 0..90 {
            advance(Duration::from_secs(1)).await;
            let state = fake.state();
            let ready = fake.calls.lock().tun_ready.last().copied().unwrap_or(false);
            // "The VPN does not answer, pick a server" would be wrong at any moment of it.
            let expected = if ready { LinkState::Ok } else { LinkState::NoTun };
            assert_eq!(shown(state, ready, true, false), expected);
        }
        assert_eq!(fake.restarts(), 1);
        assert_eq!(fake.calls.lock().tun_ready.last(), Some(&true));
        tasks.iter().for_each(tokio::task::JoinHandle::abort);
    }

    #[tokio::test(start_paused = true)]
    async fn says_only_telegram_passes_soon_after_the_start_and_after_switching_on() {
        let fake = Fake::new();
        fake.net.lock().only_telegram = true;
        let task = fake.spawn();
        advance(Duration::from_secs(45)).await;
        assert_eq!(fake.state(), LinkState::OnlyTelegram);
        fake.net.lock().connected = false;
        advance(Duration::from_secs(47)).await;
        assert_eq!(fake.state(), LinkState::Checking);
        // Right after a regular check: the next one is 30 s away.
        fake.net.lock().connected = true;
        advance(Duration::from_secs(34)).await;
        assert_eq!(fake.state(), LinkState::OnlyTelegram);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_tun_that_comes_up_late_is_left_alone() {
        let fake = Fake::new();
        fake.net.lock().tun_missing = true;
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().tun_missing = false;
        advance(MIN * 5).await;
        assert_eq!(fake.restarts(), 0);
        assert_eq!(fake.calls.lock().published, vec![LinkState::Ok]);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn skips_the_checks_while_the_vpn_is_off() {
        let fake = Fake::new();
        fake.net.lock().connected = false;
        fake.net.lock().vpn = false;
        let task = fake.spawn();
        advance(MIN * 3).await;
        assert_eq!(fake.calls.lock().probes, 0);
        assert_eq!(fake.restarts(), 0);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn says_there_is_no_internet_within_a_minute_and_clears_it_when_it_returns() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().internet = false;
        advance(Duration::from_secs(40)).await;
        assert_eq!(fake.state(), LinkState::NoInternet);
        fake.net.lock().internet = true;
        advance(Duration::from_secs(40)).await;
        assert_eq!(fake.state(), LinkState::Ok);
        assert_eq!(
            fake.calls.lock().published,
            vec![LinkState::Ok, LinkState::NoInternet, LinkState::Ok]
        );
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn does_not_restart_the_core_during_an_outage_of_20_minutes() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().internet = false;
        advance(MIN * 20).await;
        assert_eq!(fake.restarts(), 0);
        assert_eq!(fake.calls.lock().closes, 0);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn tries_a_restart_only_after_a_very_long_outage() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().internet = false;
        advance(MIN * 32).await;
        assert_eq!(fake.restarts(), 1);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn gives_the_vpn_time_after_the_internet_is_back_before_restarting() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().internet = false;
        advance(MIN * 5).await;
        {
            let mut net = fake.net.lock();
            net.internet = true;
            net.vpn = false;
        }
        advance(MIN * 2).await;
        assert_eq!(fake.state(), LinkState::Down);
        assert_eq!(fake.restarts(), 0);
        fake.net.lock().restart_fixes_vpn = true;
        advance(MIN * 5).await;
        assert_eq!(fake.restarts(), 1);
        assert_eq!(fake.calls.lock().notices, vec!["origami.recovery.restartedHang"]);
        assert_eq!(fake.state(), LinkState::Ok);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn restarts_a_frozen_core_within_a_minute_and_says_so() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        {
            let mut net = fake.net.lock();
            net.core = false;
            net.restart_fixes_core = true;
        }
        advance(MIN).await;
        assert_eq!(fake.restarts(), 1);
        // A silent core is restarted without cutting connections first.
        assert_eq!(fake.calls.lock().closes, 0);
        assert_eq!(fake.calls.lock().notices, vec!["origami.recovery.restartedHang"]);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn waits_longer_and_longer_between_restarts_while_the_core_stays_silent() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().core = false;
        // 25 minutes: attempts about 1, 6 and 16 minutes in, not one every few minutes.
        advance(MIN * 25).await;
        assert_eq!(fake.restarts(), 3);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn restarts_once_for_a_dead_server_not_again_and_again() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        // The chosen server is down, the internet and the core are fine: a restart cannot fix that
        // and every one cuts the game that goes past the VPN.
        fake.net.lock().vpn = false;
        advance(MIN * 180).await;
        assert_eq!(fake.restarts(), 1);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn tries_a_restart_again_after_the_link_worked_in_between() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().vpn = false;
        advance(MIN * 10).await;
        assert_eq!(fake.restarts(), 1);
        fake.net.lock().vpn = true;
        advance(MIN * 2).await;
        assert_eq!(fake.state(), LinkState::Ok);
        fake.net.lock().vpn = false;
        advance(MIN * 10).await;
        assert_eq!(fake.restarts(), 2);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn recovers_after_a_wake_from_sleep() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(MIN).await;
        assert_eq!(fake.restarts(), 0);
        // Asleep for an hour: the wall clock jumps, the server picked before sleep is gone.
        {
            let mut net = fake.net.lock();
            net.wall_offset = MIN * 60;
            net.vpn = false;
            net.restart_fixes_vpn = true;
        }
        advance(Duration::from_secs(35)).await;
        assert_eq!(fake.calls.lock().closes, 1);
        assert_eq!(fake.restarts(), 1);
        assert_eq!(fake.calls.lock().notices, vec!["origami.recovery.restarted"]);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn checks_after_a_network_change_and_leaves_a_working_link_alone() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(MIN).await;
        let flushes = fake.calls.lock().flushes;
        fake.net.lock().network = vec![Ipv4Addr::new(10, 0, 0, 7)];
        advance(Duration::from_secs(25)).await;
        // Only the DNS cache is dropped: the link still works.
        assert_eq!(fake.calls.lock().flushes, flushes + 1);
        assert_eq!(fake.calls.lock().closes, 0);
        assert_eq!(fake.restarts(), 0);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn one_failed_check_after_a_network_change_cuts_nothing() {
        // A lossy line (NECSTEL, 18.11): a new address and a probe that happens to fail. Closing the
        // connections and restarting the core for it cut games that went past the VPN.
        let fake = Fake::new();
        let task = fake.spawn();
        // Between the regular probes (every 30 s): the change is seen at 75 s, checked at 80 s.
        advance(Duration::from_secs(70)).await;
        let probes = fake.calls.lock().probes;
        {
            let mut net = fake.net.lock();
            net.network = vec![Ipv4Addr::new(192, 168, 1, 5), Ipv4Addr::new(10, 0, 0, 7)];
            net.failing_probes = 1;
        }
        advance(Duration::from_secs(12)).await;
        // The recovery's own probe failed (the regular one waits until 90 s).
        assert_eq!(fake.calls.lock().probes, probes + 1);
        assert_eq!(fake.net.lock().failing_probes, 0);
        advance(MIN).await;
        assert_eq!(fake.calls.lock().closes, 0);
        assert_eq!(fake.restarts(), 0);
        assert_eq!(fake.state(), LinkState::Ok);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn an_address_that_goes_away_is_not_a_network_change() {
        // A blinking second adapter: only its coming back is checked, not every blink twice.
        let fake = Fake::new();
        fake.net.lock().network = vec![Ipv4Addr::new(192, 168, 1, 5), Ipv4Addr::new(26, 1, 2, 3)];
        let task = fake.spawn();
        advance(MIN).await;
        let flushes = fake.calls.lock().flushes;
        fake.net.lock().network = vec![Ipv4Addr::new(192, 168, 1, 5)];
        advance(MIN).await;
        assert_eq!(fake.calls.lock().flushes, flushes);
        task.abort();
    }

    #[test]
    fn only_connections_through_a_server_are_closed() {
        let chain = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
        let config = serde_yaml_ng::from_str(
            r#"
proxies:
  - { name: "🔓 БЕЗ ПРОКСИ (Прямое соединение)", type: direct }
  - { name: "Sweden", type: vless }
"#,
        )
        .unwrap();
        let direct = direct_names(&config);
        let through_vpn = |chains: &[String]| through_vpn(chains, &direct);
        assert!(through_vpn(&chain(&["Sweden", "Auto", "Proxy"])));
        assert!(!through_vpn(&chain(&["DIRECT", "Games"])));
        assert!(!through_vpn(&chain(&["DIRECT"])));
        assert!(!through_vpn(&chain(&["REJECT", "Ads"])));
        assert!(!through_vpn(&[]));
        // The subscription's own direct outbound (VM 22.12: its downloads were cut).
        assert!(!through_vpn(&chain(&["🔓 БЕЗ ПРОКСИ (Прямое соединение)", "🎮 Игры"])));
    }

    #[tokio::test(start_paused = true)]
    async fn does_not_cut_connections_again_on_wake_or_network_events_while_the_server_stays_dead() {
        // The start check, a wake from sleep and every network change go through the same recovery.
        // After one full try (close everything, restart) a dead server is not fixed by more of
        // them, and each one cuts the game that goes past the VPN.
        let fake = Fake::new();
        fake.net.lock().vpn = false;
        let task = fake.spawn();
        advance(MIN).await;
        assert_eq!(fake.restarts(), 1);
        assert_eq!(fake.calls.lock().closes, 1);
        for i in 0..5u8 {
            fake.net.lock().network = vec![Ipv4Addr::new(10, 0, 0, i)];
            advance(MIN * 2).await;
        }
        assert_eq!(fake.restarts(), 1);
        assert_eq!(fake.calls.lock().closes, 1);
        task.abort();
    }

    #[tokio::test]
    async fn a_telegram_only_subscription_counts_as_working() {
        // The grace-period server passes Telegram and nothing else.
        let tried = Mutex::new(Vec::new());
        let found = reach(|url| {
            tried.lock().push(url);
            async move { url.contains("telegram") }
        })
        .await;
        assert_eq!(found, Reach::OnlyTelegram);
        assert!(found.passes());
        assert_eq!(*tried.lock(), vec![PROBE_URL, NEUTRAL_URL, TELEGRAM_URL]);
        // Trouble with Google alone is not the end of a subscription.
        let found = reach(|url| async move { url != PROBE_URL }).await;
        assert_eq!(found, Reach::Everything);
    }

    #[tokio::test]
    async fn telegram_is_not_tried_while_the_main_check_passes() {
        let tried = Mutex::new(Vec::new());
        let found = reach(|url| {
            tried.lock().push(url);
            async { true }
        })
        .await;
        assert_eq!(found, Reach::Everything);
        assert_eq!(*tried.lock(), vec![PROBE_URL]);
    }

    #[tokio::test]
    async fn nothing_passing_is_a_failure() {
        assert_eq!(reach(|_| async { false }).await, Reach::Nothing);
    }

    #[test]
    fn a_working_link_starts_a_new_stretch() {
        let mut planner = Planner::new();
        planner.vpn_silent_restarted = true;
        planner.fails = 3;
        assert_eq!(planner.report(LinkState::Ok), Some(LinkState::Ok));
        assert!(!planner.vpn_silent_restarted);
        assert_eq!(planner.fails, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn tries_one_restart_for_a_loop_then_says_another_vpn_interferes() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        // The core refuses its own traffic as a loop. Its own lost interface binding (after a
        // network change) is cured by a restart; another VPN's adapter is not, and then it says so.
        {
            let mut net = fake.net.lock();
            net.vpn = false;
            net.conflict = true;
        }
        advance(MIN * 30).await;
        assert_eq!(fake.state(), LinkState::Conflict);
        assert_eq!(fake.restarts(), 1);
        {
            let mut net = fake.net.lock();
            net.vpn = true;
            net.conflict = false;
        }
        advance(MIN * 2).await;
        assert_eq!(fake.state(), LinkState::Ok);
        task.abort();
    }

    /// Every check passes on settings without servers: the traffic goes direct, and it does arrive.
    #[tokio::test(start_paused = true)]
    async fn settings_without_servers_are_never_shown_as_protected() {
        for link in [LinkState::Ok, LinkState::NoInternet, LinkState::Down] {
            for tun_ready in [true, false] {
                assert_eq!(shown(link, tun_ready, false, false), LinkState::NoServers);
            }
        }
        assert_eq!(LinkState::from_u8(LinkState::NoServers.to_u8()), LinkState::NoServers);

        let fake = Fake::new();
        {
            let mut net = fake.net.lock();
            net.no_servers = true;
            net.tun_missing = true;
        }
        let task = fake.spawn();
        let looks = tokio::spawn(watch_tun(fake.clone()));
        advance(MIN * 20).await;
        assert!(!fake.calls.lock().has_servers);
        assert_eq!(fake.restarts(), 0, "a restart brings no servers");
        fake.net.lock().no_servers = false;
        advance(TUN_POLL * 2).await;
        assert!(fake.calls.lock().has_servers);
        task.abort();
        looks.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_loop_cured_by_the_restart_is_never_shown() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        {
            let mut net = fake.net.lock();
            net.vpn = false;
            net.conflict = true;
            net.restart_fixes_vpn = true;
            net.restart_clears_conflict = true;
        }
        advance(MIN * 5).await;
        assert_eq!(fake.restarts(), 1);
        assert!(!fake.calls.lock().published.contains(&LinkState::Conflict));
        assert_eq!(fake.state(), LinkState::Ok);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_wake_check_does_not_flash_ok_while_names_still_fail() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().system_dns = false;
        advance(MIN * 3).await;
        assert_eq!(fake.state(), LinkState::Conflict);
        let before = fake.calls.lock().published.len();
        // Another adapter appearing is a network change: the recovery check runs and its probe passes.
        fake.net.lock().network.push(Ipv4Addr::new(172, 19, 0, 1));
        advance(MIN * 2).await;
        let published = fake.calls.lock().published[before..].to_vec();
        assert!(!published.contains(&LinkState::Ok), "flashed {published:?}");
        assert_eq!(fake.state(), LinkState::Conflict);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn turning_the_vpn_off_and_on_starts_the_name_count_again() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().system_dns = false;
        advance(LINK_PROBE).await;
        fake.net.lock().connected = false;
        advance(LINK_PROBE).await;
        fake.net.lock().connected = true;
        advance(LINK_PROBE).await;
        // One failed lookup after reconnecting is not two in a row.
        assert!(!fake.calls.lock().published.contains(&LinkState::Conflict));
        task.abort();
    }

    #[test]
    fn a_few_loopback_rejects_in_the_recent_log_mean_a_conflict() {
        let line = |text: &str| text.to_owned();
        let mut logs: Vec<String> = (0..50).map(|i| line(&format!("info [TCP] ok {i}"))).collect();
        assert!(!loopback_conflict(&logs));
        logs.push(line(
            "warning [TCP] dial DIRECT 223.5.5.5:443 error: reject loopback connection to: 223.5.5.5:443",
        ));
        assert!(
            !loopback_conflict(&logs),
            "one line can be a stray loop of a single program"
        );
        for _ in 0..3 {
            logs.push(line(
                "warning [UDP] dial Proxy error: reject loopback connection to: 1.2.3.4:443",
            ));
        }
        assert!(loopback_conflict(&logs));
        // Old lines far behind the recent window do not count.
        logs.extend((0..LOG_WINDOW).map(|i| line(&format!("info [TCP] ok again {i}"))));
        assert!(!loopback_conflict(&logs));
    }

    #[tokio::test(start_paused = true)]
    async fn says_another_vpn_interferes_when_programs_cannot_resolve_names() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        // Happ's own TUN took the default route: the core still reaches its servers, but names
        // do not resolve for programs, so "Protected" would be a lie.
        fake.net.lock().system_dns = false;
        advance(MIN * 3).await;
        assert_eq!(fake.state(), LinkState::Conflict);
        assert_eq!(fake.restarts(), 0);
        fake.net.lock().system_dns = true;
        advance(MIN * 2).await;
        assert_eq!(fake.state(), LinkState::Ok);
        task.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn one_slow_name_lookup_is_not_a_conflict() {
        let fake = Fake::new();
        let task = fake.spawn();
        advance(Duration::from_secs(40)).await;
        fake.net.lock().system_dns = false;
        advance(LINK_PROBE).await;
        fake.net.lock().system_dns = true;
        advance(MIN * 3).await;
        assert!(!fake.calls.lock().published.contains(&LinkState::Conflict));
        task.abort();
    }

    /// Two people signed in to one computer. The service gives the core to whoever asked last.
    #[derive(Clone)]
    struct User {
        me: usize,
        owner: Arc<Mutex<Option<usize>>>,
        restarts: Arc<Mutex<[u32; 2]>>,
        taken: Arc<Mutex<[bool; 2]>>,
        start: Instant,
    }

    impl User {
        fn pair() -> [Self; 2] {
            let first = Self {
                me: 0,
                owner: Arc::new(Mutex::new(Some(0))),
                restarts: Arc::default(),
                taken: Arc::default(),
                start: Instant::now(),
            };
            let second = Self { me: 1, ..first.clone() };
            [first, second]
        }

        fn has_core(&self) -> bool {
            *self.owner.lock() == Some(self.me)
        }
    }

    impl Env for User {
        async fn connected(&self) -> bool {
            true
        }

        async fn probe(&self) -> Reach {
            if self.has_core() {
                Reach::Everything
            } else {
                Reach::Nothing
            }
        }

        async fn other_servers_answer(&self) -> bool {
            false
        }

        async fn system_dns(&self) -> bool {
            true
        }

        async fn tun(&self) -> Option<bool> {
            self.has_core().then_some(true)
        }

        async fn set_tun_ready(&self, _ready: bool) {}

        async fn has_servers(&self) -> bool {
            true
        }

        async fn set_has_servers(&self, _has: bool) {}

        async fn taken(&self) -> bool {
            self.owner.lock().is_some_and(|owner| owner != self.me)
        }

        async fn set_taken(&self, taken: bool) {
            self.taken.lock()[self.me] = taken;
        }

        async fn diagnose(&self) -> Verdict {
            Verdict::CoreSilent
        }

        async fn flush_dns(&self) {}

        async fn close_connections(&self) {}

        async fn internet(&self) -> bool {
            true
        }

        async fn restart_core(&self) -> bool {
            self.restarts.lock()[self.me] += 1;
            *self.owner.lock() = Some(self.me);
            true
        }

        async fn publish(&self, _state: LinkState) {}

        fn notice(&self, _key: &'static str) {}

        fn wall(&self) -> SystemTime {
            SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000) + Instant::now().duration_since(self.start)
        }

        fn network(&self) -> Vec<Ipv4Addr> {
            vec![Ipv4Addr::new(192, 168, 1, 5)]
        }
    }

    #[tokio::test(start_paused = true)]
    async fn two_users_do_not_take_the_core_from_each_other() {
        let [first, second] = User::pair();
        let one = tokio::spawn(watch(first.clone()));
        advance(MIN * 5).await;
        // The second person switches the VPN on.
        *first.owner.lock() = Some(1);
        let two = tokio::spawn(watch(second));
        advance(MIN * 30).await;
        assert_eq!(*first.restarts.lock(), [0, 0]);
        assert_eq!(*first.taken.lock(), [true, false]);
        // The second one leaves: the first gets the VPN back without asking.
        two.abort();
        *first.owner.lock() = None;
        advance(MIN * 5).await;
        assert_eq!(*first.restarts.lock(), [1, 0]);
        assert_eq!(*first.taken.lock(), [false, false]);
        one.abort();
    }

    #[test]
    fn says_first_that_another_user_has_the_core() {
        assert_eq!(shown(LinkState::Down, false, false, true), LinkState::Taken);
        assert_eq!(LinkState::from_u8(LinkState::Taken.to_u8()), LinkState::Taken);
    }
}
