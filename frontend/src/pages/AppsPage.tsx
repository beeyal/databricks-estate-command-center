import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fetchAppsCost } from "../api/client";
import { useApi } from "../hooks/useApi";
import { PageShell, LoadingCard, ErrorCard } from "../components/layout/PageShell";
import { DataTable } from "../components/shared/DataTable";
import type { Column } from "../components/shared/DataTable";
import { FilterBar, MultiDropdown, SearchBox } from "../components/shared/FilterBar";
import { KpiCard } from "../components/kpi/KpiCard";
import { KpiRow } from "../components/kpi/KpiRow";
import { InfoTip } from "../components/shared/InfoTip";
import { AppDetail } from "../components/apps/AppDetail";
import { fmtMoney, fmtNum, fmtPct, byNamedFirst } from "../components/shared/format";
import { priceBasis, priceBasisLong, useCurrency } from "../store/appStore";
import type { AppCostRow } from "../types";

// Apps $ tab — what each Databricks App costs end to end over the last 30 complete
// days: its own compute, the SQL warehouse queries its service principal ran (the
// warehouse bill split by share of query time, an estimate), and other usage billed
// to that service principal. Deterministic billing attribution (calls no model),
// so always on. Expand an app for its breakdown.

const SERIES = [
  { key: "own", label: "Own compute", color: "#FF3621" },
  { key: "sql", label: "SQL warehouses (est.)", color: "#6366F1" },
  { key: "other", label: "Other SP usage", color: "#F59E0B" },
] as const;

function trendLabel(pct: number | null): { text: string; cls: string } {
  if (pct === null) return { text: "n/a", cls: "text-neutral" };
  const sign = pct > 0 ? "+" : "";
  const cls = pct > 0.1 ? "text-warning" : pct < -0.1 ? "text-success" : "text-neutral";
  return { text: `${sign}${fmtPct(pct, 1)}`, cls };
}

