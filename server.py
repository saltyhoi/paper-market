"""Serve Paper Market and retrieve Yahoo Finance regular-session quotes."""
import base64
import binascii
import json
import os
import re
import secrets
from datetime import datetime
from functools import lru_cache
from html import unescape
from email.utils import parsedate_to_datetime
from threading import Lock
from time import monotonic
from xml.etree import ElementTree
from zoneinfo import ZoneInfo
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

from paper_account import OrderRejected, PaperAccount

ROOT = Path(__file__).resolve().parent
TICKER = re.compile(r"[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?")
US_EXCHANGES = {"NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS", "BATS", "IEX", "PNK", "OQX", "OBB", "OEM", "OTC"}
FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
}


CHART_PERIODS = {"1d": ("1d", "5m"), "1w": ("5d", "30m"), "1mo": ("1mo", "1d"), "1y": ("1y", "1d")}
DATA_ERRORS = (OSError, ValueError, TypeError, KeyError, IndexError, OverflowError)


def supported_asset(symbol, exchange, kind):
    if symbol.endswith("-USD"):
        return kind == "CRYPTOCURRENCY"
    return exchange in US_EXCHANGES and kind in {"EQUITY", "ETF"}


def price_cents(price, crypto):
    return round(price * 100, 4) if crypto else round(price * 100)


def fetch_chart(symbol, time_range, interval):
    query = urlencode({"range": time_range, "interval": interval, "includePrePost": "false"})
    url = f"https://query2.finance.yahoo.com/v8/finance/chart/{symbol}?{query}"
    chart = json.loads(fetch_feed(url))["chart"]["result"][0]
    meta = chart["meta"]
    if meta["currency"] != "USD" or meta["symbol"] != symbol or not supported_asset(
        symbol, meta.get("exchangeName"), meta.get("instrumentType")
    ):
        raise ValueError("Unsupported market")
    return chart


def get_quote(symbol):
    try:
        chart = fetch_chart(symbol, "1mo", "1d")
        meta = chart["meta"]
        crypto = symbol.endswith("-USD")
        price = price_cents(meta["regularMarketPrice"], crypto)
        timestamp = int(meta["regularMarketTime"])
        if price <= 0 or timestamp <= 0:
            return None
        daily = chart["indicators"]["quote"][0]
        volume = meta.get("regularMarketVolume")
        if not isinstance(volume, int) or volume < 0:
            volume = None
        if volume is None and not crypto:
            session_date = datetime.fromtimestamp(timestamp, EASTERN).date()
            volume = next((
                count for day, count in reversed(list(zip(chart.get("timestamp", []), daily.get("volume", []))))
                if isinstance(count, int) and count >= 0
                and datetime.fromtimestamp(day, EASTERN).date() == session_date
            ), None)
        return {
            "name": meta.get("longName") or meta.get("shortName") or symbol,
            "price": price,
            "time": timestamp,
            "change": meta.get("regularMarketChangePercent"),
            "volume": volume,
        }
    except DATA_ERRORS:
        return None


def get_chart_series(symbol, period):
    range_name, interval = CHART_PERIODS[period]
    crypto = symbol.endswith("-USD")
    if crypto and period in {"1d", "1w"}:
        range_name = "5d" if period == "1d" else "1mo"
    try:
        chart = fetch_chart(symbol, range_name, interval)
        if period == "1d" and not chart.get("timestamp"):
            chart = fetch_chart(symbol, "5d", interval)
        data = chart["indicators"]["quote"][0]
        times = chart.get("timestamp", [])
        empty_series = [None] * len(times)
        opens, highs, lows, volumes = (data.get(field) or empty_series for field in ("open", "high", "low", "volume"))
        points = []
        for timestamp, close, opening, high, low, volume in zip(times, data["close"], opens, highs, lows, volumes):
            if timestamp is None or close is None:
                continue
            points.append({
                "time": timestamp,
                "price": price_cents(close, crypto),
                "open": price_cents(opening, crypto) if opening is not None else None,
                "high": price_cents(high, crypto) if high is not None else None,
                "low": price_cents(low, crypto) if low is not None else None,
                "volume": volume if isinstance(volume, int) and volume >= 0 else None,
            })
        if crypto and points and period in {"1d", "1w"}:
            interval_seconds = 300 if period == "1d" else 1800
            days = 1 if period == "1d" else 7
            cutoff = points[-1]["time"] - days * 86400 + interval_seconds
            points = [point for point in points if point["time"] >= cutoff]
        elif period == "1d" and points:
            latest = datetime.fromtimestamp(points[-1]["time"], EASTERN).date()
            points = [point for point in points
                      if datetime.fromtimestamp(point["time"], EASTERN).date() == latest]
        return points
    except DATA_ERRORS:
        return None


