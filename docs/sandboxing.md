# Sandboxing

Monaw classifies each shell command before starting a process. The decision records the trust class, selected backend, isolation strength, network and filesystem policy, reason code, and whether an approval is required.

## Modes

- `off` / `disabled`: shell execution is disabled.
- `auto`: Docker is used for the narrow set of allowlisted local-inspection commands, self-contained Python snippets, and dangerous untrusted shapes that are safer when contained. Normal developer tooling, project scripts/imports, state-changing package commands, and PowerShell/cmd syntax use the advisory host runner under the selected permission mode.
- `enforce`: Docker is required for Docker-compatible commands; an unavailable or unpinned image returns `sandbox_backend_unavailable` or `docker_image_not_pinned`. Incompatible shells and commands outside the image allowlist fail closed with an actionable blocked decision; there is no host fallback.
- `host`: use the host runner under the selected permission mode, without filesystem or network isolation.
- `docker`: require Docker explicitly; incompatible shells and commands outside the image allowlist fail closed instead of falling back to the host.
- `local_restricted`: use the advisory host runner with process-group cleanup and approvals from the selected permission mode.

There is no WSL backend. Long-running sessions use the local host runners and are capped at a maximum lifetime; Docker sessions are not supported.

The local session lifetime is enforced by a background watchdog, even if the
agent stops polling. Both host runners create a process group and stop the
process tree on expiration. This is cleanup, not filesystem or network isolation.

## Isolation guarantees

- `strong`: Docker container isolation with `--network none` when network denial is requested, dropped capabilities, PID/memory/CPU limits, and a read-only root filesystem by default.
- `advisory`: `local_restricted` host execution with process-tree cleanup and resource/output limits. It does not isolate the filesystem or network.
- `none`: `local_direct` host execution. It is selected only as a compatibility fallback and follows the selected permission mode, subject to explicit folder/app confirmation rules.

Approval requests and the sandbox settings show the full environment of a command. In a finished step the chat shows one line, such as "Runs on your PC, no isolation"; open it for the details.

The shipped Docker image is pinned as `python:3.12-slim@sha256:<64-hex-digest>`. Settings can pull a tag and resolve it to an immutable digest. Resolution also probes which standard-library modules are actually importable in that exact image and caches the inventory under the immutable reference. The probe runs without network access, capabilities, or a writable root; each import uses a separate isolated interpreter. Cached inventories are bounded to the eight most recently probed images, so repinning does not accumulate them; an evicted image fails closed until it is probed again. If the image is unpinned, capability status reports `docker_image_not_pinned` and the Docker runner will not start.

Docker runs use the pinned Python image, not the host's toolchain. Auto routing is fail-safe: a command is sent to Docker only when every shell segment uses a known-safe image executable and any Python `-c` code is self-contained or uses imports verified against the exact image inventory. The shipped 3.12-slim image has a static offline fallback; it excludes removed modules, Windows-only modules, and Tk modules omitted by the slim image. An unsupported image without a matching probe fails closed to the host runner under the selected permission mode rather than borrowing the host interpreter's inventory. Because the representative status probe uses an allowlisted coreutil, Docker can look healthy while Python imports are not usable there; capability status therefore reports `python_import_support` as `probed`, `builtin_fallback`, or `unavailable` with a matching explanation. Explicit `shell=bash` does not bypass this compatibility check. Unknown tools, project scripts/imports, process-spawning Python code, and state-changing package commands are routed to the host runner under the selected permission mode in auto mode and blocked in `docker`/`enforce` modes. Process detection covers the `os.exec*` and `os.spawn*` families plus `os.popen`, `os.posix_spawn*`, and subprocess convenience APIs. A self-contained `python -c` snippet and contained dangerous pipeline can remain in Docker. Docker denies network access by default; a requested allow mode uses Docker's normal bridge network and is not a network-isolated run. `direct_rw` writes through the allowed workspace bind, `copy_out` copies changed/new regular files back from a temporary workspace, and `discard` leaves container changes ephemeral.

## Workspace and writes

The agent workspace is an allowed bind root by default. `direct_rw` mounts the effective workdir read-write. `copy_out` executes in a temporary run workspace and safely copies only changed/new regular files back after the command; deletions are not propagated and symlinks are rejected, subject to configured bind-root, copy-in, and copy-out size limits. `discard` does not expose a host workdir to the container and all container changes are ephemeral.

