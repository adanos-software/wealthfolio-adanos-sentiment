# Adanos Market Sentiment Addon for Wealthfolio

![Adanos Sentiment dashboard](./assets/adanos-sentiment-dashboard.png)

`adanos-sentiment` is a Wealthfolio add-on that overlays Adanos market
sentiment directly on top of portfolio holdings.

It combines finance sentiment from:

- Reddit
- X.com
- News
- Polymarket

The add-on is built for traders and active investors who want faster context on:

- where attention is building
- whether bullish conviction is broad or isolated
- whether momentum is rising, stable, or fading across sources
- which portfolio names are attracting the strongest composite signal

## What it shows

For each tracked holding, the add-on shows:

- composite Adanos signal
- average buzz
- conviction
- bullish average
- source alignment

For each enabled source, it shows:

- buzz
- bullish %
- mentions or trades
- trend

The settings screen also shows:

- secure API key configuration
- enabled platforms
- account type
- monthly quota status
- remaining free requests
- upgrade CTA when the monthly free limit is exhausted

## API

- Docs: <https://api.adanos.org/docs>
- Pricing: <https://adanos.org/pricing>
- Get API key: <https://adanos.org/reddit-stock-sentiment#api>

## Install in Wealthfolio

The add-on requires Wealthfolio 3.7.0 or newer.

1. Download `adanos-sentiment-1.1.0.zip` from the latest GitHub release.
2. Open Wealthfolio's add-on settings.
3. Install the downloaded add-on file.

After installation, open **Adanos Sentiment**, add an Adanos API key in the
settings page, and choose the sources to query.

## Development

The source builds independently with the public Wealthfolio 3.7 packages:

```bash
pnpm install
pnpm test
pnpm type-check
pnpm bundle
```

The generated ZIP in `dist/` contains the manifest and production bundle.

## Data and permissions

- The API key is encrypted in Wealthfolio's add-on-scoped secrets storage.
- Preferences, sentiment results and quota metadata use Wealthfolio's durable add-on storage.
- Portfolio ticker symbols are sent only to `https://api.adanos.org`, through
  Wealthfolio's network broker. The allowed host is declared in `manifest.json`.
- The add-on reads holdings but does not place trades or modify portfolio data.

## Request usage

The dashboard sends up to ten tickers together in one `/compare` request per
enabled source, using inclusive UTC dates. With four sources this costs up to four
requests per daily batch. Reopening Wealthfolio, refreshing, or changing the lookback
uses the local cache until the next UTC day. Newly enabled sources join the next
daily batch. If Wealthfolio closes mid-batch, reopening can finish the sources
that have not yet been attempted. If a source fails, its last successful
comparison remains visible with the original date and lookback. Settings reads
quota information from dashboard responses without making a separate request.

When a response exhausts the monthly allowance, the dashboard stops immediately,
including when the last allowed request succeeds. It resumes at the reset time
reported by Adanos, on the dashboard or the next time it opens. If no reset time
is available, it waits 31 days before checking again. Temporary rate limits end
the current batch. A new attempt waits for both the next UTC day and any
provider-specified retry delay.

## License

MIT
