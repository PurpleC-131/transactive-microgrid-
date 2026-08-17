from datetime import timedelta

from microgrid.profiles import load_shape, turbine_power_kw

DERATE = 0.85


def forecast(sim, horizon=24):
    """Naive physics-based forecast of pv/load/wind for the next `horizon` intervals.

    Uses the current weather state (cloud, wind) fed into the same profile
    functions that generate the 'actual' series, so forecast and reality share
    one model. That's a persistence/model-based forecast, not statistics.
    """
    items = []
    for k in range(1, horizon + 1):
        fdt = sim.clock + timedelta(minutes=sim.interval_min * k)
        hour = fdt.hour + fdt.minute / 60.0
        irr = sim.weather.solar_irradiance(hour)
        pv = sum(h.pv.capacity_kw * (irr / 1000.0) * DERATE for h in sim.households)
        load = sum(load_shape(hour, h.peak_load_kw) for h in sim.households)
        wind = turbine_power_kw(sim.weather.wind_ms)
        items.append({"ts": fdt, "pv_kw": pv, "load_kw": load, "wind_kw": wind})
    return items
