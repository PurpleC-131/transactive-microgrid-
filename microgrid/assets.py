import random

from microgrid.profiles import load_shape


class PVPlant:
    """A solar array: turns sunlight into power."""

    def __init__(self, capacity_kw, derate=0.85):
        self.capacity_kw = capacity_kw
        self.derate = derate
        self.power_kw = 0.0

    def update(self, irradiance):
        # W/m2 irradiance -> kW AC power, with conversion losses (derate).
        self.power_kw = self.capacity_kw * (irradiance / 1000.0) * self.derate


class EV:
    """A vehicle that charges when plugged in; curtails if price is high."""

    def __init__(self, capacity_kwh=60.0, target_pct=0.80, max_rate_kw=7.2,
                 arrive_hour=17.0, depart_hour=8.0):
        self.capacity_kwh = capacity_kwh
        self.target_pct = target_pct
        self.max_rate_kw = max_rate_kw
        self.arrive_hour = arrive_hour
        self.depart_hour = depart_hour
        self.charge_eff = 0.92
        self.soc_kwh = 0.5 * capacity_kwh
        self.plugged = True
        self.charging = False

    @property
    def soc_pct(self):
        return 100.0 * self.soc_kwh / self.capacity_kwh

    def charge_demand_kw(self, hour, price_high):
        self.plugged = (hour >= self.arrive_hour) or (hour < self.depart_hour)
        if not self.plugged or self.soc_kwh >= self.target_pct * self.capacity_kwh:
            self.charging = False
            return 0.0
        # Price-responsive: slow charging when energy is expensive.
        rate = self.max_rate_kw * (0.25 if price_high else 1.0)
        self.charging = True
        return min(rate, self.target_pct * self.capacity_kwh - self.soc_kwh)

    def apply_charge(self, kwh_consumed):
        self.soc_kwh = min(self.capacity_kwh, self.soc_kwh + kwh_consumed * self.charge_eff)


class CommunityBattery:
    """Shared storage: arbitrages by charging cheap / discharging dear."""

    def __init__(self, capacity_kwh=120.0, max_power_kw=50.0,
                 soc_min_pct=0.10, soc_max_pct=0.90):
        self.capacity_kwh = capacity_kwh
        self.max_power_kw = max_power_kw
        self.soc_min_pct = soc_min_pct
        self.soc_max_pct = soc_max_pct
        self.eff_charge = 0.93
        self.eff_discharge = 0.93
        self.soc_kwh = 0.5 * capacity_kwh

    @property
    def soc_pct(self):
        return 100.0 * self.soc_kwh / self.capacity_kwh

    def max_charge_kwh(self, interval_h):
        room = (self.soc_max_pct * self.capacity_kwh - self.soc_kwh) / self.eff_charge
        return max(0.0, min(self.max_power_kw * interval_h, room))

    def max_discharge_kwh(self, interval_h):
        avail = (self.soc_kwh - self.soc_min_pct * self.capacity_kwh) * self.eff_discharge
        return max(0.0, min(self.max_power_kw * interval_h, avail))

    def apply(self, energy_kwh):
        # energy_kwh > 0 charges, < 0 discharges; efficiency applied.
        if energy_kwh >= 0:
            self.soc_kwh = min(self.capacity_kwh, self.soc_kwh + energy_kwh * self.eff_charge)
        else:
            self.soc_kwh = max(0.0, self.soc_kwh + energy_kwh / self.eff_discharge)


class Household:
    """One prosumer: has PV, a load, and optionally an EV."""

    def __init__(self, name, pv_capacity_kw, peak_load_kw, ev=None, noise_seed=0):
        self.name = name
        self.pv = PVPlant(pv_capacity_kw)
        self.peak_load_kw = peak_load_kw
        self.ev = ev
        self._rng = random.Random(noise_seed)
        self.pv_kw = 0.0
        self.load_kw = 0.0
        self.ev_kw = 0.0
        self.net_kw = 0.0

    def step(self, dt, irradiance, interval_h, price_high):
        hour = dt.hour + dt.minute / 60.0
        self.pv.update(irradiance)
        self.pv_kw = self.pv.power_kw
        # Daily shape plus a little per-household noise.
        shape = load_shape(hour, self.peak_load_kw)
        self.load_kw = max(0.05, shape * (1.0 + self._rng.gauss(0.0, 0.08)))
        self.ev_kw = 0.0
        if self.ev is not None:
            demand = self.ev.charge_demand_kw(hour, price_high)
            if demand > 0:
                self.ev.apply_charge(demand * interval_h)
                self.ev_kw = demand
        self.load_kw += self.ev_kw
        self.net_kw = self.pv_kw - self.load_kw
