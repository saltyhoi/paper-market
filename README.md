# Paper Market

Paper Market is a browser-based simulator for practicing trades in U.S. stocks, ETFs, and USD-priced cryptocurrencies. You start with **$10,000 in virtual cash** and place simulated orders using Yahoo Finance quotes. No brokerage account or real money is required.

- Search by company name, ticker, or coin name. Save assets to a watchlist and sort the market dashboard by gainers, losers, or volume.
- Switch between line and candlestick charts for 1 day, 1 week, 1 month, or 1 year. View trading volume and inspect a candle’s open, high, low, and close.
- Place market or limit orders with quantities of up to six decimal places. Review positions, profit and loss, trade history, and open orders you can cancel.
- Switch between English and Korean and browse market news.

## Screenshots

| Market dashboard | Candlestick chart |
| --- | --- |
| ![Paper Market dashboard showing the practice balance, watchlist, and market quotes](docs/dashboard.jpg) | ![Apple candlestick chart with price and volume data above the paper order ticket](docs/chart.jpg) |

## Run on macOS

You’ll need Python 3.9 or later, a web browser, and an internet connection for market data. The app uses Python’s standard library, so there are no packages to install.

1. Clone this repository and open the project folder.

   ```sh
   git clone https://github.com/saltyhoi/paper-market.git
   cd paper-market
   ```

2. Run the launcher from Terminal or double-click **Start Paper Market.command** in Finder.

   ```sh
   ./Start\ Paper\ Market.command
   ```

3. The launcher opens [Paper Market](http://127.0.0.1:8765/) in your default browser. You can also run `python3 server.py` and open the same address manually.

## How limit orders work

The server checks pending orders against available quotes about once a minute. A limit buy can fill at or below your price, and a limit sell can fill at or above it. Quotes can be delayed, so a price move between checks may be missed.

You can close the browser tab while the server runs. Keep the Mac awake and leave the server running to continue monitoring. If the Mac sleeps or shuts down, monitoring resumes the next time the server runs. The practice account, open orders, and trade history are saved in `.paper-market/account.json` on your Mac.
