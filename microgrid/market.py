from dataclasses import dataclass


@dataclass
class Order:
    participant: str
    side: str          # "bid" (buy) or "ask" (sell)
    quantity_kwh: float
    price: float


@dataclass
class Trade:
    interval: int
    buyer: str
    seller: str
    quantity_kwh: float
    price: float

    @property
    def value(self):
        return self.quantity_kwh * self.price

def clear_market(bids, asks, interval):
    asks_sorted = sorted(asks, key=lambda o: o.price)        # low -> high
    bids_sorted = sorted(bids, key=lambda o: -o.price)       # high -> low
    trades = []
    i = j = 0
    while i < len(bids_sorted) and j < len(asks_sorted):
        bid, ask = bids_sorted[i], asks_sorted[j]
        if bid.price < ask.price:
            break
        qty = min(bid.quantity_kwh, ask.quantity_kwh)
        price = round((bid.price + ask.price) / 2.0, 4)
        trades.append(Trade(interval, bid.participant, ask.participant, qty, price))
        bid.quantity_kwh -= qty
        ask.quantity_kwh -= qty
        if bid.quantity_kwh <= 0:
            i += 1
        if ask.quantity_kwh <= 0:
            j += 1
    mcp = trades[-1].price if trades else None
    volume = sum(t.quantity_kwh for t in trades)
    return trades, mcp, volume
class Ledger:
    def __init__(self):
        self.balances = {}          # participant name -> € balance
        self.transactions = []      # every cleared Trade, in order

    def record(self, trade):
        buyer, seller = trade.buyer, trade.seller
        amount = trade.value
        self.balances[buyer] = self.balances.get(buyer, 0.0) - amount
        self.balances[seller] = self.balances.get(seller, 0.0) + amount
        self.transactions.append(trade)

    def recent(self, n=10):
        return self.transactions[-n:]