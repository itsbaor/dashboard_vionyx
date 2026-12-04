# dashboard_vionyx

Vionyx Growth Intelligence dashboard for AdMob monetization, Adjust UA attribution, daily campaign ROAS, and app-level profit/loss.

## Sources

- Google AdMob Mediation reports for ad revenue and monetization metrics.
- Adjust Reports Service for installs, campaign performance, and UA spend.
- Meta Marketing API integration for campaign creation and management.
- Meta Insights API hourly spend, used in place of Adjust's daily Meta cost.

API credentials are supplied through the hosting environment and are not stored in the browser bundle.

## Report time zone and Meta spend

Adjust revenue is event-timestamped, so the Reports Service returns it correctly for any `utc_offset`.
Meta reports spend per ad account in that account's own time zone and Adjust imports it as daily
totals, so Adjust cannot re-cut Meta spend into another day boundary. The worker therefore pulls
Meta campaign spend by hour (`hourly_stats_aggregated_by_advertiser_time_zone`), converts each hour
to UTC with the account's IANA time zone (DST included), and re-buckets it into the offset chosen in
the dashboard (UTC+7 by default). Adjust cost of every Meta campaign it can see is replaced by that
spend; other networks keep Adjust cost. AdMob revenue stays in the AdMob account time zone.

| Setting | Purpose |
| --- | --- |
| `META_SPEND_TOKEN` | System user token with `ads_read` on the ad accounts. Without it, spend comes from Adjust as before. |
| `META_AD_ACCOUNT_IDS` | Optional comma list (`act_123,act_456`). Defaults to every account the token can read. |
| `FX_USD_RATES` | Optional. Non-USD accounts are converted with daily market rates fetched automatically (cached 6 hours). Set JSON of units per USD, e.g. `{"VND":26000}`, only to pin a rate. If no rate is available, that account keeps Adjust spend. |
| `DB` (D1 binding) | Optional. Stores hourly spend; the first request backfills, then the last 3 days refresh in the background once they are 15 minutes old, writing only hours that changed. Without it, Meta is read live with a 5-minute cache. |
| Cron trigger | Optional. The `scheduled` handler refreshes the last 3 days of every account. |

Admin endpoints: `GET /api/meta-spend/status`, `POST /api/meta-spend/sync?days=N` (needs `DB`).

Tests: `node scripts/test-meta-spend.mjs` after a build.

## Site workflow

The app is a Cloudflare Worker site with a generated dashboard page. Edit `index.html` and `worker/`, then build the deployable artifact with:

```sh
bash scripts/build.sh
```

Use the Sites workflow to publish the generated `dist/` artifact. Do not commit secrets or generated credentials.
