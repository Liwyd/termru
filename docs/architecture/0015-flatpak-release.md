# ADR 0015: Flatpak packages the tested Linux executable

* Status: Accepted
* Date: 2026-12-04

## Context

Release tags already build and test Debian packages. Flatpak adds another
Linux installation format with its own runtime and permission boundary.

## Decision

The release pipeline passes the executable from the Debian build to a
separate Flatpak job. That job stages metadata, icons and licenses, checks
dynamic libraries inside GNOME Platform 51, and exports an x86_64 bundle.
It uses the Platform for staging because no compilation occurs there; a
second Rust/npm build and the compiler SDK are unnecessary.

The bundle is published on GitHub Releases with checksums. Missing Debian
or Flatpak artifacts block publication. Flathub submission and signing are
separate work.

The sandbox permits display/GPU access, networking, the desktop credential
service, the SSH-agent socket, and read-only access to `~/.ssh`. File
selection uses the desktop portal. The local terminal runs `/bin/sh` in
the sandbox; no host-execution permission is granted.

## Consequences

* The native and Flatpak packages share the tested executable. The runtime
  check rejects incompatible sonames or glibc requirements before export.
* Flatpak app data is separate from native app data; existing databases are
  not migrated automatically.
* Native packages remain available for users who need a host shell.
* Runtime updates require deliberate compatibility testing. A successful
  bundle build does not replace a real window and credential-store test.
