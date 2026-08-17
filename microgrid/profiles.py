import math


def clear_sky_irradiance(hour):
    """Solar irradiance in W/m2 for a given hour (sun up ~06:00-18:30)."""
    sun = math.sin(math.pi * (hour - 6.0) / 12.5)
    return max(0.0, sun) * 1000.0 if 6.0 < hour < 18.5 else 0.0


def load_shape(hour, peak_kw):
    """Residential load in kW: overnight base + morning + evening humps."""
    base = 0.20 * peak_kw
    morning = 0.30 * peak_kw * math.exp(-((hour - 8.5) / 2.0) ** 2)
    evening = 0.50 * peak_kw * math.exp(-((hour - 19.0) / 2.6) ** 2)
    return base + morning + evening


def turbine_power_kw(speed, capacity_kw=30.0, cut_in=3.0, rated=12.0):
    """Wind turbine output in kW from wind speed in m/s."""
    if speed < cut_in or speed >= 25.0:
        return 0.0
    if speed >= rated:
        return capacity_kw
    return capacity_kw * ((speed - cut_in) / (rated - cut_in)) ** 3