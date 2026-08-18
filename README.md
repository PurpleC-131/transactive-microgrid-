# Transactive Microgrid Dashboard

A live P2P energy-market simulation built with **Dash + Plotly**. Prosumers trade
solar surplus, a community battery arbitrages, and the grid imports/exports at
regulated tariffs — with a **live trading desk** anyone can place orders into.

![Dashboard preview](hmi/app.py)

## Run locally

```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python hmi/app.py
# open http://127.0.0.1:8050
```

## Place a trade (interactive)

Use the **Trading desk** panel on the dashboard:
- choose a name / prosumer,
- pick **Buy** or **Sell**,
- set quantity (kWh) and price (€/kWh),
- click **Submit order**.

Your order enters the order book and clears on the next tick (~1.5s). If it
matches, you'll see the trade in **Recent settlements** and your balance shift in
the **balances** chart.

## Deploy on Render (public link)

The project ships a `render.yaml` for one-click deploy. If Render asks for a
**Start Command**, use:

```
python hmi/app.py
```

and the **Build Command** is:

```
pip install -r requirements.txt
```

Steps:
1. Push this repo to GitHub.
2. https://render.com → **New + → Web Service** → connect the repo.
3. Render auto-reads `render.yaml` → click **Deploy**.
4. You get a public `https://<name>.onrender.com` link to share.

> The free tier sleeps after ~15 min of inactivity; the first visit after an
> idle period has a short cold-start (~30–60s). Everyone who opens the link
> trades into the *same* live market (great for demos).

## Project layout

| Path        | What's inside |
|-------------|---------------|
| `hmi/app.py`      | Dash dashboard + callbacks |
| `microgrid/`      | simulator, market, ledger, forecast, network |
| `requirements.txt`| Python dependencies |
| `render.yaml`     | Render deploy definition |
