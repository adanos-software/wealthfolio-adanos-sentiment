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
- whether the sources agree on a stock
- whether momentum is rising, stable, or fading across sources
- which portfolio names are attracting the most attention

## What it shows

For each tracked holding, the add-on shows:

- Adanos signal: `Bullish`, `Mixed` or `Bearish`
- average buzz
- average share of bullish and of bearish mentions
- source alignment

The signal compares the bullish with the bearish share, because most mentions
are neutral. Up to 2 points apart counts as `Mixed`. It describes sentiment. It
is not investment advice.

For each enabled source, it shows:

- buzz
- bullish % and bearish %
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

- Docs: <https://adanos.com/docs>
- Pricing: <https://adanos.com/pricing>
- Get API key: <https://adanos.com/register>

## Install in Wealthfolio

The add-on requires Wealthfolio 3.14.0 or newer. Older versions
cannot give an add-on the holdings of all accounts.

1. Download `adanos-sentiment-1.2.0.zip` from the latest GitHub release.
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
- Preferences, the sentiment data of the day and quota metadata use Wealthfolio's durable add-on storage.
- Portfolio ticker symbols are sent only to `https://api.adanos.org`, through
  Wealthfolio's network broker. The allowed host is declared in `manifest.json`.
- The add-on reads holdings but does not place trades or modify portfolio data.

## Request usage

- A dashboard refresh uses one `/compare` request per enabled source for up to
  10 holdings, so 4 requests with all sources.
- A holding that Adanos lists under another symbol, such as `GOOG` under
  `GOOGL`, adds one request per source.
- The data stays in Wealthfolio until the UTC day ends. Opening the dashboard
  again uses no requests. **Refresh**, another period or a new holding does.
- Account status checks use 1 API request.
- If an account reaches its monthly limit, the add-on links to the pricing
  page. The API key remains valid after upgrading.

## License

MIT
