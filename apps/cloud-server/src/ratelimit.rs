//! Rate limiting.
//!
//! A per-key token bucket: every key may spend `capacity` tokens per minute.
//! Refills are continuous, so a client that stays under the limit is never
//! blocked, while a burst is smoothed out.
//!
//! The server owns three limiters (see [`Limiters`]), each with its own
//! budget and each keyed by something the server itself established:
//!
//! * `ip`: every request, keyed by the client address, charged **before** any
//!   authentication work;
//! * `auth`: the public authentication routes (register, login, refresh),
//!   keyed by the client address, charged in addition to `ip`;
//! * `account`: authenticated requests, keyed by the user id, charged only
//!   **after** the access token was verified against the database.
//!
//! Nothing a client merely *claims* (an `Authorization` header, a token that
//! was not verified) ever selects or creates a bucket.
//!
//! # Bounded state
//!
//! The state of one limiter is capped at `max_keys` buckets and kept in
//! least-recently-used order:
//!
//! * A bucket needs one minute to refill completely, whatever its capacity.
//!   A bucket that was not touched for [`IDLE_AFTER`] is therefore full
//!   again, and dropping it is indistinguishable from keeping it. Such idle
//!   buckets are removed from the cold end of the LRU list, a few per call,
//!   so expiry costs O(1) amortised and needs no background task.
//! * When the cap is reached and the least recently used bucket is **not**
//!   idle, that bucket is evicted to make room and the new key is served.
//!   Refusing new keys instead would let an attacker who controls more
//!   addresses than the cap (a single IPv6 `/48` holds 65 536 `/64` keys)
//!   lock every *new* legitimate client out with `429`. Eviction gives the
//!   attacker nothing: each of their new keys already starts with a full
//!   budget, and the only budget eviction restores is that of the client that
//!   was idle the longest. Clients that keep sending requests stay at the hot
//!   end of the list and are never evicted by a flood of new keys, so they
//!   keep their exact budgets, and the map never grows past the cap.
//!   Evicting a bucket that is still active is counted, and reported at
//!   most once per [`IDLE_AFTER`] per limiter, so a flood cannot spam the log.
//!
//! The limiter is **in-process**. With more than one server instance each
//! instance enforces its own budget; that is a deliberate trade-off (no shared
//! state, no extra round trip) and is documented in the threat model.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::config::Config;
use crate::error::ApiError;

/// How long a bucket must stay untouched before it counts as idle.
///
/// The capacity of a bucket equals one minute of refill, so an untouched
/// bucket is full again after exactly this long and can be forgotten without
/// changing any client's budget.
pub const IDLE_AFTER: Duration = Duration::from_secs(60);

/// The default cap on the number of tracked keys of one limiter.
pub const DEFAULT_MAX_KEYS: usize = 50_000;

/// The least time between two reports of evicted active buckets, per limiter.
const EVICTION_REPORT_INTERVAL: Duration = IDLE_AFTER;

/// Idle buckets dropped by one call at most. Each call adds at most one
/// bucket, so a small constant is enough to keep the map shrinking while the
/// work per call stays O(1).
const EXPIRE_PER_CALL: usize = 4;

/// Marks "no node" in the intrusive list.
const NIL: usize = usize::MAX;

/// What the limiter decided for one request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// The request may proceed; one token was spent.
    Allowed,
    /// The key spent its budget.
    Limited {
        /// Whole seconds until a token is available again.
        retry_after_secs: u64,
    },
}

impl Decision {
    /// The error to answer with, or `None` when the request may proceed.
    pub fn rejection(self) -> Option<ApiError> {
        match self {
            Self::Allowed => None,
            Self::Limited { retry_after_secs } => Some(ApiError::RateLimited { retry_after_secs }),
        }
    }
}

