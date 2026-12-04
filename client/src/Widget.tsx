// Widget: glanceable view of today's check-in board — how many accounts are
// signed in today and how long until the next reset. Reads the same board
// query as the full app; no scrolling, no forms.

import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId, widgetSize } from "./spaceTarget";

function fmtCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(total / 3600)).padStart(2, "0");
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  return `${h}:${m}`;
}

export function Widget() {
  const board = useQuery({
    queryKey: ["board"],
    queryFn: () => api.getBoard({}),
  });
  const stats = board.data?.stats;
  const nextReset = stats?.nextResetAt ? new Date(stats.nextResetAt).getTime() : null;
  const countdown = nextReset !== null ? fmtCountdown(nextReset - Date.now()) : "--:--";
  const allDone = stats !== undefined && stats.accountCount > 0 && stats.checkedToday === stats.accountCount;
  const large = widgetSize === "large";

  return (
    <div
      className="flex h-screen w-screen flex-col justify-center gap-1 p-4"
      style={{ background: "var(--bg)", color: "var(--text)" }}
      data-widget={widgetId ?? "today"}
      data-widget-size={widgetSize ?? "small"}
    >
      <p className="text-xs tracking-widest" style={{ color: "var(--dim)" }}>
        今日签到{stats ? ` · ${stats.siteCount} 站 ${stats.accountCount} 号` : ""}
      </p>
      {board.isPending ? (
        <p className="text-sm" style={{ color: "var(--dim)" }}>加载中…</p>
      ) : board.error || !stats ? (
        <p className="text-sm" style={{ color: "var(--warn)" }}>暂时读不到签到板</p>
      ) : stats.accountCount === 0 ? (
        <p className="text-sm" style={{ color: "var(--dim)" }}>还没有启用的账号</p>
      ) : (
        <>
          <p className={`mono font-semibold leading-none ${large ? "text-6xl" : "text-4xl"}`}>
            {stats.checkedToday}
            <span className="text-[0.5em]" style={{ color: "var(--dim)" }}> / {stats.accountCount}</span>
          </p>
          <p className="text-sm" style={{ color: allDone ? "var(--accent-text)" : "var(--warn)" }}>
            {allDone ? "今天全部签完了 ✓" : `还有 ${stats.accountCount - stats.checkedToday} 个待签到`}
          </p>
          <p className="mono text-sm" style={{ color: "var(--dim)" }}>
            下次签到 {countdown} 后
          </p>
          {large && board.data ? (
            <ul className="mt-2 space-y-1">
              {board.data.sites.flatMap((site) =>
                site.accounts.map((a) => (
                  <li key={a.id} className="flex items-center gap-2 text-sm">
                    <span
                      aria-hidden
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ background: a.checkedToday ? "var(--accent)" : "var(--warn)" }}
                    />
                    <span className="mono">{a.label}</span>
                    <span style={{ color: "var(--dim)" }}>{a.checkedToday ? "已签" : "待签到"}</span>
                    {a.balance ? <span className="mono" style={{ color: "var(--dim)" }}>{a.balance}</span> : null}
                  </li>
                )),
              )}
            </ul>
          ) : null}
        </>
      )}
    </div>
  );
}
