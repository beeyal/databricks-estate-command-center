"""Apps cost — what each Databricks App costs end to end (always on).

For every app, over the last 30 complete days at list price:

  * Own compute: system.billing.usage rows with billing_origin_product = 'APPS'.
    usage_metadata.app_id is the app's service principal client ID, which is the
    key every other source below joins on (app names repeat across workspaces).
  * SQL warehouses: queries the app's service principal ran, from
    system.query.history (executed_by = app ID). Each warehouse-day bill is split
    by the app's share of query execution time on that warehouse that day. That is
    an estimate. identity_metadata.run_as is empty on serverless SQL billing rows,
    so run_as cannot be used here.
  * Other usage: every other billing row whose identity_metadata.run_as is the
    app's service principal (jobs, pipelines, model serving, Lakebase, ...). SQL
    warehouse billing is excluded here because it is allocated above.

Queries an app runs on behalf of a user are billed under that user, not the app,
so they are not included.

Live mode builds these shapes from system tables (data/live.py: apps_cost_live,
app_detail_live). Demo mode builds the same shapes from seeded rows here, so the
page renders identically in both.
"""
from __future__ import annotations

import random
import re
from datetime import date, timedelta
from typing import Any

# Rate the APPS SKU lists at in the estate's region (ENTERPRISE_ALL_PURPOSE_
# SERVERLESS_COMPUTE, US East). Demo only; live reads system.billing.list_prices.
_DEMO_APPS_DBU_RATE_USD = 0.95

WINDOW_DAYS = 30
TOP_APPS = 500

_APP_ID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

CAVEATS = [
    "Own compute is the app's serverless compute from system.billing.usage (billing_origin_product = APPS), priced at list. Rows are matched to the app by its app ID, because app names repeat across workspaces.",
    "SQL warehouse cost is an estimate. The app's queries (system.query.history, run by its service principal) get each warehouse-day bill in proportion to their share of query execution time that day. Idle warehouse time is spread across every query on the warehouse, and concurrent queries each count their full execution time.",
    "Other usage is anything billed to the app's service principal (identity_metadata.run_as): jobs, pipelines, model serving, Lakebase and similar. It follows the identity, not what the app triggered, so a job owned by the service principal counts even if the app did not start it. SQL warehouse billing is not repeated here, to avoid double counting.",
    "Queries an app runs on behalf of a user (user authorisation) are billed to that user, not to the app, and are not included.",
    "Figures cover the last 30 complete days (today is excluded). Trend compares the last 7 complete days with the 7 before them.",
]


def caveats() -> list[str]:
    """The caveats with the price-basis line for the current discount setting.
    Called at response time so a cached payload never carries a stale basis."""
    from data.config import price_basis_note
    return [*CAVEATS, price_basis_note()]


def is_app_id(value: str) -> bool:
    return bool(_APP_ID_RE.match(value or ""))


def _f(v: Any) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _pct_change(last7: float, prior7: float) -> float | None:
    if prior7 <= 0:
        return None
    return round((last7 - prior7) / prior7, 4)