/// One token bucket together with its place in the LRU list.
#[derive(Debug)]
struct Node {
    key: Arc<str>,
    /// Remaining tokens as of `updated`.
    tokens: f64,
    /// When the bucket was last refilled.
    updated: Instant,
    /// Neighbour towards the most recently used end.
    newer: usize,
    /// Neighbour towards the least recently used end.
    older: usize,
}

/// A hash map whose entries also form a doubly linked list in recency order.
///
/// The list lives in a slab (`nodes`) and links by index, so touching,
/// inserting and removing an entry are O(1) and need no `unsafe`.
#[derive(Debug)]
struct Table {
    index: HashMap<Arc<str>, usize>,
    nodes: Vec<Node>,
    /// Slots of `nodes` that are not part of the list.
    free: Vec<usize>,
    /// Most recently used node.
    newest: usize,
    /// Least recently used node.
    oldest: usize,
    /// Placeholder key for free slots, so a removed key is not kept alive.
    vacant: Arc<str>,
    /// Active (not idle) buckets evicted since the last report.
    evicted_active: u64,
    /// When evictions were last reported.
    last_report: Option<Instant>,
}

impl Table {
    fn new() -> Self {
        Self {
            index: HashMap::new(),
            nodes: Vec::new(),
            free: Vec::new(),
            newest: NIL,
            oldest: NIL,
            vacant: Arc::from(""),
            evicted_active: 0,
            last_report: None,
        }
    }

    fn len(&self) -> usize {
        self.index.len()
    }

    /// Unlinks a node from the list.
    fn detach(&mut self, i: usize) {
        let Some((newer, older)) = self.nodes.get(i).map(|n| (n.newer, n.older)) else {
            return;
        };
        match self.nodes.get_mut(newer) {
            Some(node) => node.older = older,
            None => self.newest = older,
        }
        match self.nodes.get_mut(older) {
            Some(node) => node.newer = newer,
            None => self.oldest = newer,
        }
    }

    /// Links a detached node as the most recently used one.
    fn attach_newest(&mut self, i: usize) {
        let previous = self.newest;
        if let Some(node) = self.nodes.get_mut(i) {
            node.newer = NIL;
            node.older = previous;
        }
        match self.nodes.get_mut(previous) {
            Some(node) => node.newer = i,
            None => self.oldest = i,
        }
        self.newest = i;
    }

    /// Marks a node as the most recently used one.
    fn touch(&mut self, i: usize) {
        if self.newest != i {
            self.detach(i);
            self.attach_newest(i);
        }
    }

    /// Adds a new key as the most recently used entry.
    fn insert(&mut self, key: &str, tokens: f64, now: Instant) {
        let key: Arc<str> = Arc::from(key);
        let node = Node {
            key: Arc::clone(&key),
            tokens,
            updated: now,
            newer: NIL,
            older: NIL,
        };
        let i = if let Some(i) = self.free.pop() {
            if let Some(slot) = self.nodes.get_mut(i) {
                *slot = node;
            }
            i
        } else {
            self.nodes.push(node);
            self.nodes.len() - 1
        };
        self.index.insert(key, i);
        self.attach_newest(i);
    }

    /// When the least recently used bucket was last touched.
    fn oldest_updated(&self) -> Option<Instant> {
        self.nodes.get(self.oldest).map(|n| n.updated)
    }

    /// Removes the least recently used bucket.
    fn pop_oldest(&mut self) {
        let i = self.oldest;
        self.detach(i);
        if let Some(node) = self.nodes.get_mut(i) {
            self.index.remove(&*node.key);
            node.key = Arc::clone(&self.vacant);
            self.free.push(i);
        }
    }

    /// Removes up to `limit` idle buckets from the cold end of the list.
    fn expire_idle(&mut self, now: Instant, limit: usize) {
        for _ in 0..limit {
            match self.oldest_updated() {
                Some(updated) if now.saturating_duration_since(updated) >= IDLE_AFTER => {
                    self.pop_oldest();
                }
                _ => break,
            }
        }
    }
}

