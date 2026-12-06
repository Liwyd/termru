import { invoke } from './ipc-backend';
import type { Channel } from './ipc-backend';
import type {
  AppInfo,
  ConflictView,
  FileEntry,
  FileListing,
  FilesDeleted,
  GeneratedIdentity,
  Group,
  Host,
  HopSecrets,
  HostExecReview,
  HostKeyPromptRequest,
  Identity,
  IdentityBinding,
  Tag,
  Preferences,
  PublicKeyInfo,
  RecentHost,
  LocalOpened,
  SessionGeometry,
  SessionInfo,
  SessionSecrets,
  SessionUpdate,
  SshConfigImportReport,
  SshConfigPreview,
  SyncOutcome,
  SyncStatus,
  DeviceView,
  TransferUpdate,
  WorkspaceDoc,
} from './types';

/**
 * Typed wrappers around the Tauri command surface. Argument names are
 * camelCase; Tauri maps them to the Rust `snake_case` parameters.
 */
export const api = {
  appInfo: () => invoke<AppInfo>('app_info'),

  hostList: () => invoke<Host[]>('host_list'),
  recentList: () => invoke<RecentHost[]>('recent_list'),
  /**
   * Saves a host. `approveExec` is for a save the user made in the editor
   * of this device: it also approves the host's startup command, agent
   * forwarding, environment and exposed forwards as saved. Any other save
   * (a folder move) leaves the approval alone.
   */
  hostSave: (host: Host, approveExec = false) =>
    invoke<Host>('host_save', approveExec ? { host, approveExec: true } : { host }),
  /** The exec-like fields of a host and whether this device approved them. */
  hostExecReview: (id: string) => invoke<HostExecReview>('host_exec_review', { id }),
  /**
   * Approves the fields the review showed. The backend recomputes the hash
   * from the stored host and refuses it when the fields changed meanwhile.
   */
  hostExecApprove: (id: string, hash: string) => invoke<void>('host_exec_approve', { id, hash }),
  hostDelete: (id: string) => invoke<void>('host_delete', { id }),
  hostSetFavorite: (id: string, favorite: boolean) =>
    invoke<void>('host_set_favorite', { id, favorite }),

  groupList: () => invoke<Group[]>('group_list'),
  groupSave: (group: Group) => invoke<Group>('group_save', { group }),
  groupDelete: (id: string) => invoke<void>('group_delete', { id }),

  tagList: () => invoke<Tag[]>('tag_list'),
  tagSave: (tag: Tag) => invoke<Tag>('tag_save', { tag }),
  tagDelete: (id: string) => invoke<void>('tag_delete', { id }),

  identityList: () => invoke<Identity[]>('identity_list'),
  identitySave: (identity: Identity) => invoke<Identity>('identity_save', { identity }),
  identityDelete: (id: string) => invoke<void>('identity_delete', { id }),
  identityBind: (id: string, keyPath: string) => invoke<void>('identity_bind', { id, keyPath }),
  identityUnbind: (id: string) => invoke<void>('identity_unbind', { id }),
  identityBindings: () => invoke<IdentityBinding[]>('identity_bindings'),
  /**
   * Generates an ed25519 key in the app's key folder and an identity bound
   * to it. A non-empty passphrase encrypts the key; `rememberPassphrase`
   * keeps it in the credential store.
   */
  identityGenerate: (
    name: string,
    comment: string | null,
    passphrase: string | null,
    rememberPassphrase: boolean,
  ) =>
    invoke<GeneratedIdentity>('identity_generate', {
      name,
      comment,
      passphrase,
      rememberPassphrase,
    }),
  /** The public key of the key file an identity is bound to; null when none is. */
  identityPublicKey: (id: string) => invoke<PublicKeyInfo | null>('identity_public_key', { id }),

  prefsGet: () => invoke<Preferences>('prefs_get'),
  prefsSet: (prefs: Preferences) => invoke<void>('prefs_set', { prefs }),

  sessionOpen: (
    hostId: string,
    options: {
      cols: number;
      rows: number;
      secrets: SessionSecrets;
      /** Secrets for jump hosts, by host id (`options` keeps the backend's field names). */
      hop_secrets?: HopSecrets;
    },
    channel: Channel<SessionUpdate>,
  ) => invoke<string>('session_open', { hostId, options, channel }),
  /** Starts a shell on this machine (the login shell, in the home directory). */
  sessionOpenLocal: (geometry: SessionGeometry, channel: Channel<SessionUpdate>) =>
    invoke<LocalOpened>('session_open_local', { geometry, channel }),
  sessionRetry: (id: string, geometry: SessionGeometry, channel: Channel<SessionUpdate>) =>
    invoke<void>('session_retry', { id, geometry, channel }),
  sessionDuplicate: (id: string, geometry: SessionGeometry, channel: Channel<SessionUpdate>) =>
    invoke<string>('session_duplicate', { id, geometry, channel }),
  sessionClose: (id: string) => invoke<void>('session_close', { id }),
  /**
   * Releases the views the calling window holds on a session, without
   * closing it (a tab moved to another window). The backend command is
   * requested; callers treat a failure as "nothing to release".
   */
  sessionDetach: (id: string) => invoke<void>('session_detach', { id }),
  sessionWrite: (id: string, data: number[]) => invoke<void>('session_write', { id, data }),
  sessionResize: (id: string, cols: number, rows: number) =>
    invoke<void>('session_resize', { id, cols, rows }),
  sessionList: () => invoke<SessionInfo[]>('session_list'),

  hostKeyPromptResolve: (id: string, trust: boolean) =>
    invoke<boolean>('host_key_prompt_resolve', { id, trust }),
  /**
   * Answers an authentication question: one answer per prompt, in order, or
   * `null` to cancel. Resolves to false when nobody waits for it any more.
   */
  authPromptResolve: (id: string, answers: string[] | null) =>
    invoke<boolean>('auth_prompt_resolve', { id, answers }),

  /**
   * Files of a session (SFTP), on the connection the session already has.
   * `path` is a POSIX path; an empty one (or `~`) is the home folder. A
   * failure carries a `code` next to its `message` (see `FileErrorCode`).
   */
  sftpList: (sessionId: string, path: string) =>
    invoke<FileListing>('sftp_list', { sessionId, path }),
  sftpStat: (sessionId: string, path: string) =>
    invoke<FileEntry>('sftp_stat', { sessionId, path }),
  sftpMkdir: (sessionId: string, path: string) => invoke<void>('sftp_mkdir', { sessionId, path }),
  /** Rejects with `code: 'exists'` when `to` is taken and `overwrite` is off. */
  sftpRename: (sessionId: string, from: string, to: string, overwrite = false) =>
    invoke<void>('sftp_rename', { sessionId, from, to, overwrite }),
  /** A folder with entries needs `recursive` (the caller asks first). */
  sftpDelete: (sessionId: string, path: string, recursive = false) =>
    invoke<FilesDeleted>('sftp_delete', { sessionId, path, recursive }),
  /**
   * Starts uploading a local file; resolves to the transfer id at once and
   * reports on `channel` until `done`, `failed` or `cancelled`. Rejects with
   * `code: 'exists'` when the target is there and `overwrite` is off.
   */
  sftpUpload: (
    sessionId: string,
    localPath: string,
    remotePath: string,
    overwrite: boolean,
    channel: Channel<TransferUpdate>,
  ) => invoke<string>('sftp_upload', { sessionId, localPath, remotePath, overwrite, channel }),
  sftpDownload: (
    sessionId: string,
    remotePath: string,
    localPath: string,
    overwrite: boolean,
    channel: Channel<TransferUpdate>,
  ) => invoke<string>('sftp_download', { sessionId, remotePath, localPath, overwrite, channel }),
  /** Stops a transfer; false when it is not running any more. */
  sftpCancel: (transferId: string) => invoke<boolean>('sftp_cancel', { transferId }),

  layoutSave: (doc: WorkspaceDoc) => invoke<void>('layout_save', { doc }),
  layoutLoad: () => invoke<WorkspaceDoc | null>('layout_load'),

  sessionAttach: (id: string, channel: Channel<SessionUpdate>) =>
    invoke<void>('session_attach', { id, channel }),
  windowOpenSession: (id: string, title: string) =>
    invoke<string>('window_open_session', { id, title }),
  windowClose: (label: string) => invoke<void>('window_close', { label }),

  secretSet: (hostId: string, kind: 'password' | 'passphrase', value: string) =>
    invoke<void>('secret_set', { hostId, kind, value }),
  secretDelete: (hostId: string, kind: 'password' | 'passphrase') =>
    invoke<void>('secret_delete', { hostId, kind }),
  secretHas: (hostId: string, kind: 'password' | 'passphrase') =>
    invoke<boolean>('secret_has', { hostId, kind }),

  /**
   * Reads `~/.ssh/config` (and what it includes) and lists its hosts, marking
   * those the library already has. A missing file is `found: false`.
   */
  sshConfigPreview: () => invoke<SshConfigPreview>('ssh_config_preview'),
  /**
   * Imports the hosts with these aliases (from the preview), the jump hosts
   * they route through and an identity per key file, in one transaction.
   * Key files are only referenced by path, never read or copied.
   */
  sshConfigImport: (selection: string[]) =>
    invoke<SshConfigImportReport>('ssh_config_import', { selection }),

  syncStatus: () => invoke<SyncStatus>('sync_status'),
  syncSignIn: (serverUrl: string, email: string, password: string, deviceName: string) =>
    invoke<SyncStatus>('sync_sign_in', { serverUrl, email, password, deviceName }),
  syncSignOut: () => invoke<void>('sync_sign_out'),
  syncNow: () => invoke<SyncOutcome>('sync_now'),
  syncConflicts: () => invoke<ConflictView[]>('sync_conflicts'),
  syncResolveConflict: (recordId: string, keepLocal: boolean) =>
    invoke<void>('sync_resolve_conflict', { recordId, keepLocal }),
  /**
   * Deletes the account on the sync server (it checks the password again),
   * then forgets the server on this device. Hosts, identities and preferences
   * stay. Answers with the status of the signed-out device.
   */
  syncDeleteAccount: (password: string) => invoke<SyncStatus>('sync_delete_account', { password }),
  syncDevices: () => invoke<DeviceView[]>('sync_devices'),
  syncRenameDevice: (deviceId: string, name: string) =>
    invoke<void>('sync_rename_device', { deviceId, name }),
  syncRevokeDevice: (deviceId: string) => invoke<void>('sync_revoke_device', { deviceId }),
};

export type { HostKeyPromptRequest };