## Sessions

`exec_start` starts a local long-running command, `exec_poll` reads output and artifact paths, `exec_write_stdin` re-applies command and permission policy to every input payload, and `exec_stop` stops the command and every process it started. A command that ends with a non-zero exit code is reported as an error with that code. Long output keeps its start and end, with a marker for what was left out; the artifact holds all of it. A completed session remains readable until cleanup; stale sessions are killed and expired.

## Environment and troubleshooting

Subprocesses receive a minimal environment allowlist. Secret-looking explicit variables are rejected with `secret_env_not_supported`. Explicit variables that change which code runs (`PATH`, `PATHEXT`, `COMSPEC`, `PSModulePath`, `NODE_OPTIONS`, `PYTHONPATH`, `PYTHONSTARTUP`, `BASH_ENV`, `LD_*`, `GIT_SSH_COMMAND`, `GIT_CONFIG*`, `NPM_CONFIG_*`, pip index URLs and similar) are rejected with `code_loading_env_not_supported`, because approval previews show the exact command while hiding explicit environment values. All runners clamp execution time and captured output; Docker also applies container resource limits.

- `sandbox_backend_unavailable`: install/start Docker, resolve a pinned image, or choose auto/host mode.
- `docker_image_not_pinned`: use **Resolve & pull** in Settings or enter an immutable `name@sha256:<digest>` reference.
- `shell_execution_disabled`: change the mode from `off` only if shell execution is intended.
- `unsupported_shell_for_backend`: Docker supports bash commands only; `auto` reports a host fallback under the selected permission mode for incompatible shell syntax, while `docker`/`enforce` block it.

## Command classification