/// In-memory token-bucket rate limiter with bounded state.
#[derive(Debug)]
pub struct RateLimiter {
    /// Names the limiter in log lines.
    name: &'static str,
    capacity: f64,
    per_second: f64,
    max_keys: usize,
    table: Mutex<Table>,
}

impl RateLimiter {
    /// Creates a limiter that allows `per_minute` requests per key and tracks
    /// at most `max_keys` keys.
    pub fn new(per_minute: u32, max_keys: usize) -> Self {
        let per_minute = f64::from(per_minute.max(1));
        Self {
            name: "limiter",
            capacity: per_minute,
            per_second: per_minute / 60.0,
            max_keys: max_keys.max(1),
            table: Mutex::new(Table::new()),
        }
    }

    /// Names the limiter in log lines.
    #[must_use]
    pub fn named(mut self, name: &'static str) -> Self {
        self.name = name;
        self
    }

    /// Creates a limiter with the [`DEFAULT_MAX_KEYS`] cap.
    pub fn per_minute(per_minute: u32) -> Self {
        Self::new(per_minute, DEFAULT_MAX_KEYS)
    }

    /// Tries to spend one token for `key`.
    pub fn check(&self, key: &str) -> Decision {
        self.check_at(key, Instant::now())
    }

    /// [`RateLimiter::check`] with an explicit clock, so tests can move time
    /// without sleeping.
    pub fn check_at(&self, key: &str, now: Instant) -> Decision {
        let (decision, report) = {
            let mut table = self.table.lock().unwrap_or_else(|e| e.into_inner());
            self.check_locked(&mut table, key, now)
        };

        if let Some(evicted) = report {
            // Logged outside the lock, and at most once per interval.
            tracing::warn!(
                limiter = self.name,
                evicted,
                max_keys = self.max_keys,
                "request limiter is full of active keys; evicting the least recently used"
            );
        }
        decision
    }

    /// The work of [`RateLimiter::check_at`] with the table locked. The second
    /// value is the number of active buckets evicted since the last report
    /// when a report is due.
    fn check_locked(&self, table: &mut Table, key: &str, now: Instant) -> (Decision, Option<u64>) {
        table.expire_idle(now, EXPIRE_PER_CALL);

        if let Some(i) = table.index.get(key).copied() {
            table.touch(i);
            let decision = match table.nodes.get_mut(i) {
                Some(node) => self.spend(node, now),
                // Unreachable while the index and the slab agree; refuse
                // rather than let a request through on a broken invariant.
                None => Decision::Limited {
                    retry_after_secs: 1,
                },
            };
            return (decision, None);
        }

        let mut report = None;
        if table.len() >= self.max_keys {
            // `expire_idle` removed the idle buckets from the cold end, so
            // the oldest bucket is still active. Evict it anyway: the new key
            // is served, memory stays bounded, and the budget that is given
            // back belongs to the client that was idle the longest.
            table.pop_oldest();
            table.evicted_active += 1;
            let due = table
                .last_report
                .is_none_or(|at| now.saturating_duration_since(at) >= EVICTION_REPORT_INTERVAL);
            if due {
                report = Some(table.evicted_active);
                table.evicted_active = 0;
                table.last_report = Some(now);
            }
        }

        table.insert(key, self.capacity - 1.0, now);
        (Decision::Allowed, report)
    }

    /// Refills a bucket up to `now` and tries to spend one token.
    fn spend(&self, node: &mut Node, now: Instant) -> Decision {
        let elapsed = now.saturating_duration_since(node.updated).as_secs_f64();
        node.tokens = (node.tokens + elapsed * self.per_second).min(self.capacity);
        if now > node.updated {
            node.updated = now;
        }

        if node.tokens >= 1.0 {
            node.tokens -= 1.0;
            return Decision::Allowed;
        }

        let missing = 1.0 - node.tokens;
        Decision::Limited {
            retry_after_secs: ((missing / self.per_second).ceil() as u64).max(1),
        }
    }

