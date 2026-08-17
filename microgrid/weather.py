import random


class Weather:
    """Slowly-evolving environmental state: cloud cover and wind speed."""

    def __init__(self, seed=1):
        self._rng = random.Random(seed)
        self.cloud = 0.10
        self.wind_ms = 6.0

    def solar_irradiance(self, hour):
        """Irradiance at `hour`, dimmed by current cloud cover (W/m2)."""
        from microgrid.profiles import clear_sky_irradiance
        return clear_sky_irradiance(hour) * (1.0 - self.cloud)

    def step(self):
        """Advance the weather one tick: drift both random walks."""
        self.cloud = max(0.0, min(0.92, self.cloud + self._rng.gauss(0.0, 0.04)))
        self.wind_ms = max(1.5, min(22.0, self.wind_ms + self._rng.gauss(0.0, 0.12)))


def random_seed():
    """Return a fresh random seed for a new simulation."""
    return random.randint(0, 2**31 - 1)
