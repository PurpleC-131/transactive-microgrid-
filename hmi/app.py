import sys
import os

# Add the project root to Python's import path, so `import microgrid` works
# no matter how this script is launched (e.g. `python hmi/app.py`).
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import dash
from dash import dcc, html, Input, Output, State, dash_table
import plotly.graph_objects as go
from plotly.subplots import make_subplots

from microgrid.simulator import MicrogridSimulator, GRID_BUY, GRID_SELL
from microgrid.forecast import forecast

sim = MicrogridSimulator()

# ---- Dark "control room" theme ----
app = dash.Dash(__name__)
app.index_string = """
<!DOCTYPE html>
<html>
<head>
  <title>Transactive Microgrid</title>
  <style>
    body { background:#0b0f14; color:#e5e7eb; font-family:'Segoe UI',system-ui,sans-serif; margin:0; }
    .container { max-width:1500px; margin:0 auto; padding:18px 22px; }
    .header { display:flex; align-items:baseline; gap:14px; margin-bottom:14px; flex-wrap:wrap; }
    .title { font-size:22px; font-weight:700; color:#eab308; letter-spacing:.4px; }
    .status { color:#94a3b8; font-size:13px; }
    .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:10px; margin-bottom:12px; }
    .kpi { background:#111827; border:1px solid #1f2937; border-radius:10px; padding:10px 12px; }
    .kpi-label { font-size:11px; color:#94a3b8; text-transform:uppercase; letter-spacing:.5px; }
    .kpi-value { font-size:22px; font-weight:700; margin-top:2px; }
    .kpi-sub { font-size:11px; color:#64748b; }
    .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-bottom:12px; }
    .panel { background:#111827; border:1px solid #1f2937; border-radius:10px; padding:10px; }
    .control { background:#0f1620; border:1px solid #1f2937; border-radius:10px; padding:14px; margin-bottom:12px; }
    .ctl-label { font-size:12px; color:#94a3b8; margin-bottom:4px; }
    .btn { background:#1e293b; color:#e5e7eb; border:1px solid #334155; border-radius:8px; padding:8px 16px; cursor:pointer; font-size:13px; }
    .btn:hover { background:#334155; }
    @media (max-width:1000px){ .grid2{ grid-template-columns:1fr; } }
  </style>
</head>
<body>
  {%app_entry%}
  <footer>{%config%}{%scripts%}{%renderer%}</footer>
</body>
</html>
"""


def kpi_card(label, value, sub="", color="#e5e7eb"):
    return html.Div([
        html.Div(label, className="kpi-label"),
        html.Div(value, className="kpi-value", style={"color": color}),
        html.Div(sub, className="kpi-sub"),
    ], className="kpi")


def soc_gauge(soc_pct):
    fig = go.Figure(go.Indicator(
        mode="gauge+number",
        value=soc_pct,
        number={"suffix": "%", "font": {"color": "#e5e7eb"}},
        gauge={
            "axis": {"range": [0, 100], "tickcolor": "#475569"},
            "bar": {"color": "#a855f7"},
            "bgcolor": "#111827",
            "steps": [
                {"range": [0, 10], "color": "#3b0d0d"},
                {"range": [10, 90], "color": "#16202e"},
                {"range": [90, 100], "color": "#3b2f0d"},
            ],
            "threshold": {"line": {"color": "#eab308", "width": 3}, "thickness": 0.8, "value": soc_pct},
        },
        title={"text": "Community Battery SOC", "font": {"color": "#a855f7", "size": 14}},
    ))
    fig.update_layout(template="plotly_dark", height=200, margin=dict(t=36, b=6, l=18, r=18))
    return fig


