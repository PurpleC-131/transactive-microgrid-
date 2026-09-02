# Transactive Microgrid Dashboard

A live P2P energy-market simulation built with **Dash + Plotly**. Prosumers trade solar surplus, a community battery arbitrages, and the grid imports/exports at regulated tariffs — with a **live trading desk** where submitted standing orders persist in the market until filled.

## Run locally

```powershell
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python hmi/app.py
# open http://127.0.0.1:8050
```

## Place a standing order (improved)

Unlike the old one-shot orders, submitted orders now **persist in the market** each tick until they are fully filled — either by matching with another prosumer's order or by the grid at the regulated tariff. You can submit multiple standing orders; they remain active until filled.

- **Buy** or **Sell** a quantity at your chosen price.
- The order appears in the **live order book** each tick.
- If it matches, you'll see the trade in **Recent settlements** and your balance shifts.
- If it doesn't match this tick, it stays in the market for the next tick.
- Use **Cancel my orders** to remove all your standing orders at once.

## Deploy on Hugging Face Spaces

The project now ships a `Dockerfile` for one-click deployment on Hugging Face Spaces.

1. **Push to GitHub** (you've already set the remote):
   ```powershell
   git push -u origin main
   ```
   (This will open a browser to sign into GitHub / Git Credential Manager.)

2. **Create the Space** on Hugging Face:
   - Go to https://huggingface.co/spaces/new
   - SDK: **Docker**
   - Name: e.g. `transactive-microgrid-hf`
   - **Import from GitHub**: paste your GitHub repo URL (`https://github.com/PurpleC-131/transactive-microgrid-.git`)
   - Click **Create space**.

3. HF Spaces will auto-build the Docker image using the `Dockerfile` at root,
   then deploy your app. It runs on port **7860** (set by the `PORT` environment
   variable). Your public link will be `https://<space-name>.hf.space`.

> **Note**: The free tier sleeps after ~15 min of inactivity and has a short
> cold-start (~30–60s). Everyone who opens the link trades into the *same* live
> market — perfect for a shared demo.

## Project layout

| Path                | What's inside |
|---------------------|---------------|
| `hmi/app.py`        | Dash dashboard + callbacks (persistent standing orders) |
| `microgrid/`        | simulator, market, ledger, forecast, network |
| `requirements.txt`  | Python dependencies |
| `Dockerfile`        | HF Spaces deployment definition |
| `render.yaml`       | Render deploy definition (kept for reference) |
| `.gitignore`        | Excludes `__pycache__`, `.venv`, etc. |

## Local vs HF Spaces port

- **Local**: runs on `http://127.0.0.1:8050` (PORT env defaults to 8050).
- **HF Spaces**: the `PORT` environment variable is automatically set to **7860**,
  so the app binds `0.0.0.0:7860` without any code change.