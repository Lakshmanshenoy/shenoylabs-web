# Scheduled maintenance

The consent cleanup and rate-limit monitor are independent of the deployed app and
its 10,000-entry consent cap. Preparing code for these jobs does not require
enabling either workflow, changing credentials or accessing production records.

## Before enabling either workflow

- Check that no replacement scheduler is already operating.
- Confirm the repository's Redis credentials point to the intended store. Match
  the workflow's `UPSTASH_CONSENT_KEY` variable to production if it overrides
  `consent_events`. Confirm the intended retention window (default: 1,825 days).
- Leave both write opt-ins below unset initially. Once authorized, a manual run
  can verify provider access and results without deleting data or posting issues.
  A green run should show real counts; missing credentials or Redis errors fail it.
- GitHub can disable scheduled workflows in inactive public repositories. Check the
  workflow status and next scheduled run after enabling.

## Consent cleanup

The script defaults to a dry run, which reports counts only. It requires Redis
credentials and never falls back to a local file, even on failure. If live cleanup
is later approved, set the repository variable `CONSENT_PURGE_APPLY=true` for
scheduled runs. Manual workflow runs remain dry runs. The CLI requires explicit
`--apply` to remove records.

The script removes only exact stored values with expired, canonical timestamps.
It preserves unknown formats and never rewrites the list. Batches are capped at
500 inspected candidates for deletion per run, so remaining eligible records can
wait for a subsequent run. A transport failure may mean some expired records were
already removed; a fresh dry run is safe.

## Rate-limit monitor

The monitor reads two cumulative, sampled Redis list lengths. These are not
hourly traffic counts. It reports in workflow logs by default. After separate
approval, set `RATE_LIMIT_MONITOR_POST_ISSUES=true` to allow scheduled runs to open
one public issue when a threshold is reached, if no open automated alert already
exists. No raw event details are included. Manual workflow runs remain report-only.
