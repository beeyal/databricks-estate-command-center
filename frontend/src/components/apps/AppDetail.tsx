import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fetchAppDetail } from "../../api/client";
import { useApi } from "../../hooks/useApi";
import { ErrorCard, LoadingCard } from "../layout/PageShell";
import { InfoTip } from "../shared/InfoTip";
import { fmtMoney, fmtNum } from "../shared/format";
import { priceBasis, useCurrency } from "../../store/appStore";

// One app's end-to-end cost, loaded when its row is expanded on the Apps $ tab.
// The first open for an app runs a per-app query-history scan, so it can take a
// while on a large estate; the envelope is cached per app after that.
export function AppDetail({ appId }: { appId: string }) {
  const cur = useCurrency();
  const { data, loading, error } = useApi(() => fetchAppDetail(appId), [appId]);
  const d = data?.data;

  if (loading && !d) {
    return <LoadingCard label="Loading this app's cost breakdown (the first open can take a minute)…" />;
  }
  if (error && !d) return <ErrorCard message={error} />;
  if (!d) return null;

  const s = d.summary;
  const maxProduct = Math.max(1, ...d.products.map((p) => p.list_usd));
  const chartData = d.daily.map((r) => ({
    day: r.day.slice(5),
    own: r.own_list_usd * cur.rate,
    sql: r.sql_list_usd * cur.rate,
    other: r.other_list_usd * cur.rate,
  }));

  return (
    <div className="flex flex-col gap-4 py-2">
      <div className="text-xs text-neutral">
        Cost over the last {d.window.days} complete days, {priceBasis(cur)}. Total {fmtMoney(s.total_list_usd, cur)}.
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="card flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wide text-neutral flex items-center gap-1">
            Own compute
            <InfoTip text="The app's own serverless compute, from billing rows where the app ID is set (billing_origin_product = APPS)." />
          </span>
          <span className="text-lg font-semibold tabular-nums">{fmtMoney(s.own_list_usd, cur)}</span>
          <span className="text-[11px] text-neutral tabular-nums">{fmtNum(s.own_dbus)} DBU</span>
        </div>
        <div className="card flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wide text-neutral flex items-center gap-1">
            SQL warehouses (est.)
            <InfoTip text="Queries this app's service principal ran on SQL warehouses. Each warehouse-day bill is split by the app's share of query execution time that day. An estimate: idle warehouse time is spread across every query on that warehouse." />
          </span>
          <span className="text-lg font-semibold tabular-nums">{fmtMoney(s.sql_list_usd, cur)}</span>
          <span className="text-[11px] text-neutral tabular-nums">{fmtNum(s.sql_dbus_allocated)} DBU allocated</span>
        </div>
        <div className="card flex flex-col gap-1">
          <span className="text-[11px] uppercase tracking-wide text-neutral flex items-center gap-1">
            Other service-principal usage
            <InfoTip text="Everything else billed to this app's service principal (identity run_as): jobs, pipelines, model serving, Lakebase and similar. Follows the identity, not what the app triggered." />
          </span>
          <span className="text-lg font-semibold tabular-nums">{fmtMoney(s.other_list_usd, cur)}</span>
          <span className="text-[11px] text-neutral">{d.products.length} product{d.products.length === 1 ? "" : "s"}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="flex flex-col gap-2">
          <div className="text-xs font-semibold text-neutral uppercase tracking-wide">SQL warehouses this app queried</div>
          {d.warehouses.length === 0 ? (
            <div className="text-xs text-neutral">No SQL warehouse queries from this app's service principal in the window.</div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {d.warehouses.map((w) => (
                <div key={w.warehouse_id} className="flex items-center justify-between gap-3 text-xs">
                  <span className="flex flex-col min-w-0">
                    <span className="text-brand-dark truncate">{w.warehouse_name}</span>
                    <span className="text-neutral tabular-nums">
                      {fmtNum(w.queries)} queries · {fmtNum(w.exec_hours, { compact: true })} execution hours
                    </span>
                  </span>
                  <span className="tabular-nums shrink-0">{fmtMoney(w.list_usd, cur)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <div className="text-xs font-semibold text-neutral uppercase tracking-wide">Other usage billed to this service principal</div>
          {d.products.length === 0 ? (
            <div className="text-xs text-neutral">No other usage billed to this service principal in the window.</div>
          ) : (
            <div className="flex flex-col gap-2">
              {d.products.map((p) => (
                <div key={p.product} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-xs">
                    <span>{p.label}</span>
                    <span className="tabular-nums text-neutral">{fmtMoney(p.list_usd, cur)}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-border/60 overflow-hidden">
                    <div className="h-full rounded-full bg-[#F59E0B]" style={{ width: `${(p.list_usd / maxProduct) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="text-xs font-semibold text-neutral uppercase tracking-wide">Daily cost</div>
        <ResponsiveContainer width="100%" height={160}>
          <BarChart data={chartData} margin={{ top: 4, right: 8, left: 8, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--color-border))" vertical={false} />
            <XAxis dataKey="day" tick={{ fontSize: 10, fill: "rgb(var(--color-neutral))" }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
            <YAxis
              tickFormatter={(v) => fmtMoney((v as number) / cur.rate, cur, { compact: true })}
              tick={{ fontSize: 10, fill: "rgb(var(--color-neutral))" }}
              axisLine={false}
              tickLine={false}
              width={52}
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
            <Bar dataKey="own" name="Own compute" stackId="a" fill="#FF3621" />
            <Bar dataKey="sql" name="SQL (est.)" stackId="a" fill="#6366F1" />
            <Bar dataKey="other" name="Other SP usage" stackId="a" fill="#F59E0B" />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
