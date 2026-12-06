<div align="center">

# Coordinator for Paseo

**See only what needs you, across every coding agent you run.**

A [Paseo](https://paseo.sh) plugin that watches your coding agents and brings you<br>
the decisions, permissions, questions and errors that need a person.

[![Paseo](https://img.shields.io/badge/Paseo-%E2%89%A50.18.0-black)](https://paseo.sh)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**English** · [한국어](README.ko.md)

</div>

![Progress: one row per workspace, agent cards grouped by how much they wait on you](assets/progress.png)

## Why

When agents write the code, you are the bottleneck. You have to understand what changed, make the calls only a person can make, and correct an agent that goes the wrong way. Coordinator turns long conversations into short cards so you can do this quickly and correctly.

- **Only what needs you.** Stopped decisions, permission requests, questions, errors and tasks only you can do.
- **The agent's own words.** Questions and options appear exactly as the agent wrote them.
- **Facts from records, not a model.** Assumptions, hard-to-undo changes, overlapping files and failing checks come from records, Paseo and git.
- **A log of decisions to review.** Decisions agents made on their own, with evidence, assumptions and diffs. Revert or redirect them in one place.

## Features

| | |
| --- | --- |
| **Inbox** | Needs my decision, My tasks and To review, with the card that waited longest first. |
| **Decision cards** | Background lines with sources, what you must not miss, then the agent's question and options. |
| **Coordinator** | After each turn, finds a session waiting on you, picks out tasks only you can do and checks reports of finished work. |
| **Fact answers** | Answers an agent's question about a branch, pull request or changed files from Paseo and git, not from a model. |
| **Progress** | Every agent on the host by workspace, with pull request state, decisions and changed files. |
| **Requests** | Give a running workspace more work. An idle agent gets it now, a busy one when its turn ends. |

<p>
  <img src="assets/inbox.png" alt="Inbox: a stopped-decision card with background lines, must-not-miss lines, the agent's question and its options" width="49%">
  <img src="assets/review.png" alt="My tasks, To review with Looks right, Revert and Redo differently, and Answered for you" width="49%">
</p>

## How it works

```
Agent meets a choice your messages and the repo do not settle
  └─ record_decision → the plugin decides
       ├─ stop      scope, data shape, interface, user-visible behavior,
       │            hard to undo, or rests on an assumption
       │            → the agent asks once and waits → a card in "Needs my decision"
       └─ continue  recorded → one line in "To review"
```

Agents in watched projects get four tools: `record_decision`, `add_followup` (work for later), `request_action` (a task only you can do) and `report_work` (finished or blocked). After every turn, a hidden coordinator run reads the conversation and fills the gaps those tools leave.

The coordinator does not start agents, approve for you, merge pull requests or clean up branches. You still plan and direct the work.

See [OVERVIEW.md](OVERVIEW.md) for the full behavior and limits.

## Getting started

**Requirements:** Paseo 0.18.0 or later with plugins enabled, and `git` in the watched projects. Tested on macOS with Claude agents.

1. Install the plugin.

   ```bash
   paseo plugin install github:cyb9701/paseo-coordinator
   ```

2. Open **Coordinator** from the sidebar.
3. Go to **Settings** and choose the projects to watch.

New sessions in those projects get the tools when they open. Open sessions get them when they reopen. With no project chosen, the plugin changes no session.

## Privacy

- State lives in `~/.paseo/plugin-data/paseo-coordinator/state.json` (or under `$PASEO_HOME`), readable only by your account.
- The plugin runs only read-only `git` commands. It does not call GitHub.
- Hidden coordinator and summary agents run without tools or in a mode where the plugin denies every permission request.

See [What it reads, runs and stores](OVERVIEW.md#what-it-reads-runs-and-stores) for details.

## Documentation

| Document | Contents |
| --- | --- |
| [OVERVIEW.md](OVERVIEW.md) · [한국어](OVERVIEW.ko.md) | Full behavior, screens, data and limits |
| [RULES.md](RULES.md) | What agents record and when they stop (Korean) |
| [DESIGN.md](DESIGN.md) | Roles, screens, data and Paseo hooks (Korean) |

## Development

```bash
npm ci
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-coordinator
paseo plugin reload paseo-coordinator   # after each change
```

There is no build step and no runtime dependency beyond Paseo. [Marked](https://github.com/markedjs/marked) is bundled in `client/vendor/marked/` ([notices](THIRD_PARTY_NOTICES.md)). Releases are `vX.Y.Z` tags made from conventional commits.

## License

[MIT](LICENSE)
