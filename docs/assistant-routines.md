# Daily routines for your AI assistant

jota never runs an AI itself. An assistant connected over MCP (Claude Code, Claude Desktop, Codex, ...) does the planning and writes the result back into your journal, where the Dashboard shows it. Paste one of these prompts into a conversation, a scheduled task (Claude Code `/schedule`, Claude or ChatGPT scheduled tasks), or your custom instructions.

They rely on three tools: `recall` (who you are and what you've told assistants before), `get_today` (overdue, due-today and in-progress tasks, today's plan, and the previous journal day) and `set_daily_plan` (writes the `## Plan` section of a day's journal entry).

## Morning brief

> Plan my day in jota. Call recall and get_today first. Suggest at most 5 things to focus on today, overdue and due-today tasks first and high priority first, and ask me before changing anything. Then save the plan with set_daily_plan as a numbered list of [[task id]] links, each with a few words on why.

For an unattended scheduled run, replace "ask me before changing anything" with "don't change any task; just save the plan", so the routine only ever writes the plan section.

The plan lands at the top of today's journal entry:

```markdown
## Plan

1. [[t_46f9fd]] — due today, high priority
2. [[t_d3e247]] — overdue since Dec 1
3. [[t_0ff70e]] — keep it moving

---

(whatever you write about the day goes here)
```

The Dashboard's "Today's plan" card shows it with live task chips: tick one there to complete the task. A plan ends at the `---` line (or the next `#`/`##` heading), so what you write below it is never replaced when the plan is.

## End-of-day wrap-up

> Wrap up my day in jota. Call get_today, and get_task_summary for tasks done today. Draft a short journal entry for today: what got done (as [[task id]] links), what moved, and what carries over to tomorrow. Show me the draft, and only after I approve it, add it to today's journal with upsert_journal_entry, keeping the existing body, including the ## Plan section, exactly as it is.

## Sort the inbox

> Sort my jota inbox. Call get_project for "inbox" and list_projects, and suggest where each item belongs: a project (with a due date, priority or tags if obvious), a note, or a memory. Ask me about anything unclear. After I approve, use move_task for each task (and update_task for dates or tags); for an item that is not a task, create the note or memory first, then delete_task.

Captures reach the inbox from the quick-add, from your paired Telegram bot, and from assistants when the project isn't clear. The Dashboard's Inbox card lets you sort them yourself too.