    /// Number of tracked keys.
    pub fn tracked_keys(&self) -> usize {
        self.table.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// The most keys this limiter will ever track.
    pub fn max_keys(&self) -> usize {
        self.max_keys
    }
}

/// The limiters of one server.
#[derive(Debug)]
pub struct Limiters {
    /// Every request, per client address, before authentication.
    pub ip: RateLimiter,
    /// Public authentication routes, per client address, in addition to `ip`.
    pub auth: RateLimiter,
    /// Authenticated requests, per verified account.
    pub account: RateLimiter,
}

impl Limiters {
    /// Builds the limiters from the validated configuration.
    pub fn from_config(config: &Config) -> Self {
        let max_keys = config.rate_limit_max_keys;
        Self {
            ip: RateLimiter::new(config.rate_limit_per_minute, max_keys).named("address"),
            auth: RateLimiter::new(config.auth_rate_limit_per_minute, max_keys)
                .named("authentication"),
            account: RateLimiter::new(config.account_rate_limit_per_minute, max_keys)
                .named("account"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl RateLimiter {
        /// True when `key` is tracked.
        fn is_tracked(&self, key: &str) -> bool {
            self.table
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .index
                .contains_key(key)
        }

        /// Walks the list in both directions and checks it against the index.
        fn assert_consistent(&self) {
            let table = self.table.lock().unwrap_or_else(|e| e.into_inner());
            let mut forward = Vec::new();
            let mut at = table.oldest;
            while let Some(node) = table.nodes.get(at) {
                forward.push(at);
                at = node.newer;
                assert!(forward.len() <= table.len(), "the list has a cycle");
            }
            assert_eq!(forward.len(), table.len(), "list and index disagree");

            let mut backward = Vec::new();
            let mut at = table.newest;
            while let Some(node) = table.nodes.get(at) {
                backward.push(at);
                at = node.older;
            }
            backward.reverse();
            assert_eq!(forward, backward, "the links are not symmetric");

            for i in &forward {
                let node = &table.nodes[*i];
                assert_eq!(table.index.get(&*node.key), Some(i));
            }
            assert!(
                table.nodes.len() <= self.max_keys,
                "the slab outgrew the cap"
            );
        }
    }

    fn secs(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    #[test]
    fn requests_within_the_budget_pass() {
        let limiter = RateLimiter::per_minute(3);
        for _ in 0..3 {
            assert_eq!(limiter.check("1.2.3.4"), Decision::Allowed);
        }
        assert!(matches!(limiter.check("1.2.3.4"), Decision::Limited { .. }));
    }

    #[test]
    fn the_budget_is_exhausted_and_recovers_over_time() {
        let limiter = RateLimiter::per_minute(60);
        let start = Instant::now();
        for _ in 0..60 {
            assert_eq!(limiter.check_at("key", start), Decision::Allowed);
        }
        let Decision::Limited { retry_after_secs } = limiter.check_at("key", start) else {
            panic!("the budget must be exhausted");
        };
        assert!(retry_after_secs >= 1);

        // One second refills exactly one token at 60 requests/minute.
        assert_eq!(limiter.check_at("key", start + secs(1)), Decision::Allowed);
        assert!(matches!(
            limiter.check_at("key", start + secs(1)),
            Decision::Limited { .. }
        ));
    }

    #[test]
    fn keys_are_independent() {
        let limiter = RateLimiter::per_minute(1);
        assert_eq!(limiter.check("a"), Decision::Allowed);
        assert_eq!(limiter.check("b"), Decision::Allowed);
        assert!(matches!(limiter.check("a"), Decision::Limited { .. }));
    }

    #[test]
    fn a_limited_decision_becomes_an_error_with_a_retry_hint() {
        assert!(Decision::Allowed.rejection().is_none());
        let limited = Decision::Limited {
            retry_after_secs: 7,
        };
        assert!(matches!(
            limited.rejection(),
            Some(ApiError::RateLimited {
                retry_after_secs: 7
            })
        ));
    }

    #[test]
    fn idle_buckets_expire() {
        let limiter = RateLimiter::new(2, 100);
        let t0 = Instant::now();
        for key in ["a", "b", "c"] {
            assert_eq!(limiter.check_at(key, t0), Decision::Allowed);
        }
        assert_eq!(limiter.tracked_keys(), 3);

        // Just short of a full refill nothing is dropped.
        limiter.check_at("d", t0 + secs(59));
        assert_eq!(limiter.tracked_keys(), 4);

        // Once the first three are idle they are dropped, `d` is not.
        limiter.check_at("d", t0 + secs(61));
        assert_eq!(limiter.tracked_keys(), 1);
        assert!(limiter.is_tracked("d"));
        limiter.assert_consistent();
    }

    #[test]
    fn expiry_removes_a_bounded_number_of_buckets_per_call() {
        let limiter = RateLimiter::new(2, 100);
        let t0 = Instant::now();
        for i in 0..10 {
            limiter.check_at(&format!("k{i}"), t0);
        }

        // One call drops at most `EXPIRE_PER_CALL` idle buckets (and adds one).
        limiter.check_at("fresh", t0 + secs(120));
        assert_eq!(limiter.tracked_keys(), 10 - EXPIRE_PER_CALL + 1);

        // The backlog drains over the next calls.
        for _ in 0..3 {
            limiter.check_at("fresh", t0 + secs(120));
        }
        assert_eq!(limiter.tracked_keys(), 1);
        limiter.assert_consistent();
    }

    #[test]
    fn a_key_in_use_is_never_expired() {
        let limiter = RateLimiter::new(1000, 100);
        let t0 = Instant::now();
        limiter.check_at("busy", t0);
        for step in 1..=20 {
            let now = t0 + secs(step * 30);
            limiter.check_at("busy", now);
            limiter.check_at(&format!("other{step}"), now);
        }
        assert!(limiter.is_tracked("busy"));
        limiter.assert_consistent();
    }

    #[test]
    fn the_cap_is_never_exceeded() {
        let limiter = RateLimiter::new(5, 3);
        let t0 = Instant::now();
        for i in 0..1000 {
            limiter.check_at(&format!("k{i}"), t0 + Duration::from_millis(i));
            assert!(limiter.tracked_keys() <= 3);
        }
        assert_eq!(limiter.tracked_keys(), 3);
        limiter.assert_consistent();
    }

    #[test]
    fn a_full_limiter_evicts_the_least_recently_used_key_and_serves_new_ones() {
        let limiter = RateLimiter::new(1, 2);
        let t0 = Instant::now();
        assert_eq!(limiter.check_at("a", t0), Decision::Allowed);
        assert_eq!(limiter.check_at("b", t0 + secs(1)), Decision::Allowed);
        // `a` is now the most recently used key (and is over its budget).
        assert!(matches!(
            limiter.check_at("a", t0 + secs(2)),
            Decision::Limited { .. }
        ));

        // Nothing is idle, yet a new key is served: `b` made way for it.
        assert_eq!(limiter.check_at("c", t0 + secs(3)), Decision::Allowed);
        assert_eq!(limiter.tracked_keys(), 2);
        assert!(limiter.is_tracked("a") && limiter.is_tracked("c"));
        assert!(
            !limiter.is_tracked("b"),
            "the least recently used goes first"
        );

        // And so on: every new key is served and the oldest one makes way.
        assert_eq!(limiter.check_at("d", t0 + secs(4)), Decision::Allowed);
        assert!(!limiter.is_tracked("a"));
        assert!(limiter.is_tracked("c") && limiter.is_tracked("d"));
        limiter.assert_consistent();
    }

    #[test]
    fn a_flood_of_new_keys_cannot_grow_the_state() {
        let limiter = RateLimiter::new(5, 16);
        let t0 = Instant::now();
        for i in 0..10_000u64 {
            // Every key is new and the limiter never has an idle bucket.
            let key = format!("flood{i}");
            assert_eq!(limiter.check_at(&key, t0), Decision::Allowed);
            assert!(limiter.tracked_keys() <= 16);
        }
        assert_eq!(limiter.tracked_keys(), 16);
        // The survivors are the most recent keys.
        assert!(limiter.is_tracked("flood9999") && limiter.is_tracked("flood9984"));
        assert!(!limiter.is_tracked("flood9983"));
        limiter.assert_consistent();
        let table = limiter.table.lock().unwrap_or_else(|e| e.into_inner());
        assert!(
            table.nodes.len() <= 16,
            "the slab grew to {}",
            table.nodes.len()
        );
    }

    #[test]
    fn a_client_that_keeps_sending_keeps_its_budget_through_a_flood() {
        let limiter = RateLimiter::new(2, 4);
        let t0 = Instant::now();
        assert_eq!(limiter.check_at("busy", t0), Decision::Allowed);
        assert_eq!(limiter.check_at("busy", t0), Decision::Allowed);
        assert!(matches!(
            limiter.check_at("busy", t0),
            Decision::Limited { .. }
        ));

        for i in 0..500u64 {
            let now = t0 + Duration::from_millis(i);
            assert_eq!(
                limiter.check_at(&format!("flood{i}"), now),
                Decision::Allowed
            );
            // The client is active, so it sits at the hot end of the list and
            // the flood evicts the flood's own keys instead.
            assert!(
                matches!(limiter.check_at("busy", now), Decision::Limited { .. }),
                "the flood must not give the busy client a fresh budget (round {i})"
            );
        }
        assert!(limiter.is_tracked("busy"));
        assert_eq!(limiter.tracked_keys(), 4);
        limiter.assert_consistent();
    }

    #[test]
    fn evicting_active_buckets_is_counted_and_reported_at_most_once_per_interval() {
        let limiter = RateLimiter::new(5, 2);
        let t0 = Instant::now();
        let state = |limiter: &RateLimiter| {
            let table = limiter.table.lock().unwrap_or_else(|e| e.into_inner());
            (table.evicted_active, table.last_report)
        };
        let report = |limiter: &RateLimiter, key: &str, now: Instant| {
            let mut table = limiter.table.lock().unwrap_or_else(|e| e.into_inner());
            limiter.check_locked(&mut table, key, now).1
        };

        // Filling the limiter evicts nothing.
        assert_eq!(report(&limiter, "a", t0), None);
        assert_eq!(report(&limiter, "b", t0), None);
        assert_eq!(state(&limiter), (0, None));

        // The first eviction of an active bucket is reported at once.
        assert_eq!(report(&limiter, "c", t0), Some(1));
        assert_eq!(state(&limiter), (0, Some(t0)));

        // A flood is counted but not reported again inside the interval.
        for i in 0..50 {
            assert_eq!(report(&limiter, &format!("f{i}"), t0 + secs(30)), None);
        }
        assert_eq!(state(&limiter), (50, Some(t0)));

        // After the interval the next eviction reports everything counted.
        assert_eq!(report(&limiter, "late", t0 + secs(61)), Some(51));
        assert_eq!(state(&limiter), (0, Some(t0 + secs(61))));
    }

    #[test]
    fn idle_buckets_are_evicted_least_recently_used_first() {
        let limiter = RateLimiter::new(5, 3);
        let t0 = Instant::now();
        limiter.check_at("a", t0);
        limiter.check_at("b", t0 + secs(1));
        limiter.check_at("c", t0 + secs(2));
        // `a` is the oldest key but the most recently used one now.
        limiter.check_at("a", t0 + secs(3));

        // The limiter is full. `b` and `c` are idle, `a` is not. The order of
        // removal follows recency of use, not the order of creation.
        assert_eq!(limiter.check_at("d", t0 + secs(62)), Decision::Allowed);
        assert!(
            !limiter.is_tracked("b"),
            "the least recently used goes first"
        );
        assert!(!limiter.is_tracked("c"));
        assert!(limiter.is_tracked("a"), "a recently used key survives");
        assert!(limiter.is_tracked("d"));
        limiter.assert_consistent();
    }

    #[test]
    fn an_idle_bucket_makes_room_before_an_active_one_is_evicted() {
        let limiter = RateLimiter::new(5, 3);
        let t0 = Instant::now();
        limiter.check_at("a", t0);
        limiter.check_at("b", t0 + secs(30));
        limiter.check_at("c", t0 + secs(40));

        // Only `a` is idle: it makes room, `b` and `c` keep their buckets.
        assert_eq!(limiter.check_at("d", t0 + secs(61)), Decision::Allowed);
        assert!(!limiter.is_tracked("a"));
        assert!(limiter.is_tracked("b") && limiter.is_tracked("c"));
        // No active bucket was evicted, so nothing is counted for the log.
        assert_eq!(
            limiter
                .table
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .evicted_active,
            0
        );

        // Now the limiter is full of active keys: the least recently used
        // one (`b`) makes way for the new key.
        assert_eq!(limiter.check_at("e", t0 + secs(62)), Decision::Allowed);
        assert!(!limiter.is_tracked("b"));
        assert!(limiter.is_tracked("c") && limiter.is_tracked("d") && limiter.is_tracked("e"));
        limiter.assert_consistent();
    }

    #[test]
    fn slots_are_reused_so_memory_stays_bounded() {
        let limiter = RateLimiter::new(5, 16);
        let t0 = Instant::now();
        for i in 0..10_000u64 {
            // Every key is idle by the time the next one arrives.
            limiter.check_at(&format!("k{i}"), t0 + secs(i * 61));
        }
        assert!(limiter.tracked_keys() <= 16);
        limiter.assert_consistent();
        let table = limiter.table.lock().unwrap_or_else(|e| e.into_inner());
        assert!(
            table.nodes.len() <= 16,
            "the slab grew to {}",
            table.nodes.len()
        );
    }

    #[test]
    fn concurrent_callers_cannot_exceed_the_cap() {
        let limiter = Arc::new(RateLimiter::new(5, 64));
        let t0 = Instant::now();
        let workers: Vec<_> = (0..4)
            .map(|worker| {
                let limiter = Arc::clone(&limiter);
                std::thread::spawn(move || {
                    for i in 0..2000 {
                        limiter.check_at(&format!("w{worker}-k{i}"), t0);
                    }
                })
            })
            .collect();
        for worker in workers {
            worker.join().expect("a worker panicked");
        }
        assert_eq!(limiter.tracked_keys(), 64);
        limiter.assert_consistent();
    }

    #[test]
    fn the_limiters_follow_the_configuration() {
        let config = Config {
            rate_limit_per_minute: 7,
            auth_rate_limit_per_minute: 3,
            account_rate_limit_per_minute: 11,
            rate_limit_max_keys: 123,
            ..Config::for_tests()
        };
        let limiters = Limiters::from_config(&config);
        assert_eq!(limiters.ip.max_keys(), 123);
        assert_eq!(limiters.auth.max_keys(), 123);
        assert_eq!(limiters.account.max_keys(), 123);

        let t0 = Instant::now();
        let allowed = |limiter: &RateLimiter| {
            (0..20)
                .filter(|_| limiter.check_at("k", t0) == Decision::Allowed)
                .count()
        };
        assert_eq!(allowed(&limiters.ip), 7);
        assert_eq!(allowed(&limiters.auth), 3);
        assert_eq!(allowed(&limiters.account), 11);
    }
}