export function AppsPage() {
  const cur = useCurrency();
  const [workspace, setWorkspace] = useState<string[]>([]);
  const [search, setSearch] = useState("");

  // Fetch the estate once and filter client-side (matches the AI and Genie pages).
  const { data, loading, error } = useApi(() => fetchAppsCost(), []);
  const apps = data?.data;

  const wsOptions = useMemo(
    () =>
      Array.from(new Set((apps?.apps ?? []).map((a) => a.workspace).filter(Boolean)))
        .map((w) => ({ value: w, label: w }))
        .sort(byNamedFirst),
    [apps],
  );

  const rows = useMemo(() => {
    let r = apps?.apps ?? [];
    if (workspace.length) r = r.filter((a) => workspace.includes(a.workspace));
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      r = r.filter((a) => a.app_name.toLowerCase().includes(q) || a.workspace.toLowerCase().includes(q));
    }
    return r;
  }, [apps, workspace.join(","), search]);

  const filtered = workspace.length > 0 || search.trim() !== "";

  const columns: Column<AppCostRow>[] = [
    {
      key: "app",
      header: "App",
      priority: "critical",
      sortValue: (a) => a.app_name,
      render: (a) => (
        <div className="flex flex-col gap-0.5 max-w-[280px]">
          <span className="text-xs text-brand-dark truncate">{a.app_name}</span>
          <span className="text-[11px] text-neutral truncate">{a.workspace}</span>
        </div>
      ),
    },
    {
      key: "total",
      header: "Total / 30d",
      align: "right",
      priority: "critical",
      sortValue: (a) => a.total_list_usd,
      render: (a) => <span className="tabular-nums font-medium">{fmtMoney(a.total_list_usd, cur, { compact: true })}</span>,
    },
    {
      key: "own",
      header: "Own compute",
      align: "right",
      priority: "medium",
      sortValue: (a) => a.own_list_usd,
      render: (a) => <span className="tabular-nums text-neutral">{fmtMoney(a.own_list_usd, cur, { compact: true })}</span>,
    },
    {
      key: "sql",
      header: (<span className="inline-flex items-center gap-1">SQL (est.)<InfoTip text="Warehouse cost from the app's service principal's queries, split by share of query execution time per warehouse-day. An estimate." /></span>),
      align: "right",
      priority: "medium",
      sortValue: (a) => a.sql_list_usd,
      render: (a) => <span className="tabular-nums text-neutral">{fmtMoney(a.sql_list_usd, cur, { compact: true })}</span>,
    },
    {
      key: "other",
      header: "Other SP usage",
      align: "right",
      priority: "medium",
      sortValue: (a) => a.other_list_usd,
      render: (a) => <span className="tabular-nums text-neutral">{fmtMoney(a.other_list_usd, cur, { compact: true })}</span>,
    },
    {
      key: "trend",
      header: (<span className="inline-flex items-center gap-1">vs prior 7d<InfoTip text="Last 7 complete days compared with the 7 before them. n/a means there was no spend in the prior 7 days, so there is no percentage to show." /></span>),
      align: "right",
      sortValue: (a) => a.trend_pct ?? -Infinity,
      render: (a) => {
        const t = trendLabel(a.trend_pct);
        return <span className={`tabular-nums ${t.cls}`}>{t.text}</span>;
      },
    },
  ];

  return (
    <PageShell
      title="Apps $"
      subtitle={`What each Databricks App costs end to end, over the last 30 complete days. Figures are ${priceBasisLong(cur)}.`}
    >
      {loading && !apps && <LoadingCard label="Loading app costs across the estate (the first load can take a couple of minutes)…" />}
      {error && <ErrorCard message={error} />}
      {apps && (
        <>
          <div className="card border-l-4 border-l-info py-3 text-xs text-neutral flex flex-col gap-1">
            <p>
              <span className="font-semibold text-brand-dark">Included: </span>
              each app's own compute, the SQL warehouse queries its service principal runs (each warehouse bill split by the app's share of query time, an estimate), and other usage billed to that service principal. Queries an app runs on behalf of a user are billed to that user, so they are not counted here.
            </p>
          </div>

          <FilterBar>
            <MultiDropdown label="Workspace" value={workspace} onChange={setWorkspace} options={wsOptions} allLabel="All workspaces" />
            <SearchBox value={search} onChange={setSearch} placeholder="Filter by app or workspace…" />
          </FilterBar>

          {filtered && (
            <div className="text-xs text-neutral">Filters narrow the app table only. Totals, the trend and the daily chart are estate-wide.</div>
          )}

          <KpiRow cols={6}>
            <KpiCard label="Total / 30d" value={fmtMoney(apps.summary.total_list_usd, cur, { compact: true })} tone="accent"
              hint={priceBasis(cur)}
              info="All cost attributed to apps in the window: own compute plus SQL warehouses (estimated) plus other usage billed to each app's service principal." />
            <KpiCard label="Own compute" value={fmtMoney(apps.summary.own_list_usd, cur, { compact: true })} tone="danger"
              info="Serverless compute the apps themselves consume (billing rows with the app ID set)." />
            <KpiCard label="SQL warehouses (est.)" value={fmtMoney(apps.summary.sql_list_usd, cur, { compact: true })} tone="info"
              info="Warehouse cost of the queries the apps' service principals ran, split by share of query execution time on each warehouse-day. An estimate." />
            <KpiCard label="Other SP usage" value={fmtMoney(apps.summary.other_list_usd, cur, { compact: true })} tone="warning"
              info="Other usage billed to the apps' service principals (identity run_as): jobs, pipelines, model serving, Lakebase and similar." />
            <KpiCard label="Apps with spend" value={fmtNum(apps.summary.app_count)} tone="neutral"
              hint={`${fmtNum(apps.summary.workspace_count)} workspaces`}
              info="Distinct apps with any cost in the window, across the estate." />
            <KpiCard label="Trend, 7d" value={trendLabel(apps.summary.trend_pct).text} tone="neutral"
              hint="last 7 days vs prior 7"
              info="Total app cost over the last 7 complete days compared with the 7 before them." />
          </KpiRow>

          <div className="card flex flex-col gap-3">
            <div className="text-sm font-semibold flex items-center gap-1.5">
              Daily cost across all apps
              <InfoTip text="Each bar is one complete day, stacked by component. Today is excluded because it is still incomplete." />
            </div>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart
                data={apps.daily.map((d) => ({
                  day: d.day.slice(5),
                  own: d.own_list_usd * cur.rate,
                  sql: d.sql_list_usd * cur.rate,
                  other: d.other_list_usd * cur.rate,
                }))}
                margin={{ top: 8, right: 8, left: 8, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--color-border))" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "rgb(var(--color-neutral))" }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                <YAxis
                  tickFormatter={(v) => fmtMoney((v as number) / cur.rate, cur, { compact: true })}
                  tick={{ fontSize: 11, fill: "rgb(var(--color-neutral))" }}
                  axisLine={false}
                  tickLine={false}
                  width={60}
                />
                <Tooltip
                  contentStyle={{
                    background: "rgb(var(--color-card))",
                    border: "1px solid rgb(var(--color-border))",
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                  formatter={(v: number, n: string) => [fmtMoney((v as number) / cur.rate, cur), n]}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                {SERIES.map((s) => (
                  <Bar key={s.key} dataKey={s.key} name={s.label} stackId="a" fill={s.color} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold flex items-center gap-1.5">
              Apps by cost
              <InfoTip text="One row per app, sorted by total cost. Expand a row for its SQL warehouses, other usage by product and daily cost." />
              {apps.apps_total > apps.apps_shown && (
                <span className="text-xs font-normal text-neutral">top {fmtNum(apps.apps_shown)} of {fmtNum(apps.apps_total)} apps by cost</span>
              )}
            </h3>
            <DataTable
              columns={columns}
              rows={rows}
              rowKey={(a) => a.app_id}
              initialSort={{ key: "total", dir: "desc" }}
              renderExpanded={(a) => <AppDetail appId={a.app_id} />}
              emptyMessage={apps.apps.length === 0 ? "No app billing in the last 30 complete days." : "No apps match these filters."}
            />
            {apps.apps_total > apps.apps_shown && (
              <div className="text-[11px] text-neutral">Search and the workspace filter apply to these {fmtNum(apps.apps_shown)} apps.</div>
            )}
          </div>

          <div className="card flex flex-col gap-2 py-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-neutral">How to read this</div>
            <ul className="flex flex-col gap-1 text-[11px] text-neutral">
              {apps.caveats.map((c, i) => (
                <li key={i} className="flex gap-1.5"><span className="text-warning shrink-0" aria-hidden>·</span><span>{c}</span></li>
              ))}
            </ul>
          </div>
        </>
      )}
    </PageShell>
  );
}
