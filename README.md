# Coordinator for Paseo

A [Paseo](https://paseo.sh) plugin for people who run many coding agents across many projects and workspaces. It watches the agents in the projects you choose and brings you only what needs a person, with the context to decide quickly: decisions an agent stopped on, permission requests, questions and errors. It also keeps a log of the decisions agents made on their own, each with its evidence, assumptions and diff, so you can check them in one place.

After every turn that ends normally, a hidden coordinator run reads that conversation: it marks a session waiting on you with a one-sentence question and a reply you can send, picks out what only you can do, and checks a report of finished work against the conversation. When an agent asks you only for a fact the plugin can read (a workspace's branch, its pull request, the files it changed, which workspaces changed a file), the plugin reads the value from Paseo and git and answers the agent itself; you see what it sent in the inbox. "Check sessions" runs the coordinator again over every idle session, and a separate coordinator chat answers questions about what it recorded.

You still create workspaces, plan and direct the work. The coordinator does not split requests, start worker agents, approve or choose for you, merge pull requests or clean up branches.

## Why

The person is the bottleneck when agents write the code. While agents work, you have to do three things:

- Understand the situation around a change accurately.
- Make the decisions that need a person, and make them correctly.
- Correct an agent that goes the wrong way.

This plugin lets you do all three from short cards instead of long conversations. That rule shapes every screen:

- What you choose from is what the agent wrote. The question and its options appear as the agent put them in its question window.
- Facts that must not be wrong come from records, Paseo and git, never from a model. Examples are assumptions the agent did not verify, decisions that are hard to undo, files another workspace also changed, failing checks, and the branch or pull request state sent to an agent.
- Text a model wrote, such as the background lines on a decision card, names its source. The original is one press away.
- The inbox holds only what needs you. "To review" lists the decisions agents made on their own, so you can revert or redirect them, and the reports of finished work the coordinator found at odds with the conversation. Other reports of finished work do not become cards.

[한국어 소개](OVERVIEW.ko.md)

![Progress: rows per workspace with agent cards by how much they wait on you (an agent that stopped on decisions and one the coordinator found asking to push wait on you; one finished with a decision to review), and a workspace's decisions open below its row, one line each](assets/progress.png)

## How it works

```
You start an agent in a watched project and give it work
  → The agent meets a choice your messages and the repository do not settle
  → It calls record_decision before acting: a one-line title, what, why, alternatives,
    evidence (checked or assumed), whether it rests on an assumption, how hard to undo, files
  → The plugin decides
      ├─ stop: scope, data shape, interface, user-visible behavior, hard to undo, or rests on an assumption
      │     → the agent asks about all stopped decisions at once (its question tool, or one message) and waits
      │     → one short card per agent in "Needs my decision"; your answer goes back as one message
      └─ continue: recorded, the agent goes on
            → one line per decision to review: Looks right, Revert, or Redo differently
```

Work outside the request goes to the request list as a suggestion through `add_followup` instead of being done now. Something only you can do (run a command, set a secret, ask a vendor for an account) becomes a task card under "My tasks" through `request_action`, with the exact command; the agent goes on, and pressing "Done" tells it.

Sub-agents (agents started by another agent) are not tracked. The agent that started them handles their questions and decisions; only that agent's own decisions and questions reach your inbox. When an agent finishes or gets blocked it reports once through `report_work`, with a one-line title, what it did and its evidence. A blocked report is a card in "Needs my decision" until you close it, the same agent reports again, or the agent finishes a turn after a message that reached it after the report. The turn that made the report does not close it. A closed report still shows as the last report on the agent's Progress card. A report of finished work makes no card: its title shows on the agent's Progress card, and the coordinator checks it when the turn that made it ends.

### The coordinator

Cards come from signals first. When an agent in a watched project ends a turn normally (not failed or cancelled), a hidden one-off coordinator run reads that session and, in one model call:

- Judges a turn that ended with no card (no permission request, question window, error, stopped decision or blocked report): a question card with a reply you can send, or nothing (an agent that only says it finished gets no card).
- Picks out what the agent's last message hands you to do and makes a task card for each, even when the session already has a card or the agent started working again (an agent that asked "please run this command" in the middle of a long message, while a stopped decision was open, used to get no card for it). It picks out only what needs your own account, credentials, device or presence, or contacting someone outside the run (set a secret in a console, ask a vendor, check the app store console); never work the agent can do itself (committing, splitting commits, pushing, running tests), a question you answer in a reply, or something you already told the agent to do.
- Reviews the report of finished work the agent left in that turn. "Verified" when the conversation supports it: the report closes. "Needs a person" with a short note when the report disagrees with the conversation (it claims what the conversation contradicts, leaves out a failure the conversation shows, or claims work that was not done): it goes to "To review", since the agent may be on the wrong path. The run reads messages, not command output, so a claim the conversation does not mention is not a disagreement by itself. A blocked report is not reviewed; it already waits for you.

It reads the session's recent conversation up to the end of that turn (the last 12 exchanges), takes tasks only from the agent's last message, and skips a message it already read for tasks and anything already on your list. It also reads the answers you picked in the agent's question window, and shortens a long message in the middle so the agent's last words stay (it once asked again about a question you had already answered, because the answer was missing and a long table pushed the agent's last message out). The plugin records question windows from Paseo's permission hooks, so this works the same for Claude, Codex and any other provider. Reports from sub-agents and messages from other agents or tools are read as theirs, never as yours: the agent that receives them decides whether to bring them to you. If the conversation moves on while it judges, the judgment is dropped; the tasks and the review stay. It is always on.

This run is the only place a judgment is defined (decided 2026-12-01). The plugin used to judge sessions twice, with two different prompts: in this run, then called the question finder, and in a coordinator session started for each digest you pressed. Reports were reviewed only in that digest, which ran rarely: 2 of 79 reports were ever reviewed.

It makes cards and messages an agent for one thing only: a question that asks you solely for one of these facts, with no choice, approval or permission in it.

| Fact | Target | Read from |
| --- | --- | --- |
| `branch` | a workspace | Paseo's git info |
| `pullRequest`: number, state, merged, draft, checks and failed checks, review decision | a workspace | Paseo's GitHub info, only when Paseo fetched it after the agent asked |
| `changedFiles` against the workspace's base | a workspace | `git diff`, read fresh |
| `fileChangedBy`: which workspaces changed a path (or a path ending in it) | a relative path | `git diff` of every watched workspace, read fresh |

The coordinator only names the fact and its target: a workspace id from a list of ids and names it is given (never their values), or the path. The plugin reads the current value and sends a fixed text that names the target, the value, the source and the time, marked as information and not your decision. The coordinator never writes that text, so a wrong value cannot reach the agent. When the target is not in the list, the value cannot be read (no branch, no base branch, GitHub info missing, stale or failing, one workspace unreadable) or the fact is not in the table, you get the normal question card and nothing is sent. When the conversation moves on while it judges, nothing is sent. Each answer is kept under "Answered for you" in the inbox. This reverses the 2026-11-28 rule that the per-turn run never messages agents, for these facts only (decided 2026-12-01).

### Check sessions

```
You press "Check sessions"
  → the same coordinator run goes over every idle session in the watched projects again,
    including messages it already read
  → each open report of finished work not yet checked is compared with the conversation
    up to the end of the turn that made it
  → at most two runs at once; the button reads "Checking… 3/7" and a second press is refused
```

It catches sessions the per-turn run missed (a plugin restart, a failed run) and reports from earlier turns. It does not start or message the chat session. Working agents are skipped: their turn end runs the coordinator. A report older than the part of the conversation the plugin reads (the last 200 timeline entries) stays unchecked. The time of the last check shows next to the button.

### The coordinator chat

The "Coordinator" session in the sidebar is a separate chat in its own workspace (project `coordinator`). Your first message from the inbox starts it, and it stays. It works only when you message it: the 2026-11-28 decision that the coordinator works only when you press now applies to this chat alone (decided 2026-12-01). It has two read-only tools. `read_sessions` lists the managed sessions and reads one session's recent conversation. `read_records` returns what was recorded for a session or a workspace: judgments with the conversation each was made on, report reviews and their notes, facts answered for you, tasks and decisions. So you can ask it why a card is there. It does not judge or review, never messages agents, and never approves, chooses between options, grants permissions or accepts work. It used to answer factual questions during a digest (`answer_fact`); that was never used and let the model write the value, so the per-turn run and the plugin took it over.

## Screens

**Inbox.** The coordinator sits at the top: "Check sessions", with the time of the last check, and "Message the coordinator" and "Open coordinator" for its chat. Three sections follow, in this order. "Needs my decision" holds stopped decisions (one card per agent), permission requests, questions, errors, blocked work reports and the sessions the coordinator found waiting on you. "My tasks" holds what agents handed you to do; they keep going without waiting. "To review" holds only what you might revert or redirect.

Every card has the same head: project › workspace pinned to its top line with the waiting time on the right (amber after 30 minutes), then a label for the kind in its own color (decision, request, question, error, report, to review, your task), then, in bold, what to decide (the to-do, question, command to allow or error), with risk badges under it. The agent's name is left out: session titles are often the whole first prompt and pushed the place onto two lines. Badges flag what deserves a slower read: an assumption, hard or impossible to undo, a command that deletes, a blocked report, a report the coordinator could not confirm. A card without badges is safe to move through quickly. All buttons are the same size; the deciding one stands out by its accent background, and ask first, open agent and the rest have none. Within each section the card that has waited longest comes first, whatever its kind.

A stopped-decision card stays folded as "The agent is still recording decisions" until the agent ends its turn or opens a question window. An agent that hits a stop records its other decisions first and asks once at the end, so an open card would grow, change its title and swap its chips for the question window while you read it. "Show now" opens it early. Once open, it stays open even when "Ask first" sets the agent working again. The folded card still counts in the badge.

An open stopped-decision card puts the background first, so you understand the context and decide without reading long text. From the top:

- the title says what to decide now in one short sentence, from a small-model summary; it names decisions by number
- Background: two or three short lines from the same summary on what led here, each tagged with its source (your request, decision #n, the conversation, or "Unknown" where the material does not say; the model writes that rather than guess)
- Must not miss, built from the records without a model and shown only when something is in it: each assumption the agent recorded, word for word with its decision number; decisions that are hard or impossible to undo; files these decisions touch that another workspace of the project already changed; failing checks on the workspace's open pull request
- the question and its options exactly as the agent wrote them. With a question window: its header, the full question and every option with its full description. Without one: each decision's number and title, the agent's proposal, and its alternatives as choices, each with its own text and why the agent did not pick it. Nothing is cut short, reworded or split into sentences
- the answer: a note box and one button ("Go ahead as proposed", or "Send answer" once you pick an alternative or write a note), or the question window's Send answer and Skip. The agent writes in each question of a window the numbers of the decisions it settles (such as "#12"), so the window's answer is recorded only on those; a decision no question names stays on the card. If any question names none of the waiting decisions, the answer is recorded on all of them
- "Ask first" to ask the agent before deciding; the question and its answer stay on the card
- the full decision records (what, why, evidence, alternatives, files and diffs) folded under "Full records"

Text agents and models wrote (questions and their options, proposals, assumptions, evidence, summaries, answers to "Ask first", reports, task details, plans) is drawn as Markdown: lists, tables (stacked "header: value" lines on a phone), code blocks, bold and links. A folded text shows plain lines with bullets, so a preview never shows raw `**`, `|` or backticks. Raw errors and commands stay in code boxes as written.

If the agent asks with a question tool such as AskUserQuestion, that window takes the place of the decisions on the card (it already asks about them) and the answer is recorded on the decisions. A permission card shows the command itself and marks commands that delete or overwrite (`rm`, `git reset --hard`, `git push --force`, `DROP TABLE` and more). An error card is titled by the summary or the error's first line, shows the same background lines, keeps the raw error folded, and with the instruction box left empty tells the agent to continue (and to stop and say what failed if the same error comes back).

"My tasks" lists one card per task: title, details and the command to run; "Done" with an optional note closes it and tells the agent when it is idle, "Dismiss" closes it silently; tasks the coordinator found say so. A blocked report in "Needs my decision" shows the agent's one-line title with the report below it; "Checked" closes it, and it also closes on its own once the agent reports again or finishes a turn after a newer message. "To review" lists, per workspace, the decisions agents made and kept going with, one line each, and reports of finished work the coordinator found at odds with the conversation, with its note (the agent may be on the wrong path). Reports of finished work the coordinator has not reviewed, and ones it confirmed, make no card. The inbox tab's number is "Needs my decision" plus "My tasks" plus "To review", and the sidebar badge adds the agents' suggestions on the Requests tab. Permission requests, questions and errors come from every agent on the host except sub-agents; decisions, summaries and pull request state cover the watched projects.

Below the three sections, "Answered for you" lists the five latest facts the plugin answered for you: the agent, the kind of fact, when, and the text it sent (two lines, tap for more). It carries no number and counts toward no badge, since nothing in it waits on you.

<p>
  <img src="assets/inbox.png" alt="Needs my decision: a card for an agent that stopped on three decisions and asked in its question window, with project › workspace, a Decision label and what to decide by decision number, background lines tagged with their source, must-not-miss lines for assumptions and hard-to-undo decisions, then each question and its options as the agent wrote them, the note that a question window takes no photos, Send answer, Skip and Ask first" width="49%">
  <img src="assets/review.png" alt="My tasks: a task card with the command to run, a note box and Done; To review: per workspace, a decision an agent made and kept going with, one line with Looks right, Revert and Redo differently, with changes no decision explains and files another workspace also changed; Answered for you: the branch the plugin sent to an agent" width="49%">
</p>

**Progress.** A table of every agent on the host; a sub-agent in its parent's workspace folds into the parent's card. Each row is a workspace; the columns say how much it waits on you: needs my decision, to review, working, waiting. Each cell holds agent cards with the state, the last reply, the title of the agent's latest work report on one line and the agent's decisions waiting or to review. Rows that wait on you come first. Rows of watched projects also show pull request state, decisions waiting and to review, changed files no decision covers (once the workspace has recorded decisions) and files another workspace also changed.

- "Decisions and changes" opens the workspace's decisions under the row, one line each: status, kind, title, an assumption mark, file count and time. Open a line for the reason, evidence, alternatives and diff. Each line has "Looks right", "Revert" (undo what that decision changed) and "Redo differently" (tell the agent how instead). Changes no decision explains and overlapping files follow.
- "Request" gives the workspace more work. The agent there gets it right away if it is idle, or when its turn ends.


**Requests.** Extra work for running workspaces, by workspace: requests waiting for a busy agent (cancel them before they are sent), suggestions agents left through `add_followup` (send one as a request or dismiss it), and requests already sent.

**Photos.** In the web and desktop app, every box whose text goes to an agent takes screenshots: the answer to stopped decisions, Ask first, a suggested reply, an error instruction, a request, Revert and Redo differently, a task's Done note and a message to the coordinator. Paste them, drop them on the box or press the paperclip; thumbnails show under the box with a button to remove each. Up to 4 photos per message (PNG, JPEG or WebP, 5 MiB each, 12 MiB in all). A question window's answer cannot carry photos, so there the paperclip is replaced by a one-line note. A sent request, a question you asked and an answer show how many photos went with them. The mobile app does not offer photos.

**Settings.** Projects to watch, context summaries on or off with their model and effort, the coordinator model and effort (used by the per-turn runs, Check sessions and the chat), the language of summaries and the coordinator, text size.

<p>
  <img src="assets/requests.png" alt="Requests: an agent's suggestion with Send as a request and Dismiss, and a request already sent to the agent" width="49%">
  <img src="assets/settings.png" alt="Settings: watched projects, context summaries on or off with the model and effort, the coordinator model, summary and coordinator language, and text size" width="49%">
</p>

## Requirements

- Paseo 0.18.0 or later with plugins enabled. Tested on macOS with Claude agents.
- `git` in the watched projects. Pull request state comes from Paseo's GitHub integration; the plugin itself does not call GitHub.

## Install

```bash
paseo plugin install github:cyb9701/paseo-coordinator
```

## Setup

Open **Coordinator** from the sidebar, go to **Settings** and choose the projects to watch. Agents in those projects, including the ones you start yourself, get the decision tools and instructions when their session opens; sessions that are already open pick them up when they reopen. With no project chosen the plugin changes no session.

## What it reads, runs and stores

- State (decisions, requests, questions you asked agents, recorded question windows, summaries, judgments, facts answered for you, work reports, your tasks, messages waiting for a busy agent, the coordinator's workspace and chat session, the last check and the app language): `plugin-data/paseo-coordinator/state.json` under the Paseo home (`$PASEO_HOME` or `~/.paseo`), readable only by your account. Photos sit in the waiting message only until the agent gets it, then leave the file; records keep only how many photos were sent.
- It reads each watched agent's messages to show what was asked and to build summaries.
- It runs read-only `git` commands (`rev-parse`, `merge-base`, `diff`, `ls-files`), at most four workspaces at a time, in watched workspaces. Diffs are shown only for files the workspace changed.
- The coordinator runs one hidden agent with the coordinator model (default `claude/claude-sonnet-5-5`) in the coordinator's workspace for each turn that ends normally (to judge a turn with no card, pick out your tasks and review that turn's report of finished work; a message it already read is skipped for tasks), and, when you press Check sessions, one per idle session and one per report from an earlier turn. It archives each agent when done; at most two run at once. With Claude its tools are removed; with any provider it runs in a mode that asks for permission, and the plugin denies every request. Its prompt lists the ids and names of the watched workspaces, not their branches, pull requests or files. To answer a fact the plugin lists the workspaces again from Paseo and, for files, runs `git` again, skipping its 20-second status cache.
- The coordinator chat runs with the coordinator model in Auto mode with Claude and Auto-review with Codex (other providers: a mode that asks for permission). With Claude its two read-only tools are on the allowed list and its file and shell tools are removed. In these modes the provider's classifier or reviewer handles other permission requests, so they may not reach the plugin; in a mode that asks, the plugin denies them. It reads conversations and records only when you message it.
- A summary runs one hidden agent with the summary model (default `claude/claude-haiku-5-5`) in the coordinator's workspace, then archives the agent. With Claude its tools are removed; with any provider it runs in a mode that asks for permission, and the plugin denies every request. A summary writes only the card title and two or three background lines with their sources; what each option leads to and what not to miss are not left to a model. Summaries run only when an agent stops for your decision, a turn fails (at most once every 10 minutes per agent), or you ask for one; at most two run at once. Turning summaries off stops the automatic ones; the button on a card still works.
- Answers and instructions reach an agent only while it is idle, so they do not cut into a running turn. Messages that waited for a busy agent go out joined as one, with at most 4 photos and 12 MiB in a send; the rest follow when the turn that send started ends. When joined messages carry photos, each says which attached photos are its own.

- If the plugin restarts during a turn, decision tool calls in that turn fail; they are recorded from the agent's history when the turn ends or when the agent next asks a question.

See [OVERVIEW.md](OVERVIEW.md) for limits.

## Develop

```bash
npm ci
npm run typecheck
npm test                                # server and screen-logic tests with a fake Paseo API and temporary git repositories
paseo plugin install /absolute/path/to/paseo-coordinator
paseo plugin reload paseo-coordinator   # after each change
```

No build step and no runtime dependencies beyond what Paseo provides. The Markdown lexer ([Marked](https://github.com/markedjs/marked) 18.2.1, MIT) is bundled in `client/vendor/marked/`; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). `npm test` covers the stop rule, decision paths, answering stopped decisions in one message, marking stopped decisions handed over at turn end, person tasks (one open task per title, done tells the agent, dismiss does not, the done message reads back), the coordinator picking out tasks even when another card exists and once per message, delivery only to idle agents, refusing to send to a gone agent, reviews and undo instructions, requests and suggestions, revert and redo, asking first, the coordinator chat's two read-only tools and no judging tools, its session listing and record reader (judgments with the conversation they were made on or a note that it changed, report reviews, facts, tasks and decisions of a session or workspace), judgment replies, report reviews in the per-turn run (verified closes, needs a person goes to "To review" with its note, blocked reports are not reviewed, a report from an earlier turn waits for Check sessions and is compared with the conversation up to that turn's end), Check sessions (every idle session judged again, open reports reviewed, no chat session started or messaged, progress and a refused second press), state files from before the merge (reviews, judgments, a check cut short by a restart), state files with judgments of the removed "review" kind, trimming old unreviewed reports, the per-turn coordinator run (only judging turns without a card, a report of finished work does not stop it, a blocked one does, dropped when the conversation moves on, and which tasks its prompt allows), summaries in the coordinator workspace, summary batching, a summary asked only for a title and background lines with their sources, state files with summaries of the old shape, the error-summary interval, summaries interrupted by a restart, answers given in a question window, question windows recorded from permission hooks and placed in the conversation, other agents' messages kept apart from yours, inbox tab and sidebar counts, long messages shortened in the middle, tool calls lost to a restart, photos (limits at the RPC boundary, sent with the joined text within 4 photos and 12 MiB per send, gone from the state file once sent, only counts kept on records, refused for a question window, kept out of what the screen receives), and, against real git worktrees, changed files, overlaps, non-ASCII names, a workspace in a repository subfolder, separate caches per project set and the diff path guard. `test/client.test.ts` covers the screen logic kept out of `.tsx` files: the inbox sections (blocked reports, tasks, decisions and disputed reports; no card for finished work) and their counts, the latest report on an agent card, the oldest-first card order, risk badges, destructive commands, error card titles, row columns and order, request recipients, which summary a card shows, when a stopped card stays folded, what a stopped card must not miss and which sections it opens, sub-agent tasks kept out of the inbox, previews and host-scoped refs, the Markdown render model (each block kind, sentences split only outside code, tables and headings, folded previews without Markdown symbols) and the photo limits checked when you pick files.

Releases are the `vX.Y.Z` git tags the release workflow creates from conventional commits; `package.json` keeps `0.0.0`. Pull requests run typecheck and tests (`.github/workflows/verify.yml`) before anything reaches `main`, which is what users install.

## Documents

- [OVERVIEW.md](OVERVIEW.md) / [OVERVIEW.ko.md](OVERVIEW.ko.md): what the plugin does, data and limits
- [RULES.md](RULES.md): what agents record and when they stop (Korean)
- [DESIGN.md](DESIGN.md): roles, screens, data and Paseo hooks (Korean)

## License

MIT