# ---- LAYOUT ----
app.layout = html.Div(className="container", children=[
    html.Div(className="header", children=[
        html.Div("Transactive Microgrid Dashboard", className="title"),
        html.Div(id="status", className="status"),
    ]),
    html.Div(id="kpis"),
    html.Div(className="control", children=[
        html.H4("Test the market — place a buy/sell order", style={"color": "#eab308", "marginTop": "0"}),
        html.Div(style={"display": "grid", "gridTemplateColumns": "repeat(auto-fit,minmax(140px,1fr))",
                        "gap": "10px", "alignItems": "end"}, children=[
            html.Div([html.Div("Your name", className="ctl-label"),
                      dcc.Input(id="inp-name", value="Trader", style={"width": "100%"})]),
            html.Div([html.Div("Side", className="ctl-label"),
                      dcc.RadioItems(id="radio-side",
                                     options=[{"label": "Buy", "value": "bid"}, {"label": "Sell", "value": "ask"}],
                                     value="bid", inline=True, style={"color": "#e5e7eb"})]),
            html.Div([html.Div("Quantity (kWh)", className="ctl-label"),
                      dcc.Input(id="inp-qty", type="number", value=2, min=0, step=0.5, style={"width": "100%"})]),
            html.Div([html.Div("Price (€/kWh)", className="ctl-label"),
                      dcc.Input(id="inp-price", type="number", value=0.13, min=0, step=0.01, style={"width": "100%"})]),
            html.Div([html.Button("Submit order", id="btn-submit", n_clicks=0, className="btn")]),
        ]),
        html.Div(id="order-status", style={"color": "#22c55e", "marginTop": "8px", "fontSize": "13px"}),
    ]),
    dcc.Interval(id="tick", interval=1500, n_intervals=0),
    html.Div(className="grid2", children=[
        html.Div(className="panel", children=[dcc.Graph(id="flows")]),
        html.Div(className="panel", children=[dcc.Graph(id="mcp")]),
    ]),
    html.Div(className="grid2", children=[
        html.Div(className="panel", children=[dcc.Graph(id="book")]),
        html.Div(className="panel", children=[dcc.Graph(id="gauge")]),
    ]),
    html.Div(className="grid2", children=[
        html.Div(className="panel", children=[dcc.Graph(id="forecast")]),
        html.Div(className="panel", children=[dcc.Graph(id="ledger")]),
    ]),
    html.H4("Recent settlements", style={"color": "#eab308", "marginTop": "12px"}),
    dash_table.DataTable(
        id="txns",
        columns=[
            {"name": "Buyer", "id": "buyer"},
            {"name": "Seller", "id": "seller"},
            {"name": "kWh", "id": "kwh"},
            {"name": "Price €/kWh", "id": "price"},
            {"name": "Value €", "id": "value"},
        ],
        style_header={"backgroundColor": "#1e293b", "color": "#eab308", "fontWeight": "bold"},
        style_cell={"backgroundColor": "#111827", "color": "#e5e7eb"},
        page_size=8,
    ),
])


