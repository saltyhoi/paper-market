"""Persistent paper account and browser-independent limit order monitoring."""

import json
import logging
import math
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock, Thread
from time import time
from uuid import uuid4

UNITS = 1_000_000
MAX_INTEGER = 2**53 - 1


def now_ms():
    return int(time() * 1000)


def value(price, units):
    return math.floor(price * (units / UNITS) + 0.5)


def integer(number, minimum=0):
    return type(number) is int and minimum <= number <= MAX_INTEGER


def valid_price(number):
    return type(number) in (int, float) and 0 < number <= MAX_INTEGER


class OrderRejected(ValueError):
    pass


class PaperAccount:
    def __init__(self, path, quote, ticker_pattern, interval=60):
        self.path = Path(path)
        self.quote = quote
        self.ticker_pattern = ticker_pattern
        self.interval = interval
        self.lock = Lock()
        self.wake = Event()

    def start(self):
        Thread(target=self.monitor, name="paper-limit-monitor", daemon=True).start()

    def read(self):
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def save(self, account):
        account["revision"] += 1
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        temp = self.path.with_suffix(".tmp")
        with temp.open("w", encoding="utf-8") as stream:
            json.dump(account, stream, allow_nan=False)
            stream.flush()
            # The rename commits positions, cash, orders and fills together.
            os.fsync(stream.fileno())
        temp.replace(self.path)

    def initialize(self, legacy):
        with self.lock:
            account = self.read()
            if account is not None:
                return account
            if legacy is None:
                legacy = {"cash": 1_000_000, "positions": {}, "trades": [], "pending": []}
            account = self.validate_legacy(legacy)
            self.save(account)
            self.wake.set()
            return account

    def validate_legacy(self, legacy):
        if not isinstance(legacy, dict) or not integer(legacy.get("cash")):
            raise OrderRejected("Invalid account data")
        positions, trades, pending = (legacy.get(key) for key in ("positions", "trades", "pending"))
        if not isinstance(positions, dict) or not isinstance(trades, list) or not isinstance(pending, list):
            raise OrderRejected("Invalid account data")
        for symbol, position in positions.items():
            self.validate_symbol(symbol)
            if not isinstance(position, dict) or not integer(position.get("shares")) or not integer(position.get("cost")):
                raise OrderRejected("Invalid position")
        for trade in trades:
            self.validate_symbol(trade["symbol"])
            if (trade["side"] not in ("Buy", "Sell") or not valid_price(trade["quantity"])
                    or not valid_price(trade["price"]) or not integer(trade["time"])):
                raise OrderRejected("Invalid trade")
        seen = set()
        for order in pending:
            self.validate_order(order)
            if (not isinstance(order.get("id"), str) or order["id"] in seen
                    or not integer(order.get("createdAt")) or not valid_price(order.get("limit"))):
                raise OrderRejected("Invalid open order")
            seen.add(order["id"])
        account = {"version": 2, "revision": 0, "cash": legacy["cash"],
                   "positions": positions, "trades": trades, "pending": pending}
        if self.buying_power(account) < 0 or any(
            self.sellable(account, order["symbol"]) < 0 for order in pending if not order["buying"]
        ):
            raise OrderRejected("Open orders exceed account assets")
        return account

    def validate_symbol(self, symbol):
        if not isinstance(symbol, str) or not self.ticker_pattern.fullmatch(symbol):
            raise OrderRejected("Invalid symbol")

    def validate_order(self, order):
        self.validate_symbol(order.get("symbol"))
        if not integer(order.get("units"), 1) or type(order.get("buying")) is not bool:
            raise OrderRejected("Invalid order quantity or side")

    @staticmethod
    def buying_power(account):
        return account["cash"] - sum(
            value(order["limit"], order["units"]) for order in account["pending"] if order["buying"]
        )

    @staticmethod
    def sellable(account, symbol):
        held = account["positions"].get(symbol, {}).get("shares", 0)
        return held - sum(
            order["units"] for order in account["pending"] if not order["buying"] and order["symbol"] == symbol
        )

    def place(self, order):
        self.validate_order(order)
        symbol = order["symbol"]
        limit = order.get("limit")
        if limit is not None and not valid_price(limit):
            raise OrderRejected("Invalid limit price")
        quote = self.quote(symbol)
        if not quote:
            raise OrderRejected("Quote unavailable")
        price = quote["price"] if limit is None else limit
        units = order["units"]
        total = value(price, units)
        with self.lock:
            account = self.read()
            if account is None:
                raise OrderRejected("Open the account first")
            if order["buying"]:
                held = account["positions"].get(symbol, {}).get("shares", 0)
                if held + units > MAX_INTEGER or total < 1 or total > self.buying_power(account):
                    raise OrderRejected("Insufficient buying power or invalid order value")
            elif units > self.sellable(account, symbol) or account["cash"] + total > MAX_INTEGER:
                raise OrderRejected("Insufficient quantity or invalid order value")
            accepted = {"symbol": symbol, "units": units, "buying": order["buying"]}
            if limit is None:
                self.fill(account, accepted, price, "market")
            else:
                account["pending"].append({
                    **accepted, "id": uuid4().hex, "limit": limit, "createdAt": now_ms(),
                })
            self.save(account)
        if limit is not None:
            self.wake.set()
        return {"account": account, "price": price}

    def cancel(self, order_id):
        with self.lock:
            account = self.read()
            if account is None:
                raise OrderRejected("Open the account first")
            for index, order in enumerate(account["pending"]):
                if order["id"] == order_id:
                    account["pending"].pop(index)
                    self.save(account)
                    return {"account": account, "symbol": order["symbol"]}
            return {"account": account, "symbol": None}

    @staticmethod
    def fill(account, order, price, kind):
        symbol, units = order["symbol"], order["units"]
        position = account["positions"].setdefault(symbol, {"shares": 0, "cost": 0})
        total = value(price, units)
        if order["buying"]:
            account["cash"] -= total
            position["cost"] += total
            position["shares"] += units
        else:
            account["cash"] += total
            position["cost"] -= math.floor(position["cost"] * (units / position["shares"]) + 0.5)
            position["shares"] -= units
        account["trades"].insert(0, {
            "time": now_ms(), "symbol": symbol, "side": "Buy" if order["buying"] else "Sell",
            "quantity": units / UNITS, "price": price, "type": kind,
        })

    @staticmethod
    def can_fill(account, order, quote):
        if not quote or quote["time"] < order["createdAt"] // 1000:
            return False
        price = quote["price"]
        total = value(price, order["units"])
        held = account["positions"].get(order["symbol"], {}).get("shares", 0)
        if order["buying"]:
            return (price <= order["limit"] and 1 <= total <= account["cash"]
                    and held + order["units"] <= MAX_INTEGER)
        return (price >= order["limit"] and order["units"] <= held
                and account["cash"] + total <= MAX_INTEGER)

    def check_pending(self):
        snapshot = self.read()
        if not snapshot or not snapshot["pending"]:
            return
        order_ids = {order["id"] for order in snapshot["pending"]}
        symbols = list(dict.fromkeys(order["symbol"] for order in snapshot["pending"]))
        with ThreadPoolExecutor(max_workers=min(8, len(symbols))) as pool:
            quotes = dict(zip(symbols, pool.map(self.quote, symbols)))
        with self.lock:
            account = self.read()
            pending = []
            for order in account["pending"]:
                quote = quotes.get(order["symbol"])
                if order["id"] in order_ids and self.can_fill(account, order, quote):
                    self.fill(account, order, quote["price"], "limit")
                else:
                    pending.append(order)
            if len(pending) < len(account["pending"]):
                account["pending"] = pending
                self.save(account)

    def monitor(self):
        while True:
            self.wake.clear()
            try:
                self.check_pending()
            except (OSError, ValueError, KeyError, TypeError):
                logging.exception("Could not check paper limit orders; will retry")
            self.wake.wait(self.interval)
