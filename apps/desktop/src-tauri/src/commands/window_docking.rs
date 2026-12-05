//! Coordinates moving existing terminal views between webviews. Each offer
//! belongs to the invoking webview and can be claimed by a single destination.
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use termru_core::ids::{PaneId, WindowId};
use termru_core::workspace::{PaneNode, TabLayout, WindowLayout, WorkspaceDoc};
use uuid::Uuid;

use crate::app_error::CommandError;
use crate::state::{SessionManager, SessionStatusDto, SessionUpdate};

pub(super) const OFFER_TIMEOUT: Duration = Duration::from_secs(120);
// A claimed handoff finishes before the session's orphan grace can elapse
// if its source window closes while the destination is preparing.
pub(super) const CLAIM_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone, Deserialize, Serialize)]
pub struct DockPane {
    pub pane_id: PaneId,
    pub session_id: String,
    pub title: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct DockBranch {
    pub tab: TabLayout,
    pub panes: Vec<DockPane>,
}

impl DockBranch {
    pub fn validate(&self, sessions: &SessionManager, source: &str) -> Result<(), CommandError> {
        let doc = WorkspaceDoc {
            windows: vec![WindowLayout {
                id: WindowId::new(),
                tabs: vec![self.tab.clone()],
                active_tab: None,
                bounds: None,
            }],
            ..WorkspaceDoc::default()
        };
        doc.validate()?;
        if self.panes.is_empty() || self.panes.len() > 16 {
            return Err(CommandError::new("invalid terminal docking branch size"));
        }
        let mut leaves = HashMap::new();
        fn collect(node: &PaneNode, leaves: &mut HashMap<PaneId, PaneNode>) -> bool {
            match node {
                PaneNode::Leaf { pane, .. } => leaves.insert(*pane, node.clone()).is_none(),
                PaneNode::Split { first, second, .. } => {
                    collect(first, leaves) && collect(second, leaves)
                }
            }
        }
        if !collect(&self.tab.root, &mut leaves) || leaves.len() != self.panes.len() {
            return Err(CommandError::new("invalid terminal docking layout"));
        }
        let mut session_ids = HashSet::new();
        for pane in &self.panes {
            let Some(PaneNode::Leaf { host_id, local, .. }) = leaves.remove(&pane.pane_id) else {
                return Err(CommandError::new("invalid terminal docking pane"));
            };
            if !session_ids.insert(&pane.session_id)
                || pane.title.chars().count() > 128
                || pane.title.chars().any(char::is_control)
            {
                return Err(CommandError::new("invalid terminal docking pane"));
            }
            let info = sessions.info(&pane.session_id);
            if !info.is_some_and(|info| {
                matches!(info.status, SessionStatusDto::Ready)
                    && info.host_id == host_id
                    && info.local == local
            }) || !sessions
                .view_windows(&pane.session_id)
                .iter()
                .any(|label| label == source)
            {
                return Err(CommandError::new(
                    "a session is no longer available to move",
                ));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DockResult {
    Pending,
    Claimed,
    Committed,
    Cancelled,
}

struct Entry {
    source: String,
    target: Option<String>,
    branch: DockBranch,
    claimed: bool,
    attached: HashMap<String, u32>,
    result: DockResult,
    deadline: Instant,
}

#[derive(Default)]
pub struct DockBroker {
    offers: Mutex<HashMap<Uuid, Entry>>,
    hovered: Mutex<HashMap<String, String>>,
    focused: Mutex<Vec<String>>,
}

fn unavailable() -> CommandError {
    CommandError::new("the terminal move is no longer available")
}

impl DockBroker {
    pub fn hover(&self, source: &str, target: Option<&str>) -> Option<String> {
        let mut hovered = self
            .hovered
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if hovered.get(source).map(String::as_str) == target {
            return None;
        }
        if let Some(target) = target {
            hovered.insert(source.into(), target.into())
        } else {
            hovered.remove(source)
        }
    }

    pub fn focus(&self, window: &str) {
        let mut focused = self
            .focused
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        focused.retain(|label| label != window);
        focused.push(window.into());
    }

    pub fn focus_rank(&self, window: &str) -> Option<usize> {
        self.focused
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
            .position(|label| label == window)
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<Uuid, Entry>> {
        self.offers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub fn offer(
        &self,
        token: Uuid,
        source: &str,
        branch: DockBranch,
        sessions: &SessionManager,
    ) -> Result<(), CommandError> {
        branch.validate(sessions, source)?;
        let now = Instant::now();
        let mut offers = self.lock();
        offers.retain(|_, entry| {
            entry.result == DockResult::Pending || (entry.source != source && entry.deadline > now)
        });
        if offers.contains_key(&token)
            || offers
                .values()
                .any(|entry| entry.source == source && entry.result == DockResult::Pending)
        {
            return Err(CommandError::new(
                "this window already has a terminal move in progress",
            ));
        }
        offers.insert(
            token,
            Entry {
                source: source.into(),
                target: None,
                branch,
                claimed: false,
                attached: HashMap::new(),
                result: DockResult::Pending,
                deadline: now + OFFER_TIMEOUT,
            },
        );
        Ok(())
    }

    fn pending(entry: &Entry) -> bool {
        entry.result == DockResult::Pending && entry.deadline > Instant::now()
    }

    pub fn direct(&self, token: Uuid, source: &str, target: &str) -> Result<String, CommandError> {
        let mut offers = self.lock();
        let entry = offers.get_mut(&token).ok_or_else(unavailable)?;
        if !Self::pending(entry)
            || entry.source != source
            || entry.claimed
            || target == source
            || entry.target.is_some()
        {
            return Err(unavailable());
        }
        entry.target = Some(target.into());
        Ok(entry
            .branch
            .tab
            .title
            .clone()
            .unwrap_or_else(|| "Termru".into()))
    }

    pub fn claim(
        &self,
        token: Uuid,
        target: &str,
        sessions: &SessionManager,
    ) -> Result<DockBranch, CommandError> {
        let mut offers = self.lock();
        let entry = offers.get_mut(&token).ok_or_else(unavailable)?;
        if !Self::pending(entry)
            || entry.source == target
            || entry.claimed
            || entry
                .target
                .as_ref()
                .is_some_and(|expected| expected != target)
        {
            return Err(unavailable());
        }
        if entry.branch.panes.iter().any(|pane| {
            sessions
                .view_windows(&pane.session_id)
                .iter()
                .any(|window| window == target)
        }) {
            return Err(CommandError::new(
                "the destination already shows a session in this move",
            ));
        }
        entry.target = Some(target.into());
        entry.claimed = true;
        entry.deadline = Instant::now() + CLAIM_TIMEOUT;
        Ok(entry.branch.clone())
    }

    pub fn attach(
        &self,
        token: Uuid,
        target: &str,
        id: &str,
        channel: Channel<SessionUpdate>,
        sessions: &SessionManager,
    ) -> Result<(), CommandError> {
        let mut offers = self.lock();
        let entry = offers.get_mut(&token).ok_or_else(unavailable)?;
        if !Self::pending(entry)
            || !entry.claimed
            || entry.target.as_deref() != Some(target)
            || !entry.branch.panes.iter().any(|pane| pane.session_id == id)
            || entry.attached.contains_key(id)
            || sessions
                .view_windows(id)
                .iter()
                .any(|window| window == target)
        {
            return Err(unavailable());
        }
        let channel_id = channel.id();
        sessions.attach_view_now(id, target, channel)?;
        entry.attached.insert(id.into(), channel_id);
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub fn desktop_release_token(&self, source: &str) -> Option<Uuid> {
        self.lock().iter().find_map(|(token, entry)| {
            (entry.source == source && Self::pending(entry) && entry.target.is_none())
                .then_some(*token)
        })
    }

    pub fn commit(
        &self,
        token: Uuid,
        target: &str,
        sessions: &SessionManager,
    ) -> Result<(), CommandError> {
        let mut offers = self.lock();
        let entry = offers.get_mut(&token).ok_or_else(unavailable)?;
        if entry.target.as_deref() != Some(target) || !entry.claimed {
            return Err(unavailable());
        }
        if entry.result == DockResult::Committed {
            return Ok(());
        }
        if !Self::pending(entry) || entry.attached.len() != entry.branch.panes.len() {
            return Err(unavailable());
        }
        sessions.commit_dock_views(&entry.source, target, &entry.attached)?;
        entry.result = DockResult::Committed;
        entry.deadline = Instant::now() + OFFER_TIMEOUT;
        Ok(())
    }

    pub fn result(&self, token: Uuid, source: &str) -> Result<DockResult, CommandError> {
        self.lock()
            .get(&token)
            .filter(|entry| entry.source == source)
            .map(|entry| {
                if entry.result == DockResult::Pending && entry.claimed {
                    DockResult::Claimed
                } else {
                    entry.result
                }
            })
            .ok_or_else(unavailable)
    }

    pub fn cancel(
        &self,
        token: Uuid,
        caller: &str,
        sessions: &SessionManager,
    ) -> Result<DockResult, CommandError> {
        let mut offers = self.lock();
        let entry = offers.get_mut(&token).ok_or_else(unavailable)?;
        if entry.source != caller && entry.target.as_deref() != Some(caller) {
            return Err(unavailable());
        }
        Self::cancel_entry(entry, sessions);
        Ok(entry.result)
    }

    pub fn expire(&self, token: Uuid, sessions: &SessionManager) {
        let mut offers = self.lock();
        if let Some(entry) = offers.get_mut(&token)
            && entry.deadline <= Instant::now()
        {
            Self::cancel_entry(entry, sessions);
        }
    }

    pub fn window_destroyed(&self, window: &str, sessions: &SessionManager) {
        self.focused
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .retain(|label| label != window);
        self.hovered
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .retain(|source, target| source != window && target != window);
        for entry in self.lock().values_mut() {
            let target_gone = entry.target.as_deref() == Some(window);
            let source_gone_before_claim = entry.source == window && !entry.claimed;
            if target_gone || source_gone_before_claim {
                Self::cancel_entry(entry, sessions);
            }
        }
    }

    fn cancel_entry(entry: &mut Entry, sessions: &SessionManager) {
        if entry.result != DockResult::Pending {
            return;
        }
        if let Some(target) = &entry.target {
            for (id, channel_id) in &entry.attached {
                let _ = sessions.detach_dock_view(id, target, *channel_id);
            }
        }
        entry.result = DockResult::Cancelled;
        entry.deadline = Instant::now() + OFFER_TIMEOUT;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use termru_core::ids::{HostId, TabId};
    use termru_core::workspace::SplitDirection;

    fn channel() -> Channel<crate::state::SessionUpdate> {
        Channel::new(|_| Ok(()))
    }

    fn branch(manager: &SessionManager) -> DockBranch {
        let mut leaves = (0..2).map(|_| {
            let host = HostId::new();
            let pane_id = PaneId::new();
            let (session_id, _) = manager.register(
                host,
                termru_ssh::ConnectParams {
                    host: "example.test".into(),
                    port: 22,
                    username: "test".into(),
                    auth: vec![],
                    term: "xterm-256color".into(),
                    keepalive_seconds: 0,
                    timeouts: termru_ssh::ConnectTimeouts::default(),
                    known_hosts_path: Default::default(),
                    extra_known_hosts: vec![],
                    host_key_prompt: std::sync::Arc::new(termru_ssh::config::RejectUnknownHostKeys),
                    auth_prompt: std::sync::Arc::new(termru_ssh::NoAuthPrompts),
                    setup: Default::default(),
                },
                "main",
                channel(),
            );
            manager.set_status(&session_id, SessionStatusDto::Ready);
            (
                PaneNode::Leaf {
                    pane: pane_id,
                    host_id: Some(host),
                    local: false,
                },
                DockPane {
                    pane_id,
                    session_id,
                    title: "Test shell".into(),
                },
            )
        });
        let (first, a) = leaves.next().unwrap();
        let (second, b) = leaves.next().unwrap();
        DockBranch {
            tab: TabLayout {
                id: TabId::new(),
                title: Some("Two shells".into()),
                root: PaneNode::Split {
                    direction: SplitDirection::Rows,
                    ratio: 0.4,
                    first: Box::new(first),
                    second: Box::new(second),
                },
                active_pane: Some(b.pane_id),
            },
            panes: vec![a, b],
        }
    }

    #[test]
    fn the_source_keeps_every_view_until_the_whole_branch_is_attached() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);
        let token = Uuid::new_v4();
        broker
            .offer(token, "main", branch.clone(), &manager)
            .unwrap();
        assert!(broker.claim(token, "main", &manager).is_err());
        assert!(broker.direct(token, "other", "destination").is_err());
        broker.direct(token, "main", "destination").unwrap();
        assert!(broker.claim(token, "other", &manager).is_err());
        let claimed = broker.claim(token, "destination", &manager).unwrap();
        assert_eq!(claimed.tab, branch.tab);
        assert_eq!(broker.result(token, "main").unwrap(), DockResult::Claimed);
        assert!(broker.result(token, "destination").is_err());
        assert!(broker.claim(token, "destination", &manager).is_err());

        for (index, pane) in branch.panes.iter().enumerate() {
            let id = &pane.session_id;
            assert!(
                broker
                    .attach(token, "other", id, channel(), &manager)
                    .is_err()
            );
            broker
                .attach(token, "destination", id, channel(), &manager)
                .unwrap();
            assert!(
                broker
                    .attach(token, "destination", id, channel(), &manager)
                    .is_err()
            );
            if index == 0 {
                assert!(broker.commit(token, "destination", &manager).is_err());
                assert_eq!(manager.view_windows(id), ["main", "destination"]);
            }
        }

        broker.commit(token, "destination", &manager).unwrap();
        assert_eq!(broker.result(token, "main").unwrap(), DockResult::Committed);
        assert_eq!(
            broker.cancel(token, "main", &manager).unwrap(),
            DockResult::Committed
        );
        for pane in branch.panes {
            assert_eq!(manager.view_windows(&pane.session_id), ["destination"]);
        }
    }

    #[test]
    fn expiry_releases_staged_views_and_keeps_source_views() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);
        let token = Uuid::new_v4();
        broker
            .offer(token, "main", branch.clone(), &manager)
            .unwrap();
        broker.claim(token, "destination", &manager).unwrap();
        let id = &branch.panes[0].session_id;
        broker
            .attach(token, "destination", id, channel(), &manager)
            .unwrap();

        broker.lock().get_mut(&token).unwrap().deadline = Instant::now();
        broker.expire(token, &manager);

        assert_eq!(manager.view_windows(id), ["main"]);
        assert_eq!(broker.result(token, "main").unwrap(), DockResult::Cancelled);
        assert!(broker.commit(token, "destination", &manager).is_err());
        assert!(broker.claim(token, "other", &manager).is_err());
        assert!(
            broker
                .attach(token, "destination", id, channel(), &manager)
                .is_err()
        );
    }

    #[test]
    fn a_source_cannot_offer_another_windows_sessions() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);

        assert!(
            broker
                .offer(Uuid::new_v4(), "other", branch, &manager)
                .is_err()
        );
    }

    #[test]
    fn a_partial_failure_rollback_releases_only_the_channels_attached_by_the_offer() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);
        let token = Uuid::new_v4();
        let first = &branch.panes[0].session_id;
        let second = &branch.panes[1].session_id;
        broker
            .offer(token, "main", branch.clone(), &manager)
            .unwrap();
        broker.claim(token, "destination", &manager).unwrap();

        let staged = channel();
        let staged_id = staged.id();
        broker
            .attach(token, "destination", first, staged, &manager)
            .unwrap();
        let dead = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
        assert!(
            broker
                .attach(token, "destination", second, dead, &manager)
                .is_err()
        );
        assert_eq!(manager.view_windows(second), ["main"]);
        assert!(broker.commit(token, "destination", &manager).is_err());

        let independent = channel();
        let independent_id = independent.id();
        manager.add_view(first, "destination", independent);
        broker.cancel(token, "destination", &manager).unwrap();
        assert!(!manager.has_dock_view(first, "destination", staged_id));
        assert!(manager.has_dock_view(first, "destination", independent_id));
        assert_eq!(manager.view_windows(first), ["main", "destination"]);
        assert_eq!(manager.view_windows(second), ["main"]);
    }

