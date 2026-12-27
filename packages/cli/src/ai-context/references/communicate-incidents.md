# Communicate Incidents

Create, update, and resolve incidents on status pages. All write commands require confirmation (see `npx checkly skills communicate` for the confirmation protocol).

## List incidents

```bash
npx checkly incidents list
npx checkly incidents list --status open --output json
npx checkly incidents list --status resolved --limit 5
```

Flags:
- `--status <status>` — `open` (default), `resolved`, or `all`
- `--status-page-id <id>` — filter by status page
- `--limit <n>` — page size before filtering (1–100, default 25)
- `--cursor <nextId>` — continue from the previous page. In JSON, follow `nextId` even when `data` is empty because filters apply per page.
- `-o, --output <format>` — `table` (default), `json`, or `md`

## Create an incident

```bash
npx checkly incidents create \
  --status-page-id <id> \
  --title "Service degradation" \
  --severity major \
  --message "Investigating elevated error rates" \
  --services <service-id-1> --services <service-id-2>
```

Flags:
- `--status-page-id <id>` — **(required)** target status page
- `--title <text>` — **(required)** incident title
- `--severity <level>` — `minor` (default), `medium`, `major`, or `critical`
- `--message <text>` — initial update message
- `--services <id>` — affected service IDs (repeat for multiple)
- `--[no-]notify-subscribers` — notify status page subscribers (default: true)
- `--force` — skip confirmation (required for non-interactive execution after user approval)
- `--dry-run` — preview without executing

## Update an incident

```bash
npx checkly incidents update <incident-id> \
  --message "Root cause identified" \
  --status identified
```

Flags:
- `--message <text>` — **(required)** update message
- `--status <status>` — `investigating`, `identified`, or `monitoring` (default: the incident's current status)
- `--severity <level>` — update severity
- `--[no-]notify-subscribers` — notify subscribers
- `--force` — skip confirmation
- `--dry-run` — preview without executing

## Resolve an incident

```bash
npx checkly incidents resolve <incident-id> \
  --message "Issue resolved, monitoring confirms recovery"
```

Flags:
- `--message <text>` — resolution message
- `--[no-]notify-subscribers` — notify subscribers
- `--force` — skip confirmation
- `--dry-run` — preview without executing

## Status pages

Use `npx checkly status-pages list` to find status page IDs, and `npx checkly status-pages get` for full details including cards and services.

```bash
npx checkly status-pages list
npx checkly status-pages list --output json
npx checkly status-pages get <status-page-id>
npx checkly status-pages get <status-page-id> --output json
```

Use `--output json` to get machine-readable service IDs for incident creation.