def assemble_list(
    own: list[dict[str, Any]],
    sql: list[dict[str, Any]],
    other: list[dict[str, Any]],
    days: list[dict[str, Any]],
    *,
    as_of: date | None = None,
) -> dict[str, Any]:
    """Shared by live and demo. Inputs:

      own   : {app_id, app_name, workspace, dbus, usd, last7_usd, prior7_usd}
      sql   : {app_id, dbus, usd, last7_usd, prior7_usd}   (warehouse cost allocated)
      other : {app_id, usd, last7_usd, prior7_usd}          (run_as usage, excl. APPS/SQL)
      days  : {day: 'YYYY-MM-DD', own_usd, sql_usd, other_usd}  (estate totals per day)
    """
    today = as_of or date.today()
    apps: dict[str, dict[str, Any]] = {}

    def _slot(app_id: str) -> dict[str, Any]:
        return apps.setdefault(app_id, {
            "app_id": app_id, "app_name": "", "workspace": "",
            "own_list_usd": 0.0, "sql_list_usd": 0.0, "other_list_usd": 0.0,
            "last7_list_usd": 0.0, "prior7_list_usd": 0.0,
        })

    for r in own:
        a = _slot(str(r["app_id"]))
        a["app_name"] = a["app_name"] or str(r.get("app_name") or "")
        a["workspace"] = a["workspace"] or str(r.get("workspace") or "")
        a["own_list_usd"] += _f(r.get("usd"))
        a["last7_list_usd"] += _f(r.get("last7_usd"))
        a["prior7_list_usd"] += _f(r.get("prior7_usd"))
    for r in sql:
        a = _slot(str(r["app_id"]))
        a["sql_list_usd"] += _f(r.get("usd"))
        a["last7_list_usd"] += _f(r.get("last7_usd"))
        a["prior7_list_usd"] += _f(r.get("prior7_usd"))
    for r in other:
        a = _slot(str(r["app_id"]))
        a["other_list_usd"] += _f(r.get("usd"))
        a["last7_list_usd"] += _f(r.get("last7_usd"))
        a["prior7_list_usd"] += _f(r.get("prior7_usd"))

    rows: list[dict[str, Any]] = []
    for a in apps.values():
        total = a["own_list_usd"] + a["sql_list_usd"] + a["other_list_usd"]
        if total <= 0:
            continue
        rows.append({
            "app_id": a["app_id"],
            "app_name": a["app_name"] or a["app_id"],
            "workspace": a["workspace"],
            "total_list_usd": round(total, 2),
            "own_list_usd": round(a["own_list_usd"], 2),
            "sql_list_usd": round(a["sql_list_usd"], 2),
            "other_list_usd": round(a["other_list_usd"], 2),
            "trend_pct": _pct_change(a["last7_list_usd"], a["prior7_list_usd"]),
        })
    rows.sort(key=lambda r: -r["total_list_usd"])

    daily: list[dict[str, Any]] = []
    for d in sorted(days, key=lambda x: x["day"]):
        own_u, sql_u, oth_u = _f(d.get("own_usd")), _f(d.get("sql_usd")), _f(d.get("other_usd"))
        daily.append({
            "day": str(d["day"]),
            "own_list_usd": round(own_u, 2),
            "sql_list_usd": round(sql_u, 2),
            "other_list_usd": round(oth_u, 2),
            "total_list_usd": round(own_u + sql_u + oth_u, 2),
        })

    # Estate totals come from the per-day rows (every app, every day in the
    # window), so they reconcile with the app list rather than the capped top N.
    own_t = sum(d["own_list_usd"] for d in daily)
    sql_t = sum(d["sql_list_usd"] for d in daily)
    oth_t = sum(d["other_list_usd"] for d in daily)
    last7_from = (today - timedelta(days=7)).isoformat()
    prior7_from = (today - timedelta(days=14)).isoformat()
    last7 = sum(d["total_list_usd"] for d in daily if d["day"] >= last7_from)
    prior7 = sum(d["total_list_usd"] for d in daily if prior7_from <= d["day"] < last7_from)

    workspaces = {r["workspace"] for r in rows if r["workspace"]}
    return {
        "window": {
            "days": WINDOW_DAYS,
            "from": daily[0]["day"] if daily else None,
            "to": daily[-1]["day"] if daily else None,
        },
        "summary": {
            "total_list_usd": round(own_t + sql_t + oth_t, 2),
            "own_list_usd": round(own_t, 2),
            "sql_list_usd": round(sql_t, 2),
            "other_list_usd": round(oth_t, 2),
            "app_count": len(rows),
            "workspace_count": len(workspaces),
            "trend_pct": _pct_change(last7, prior7),
        },
        "daily": daily,
        "apps": rows[:TOP_APPS],
        "apps_total": len(rows),
        "apps_shown": min(len(rows), TOP_APPS),
        "caveats": caveats(),
    }