    #[test]
    fn an_expired_attachment_cannot_change_a_later_offers_destination() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);
        let stale = Uuid::new_v4();
        let current = Uuid::new_v4();
        let id = &branch.panes[0].session_id;

        broker
            .offer(stale, "main", branch.clone(), &manager)
            .unwrap();
        broker.claim(stale, "destination", &manager).unwrap();
        broker.cancel(stale, "main", &manager).unwrap();
        broker
            .offer(current, "main", branch.clone(), &manager)
            .unwrap();
        broker.claim(current, "destination", &manager).unwrap();
        let current_channel = channel();
        let current_channel_id = current_channel.id();
        broker
            .attach(current, "destination", id, current_channel, &manager)
            .unwrap();

        assert!(
            broker
                .attach(stale, "destination", id, channel(), &manager)
                .is_err()
        );
        assert!(manager.has_dock_view(id, "destination", current_channel_id));
        assert_eq!(broker.result(current, "main").unwrap(), DockResult::Claimed);
    }

    #[test]
    fn closing_the_source_preserves_a_claimed_move_with_live_destination_views() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);
        let token = Uuid::new_v4();

        broker
            .offer(token, "main", branch.clone(), &manager)
            .unwrap();
        broker.claim(token, "destination", &manager).unwrap();
        let first = &branch.panes[0].session_id;
        let second = &branch.panes[1].session_id;
        broker
            .attach(token, "destination", first, channel(), &manager)
            .unwrap();
        broker.window_destroyed("main", &manager);
        manager.drop_window_views("main");
        broker
            .attach(token, "destination", second, channel(), &manager)
            .unwrap();
        broker.commit(token, "destination", &manager).unwrap();

        for pane in branch.panes {
            assert_eq!(manager.view_windows(&pane.session_id), ["destination"]);
        }
    }

    #[test]
    fn the_last_focused_window_has_the_highest_rank_until_it_closes() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        broker.focus("main");
        broker.focus("first");
        broker.focus("second");
        assert!(broker.focus_rank("second") > broker.focus_rank("first"));
        broker.focus("first");
        assert!(broker.focus_rank("first") > broker.focus_rank("second"));
        broker.window_destroyed("first", &manager);
        assert_eq!(broker.focus_rank("first"), None);
        assert!(broker.focus_rank("second") > broker.focus_rank("main"));
    }

    #[test]
    fn a_lost_destination_channel_prevents_detaching_any_source_views() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let branch = branch(&manager);
        let token = Uuid::new_v4();
        broker
            .offer(token, "main", branch.clone(), &manager)
            .unwrap();
        broker.claim(token, "destination", &manager).unwrap();
        for pane in &branch.panes {
            broker
                .attach(token, "destination", &pane.session_id, channel(), &manager)
                .unwrap();
        }

        let id = &branch.panes[1].session_id;
        let channel_id = broker.lock()[&token].attached[id];
        manager
            .detach_dock_view(id, "destination", channel_id)
            .unwrap();
        assert!(broker.commit(token, "destination", &manager).is_err());
        broker.cancel(token, "main", &manager).unwrap();

        for pane in branch.panes {
            assert_eq!(manager.view_windows(&pane.session_id), ["main"]);
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_native_desktop_release_can_only_target_the_unclaimed_source_offer() {
        let manager = SessionManager::new();
        let broker = DockBroker::default();
        let token = Uuid::new_v4();

        broker
            .offer(token, "main", branch(&manager), &manager)
            .unwrap();
        assert_eq!(broker.desktop_release_token("other"), None);
        assert_eq!(broker.desktop_release_token("main"), Some(token));
        broker.claim(token, "destination", &manager).unwrap();
        assert_eq!(broker.desktop_release_token("main"), None);
    }
}
