# Monaw roadmap

**Do it once. Let Monaw handle it next time.** After a successful task, users should be able to save the steps they trust, run them with fresh inputs and check the result against its sources.

## Proposed direction

These versions describe the proposed order of work. Feedback from the v1.3 pilot will guide later priorities.

| Version | Focus | What users should be able to do |
| --- | --- | --- |
| **[v1.3](v1.3-implementation-plan.md)** | Verified Playbooks | Turn a successful task into a reusable workflow, test it with new inputs, schedule a specific version and inspect the evidence behind each result. |
| **[v1.4](companion.md)** | Mascot companion | Keep a small Monaw mascot above other windows, ask quick questions, and share a reviewed screen snapshot for help. |
| v1.5 | Proactive monitoring | Trigger checks when a file arrives or a web source changes and receive alerts about new issues. |
| v1.6 | Portable templates | Share reviewed workflows with version history and reconnect each recipient's own data sources. |
| v2.0 | Team automation | Coordinate shared workflows, approvals and execution across authorized devices. |

## In development · v1.4

The [mascot companion](companion.md) adds compact chat and explicit, reviewed screen snapshots. Later observation modes will be evaluated after the on-demand experience. [Local models](local-models.md) are available through servers you run.

## In beta · v1.3

[Windows beta 1](v1.3.0-beta.1-release-notes.md) is a manual download. [Try the two-day example](report-workflows.md) without signing into a store or setting up a model. Stable installations remain on the regular update channel.

The first pilot compares two local inventory reports. A user confirms how to match product codes and convert cartons to units. On the next run, Monaw reuses confirmed rules, shows which rows disagree and flags stale or incomplete inputs. The original files and store inventory stay unchanged.

Inventory is a test case for recurring Windows work. We will measure how often people reuse the workflow, how much hands-on time it saves and whether it misses any discrepancies. See the [v1.3 implementation plan and acceptance cases (中文)](v1.3-implementation-plan.md).

## Shipped

- [v1.2.2](v1.2.2-release-notes.md) added chat controls, in-turn questions and an optional [browser preview](browser-automation.md#watch-a-background-page). Eligible runs can be saved as [browser](browser-automation.md#browser-playbooks) or [desktop Playbooks](computer-use.md#desktop-playbooks).
- [v1.2.1](v1.2.1-release-notes.md) improved connector discovery, chat cleanup and background automation.
- [v1.1](v1.1-implementation-plan.md) focused on durable execution, recovery, file previews, Undo, Pause and Continue.