def assemble_detail(
    app_id: str,
    app_name: str,
    workspace: str,
    own_days: list[dict[str, Any]],
    sql_by_wh_day: list[dict[str, Any]],
    other_by_product_day: list[dict[str, Any]],
    product_label,
) -> dict[str, Any]:
    """One app's drill-down. Inputs:

      own_days             : {day, dbus, usd}
      sql_by_wh_day        : {warehouse_id, warehouse_name, day, queries, exec_hours, usd, dbus}
      other_by_product_day : {product, day, usd, dbus}
    """
    daily: dict[str, dict[str, float]] = {}

    def _day(day: str) -> dict[str, float]:
        return daily.setdefault(day, {"own": 0.0, "sql": 0.0, "other": 0.0})

    own_dbus = own_usd = 0.0
    for r in own_days:
        d = _day(str(r["day"]))
        d["own"] += _f(r.get("usd"))
        own_dbus += _f(r.get("dbus"))
        own_usd += _f(r.get("usd"))

    by_wh: dict[str, dict[str, Any]] = {}
    sql_usd = sql_dbus = 0.0
    for r in sql_by_wh_day:
        d = _day(str(r["day"]))
        d["sql"] += _f(r.get("usd"))
        sql_usd += _f(r.get("usd"))
        sql_dbus += _f(r.get("dbus"))
        wid = str(r.get("warehouse_id") or "")
        w = by_wh.setdefault(wid, {
            "warehouse_id": wid,
            "warehouse_name": str(r.get("warehouse_name") or wid),
            "list_usd": 0.0, "dbus": 0.0, "queries": 0, "exec_hours": 0.0,
        })
        w["list_usd"] += _f(r.get("usd"))
        w["dbus"] += _f(r.get("dbus"))
        w["queries"] += int(_f(r.get("queries")))
        w["exec_hours"] += _f(r.get("exec_hours"))

    by_prod: dict[str, dict[str, Any]] = {}
    oth_usd = 0.0
    for r in other_by_product_day:
        d = _day(str(r["day"]))
        d["other"] += _f(r.get("usd"))
        oth_usd += _f(r.get("usd"))
        code = str(r.get("product") or "")
        p = by_prod.setdefault(code, {"product": code, "label": product_label(code), "list_usd": 0.0, "dbus": 0.0})
        p["list_usd"] += _f(r.get("usd"))
        p["dbus"] += _f(r.get("dbus"))

    warehouses = sorted(by_wh.values(), key=lambda w: -w["list_usd"])[:10]
    for w in warehouses:
        w["list_usd"] = round(w["list_usd"], 2)
        w["dbus"] = round(w["dbus"], 1)
        w["exec_hours"] = round(w["exec_hours"], 2)
    products = sorted(by_prod.values(), key=lambda p: -p["list_usd"])
    for p in products:
        p["list_usd"] = round(p["list_usd"], 2)
        p["dbus"] = round(p["dbus"], 1)

    rows = [
        {
            "day": day,
            "own_list_usd": round(v["own"], 2),
            "sql_list_usd": round(v["sql"], 2),
            "other_list_usd": round(v["other"], 2),
            "total_list_usd": round(v["own"] + v["sql"] + v["other"], 2),
        }
        for day, v in sorted(daily.items())
    ]
    return {
        "app_id": app_id,
        "app_name": app_name or app_id,
        "workspace": workspace,
        "window": {"days": WINDOW_DAYS},
        "summary": {
            "total_list_usd": round(own_usd + sql_usd + oth_usd, 2),
            "own_list_usd": round(own_usd, 2),
            "own_dbus": round(own_dbus, 1),
            "sql_list_usd": round(sql_usd, 2),
            "sql_dbus_allocated": round(sql_dbus, 1),
            "other_list_usd": round(oth_usd, 2),
        },
        "warehouses": warehouses,
        "products": products,
        "daily": rows,
        "caveats": caveats(),
    }


# ---------------------------------------------------------------------------
# Demo mode — seeded rows shaped exactly like the live reads.
# ---------------------------------------------------------------------------

_DEMO_WORKSPACES = [
    "acme-energy-markets", "acme-asset-analytics", "acme-shared-bi",
    "acme-metering-nem12", "acme-finance-fpna", "acme-datascience-sandbox",
]
_DEMO_NAMES = [
    "energy-forecast-chat", "asset-risk-explorer", "bi-self-serve", "nem12-ingest-status",
    "fpna-variance-review", "ds-model-playground", "gas-flow-monitor", "customer-bill-assistant",
    "outage-briefing", "grid-kpi-portal", "sustainability-tracker", "meter-data-quality",
]
_DEMO_WAREHOUSES = [
    ("demo-wh-bi-serverless", "Serverless BI"),
    ("demo-wh-analytics-small", "Analytics Small"),
    ("demo-wh-ops-medium", "Operations Medium"),
]
_DEMO_PRODUCTS = [("MODEL_SERVING", "Model serving"), ("JOBS", "Jobs"), ("LAKEBASE", "Lakebase")]


def _demo_app_id(i: int) -> str:
    import uuid
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"demo-app-{i}"))


def _demo_series(seed: int) -> dict[str, Any]:
    """Deterministic per-app 30-day series (own/sql/other per day) for one demo app."""
    rng = random.Random(seed)
    today = date.today()
    tier = rng.choice([0.5, 0.5, 0.5, 1.0])
    sql_total = rng.uniform(0, 900) if rng.random() > 0.3 else 0.0
    oth_total = rng.uniform(0, 600) if rng.random() > 0.4 else 0.0
    days = [(today - timedelta(days=WINDOW_DAYS - k)).isoformat() for k in range(WINDOW_DAYS)]
    weights = [rng.uniform(0.6, 1.4) for _ in days]
    wsum = sum(weights)
    series = []
    for day, w in zip(days, weights):
        series.append({
            "day": day,
            "dbus": tier * 24,
            "own_usd": tier * 24 * _DEMO_APPS_DBU_RATE_USD,
            "sql_usd": sql_total * w / wsum,
            "other_usd": oth_total * w / wsum,
        })
    return {"tier": tier, "series": series, "sql_total": sql_total, "oth_total": oth_total}


