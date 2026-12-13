# Maintenance health and protected preview checks

## Maintenance jobs

Run `node scripts/check_maintenance_health.mjs` from an independent scheduler.
It only reads GitHub Actions metadata for the two scheduled workflows on
`main`; it does not dispatch jobs, access Redis or create issues.

Leave `MAINTENANCE_EXPECTED_SINCE` unset while the jobs are intentionally disabled.
After both jobs are deliberately enabled, set it to the activation time in UTC
ISO format. The checker then alerts on a disabled workflow, failed completed
scheduled run, or no completed run scheduled within 30 hours for cleanup or
3 hours for monitoring. Manual dispatches do not count. It allows one such
window for the first scheduled run. Metadata or credential errors are reported
as check failures, not as healthy jobs.

Use a scheduler outside this repo and route exit-code 1 to a private channel.
Run hourly once enabled; send only when status changes, repeats after a day,
or recovers. Use the JSON statuses as the alert text; don't publish issues or
include logs with data. A successful run only shows that GitHub recorded success.
Before turning on writes, verify that a manual dry run or report-only run
showed counts from the intended Redis store. Keep both write opt-ins off until
separately approved. See [scheduled maintenance](scheduled-maintenance.md).

## Contact and Tina preview smoke test

Run `node scripts/smoke_contact_tina_preview.mjs` with `PREVIEW_DEPLOYMENT_ID`
and a least-privilege `VERCEL_READ_TOKEN` in the environment. For a team
deployment, supply `VERCEL_TEAM_ID`. Use an existing authorized automation
credential via `PREVIEW_PROTECTION_BYPASS` if the preview is protected; don't
disable protection or create a bypass just to run this check.

The script verifies the immutable deployment is a ready preview of the
Shenoy Labs project and refuses production, aliases, and redirects. It checks
Contact's invalid-input response and both Tina routes' unauthenticated GET
responses. It does not exercise email delivery or GitHub writes.

### Before any provider end-to-end test

- Create a dedicated, protected test deployment. Confirm its Redis is a separate
  test database, Turnstile uses test credentials, and Resend uses a separate
  test sender/key and an inbox controlled by the tester.
- Give Tina a separate test admin key and a GitHub token scoped only to a
  disposable private fixture repository. Confirm it cannot write to Shenoy Labs.
- With separate approval, submit one fixture contact and verify arrival at the
  test inbox. Then save one benign Tina fixture and verify its draft/pull request
  goes to the fixture repository. Do not do this with shared production credentials.
- The branch does not provision those resources, enable notifications, or run
  an end-to-end provider test.