MARKET_OVERVIEW = (
    "SPY", "QQQ", "AAPL", "NVDA", "MSFT", "AMZN", "GOOGL", "META",
    "TSLA", "AMD", "AVGO", "COST", "WMT", "JPM", "V", "BRK-B",
    "LLY", "UNH", "XOM", "CVX", "DIS", "NFLX", "KO", "IWM",
)
CRYPTO_OVERVIEW = ("BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "BNB-USD", "DOGE-USD", "ADA-USD", "LINK-USD")
SEARCH_URL = "https://query2.finance.yahoo.com/v1/finance/search"
SEARCH_ALIASES = {
    "코스트코": "COST", "애플": "AAPL", "엔비디아": "NVDA", "마이크로소프트": "MSFT",
    "아마존": "AMZN", "구글": "GOOGL", "테슬라": "TSLA", "메타": "META",
    "bitcoin": "BTC-USD", "비트코인": "BTC-USD", "btc": "BTC-USD",
    "ethereum": "ETH-USD", "이더리움": "ETH-USD", "eth": "ETH-USD",
    "solana": "SOL-USD", "솔라나": "SOL-USD", "sol": "SOL-USD",
    "dogecoin": "DOGE-USD", "도지코인": "DOGE-USD", "doge": "DOGE-USD",
    "버크셔": "Berkshire", "월마트": "WMT", "넷플릭스": "NFLX", "코카콜라": "KO",
}
TRENDING_URL = "https://query2.finance.yahoo.com/v1/finance/trending/US"
NEWS_URL = "https://www.cnbc.com/id/100003114/device/rss/rss.html"
EASTERN = ZoneInfo("America/New_York")
dashboard_lock = Lock()
dashboard_cache = None
dashboard_expiry = 0


def fetch_feed(url):
    request = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urlopen(request, timeout=7) as response:
        return response.read()


def search_tickers(term):
    lookup = term if term.isupper() and TICKER.fullmatch(term) else SEARCH_ALIASES.get(term.lower(), term)
    ticker = lookup.upper().replace(".", "-")
    if "." in lookup and TICKER.fullmatch(ticker):
        lookup = ticker
    query = urlencode({"q": lookup, "quotesCount": 20, "newsCount": 0, "enableFuzzyQuery": "true"})
    try:
        payload = json.loads(fetch_feed(SEARCH_URL + "?" + query))
        matches = {}
        for row in payload.get("quotes", []):
            symbol = row.get("symbol", "")
            if TICKER.fullmatch(symbol) and supported_asset(symbol, row.get("exchange"), row.get("quoteType")):
                matches[symbol] = {
                    "symbol": symbol,
                    "name": row.get("longname") or row.get("shortname") or symbol,
                    "exchange": row.get("exchDisp") or row["exchange"],
                }
        ranked = sorted(matches.values(), key=lambda row: row["symbol"] != ticker)
        return ranked[:8]
    except DATA_ERRORS:
        return None


def get_trending():
    try:
        result = json.loads(fetch_feed(TRENDING_URL))["finance"]["result"][0]
        return list(dict.fromkeys(
            row["symbol"] for row in result["quotes"]
            if TICKER.fullmatch(row["symbol"]) and not row["symbol"].endswith("-USD")
        ))[:18]
    except (OSError, ValueError, KeyError, TypeError, IndexError):
        return []


def get_news():
    try:
        feed = ElementTree.fromstring(fetch_feed(NEWS_URL))
    except (OSError, ElementTree.ParseError):
        return None
    articles = []
    for item in feed.findall("./channel/item"):
        title = item.findtext("title", "").strip()
        link = item.findtext("link", "").strip()
        url = urlsplit(link)
        if not title or url.scheme != "https" or url.hostname != "www.cnbc.com":
            continue
        try:
            published = parsedate_to_datetime(item.findtext("pubDate", ""))
            if published.tzinfo is None:
                continue
        except (TypeError, ValueError, OverflowError):
            continue
        articles.append({"title": title, "url": link, "time": int(published.timestamp())})
    return sorted(articles, key=lambda article: article["time"], reverse=True)


def get_dashboard():
    global dashboard_cache, dashboard_expiry
    with dashboard_lock:
        if monotonic() < dashboard_expiry:
            return dashboard_cache
        with ThreadPoolExecutor(max_workers=12) as pool:
            news = pool.submit(get_news)
            trending = pool.submit(get_trending)
            overview = [(symbol, pool.submit(get_quote, symbol)) for symbol in MARKET_OVERVIEW]
            crypto = [(symbol, pool.submit(get_quote, symbol)) for symbol in CRYPTO_OVERVIEW]
            trend_quotes = [(symbol, pool.submit(get_quote, symbol)) for symbol in trending.result()]
            dashboard_cache = {
                "overview": [{"symbol": symbol, "quote": quote.result()} for symbol, quote in overview],
                "crypto": [{"symbol": symbol, "quote": quote.result()} for symbol, quote in crypto],
                "trending": [
                    {"symbol": symbol, "quote": quote.result()} for symbol, quote in trend_quotes if quote.result()
                ][:12],
                "news": news.result(),
                "marketDate": datetime.now(EASTERN).date().isoformat(),
            }
        dashboard_expiry = monotonic() + 60
        return dashboard_cache


@lru_cache(maxsize=256)
def translate_headline(title):
    query = urlencode({"q": title, "langpair": "en|ko"})
    response = json.loads(fetch_feed("https://api.mymemory.translated.net/get?" + query))
    if response.get("responseStatus") != 200 or response.get("quotaFinished"):
        raise ValueError("Translation unavailable")
    return unescape(response["responseData"]["translatedText"])


def get_translations():
    dashboard = get_dashboard()
    articles = dashboard["news"] or []
    today = dashboard["marketDate"]
    todays_articles = [
        article for article in articles
        if datetime.fromtimestamp(article["time"], EASTERN).date().isoformat() == today
    ]

    def translate(article):
        try:
            return article["url"], translate_headline(article["title"])
        except (OSError, ValueError, KeyError, TypeError):
            return article["url"], None

    with ThreadPoolExecutor(max_workers=5) as pool:
        return dict(pool.map(translate, (todays_articles or articles)[:5]))


DATA_DIR = Path(os.environ.get(
    "PAPER_MARKET_DATA_DIR", os.environ.get("RAILWAY_VOLUME_MOUNT_PATH", ROOT / ".paper-market")
))
HOST = os.environ.get("PAPER_MARKET_HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8765"))
PASSWORD = os.environ.get("PAPER_MARKET_PASSWORD", "")
OWNER = os.environ.get("PAPER_MARKET_USER", "owner")
PUBLIC_ORIGIN = os.environ.get("PAPER_MARKET_ORIGIN", "")
if not PUBLIC_ORIGIN and os.environ.get("RAILWAY_PUBLIC_DOMAIN"):
    PUBLIC_ORIGIN = "https://" + os.environ["RAILWAY_PUBLIC_DOMAIN"]