def _demo_all() -> list[dict[str, Any]]:
    out = []
    for i, name in enumerate(_DEMO_NAMES):
        ws = _DEMO_WORKSPACES[i % len(_DEMO_WORKSPACES)]
        out.append({"i": i, "app_id": _demo_app_id(i), "name": name, "workspace": ws, **_demo_series(7000 + i)})
    return out


def _window_rows(series: list[dict[str, Any]], key: str) -> tuple[float, float]:
    today = date.today()
    last7_from = (today - timedelta(days=7)).isoformat()
    prior7_from = (today - timedelta(days=14)).isoformat()
    last7 = sum(s[key] for s in series if s["day"] >= last7_from)
    prior7 = sum(s[key] for s in series if prior7_from <= s["day"] < last7_from)
    return last7, prior7


def get_apps_cost() -> dict[str, Any]:
    """Demo payload for /api/apps-cost (same shape as live)."""
    own: list[dict[str, Any]] = []
    sql: list[dict[str, Any]] = []
    oth: list[dict[str, Any]] = []
    day_tot: dict[str, dict[str, float]] = {}
    for a in _demo_all():
        s = a["series"]
        for row in s:
            t = day_tot.setdefault(row["day"], {"own_usd": 0.0, "sql_usd": 0.0, "other_usd": 0.0})
            t["own_usd"] += row["own_usd"]
            t["sql_usd"] += row["sql_usd"]
            t["other_usd"] += row["other_usd"]
        o7, op7 = _window_rows(s, "own_usd")
        s7, sp7 = _window_rows(s, "sql_usd")
        t7, tp7 = _window_rows(s, "other_usd")
        own.append({"app_id": a["app_id"], "app_name": a["name"], "workspace": a["workspace"],
                    "usd": sum(r["own_usd"] for r in s), "last7_usd": o7, "prior7_usd": op7})
        sql.append({"app_id": a["app_id"], "usd": sum(r["sql_usd"] for r in s), "last7_usd": s7, "prior7_usd": sp7})
        oth.append({"app_id": a["app_id"], "usd": sum(r["other_usd"] for r in s), "last7_usd": t7, "prior7_usd": tp7})
    days = [{"day": d, **v} for d, v in day_tot.items()]
    return assemble_list(own, sql, oth, days)


def get_app_detail(app_id: str) -> dict[str, Any] | None:
    """Demo drill-down for one app. None when the id is not a demo app."""
    match = next((a for a in _demo_all() if a["app_id"] == app_id), None)
    if match is None:
        return None
    rng = random.Random(9100 + match["i"])
    s = match["series"]
    own_days = [{"day": r["day"], "dbus": r["dbus"], "usd": r["own_usd"]} for r in s]
    wh_shares = [rng.uniform(0.2, 1.0) for _ in _DEMO_WAREHOUSES]
    wsum = sum(wh_shares) or 1.0
    sql_rows: list[dict[str, Any]] = []
    for (wid, wname), share in zip(_DEMO_WAREHOUSES, wh_shares):
        for r in s:
            usd = r["sql_usd"] * share / wsum
            sql_rows.append({
                "warehouse_id": wid, "warehouse_name": wname, "day": r["day"],
                "queries": int(usd * 3), "exec_hours": usd / 40.0, "usd": usd, "dbus": usd / 0.7,
            })
    prod_shares = [rng.uniform(0.1, 1.0) for _ in _DEMO_PRODUCTS]
    psum = sum(prod_shares) or 1.0
    other_rows: list[dict[str, Any]] = []
    for (code, _label), share in zip(_DEMO_PRODUCTS, prod_shares):
        for r in s:
            usd = r["other_usd"] * share / psum
            other_rows.append({"product": code, "day": r["day"], "usd": usd, "dbus": usd / 0.9})
    return assemble_detail(
        match["app_id"], match["name"], match["workspace"],
        own_days, sql_rows, other_rows,
        product_label=lambda c: dict(_DEMO_PRODUCTS).get(c, c.replace("_", " ").title()),
    )