# ---- CALLBACK: live tick ----
@app.callback(
    Output("status", "children"),
    Output("kpis", "children"),
    Output("flows", "figure"),
    Output("mcp", "figure"),
    Output("book", "figure"),
    Output("gauge", "figure"),
    Output("ledger", "figure"),
    Output("forecast", "figure"),
    Output("txns", "data"),
    Input("tick", "n_intervals"),
)
def update(n):
    sim.step()
    hist = sim.history
    ih = sim.interval_min / 60.0
    ts = [r["ts"] for r in hist]
    pv = [r["pv_kw"] for r in hist]
    load = [r["load_kw"] for r in hist]
    soc = [r["batt_soc_pct"] for r in hist]
    mcp = [r["mcp"] for r in hist]
    vol = [r["p2p_volume_kwh"] for r in hist]
    rec = hist[-1]

    flows = make_subplots(specs=[[{"secondary_y": True}]])
    flows.add_trace(go.Scatter(x=ts, y=pv, name="PV kW"))
    flows.add_trace(go.Scatter(x=ts, y=load, name="Load kW"))
    flows.add_trace(go.Scatter(x=ts, y=soc, name="SOC %", yaxis="y2"))
    gnet = [(r["grid_import_kwh"] - r["grid_export_kwh"]) / ih for r in hist]
    flows.add_trace(go.Scatter(x=ts, y=gnet, name="Grid net kW", line=dict(color="#94a3b8", dash="dash")))
    flows.update_layout(title="Power flows & battery SOC", template="plotly_dark")
    flows.update_yaxes(title_text="kW", secondary_y=False)
    flows.update_yaxes(title_text="SOC %", secondary_y=True, range=[0, 100])

    mcp_fig = make_subplots(specs=[[{"secondary_y": True}]])
    mcp_fig.add_trace(go.Scatter(x=ts, y=mcp, name="MCP €/kWh"))
    mcp_fig.add_trace(go.Bar(x=ts, y=vol, name="P2P vol kWh", yaxis="y2"))
    mcp_fig.update_layout(title="Market clearing price & P2P volume", template="plotly_dark")

    bids = sorted(sim.last_bids, key=lambda o: -o.price)
    asks = sorted(sim.last_asks, key=lambda o: o.price)
    book = go.Figure()
    if bids:
        book.add_trace(go.Bar(x=[b.participant for b in bids], y=[b.price for b in bids], name="Bids", marker_color="green"))
    if asks:
        book.add_trace(go.Bar(x=[a.participant for a in asks], y=[a.price for a in asks], name="Asks", marker_color="red"))
    book.update_layout(title="Live order book (€/kWh)", template="plotly_dark")

    gauge_fig = soc_gauge(rec["batt_soc_pct"])

    bal = sim.ledger.balances
    ledger_fig = go.Figure(go.Bar(x=list(bal.keys()), y=list(bal.values())))
    ledger_fig.update_layout(title="Settlement balances (€)", template="plotly_dark")

    actual = sim.history[-48:]
    ats = [r["ts"] for r in actual]
    apv = [r["pv_kw"] for r in actual]
    aload = [r["load_kw"] for r in actual]
    fc = forecast(sim, horizon=24)
    fts = [f["ts"] for f in fc]
    fpv = [f["pv_kw"] for f in fc]
    fload = [f["load_kw"] for f in fc]
    fc_fig = go.Figure()
    fc_fig.add_trace(go.Scatter(x=ats, y=apv, name="PV actual", line=dict(color="green")))
    fc_fig.add_trace(go.Scatter(x=ats, y=aload, name="Load actual", line=dict(color="orange")))
    fc_fig.add_trace(go.Scatter(x=fts, y=fpv, name="PV forecast", line=dict(color="green", dash="dot")))
    fc_fig.add_trace(go.Scatter(x=fts, y=fload, name="Load forecast", line=dict(color="orange", dash="dot")))
    fc_fig.update_layout(title="Forecast — next 24 intervals (dotted = forecast)", template="plotly_dark")

    status = (f"Clock {sim.clock} | households {len(sim.households)} | "
              f"last MCP {sim.last_mcp} | grid buy/sell {GRID_BUY}/{GRID_SELL}")

    kpis = html.Div([
        kpi_card("PV now", f"{rec['pv_kw']:.1f} kW", "solar generation", "#22c55e"),
        kpi_card("Load now", f"{rec['load_kw']:.1f} kW", "household demand", "#f97316"),
        kpi_card("Battery SOC", f"{rec['batt_soc_pct']:.0f}%", f"{rec['batt_kw']:+.1f} kW", "#a855f7"),
        kpi_card("MCP", f"€{rec['mcp']:.3f}", "market clearing price", "#38bdf8"),
        kpi_card("P2P volume", f"{rec['p2p_volume_kwh']:.1f} kWh", f"{rec['trades']} trades", "#2dd4bf"),
        kpi_card("Grid import", f"{rec['grid_import_kwh']/ih:.1f} kW", "from grid", "#94a3b8"),
        kpi_card("Grid export", f"{rec['grid_export_kwh']/ih:.1f} kW", "to grid", "#64748b"),
        kpi_card("Battery €", f"{sim.ledger.balances.get('Battery', 0):+.2f}", "settlement balance", "#eab308"),
    ], className="kpis")

    rows = [
        {"buyer": t.buyer, "seller": t.seller, "kwh": round(t.quantity_kwh, 2),
         "price": t.price, "value": round(t.value, 3)}
        for t in sim.ledger.recent(8)
    ]
    return status, kpis, flows, mcp_fig, book, gauge_fig, ledger_fig, fc_fig, rows


# ---- CALLBACK: user places an order ----
@app.callback(
    Output("order-status", "children"),
    Input("btn-submit", "n_clicks"),
    State("inp-name", "value"),
    State("radio-side", "value"),
    State("inp-qty", "value"),
    State("inp-price", "value"),
)
def submit_order(n, name, side, qty, price):
    if not n:
        return ""
    if not name or qty is None or price is None:
        return "Fill in a name, quantity and price."
    try:
        sim.submit_order(str(name), side, float(qty), float(price))
    except Exception as e:
        return f"Error: {e}"
    side_word = "BUY" if side == "bid" else "SELL"
    return f"Submitted {side_word} {float(qty)} kWh @ €{float(price):.3f} as '{name}' — clears next tick."


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8050))
    app.run(host="0.0.0.0", port=port, debug=False)