ALLOWED_ORIGINS = {f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}
if PUBLIC_ORIGIN:
    ALLOWED_ORIGINS.add(PUBLIC_ORIGIN.rstrip("/"))

account = PaperAccount(DATA_DIR / "account.json", get_quote, TICKER)


class Handler(BaseHTTPRequestHandler):
    def owner_authenticated(self):
        if not PASSWORD:
            return True
        scheme, _, token = self.headers.get("Authorization", "").partition(" ")
        if scheme.lower() == "basic":
            try:
                supplied = base64.b64decode(token, validate=True)
            except (ValueError, binascii.Error):
                supplied = b""
            if secrets.compare_digest(supplied, f"{OWNER}:{PASSWORD}".encode()):
                return True
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Paper Market", charset="UTF-8"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/healthz":
            self.respond_json({"status": "ok"})
            return
        if not self.owner_authenticated():
            return
        if url.path == "/api/quotes":
            symbols = list(dict.fromkeys(parse_qs(url.query).get("symbols", ["AAPL"])[0].split(",")))
            if len(symbols) > 20 or any(not TICKER.fullmatch(symbol) for symbol in symbols):
                self.send_error(400, "Invalid ticker list")
                return
            with ThreadPoolExecutor(max_workers=min(8, len(symbols))) as pool:
                results = zip(symbols, pool.map(get_quote, symbols))
                quotes = {symbol: quote for symbol, quote in results if quote}
            self.respond(json.dumps(quotes).encode(), "application/json")
        elif url.path == "/api/account":
            try:
                self.respond_json(account.read())
            except (OSError, ValueError):
                self.respond_json({"error": "Account could not be read"}, 503)
        elif url.path == "/api/search":
            term = parse_qs(url.query).get("q", [""])[0].strip()
            if not 1 <= len(term) <= 80:
                self.send_error(400, "Invalid search term")
                return
            self.respond(json.dumps(search_tickers(term)).encode(), "application/json")
        elif url.path == "/api/chart":
            params = parse_qs(url.query)
            symbol = params.get("symbol", [""])[0]
            period = params.get("period", [""])[0]
            if not TICKER.fullmatch(symbol) or period not in CHART_PERIODS:
                self.send_error(400, "Invalid ticker or chart period")
                return
            self.respond(json.dumps(get_chart_series(symbol, period)).encode(), "application/json")
        elif url.path == "/api/dashboard":
            self.respond(json.dumps(get_dashboard()).encode(), "application/json")
        elif url.path == "/api/news/ko":
            self.respond(json.dumps(get_translations()).encode(), "application/json")
        elif self.path in FILES:
            filename, content_type = FILES[self.path]
            self.respond((ROOT / filename).read_bytes(), content_type)
        else:
            self.send_error(404)

    def do_POST(self):
        if not self.owner_authenticated():
            return
        if self.path not in {"/api/account", "/api/orders", "/api/orders/cancel"}:
            self.send_error(404)
            return
        origin = self.headers.get("Origin")
        if origin is not None and origin not in ALLOWED_ORIGINS:
            self.send_error(403)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 5_000_000:
                self.send_error(400, "Invalid request body")
                return
            data = json.loads(self.rfile.read(size))
            if self.path == "/api/account":
                result = account.initialize(data)
            elif not isinstance(data, dict):
                raise OrderRejected("Invalid order")
            elif self.path == "/api/orders":
                result = account.place(data)
            else:
                result = account.cancel(data.get("id"))
            self.respond_json(result)
        except OrderRejected as error:
            self.respond_json({"error": str(error)}, 409)
        except (ValueError, TypeError, KeyError):
            self.respond_json({"error": "Invalid account or order data"}, 400)
        except OSError:
            self.respond_json({"error": "Account could not be saved"}, 503)

    def respond_json(self, value, status=200):
        self.respond(json.dumps(value).encode(), "application/json", status)

    def respond(self, body, content_type, status=200):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    if HOST not in {"127.0.0.1", "::1", "localhost"} and (not PASSWORD or not PUBLIC_ORIGIN.startswith("https://")):
        raise SystemExit("Hosted Paper Market requires a password and an HTTPS public origin.")
    with ThreadingHTTPServer((HOST, PORT), Handler) as server:
        account.start()
        print(f"Paper Market: {PUBLIC_ORIGIN or f'http://{HOST}:{PORT}'}", flush=True)
        server.serve_forever()
