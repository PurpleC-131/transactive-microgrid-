import random
from datetime import datetime, timedelta

from microgrid.assets import Household, CommunityBattery, EV
from microgrid.weather import Weather
from microgrid.market import Order, clear_market, Ledger, Trade

GRID_BUY = 0.24
GRID_SELL = 0.06
P2P_ASK = 0.10     # surplus sellers ask this
P2P_BID = 0.18     # deficit buyers bid this


class MicrogridSimulator:
    def __init__(self, seed=7, start=None, interval_min=15):
        self.weather = Weather(seed)
        self.battery = CommunityBattery()
        self.households = self._make_households(seed)
        self.ledger = Ledger()
        self.clock = start or datetime(2026, 8, 10, 6, 0)
        self.interval_min = interval_min
        self.history = []
        self.last_mcp = None
        self.open_orders = []             # persistent (user-placed) orders; survive across intervals

    def _make_households(self, seed):
        configs = [
            ("Home A", 7.0, 3.4, True), ("Home B", 5.0, 4.2, True),
            ("Home C", 8.5, 2.6, False), ("Home D", 3.0, 5.5, True),
            ("Home E", 6.0, 3.0, False), ("Home F", 4.5, 4.0, False),
            ("Home G", 9.0, 2.2, False), ("Home H", 5.5, 3.8, False),
        ]
        homes = []
        for i, (name, pv, peak, has_ev) in enumerate(configs):
            ev = EV() if has_ev else None
            homes.append(Household(name, pv, peak, ev, noise_seed=seed + i))
        return homes

    @property
    def interval_h(self):
        return self.interval_min / 60.0
    def step(self):
        ih = self.interval_h
        self.weather.step()
        dt = self.clock
        hour = dt.hour + dt.minute / 60.0
        irr = self.weather.solar_irradiance(hour)
        price_high = (self.last_mcp or GRID_BUY) > 0.17

        for h in self.households:
            h.step(dt, irr, ih, price_high)

        bids, asks = [], []
        for h in self.households:
            if h.net_kw > 0.05:
                asks.append(Order(h.name, "ask", h.net_kw * ih, P2P_ASK))
            elif h.net_kw < -0.05:
                bids.append(Order(h.name, "bid", -h.net_kw * ih, P2P_BID))

        # Battery as a market participant: arbitrage on price + SOC
        batt = self.battery
        ref_price = self.last_mcp or GRID_BUY
        if ref_price < 0.12 and batt.max_charge_kwh(ih) > 0.5:
            bids.append(Order("Battery", "bid", batt.max_charge_kwh(ih), 0.12))
        elif ref_price > 0.16 and batt.max_discharge_kwh(ih) > 0.5:
            asks.append(Order("Battery", "ask", batt.max_discharge_kwh(ih), 0.16))

        self.last_bids = bids
        self.last_asks = asks

# Inject persistent (user-placed) orders into this interval's book
        for o in self.open_orders:
            if o.side == "bid":
                bids.append(o)
            else:
                asks.append(o)

        trades, mcp, volume = clear_market(bids, asks, self.step_index())
        if mcp is not None:
            self.last_mcp = mcp

        # Grid as counterparty: absorb any unmatched energy at grid tariffs.
        # (Battery stays market-only -- it does not trade with the grid.)
        grid_import = 0.0
        grid_export = 0.0
        for o in bids:
            if o.participant == "Battery":
                continue
            if o.quantity_kwh > 1e-6:
                grid_import += o.quantity_kwh
                trades.append(Trade(self.step_index(), o.participant, "Grid", o.quantity_kwh, GRID_BUY))
        for o in asks:
            if o.participant == "Battery":
                continue
            if o.quantity_kwh > 1e-6:
                grid_export += o.quantity_kwh
                trades.append(Trade(self.step_index(), "Grid", o.quantity_kwh, GRID_SELL))

        for t in trades:
            self.ledger.record(t)

        # Reduce persistent open orders by what they traded this interval, drop filled ones
        remaining = []
        for o in self.open_orders:
            traded = sum(t.quantity_kwh for t in trades
                         if ((o.side == "bid" and t.buyer == o.participant) or
                             (o.side == "ask" and t.seller == o.participant)))
            o.quantity_kwh -= traded
            if o.quantity_kwh > 1e-6:
                remaining.append(o)
        self.open_orders = remaining

        # Dispatch the battery from its cleared trades
        batt_energy = 0.0
        for t in trades:
            if t.buyer == "Battery":
                batt_energy += t.quantity_kwh      # bought -> charge
            elif t.seller == "Battery":
                batt_energy -= t.quantity_kwh      # sold -> discharge
        batt.apply(batt_energy)

        rec = {
            "ts": dt,
            "pv_kw": sum(h.pv_kw for h in self.households),
            "load_kw": sum(h.load_kw for h in self.households),
            "batt_soc_pct": self.battery.soc_pct,
            "batt_kw": batt_energy / ih if ih else 0.0,
            "mcp": mcp if mcp is not None else GRID_BUY,
            "p2p_volume_kwh": volume,
            "trades": len(trades),
            "grid_import_kwh": grid_import,
            "grid_export_kwh": grid_export,
        }
        self.history.append(rec)
        self.clock += timedelta(minutes=self.interval_min)

    def step_index(self):
        return len(self.history)

    def submit_order(self, participant, side, quantity_kwh, price):
        """Inject an external (user-placed) standing order; persists until fully filled."""
        if side not in ("bid", "ask"):
            raise ValueError("side must be 'bid' or 'ask'")
        self.open_orders.append(Order(participant, side, float(quantity_kwh), float(price)))