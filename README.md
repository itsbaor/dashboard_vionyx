# dashboard_vionyx

Vionyx Growth Intelligence dashboard for AdMob monetization, Adjust UA attribution, daily campaign ROAS, and app-level profit/loss.

## Sources

- Google AdMob Mediation reports for ad revenue and monetization metrics.
- Adjust Reports Service for installs, campaign performance, and UA spend.
- Meta Marketing API integration for campaign creation and management.

API credentials are supplied through the hosting environment and are not stored in the browser bundle.

## Site workflow

The app is a Cloudflare Worker site with a generated dashboard page. Edit `index.html` and `worker/`, then build the deployable artifact with:

```sh
bash scripts/build.sh
```

Use the Sites workflow to publish the generated `dist/` artifact. Do not commit secrets or generated credentials.