Before choosing a backend, each command is classified as `blocked`, `untrusted`, `host_required` or the default profile. Matching runs on the command as written and on a copy with line continuations joined and PowerShell backtick and cmd caret escapes removed, so `i`ex` and `c^url` match like `iex` and `curl`.

- `blocked` (never runs): recursive deletes of a drive, the filesystem root, the home folder or a system folder in any flag order or shell (`rm -r -f /`, `rd /s /q C:\`, `ri C:\ -r -fo`); registry writes through `reg` or PowerShell registry drives; shadow-copy deletion; disk wiping; Defender preference changes; firewall changes; boot and ownership changes. Deleting an ordinary absolute path such as `/tmp/build` is not blocked.
- `untrusted` (requires direct user review on the host in Default/Auto Review): download-and-run with or without a pipe (`iex (irm …)`, `bash -c "$(curl …)"`, `curl … | python`, download to a file then run it), encoded PowerShell (`-EncodedCommand`, `-enc`, `-e`), Windows downloaders and remote installers (`certutil -urlcache`, `bitsadmin /transfer`, `mshta`, `regsvr32 /i:http…`, `msiexec http…`), package installs and package runners (`npm i/add`, `yarn/pnpm/bun add`, `npx -y`, `uvx`, `pipx run`, `winget/choco/scoop/gem/cargo/go install`, `Install-Module`), and clone-then-run.

`backend/app/agent/tests/test_sandbox_adversarial.py` holds these shapes, plus ordinary lookalikes that must stay unflagged.

## Permission and execution boundaries

Permission mode controls approval; sandbox mode controls where a permitted command runs. Default asks once; Auto Review checks the same pending ticket. Docker/enforce stay fail-closed when Docker is unavailable or a command is incompatible.

Two host-routing hints can request approval in Default/Auto Review. Full Access suppresses these generic hints while preserving explicit folder/app confirmation rules:

- A host run while Docker is available, unless the user chose `host` or `local_restricted` in settings. In `auto` this covers PowerShell/cmd syntax, developer tooling, project scripts and package commands. The selected permission mode decides whether review is required.
- An `untrusted` command (download-and-run pipelines, package installs, clone-and-run) on the host. When review is required, these are `user_review_only`: Auto Review cannot approve that ticket, so it waits for the user.

Host runs are marked with an amber **On your PC** badge on the collapsed command group and on the command's own row, and the environment panel and approval card turn amber. `execution_environment.on_host`, `always_ask` and `user_review_only` carry the same facts for clients, including in the finished command's result. Conversation history also returns `on_host` for each tool call, read from the full output, because history previews are too short to contain the disclosure.

The manager reclassifies the actual command rather than trusting a caller's preview or profile, enforces configured resource ceilings, and rejects backend mismatch. A requested network allowance cannot override configured container network denial. `allow_with_approval` permits container network for commands authorized by the selected permission mode. Host execution has no network or filesystem isolation; container network and copy-out settings do not impose those guarantees on host commands. Docker keeps its image environment rather than inheriting Windows PATH and shell variables.

Approvals, resumed approval notices, session and command results expose the same `sandbox.execution_environment` disclosure: selected backend, shell, host/effective workspace, filesystem and network behavior, write strategy, approval requirement, and selection reason. Host commands explicitly report that configured network denial and Docker discard/copy-out do not apply. Docker `discard` does not expose the host workspace; `copy_out` uses a temporary copy and returns only changed/new regular files; `direct_rw` permits workspace modifications and deletions directly. Container paths outside the workspace remain ephemeral.

Approval replay reclassifies under current settings and re-enters the existing permission gate when the disclosed backend, workspace, shell, network/filesystem/write policy, mode/profile, approval requirement, or Docker runtime configuration changes. A legacy ticket without this snapshot must also pass the current gate. The final manager check refuses material changes between classification and dispatch with `execution_environment_changed`; retrying obtains a fresh decision. Docker/enforce never silently switch to host execution. Long-running sessions still use host execution only and disclose that boundary; Docker/enforce sessions remain unsupported.

`GET /api/sandbox/status` and Settings show a representative command under **saved** settings, not a promise about every subsequent command or an unsaved draft. Their `execution_environment` uses the same presentation; each command is classified independently. Shell isolation does not contain desktop automation, personal Chrome, or external MCP servers. See [Browser automation](browser-automation.md) for the separate navigation-target policy and its limits.

## Workspace staging and copy-back

With `copy_out`, Monaw stages only regular, single-link files. Symlinks, Windows
junctions/reparse points, and special files are excluded. Blocked child paths are
excluded as well; a `direct_rw` mount containing a blocked child is rejected
because a bind mount cannot hide that child. User folders named `input` and
`output` are preserved as ordinary workspace content.

Copy-in and copy-out enforce their separate byte budgets and a 10,000-entry
workspace scan limit. Content hashes identify changed files even when their size
and timestamp stay the same. Before publication, Monaw validates every output
path, rejects links and protected destinations, and checks the host file against
the content staged before the command. Conflicts preserve the newer host file.
All planned files are checked before publication starts, and each replacement
uses a temporary file followed by an atomic rename. File deletions are not copied.

Only successful commands publish staged changes. Failed, cancelled, or timed-out
commands leave the host workspace unchanged under `copy_out`; their captured
stdout/stderr remain available. Docker removal attempts have a bounded timeout,
so an unresponsive daemon cannot block cancellation indefinitely. A daemon outage
can still prevent removal; inspect Docker for remaining `monaw-sandbox-*`
containers after such an outage. `direct_rw` changes are immediate and cannot be
rolled back by this publication gate.

These checks do not make the whole workspace a transaction: a host filesystem
failure during publication can leave earlier files published. They also do not
isolate Monaw from a hostile process running as the same host user and racing
filesystem changes. Byte budgets bound staging and publication, not the amount
a running container can write into a writable bind mount. Native Windows
isolation and isolated long-running Docker sessions remain future work.

Implementation references: [Python filesystem metadata](https://docs.python.org/3/library/os.html#os.lstat),
[Windows reparse-point attributes](https://docs.python.org/3/library/stat.html#stat.FILE_ATTRIBUTE_REPARSE_POINT),
and [Docker security boundaries](https://docs.docker.com/engine/security/).

## Permission mode and explicit confirmation

Sandbox routing and approval policy are separate. Full Access permits ordinary host commands, including commands whose sandbox routing carries an advisory `always_ask` hint; that hint is not a persistent user exception. An explicit **Require confirmation** rule on the effective working folder still requires approval, and the selected execution environment remains visible beside the exact command preview. Full Access does not override hard sandbox denials, protected paths, or disabled shell execution. In Default/Auto Review, host hints can still require review under the selected mode.
