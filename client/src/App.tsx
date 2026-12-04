import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

type Board = ApiResponse<typeof api, "getBoard">;
type Site = Board["sites"][number];
type Account = Site["accounts"][number];
type CheckinType = Site["checkinType"];
type TempMail = ApiResponse<typeof api, "getTempMail">;
type AccountTypeInfo = NonNullable<TempMail["account"]>["types"][number];
type TempMsg = ApiResponse<typeof api, "getTempMessage">;
type HistoryItem = TempMail["history"][number];
type Registration = TempMail["registrations"][number];

const TYPE_LABEL: Record<CheckinType, string> = {
  login: "登录即签到",
  button: "点按钮签到",
  manual: "手动签到",
};

const SOURCE_LABEL: Record<string, string> = {
  agent: "绘里酱签的",
  manual: "手动记录",
  scheduled: "定时签到",
};

function useNow(stepMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(t);
  }, [stepMs]);
  return now;
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

function fmtClock(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}

/** Temp-mail timestamps come as ISO (mail.tm) or "YYYY-MM-DD HH:mm:ss"
 *  (Guerrilla); show what parses, otherwise the raw string. */
function fmtTempDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function fmtCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(total / 3600)).padStart(2, "0");
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--dim)]";
const btnPrimary =
  "rounded-md bg-[var(--accent)] px-3 py-2 text-sm font-medium text-[#0c0f0d] disabled:opacity-50";
const btnGhost =
  "rounded-md border border-[var(--border)] px-3 py-2 text-sm text-[var(--text)] disabled:opacity-50";
const btnSmall =
  "rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs text-[var(--text)] disabled:opacity-50";
const labelCls = "block text-xs text-[var(--dim)] mb-1";

export function App() {
  const queryClient = useQueryClient();
  const now = useNow(1000);
  const [showAddSite, setShowAddSite] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const board = useQuery({
    queryKey: ["board"],
    queryFn: () => api.getBoard({}),
    refetchInterval: 60_000,
  });

  // First open: import the known station from the sign-in chat (idempotent).
  const seededRef = useRef(false);
  const seed = useMutation({
    mutationFn: async () => await api.seedInitial({}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
  });
  useEffect(() => {
    if (board.data && board.data.sites.length === 0 && !seededRef.current) {
      seededRef.current = true;
      seed.mutate();
    }
  }, [board.data, seed]);

  // Sync the known stations once when something is missing (AgentRouter).
  // A localStorage flag keeps a site the user deliberately deleted from
  // coming back.
  const agSeededRef = useRef(false);
  const seedAgentRouter = useMutation({
    mutationFn: async () => await api.seedAgentRouter({}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
  });
  useEffect(() => {
    if (!board.data || agSeededRef.current) return;
    const agSite = board.data.sites.find(
      (s) => s.url.includes("agentrouter.org") || s.name === "AgentRouter",
    );
    const agDone = agSite !== undefined && agSite.accounts.length >= 2 && agSite.accounts.every((a) => a.lastCheckinAt !== null);
    if (agSite && agDone) {
      try {
        localStorage.setItem("stations-synced", "1");
      } catch {
        /* storage unavailable */
      }
      return;
    }
    let flagged = false;
    try {
      flagged = localStorage.getItem("stations-synced") === "1";
    } catch {
      flagged = false;
    }
    if (flagged) return;
    agSeededRef.current = true;
    try {
      localStorage.setItem("stations-synced", "1");
    } catch {
      /* storage unavailable */
    }
    seedAgentRouter.mutate();
  }, [board.data, seedAgentRouter]);

  // Sync 慧慧云 once if it is missing (same one-shot pattern as above).
  const hhSeededRef = useRef(false);
  const seedHuihuiyun = useMutation({
    mutationFn: async () => await api.seedHuihuiyun({}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
  });
  useEffect(() => {
    if (!board.data || hhSeededRef.current) return;
    const hasHuihuiyun = board.data.sites.some(
      (s) => s.url.includes("huihuiyun.top") || s.name === "慧慧云",
    );
    if (hasHuihuiyun) {
      try {
        localStorage.setItem("huihuiyun-synced", "1");
      } catch {
        /* storage unavailable */
      }
      return;
    }
    let flagged = false;
    try {
      flagged = localStorage.getItem("huihuiyun-synced") === "1";
    } catch {
      flagged = false;
    }
    if (flagged) return;
    hhSeededRef.current = true;
    try {
      localStorage.setItem("huihuiyun-synced", "1");
    } catch {
      /* storage unavailable */
    }
    seedHuihuiyun.mutate();
  }, [board.data, seedHuihuiyun]);

  // Sync the real per-account invite links + collected balances once
  // (same one-shot pattern; the flag keeps a deliberately cleared link
  // from coming back).
  const invSeededRef = useRef(false);
  const seedInviteData = useMutation({
    mutationFn: async () => await api.seedInviteData({}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
  });
  useEffect(() => {
    if (!board.data || invSeededRef.current) return;
    const allHaveInvites = board.data.sites.every((s) =>
      s.accounts.every((a) => a.inviteUrl !== null),
    );
    if (allHaveInvites) {
      try {
        localStorage.setItem("invites-synced", "1");
      } catch {
        /* storage unavailable */
      }
      return;
    }
    let flagged = false;
    try {
      flagged = localStorage.getItem("invites-synced") === "1";
    } catch {
      flagged = false;
    }
    if (flagged) return;
    invSeededRef.current = true;
    try {
      localStorage.setItem("invites-synced", "1");
    } catch {
      /* storage unavailable */
    }
    seedInviteData.mutate();
  }, [board.data, seedInviteData]);

  const rollover = useMutation({
    mutationFn: async () => await api.refreshDaily({}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
    onError: (e) => setActionError(e.message),
  });

  // When the countdown crosses zero, refetch so the new day's board shows.
  const nextResetAt = board.data?.stats.nextResetAt ?? null;
  const resetFiredRef = useRef<string | null>(null);
  useEffect(() => {
    if (nextResetAt && now > new Date(nextResetAt).getTime() && resetFiredRef.current !== nextResetAt) {
      resetFiredRef.current = nextResetAt;
      queryClient.invalidateQueries({ queryKey: ["board"] });
    }
  }, [now, nextResetAt, queryClient]);

  const data = board.data;
  const stats = data?.stats;
  const countdownMs = nextResetAt ? new Date(nextResetAt).getTime() - now : null;
  const pendingAccounts: { site: Site; account: Account }[] = [];
  if (data) {
    for (const site of data.sites) {
      for (const account of site.accounts) {
        if (site.enabled && account.enabled && !account.checkedToday) {
          pendingAccounts.push({ site, account });
        }
      }
    }
  }
  const progress =
    stats && stats.accountCount > 0 ? Math.round((stats.checkedToday / stats.accountCount) * 100) : 0;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-10">
        {/* ---- status strip ---- */}
        <section aria-label="今日签到总览" className="pt-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs tracking-widest text-[var(--dim)]">今日进度 · {data?.todayKey ?? ""}</p>
              <p className="mono mt-1 text-5xl font-semibold leading-none">
                {stats ? `${stats.checkedToday}` : "–"}
                <span className="text-2xl text-[var(--dim)]"> / {stats ? stats.accountCount : "–"}</span>
              </p>
              <p className="mt-2 text-sm text-[var(--dim)]">
                {stats
                  ? `${stats.siteCount} 个站点 · ${stats.accountCount} 个账号已启用`
                  : "正在读取…"}
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs tracking-widest text-[var(--dim)]">下次签到</p>
              <p className="mono mt-1 text-4xl font-semibold leading-none text-[var(--accent-text)]">
                {countdownMs !== null ? fmtCountdown(countdownMs) : "--:--:--"}
              </p>
              <p className="mt-2 text-sm text-[var(--dim)]">
                {nextResetAt ? `${fmtDateTime(nextResetAt)} 重置` : "暂无启用的站点"}
              </p>
            </div>
          </div>
          <div
            className="mt-4 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]"
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="今日签到进度"
          >
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
              style={{ width: `${progress}%` }}
            />
          </div>
          {stats && stats.accountCount > 0 && stats.checkedToday === stats.accountCount ? (
            <p className="mt-3 text-sm font-medium text-[var(--accent-text)]">今天全部签完了 ✓</p>
          ) : pendingAccounts.length > 0 ? (
            <p className="mt-3 text-sm text-[var(--warn)]">
              还有 {pendingAccounts.length} 个账号待签到：
              {pendingAccounts.map((p) => p.account.label).join("、")}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={btnGhost} onClick={() => rollover.mutate()} disabled={rollover.isPending}>
              {rollover.isPending ? "刷新中…" : "刷新状态"}
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setShowAddSite((v) => !v)}
              aria-expanded={showAddSite}
            >
              {showAddSite ? "收起" : "＋ 添加站点"}
            </button>
          </div>
          {actionError ? (
            <p role="alert" className="mt-2 text-sm text-[var(--warn)]">
              {actionError}
            </p>
          ) : null}
        </section>

        {showAddSite ? <AddSiteForm onDone={() => setShowAddSite(false)} /> : null}

        {/* ---- sites ---- */}
        {board.isPending ? (
          <p className="py-12 text-center text-sm text-[var(--dim)]">正在加载签到板…</p>
        ) : board.error ? (
          <p role="alert" className="py-12 text-center text-sm text-[var(--warn)]">
            加载失败：{board.error.message}
          </p>
        ) : data && data.sites.length === 0 ? (
          <p className="py-12 text-center text-sm text-[var(--dim)]">
            还没有站点，点上面的「添加站点」把要签到的中转站加进来。
          </p>
        ) : (
          data?.sites.map((site) => <SiteCard key={site.id} site={site} now={now} />)
        )}

        {/* ---- temp mail ---- */}
        {data ? <TempMailSection sites={data.sites} /> : null}

        {/* ---- history ---- */}
        {data && data.history.length > 0 ? (
          <section aria-label="签到记录" className="mt-8">
            <h2 className="text-sm font-medium tracking-widest text-[var(--dim)]">签到记录</h2>
            <ul className="mt-3 divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
              {data.history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
                  <span className="mono text-sm">{fmtDateTime(h.checkedAt)}</span>
                  <span className="text-sm font-medium">
                    {h.accountLabel}
                    <span className="text-[var(--dim)]"> @ {h.siteName}</span>
                  </span>
                  {h.reward ? <span className="mono text-sm text-[var(--accent-text)]">+{h.reward}</span> : null}
                  {h.balanceAfter ? <span className="mono text-sm text-[var(--dim)]">余额 {h.balanceAfter}</span> : null}
                  <span className="text-xs text-[var(--dim)]">{SOURCE_LABEL[h.source] ?? h.source}</span>
                  {h.note ? <span className="w-full text-xs text-[var(--dim)]">{h.note}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <p className="mt-8 text-center text-xs text-[var(--dim)]">
          每天 00:05 自动刷新待签到名单；真正的登录签到在聊天里让绘里酱用云浏览器完成，这里会同步记录结果。点账号旁的「刷新余额」后，绘里酱会去站点读最新余额再同步回来。
        </p>
      </main>
    </div>
  );
}

/* ================= site card ================= */

function SiteCard({ site, now }: { site: Site; now: number }) {
  const [editing, setEditing] = useState(false);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const queryClient = useQueryClient();
  const del = useMutation({
    mutationFn: async () => await api.deleteSite({ id: site.id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] }),
  });
  const resetMs = new Date(site.nextResetAt).getTime() - now;
  const doneCount = site.accounts.filter((a) => a.checkedToday).length;

  return (
    <section
      aria-label={`站点 ${site.name}`}
      className={`mt-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] ${site.enabled ? "" : "opacity-60"}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-baseline gap-x-2 text-lg font-semibold">
            <a
              href={site.url}
              target="_blank"
              rel="noreferrer"
              className="text-[var(--accent-text)] underline decoration-dotted underline-offset-4"
            >
              {site.name}
            </a>
            <span className="mono text-xs font-normal text-[var(--dim)]">
              {doneCount}/{site.accounts.length} 已签
            </span>
          </h2>
          <p className="mt-1 text-xs text-[var(--dim)]">
            {TYPE_LABEL[site.checkinType]}
            {site.dailyReward ? ` · 每日 ${site.dailyReward}` : ""}
            {` · 每天 ${site.resetTime} 重置 · 下次 ${fmtClock(site.nextResetAt)}（${fmtCountdown(resetMs)} 后）`}
          </p>
          {site.note ? <p className="mt-1 text-xs text-[var(--dim)]">{site.note}</p> : null}
          <InviteRow site={site} />
        </div>
        <div className="flex gap-2">
          <button type="button" className={btnSmall} onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            {editing ? "收起" : "编辑站点"}
          </button>
          <button
            type="button"
            className={btnSmall}
            onClick={() => setShowAddAccount((v) => !v)}
            aria-expanded={showAddAccount}
          >
            {showAddAccount ? "收起" : "＋ 账号"}
          </button>
        </div>
      </header>

      {editing ? (
        <SiteEditForm
          site={site}
          onDone={() => setEditing(false)}
          onDelete={() => del.mutate()}
          deleting={del.isPending}
        />
      ) : null}
      {showAddAccount ? <AddAccountForm siteId={site.id} onDone={() => setShowAddAccount(false)} /> : null}

      <ul className="mt-2 divide-y divide-[var(--border)] px-4 pb-2">
        {site.accounts.map((account) => (
          <AccountRow key={account.id} site={site} account={account} />
        ))}
        {site.accounts.length === 0 ? (
          <li className="py-4 text-sm text-[var(--dim)]">这个站点还没有账号，点「＋ 账号」添加。</li>
        ) : null}
      </ul>
    </section>
  );
}

/* ================= invite link ================= */

const btnInvite =
  "rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[#0c0f0d] disabled:opacity-50";

function CopyButton({
  text,
  label,
  primary,
  buttonText,
}: {
  text: string;
  label: string;
  primary?: boolean;
  buttonText?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setFailed(false);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <button type="button" className={primary ? btnInvite : btnSmall} onClick={copy} aria-label={label}>
        {copied ? "已复制 ✓" : (buttonText ?? (primary ? "复制邀请链接" : "复制"))}
      </button>
      {failed ? <span className="text-xs text-[var(--warn)]">复制失败，长按内容手动复制</span> : null}
    </>
  );
}

function InviteRow({ site }: { site: Site }) {
  const anyAccountInvite = site.accounts.some((a) => a.inviteUrl !== null);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-[var(--dim)]">邀请链接</span>
      {site.inviteReward ? (
        <span
          className="rounded-full px-2 py-0.5 font-medium"
          style={{ background: "var(--ok-bg)", color: "var(--accent-text)" }}
        >
          邀请奖励 {site.inviteReward}
        </span>
      ) : null}
      {site.inviteUrl ? (
        <>
          <span className="mono max-w-full truncate text-[var(--accent-text)]">{site.inviteUrl}</span>
          <CopyButton text={site.inviteUrl} label={`复制 ${site.name} 的邀请链接`} />
        </>
      ) : anyAccountInvite ? (
        <span className="text-[var(--dim)]">每个账号一个，在下方账号行点按钮复制</span>
      ) : (
        <span className="text-[var(--warn)]">待补充（还没拿到真实链接）</span>
      )}
    </div>
  );
}

/* ================= account row ================= */

function AccountRow({ site, account }: { site: Site; account: Account }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"none" | "record" | "edit">("none");
  const [error, setError] = useState<string | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["board"] });
  const request = useMutation({
    mutationFn: async () => await api.requestCheckin({ accountId: account.id }),
    onSuccess: invalidate,
    onError: (e) => setError(e.message),
  });
  const cancel = useMutation({
    mutationFn: async (requestId: number) => await api.cancelRequest({ requestId }),
    onSuccess: invalidate,
    onError: (e) => setError(e.message),
  });
  const refreshBalance = useMutation({
    mutationFn: async () => await api.requestBalanceRefresh({ accountId: account.id }),
    onSuccess: invalidate,
    onError: (e) => setError(e.message),
  });

  return (
    <li className={`py-3 ${account.enabled ? "" : "opacity-60"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span
          aria-hidden
          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ background: account.checkedToday ? "var(--accent)" : "var(--warn)" }}
        />
        <span className="mono text-base font-medium">{account.label}</span>
        {account.siteUserId ? <span className="mono text-xs text-[var(--dim)]">ID {account.siteUserId}</span> : null}
        {account.balance ? <span className="mono text-sm">余额 {account.balance}</span> : null}
        {account.balanceRefreshRequested ? (
          <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "var(--warn-bg)", color: "var(--warn)" }}>
            余额刷新中 · 等待同步
          </span>
        ) : (
          <button
            type="button"
            className={btnSmall}
            onClick={() => refreshBalance.mutate()}
            disabled={refreshBalance.isPending}
            aria-label={`刷新 ${account.label} 的余额`}
          >
            {refreshBalance.isPending ? "请求中…" : "刷新余额"}
          </button>
        )}
        {account.checkedToday ? (
          <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "var(--ok-bg)", color: "var(--accent-text)" }}>
            今日已签 {fmtClock(account.lastCheckinAt)}
            {account.lastReward ? ` · +${account.lastReward}` : ""}
          </span>
        ) : account.pendingRequestId !== null ? (
          <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "var(--warn-bg)", color: "var(--warn)" }}>
            已请求 · 等待签到
          </span>
        ) : (
          <span className="rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: "var(--warn-bg)", color: "var(--warn)" }}>
            今日待签到
          </span>
        )}
        <span className="ml-auto flex flex-wrap gap-2">
          {!account.checkedToday && account.pendingRequestId === null ? (
            <button type="button" className={btnSmall} onClick={() => request.mutate()} disabled={request.isPending}>
              请求签到
            </button>
          ) : null}
          {!account.checkedToday && account.pendingRequestId !== null ? (
            <button
              type="button"
              className={btnSmall}
              onClick={() => cancel.mutate(account.pendingRequestId ?? 0)}
              disabled={cancel.isPending}
            >
              取消请求
            </button>
          ) : null}
          <button
            type="button"
            className={btnSmall}
            onClick={() => setMode(mode === "record" ? "none" : "record")}
            aria-expanded={mode === "record"}
          >
            记签到
          </button>
          <button
            type="button"
            className={btnSmall}
            onClick={() => setMode(mode === "edit" ? "none" : "edit")}
            aria-expanded={mode === "edit"}
          >
            编辑
          </button>
        </span>
      </div>
      <p className="mt-1 pl-6 text-xs text-[var(--dim)]">
        上次签到：{account.lastCheckinAt ? fmtDateTime(account.lastCheckinAt) : "暂无记录"}
        {account.balanceUpdatedAt ? ` · 余额更新于 ${fmtDateTime(account.balanceUpdatedAt)}` : ""}
        {account.note ? ` · ${account.note}` : ""}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2 pl-6 text-xs">
        {account.inviteUrl ? (
          <>
            <CopyButton text={account.inviteUrl} label={`复制 ${account.label} 的邀请链接`} primary />
            {account.inviteCode ? (
              <>
                <span className="mono text-[var(--dim)]">邀请码 {account.inviteCode}</span>
                <CopyButton text={account.inviteCode} label={`复制 ${account.label} 的邀请码`} />
              </>
            ) : null}
          </>
        ) : (
          <span className="text-[var(--warn)]">邀请链接待补充</span>
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-1 pl-6 text-xs text-[var(--warn)]">
          {error}
        </p>
      ) : null}
      {mode === "record" ? (
        <RecordForm account={account} site={site} onDone={() => setMode("none")} onError={setError} />
      ) : null}
      {mode === "edit" ? <AccountEditForm account={account} onDone={() => setMode("none")} /> : null}
    </li>
  );
}

/* ================= temp mail ================= */

const REG_STATUS: Record<Registration["status"], { label: string; bg: string; color: string }> = {
  pending: { label: "待注册", bg: "var(--warn-bg)", color: "var(--warn)" },
  done: { label: "已注册", bg: "var(--ok-bg)", color: "var(--accent-text)" },
  cancelled: { label: "已取消", bg: "var(--surface-alt)", color: "var(--dim)" },
};

const MAILBOX_TYPE_META: Record<string, { label: string; hint: string }> = {
  plus: { label: "plus 加号别名", hint: "每次 1 配额 · 每日免费 10 次 · 每分钟上限 5 次" },
  dot: { label: "dot 点号别名", hint: "每次 10 配额 · 每分钟上限 20 次" },
  gmail: { label: "gmail 原始邮箱", hint: "每次 100 配额 · 每分钟上限 10 次 · 每次可用 60 分钟" },
};

function typeHint(t: AccountTypeInfo | undefined, type: string): string {
  if (t) {
    return `${t.priceDisplay ?? ""}/次 · 每日免费 ${t.dailyFree} 次（今日剩 ${t.freeLeft}）· 每分钟上限 ${t.perMinute} 次`;
  }
  return MAILBOX_TYPE_META[type]?.hint ?? "";
}

function MessageDetailView({ msg }: { msg: TempMsg }) {
  return (
    <div aria-label="邮件详情">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-semibold">{msg.subject}</span>
        <span className="text-xs text-[var(--dim)]">
          {msg.fromName ? `${msg.fromName} ` : ""}
          {msg.from} · {fmtTempDate(msg.receivedAt)}
          {msg.folder === "spam" ? " · 垃圾箱" : ""}
        </span>
      </div>
      {msg.code ? (
        <div
          className="mt-3 flex flex-wrap items-center gap-3 rounded-md px-3 py-2"
          style={{ background: "var(--ok-bg)" }}
        >
          <span className="text-xs text-[var(--dim)]">验证码</span>
          <span className="mono text-2xl font-semibold tracking-widest text-[var(--accent-text)]">
            {msg.code}
          </span>
          <CopyButton text={msg.code} label="复制验证码" buttonText="复制验证码" primary />
        </div>
      ) : (
        <p className="mt-3 text-xs text-[var(--dim)]">这封邮件里没找到验证码。</p>
      )}
      {msg.link ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-[var(--border)] px-3 py-2">
          <span className="text-xs text-[var(--dim)]">验证链接</span>
          <a
            href={msg.link}
            target="_blank"
            rel="noreferrer"
            className="mono min-w-0 flex-1 truncate text-sm text-[var(--accent-text)] underline decoration-dotted underline-offset-4"
          >
            {msg.link}
          </a>
          <CopyButton text={msg.link} label="复制验证链接" buttonText="复制链接" />
        </div>
      ) : null}
      {msg.attachments.length > 0 ? (
        <p className="mt-2 text-xs text-[var(--dim)]">附件：{msg.attachments.join("、")}</p>
      ) : null}
      <div className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-words text-sm leading-relaxed">
        {msg.text || "（正文为空）"}
      </div>
    </div>
  );
}

function TempMailSection({ sites }: { sites: Site[] }) {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [latest, setLatest] = useState<{ state: "none" } | { state: "msg"; msg: TempMsg } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // switch-mailbox form state
  const [swType, setSwType] = useState<"plus" | "dot" | "gmail">("plus");
  const [swSuffix, setSwSuffix] = useState("");
  const [swDots, setSwDots] = useState("10");

  const tm = useQuery({
    queryKey: ["tempmail"],
    queryFn: () => api.getTempMail({}),
    refetchInterval: 120_000,
  });
  const data = tm.data;

  const msg = useQuery({
    queryKey: ["tempmail-message", selectedId ?? ""],
    queryFn: async () => {
      if (!selectedId) throw new Error("未选择邮件");
      return api.getTempMessage({ id: selectedId });
    },
    enabled: selectedId !== null,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["tempmail"] });

  const waitLatest = useMutation({
    mutationFn: async () =>
      await api.waitLatestMail({ since: Math.floor(Date.now() / 1000) - 15 }),
    onSuccess: (r) => {
      setLatest(r.message ? { state: "msg", msg: r.message } : { state: "none" });
      invalidate();
    },
    onError: (e) => setActionError(e.message),
  });

  const switchMut = useMutation({
    mutationFn: async () =>
      await api.switchMailbox({
        type: swType,
        suffix: swType === "plus" && swSuffix.trim() ? swSuffix.trim() : undefined,
        dots: swType === "dot" ? Number(swDots) : undefined,
      }),
    onSuccess: () => {
      invalidate();
      setSelectedId(null);
      setLatest(null);
      setSwSuffix("");
      setActionError(null);
    },
    onError: (e) => setActionError(e.message),
  });

  const reuseMut = useMutation({
    mutationFn: async (email: string) => await api.reuseMailbox({ email }),
    onSuccess: () => {
      invalidate();
      setSelectedId(null);
      setLatest(null);
      setActionError(null);
    },
    onError: (e) => setActionError(e.message),
  });

  const submitSwitch = (e: FormEvent) => {
    e.preventDefault();
    if (swType === "plus" && swSuffix.trim() && !/^[a-z0-9._-]{1,30}$/.test(swSuffix.trim())) {
      return setActionError("后缀只能是 1-30 位小写字母、数字和 . _ -");
    }
    if (swType === "dot") {
      const d = Number(swDots);
      if (!Number.isInteger(d) || d < 1 || d > 29) return setActionError("点数要是 1 到 29 之间的整数");
    }
    setActionError(null);
    switchMut.mutate();
  };

  const mailbox = data?.mailbox ?? null;
  const account = data?.account ?? null;
  const plusType = account?.types.find((t) => t.type === "plus");

  return (
    <section
      aria-label="临时邮箱"
      className="mt-8 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-lg font-semibold">临时邮箱</h2>
        {data ? <span className="mono text-xs text-[var(--dim)]">密钥 {data.keyMasked}</span> : null}
        <span className="ml-auto flex items-center gap-2">
          {data ? <span className="text-xs text-[var(--dim)]">更新于 {fmtClock(data.fetchedAt)}</span> : null}
          <button
            type="button"
            className={btnSmall}
            onClick={() => tm.refetch()}
            disabled={tm.isFetching}
            aria-label="刷新临时邮箱"
          >
            {tm.isFetching ? "刷新中…" : "刷新"}
          </button>
        </span>
      </header>

      {tm.isPending ? (
        <p className="py-6 text-center text-sm text-[var(--dim)]">正在读取临时邮箱…</p>
      ) : tm.error ? (
        <p role="alert" className="py-6 text-center text-sm text-[var(--warn)]">
          临时邮箱读取失败：{tm.error.message}
        </p>
      ) : data ? (
        <>
          {/* ---- account strip ---- */}
          {account ? (
            <div className="mt-3 rounded-md bg-[var(--surface-alt)] px-3 py-2 text-sm">
              <span>
                余额 <span className="mono font-medium">{account.balanceDisplay ?? "—"}</span>
              </span>
              {plusType ? (
                <span className="text-[var(--dim)]">
                  {" "}· plus 今日免费剩余 <span className="mono text-[var(--text)]">{plusType.freeLeft}</span> / {plusType.dailyFree} 次
                </span>
              ) : null}
              {!account.enabled ? <span className="text-[var(--warn)]"> · 账户已停用</span> : null}
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--dim)]">
                {account.types.map((t) => (
                  <span key={t.type}>
                    {t.type}：{t.priceDisplay ?? "—"}/次 · 免费剩 {t.freeLeft}/{t.dailyFree} · 本分钟 {t.usedInMinute}/{t.perMinute}
                    {t.bonus > 0 ? ` · 赠送 ${t.bonus} 次` : ""}
                    {!t.available ? " · 不可用" : ""}
                  </span>
                ))}
              </div>
            </div>
          ) : data.accountError ? (
            <p role="alert" className="mt-3 text-sm text-[var(--warn)]">
              账户信息读取失败：{data.accountError}
            </p>
          ) : null}

          {/* ---- current mailbox + switch ---- */}
          <div className="mt-3 rounded-md border border-[var(--border)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium">当前邮箱</h3>
              {mailbox ? (
                <span
                  className="rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ background: "var(--ok-bg)", color: "var(--accent-text)" }}
                >
                  {MAILBOX_TYPE_META[mailbox.type]?.label ?? mailbox.type}
                </span>
              ) : null}
              {mailbox && !mailbox.available ? (
                <span className="text-xs text-[var(--warn)]">当前不可用</span>
              ) : null}
            </div>
            {mailbox ? (
              <>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="mono break-all text-base font-medium text-[var(--accent-text)]">
                    {mailbox.email}
                  </span>
                  <CopyButton text={mailbox.email} label="复制当前临时邮箱地址" buttonText="复制邮箱" primary />
                </div>
                <p className="mt-1 text-xs text-[var(--dim)]">
                  创建于 {fmtTempDate(mailbox.createdAt)}
                  {mailbox.expiresAt ? ` · ${fmtTempDate(mailbox.expiresAt)} 到期` : " · 不限时"}
                  {" "}· 注册新站时就填这个地址，验证码会发到这里
                </p>
              </>
            ) : (
              <p role="alert" className="mt-2 text-sm text-[var(--warn)]">
                {data.mailboxError ?? "还没有邮箱，用下面的切换生成一个。"}
              </p>
            )}

            <form onSubmit={submitSwitch} className="mt-3 border-t border-[var(--border)] pt-3" aria-label="切换邮箱">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className={labelCls} htmlFor="sw-type">切换新邮箱</label>
                  <select
                    id="sw-type"
                    className={inputCls}
                    value={swType}
                    onChange={(e) => setSwType(e.target.value as "plus" | "dot" | "gmail")}
                  >
                    <option value="plus">plus 加号别名</option>
                    <option value="dot">dot 点号别名</option>
                    <option value="gmail">gmail 原始邮箱</option>
                  </select>
                </div>
                {swType === "plus" ? (
                  <div>
                    <label className={labelCls} htmlFor="sw-suffix">自定义后缀（可选）</label>
                    <input
                      id="sw-suffix"
                      className={inputCls}
                      {...FIELDS.switchMailbox.suffix}
                      value={swSuffix}
                      onChange={(e) => setSwSuffix(e.target.value)}
                      placeholder="留空随机，如 myshop"
                      autoComplete="off"
                    />
                  </div>
                ) : null}
                {swType === "dot" ? (
                  <div>
                    <label className={labelCls} htmlFor="sw-dots">点数（1-29）</label>
                    <input
                      id="sw-dots"
                      type="number"
                      className={inputCls}
                      {...FIELDS.switchMailbox.dots}
                      value={swDots}
                      onChange={(e) => setSwDots(e.target.value)}
                    />
                  </div>
                ) : null}
                <button type="submit" className={btnPrimary} disabled={switchMut.isPending}>
                  {switchMut.isPending ? "切换中…" : "切换邮箱"}
                </button>
              </div>
              <p className="mt-2 text-xs text-[var(--dim)]">
                {typeHint(account?.types.find((t) => t.type === swType), swType)}
                {swType === "plus" && account?.customSuffixPriceDisplay
                  ? ` · 自定义后缀另收 ${account.customSuffixPriceDisplay}`
                  : ""}
                {" "}· 切换后旧邮箱立即作废，一个账号同时只保留一个邮箱
              </p>
            </form>
          </div>

          {actionError ? (
            <p role="alert" className="mt-3 text-sm text-[var(--warn)]">
              {actionError}
            </p>
          ) : null}

          {/* ---- latest mail ---- */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnGhost}
              onClick={() => waitLatest.mutate()}
              disabled={waitLatest.isPending || !mailbox}
              aria-label="等待最新邮件，最多等 60 秒"
            >
              {waitLatest.isPending ? "正在等新邮件…（最长 60 秒）" : "等待最新邮件"}
            </button>
            {latest?.state === "none" && !waitLatest.isPending ? (
              <span className="text-sm text-[var(--dim)]">等了 60 秒，还没有新邮件，再点一次继续等。</span>
            ) : null}
          </div>
          {latest?.state === "msg" ? (
            <div className="mt-3 rounded-md bg-[var(--surface-alt)] p-3">
              <MessageDetailView msg={latest.msg} />
            </div>
          ) : null}

          {/* ---- inbox list ---- */}
          <h3 className="mt-4 text-sm font-medium tracking-widest text-[var(--dim)]">收件箱（最近 20 封）</h3>
          {data.messagesError ? (
            <p role="alert" className="mt-2 text-sm text-[var(--warn)]">
              邮件列表读取失败：{data.messagesError}
            </p>
          ) : data.messages.length > 0 ? (
            <ul className="mt-1 divide-y divide-[var(--border)]">
              {data.messages.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    className="w-full py-2 text-left"
                    onClick={() => setSelectedId((cur) => (cur === m.id ? null : m.id))}
                    aria-label={`查看邮件：${m.subject}`}
                    aria-pressed={selectedId === m.id}
                  >
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className={`text-sm ${selectedId === m.id ? "font-semibold" : "font-medium"}`}>
                        {m.subject}
                      </span>
                      {m.folder === "spam" ? (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-xs font-medium"
                          style={{ background: "var(--warn-bg)", color: "var(--warn)" }}
                        >
                          垃圾箱
                        </span>
                      ) : null}
                      <span className="ml-auto text-xs text-[var(--dim)]">{fmtTempDate(m.receivedAt)}</span>
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-[var(--dim)]">
                      {m.fromName ? `${m.fromName} ` : ""}
                      {m.from}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-[var(--dim)]">收件箱是空的，注册时收到的验证码邮件会出现在这里。</p>
          )}
          {selectedId ? (
            <div className="mt-3 rounded-md bg-[var(--surface-alt)] p-3">
              {msg.isPending ? (
                <p className="text-sm text-[var(--dim)]">正在打开邮件…</p>
              ) : msg.error ? (
                <p role="alert" className="text-sm text-[var(--warn)]">
                  打开失败：{msg.error.message}
                </p>
              ) : msg.data ? (
                <MessageDetailView msg={msg.data} />
              ) : null}
            </div>
          ) : null}

          {/* ---- history ---- */}
          <h3 className="mt-4 text-sm font-medium tracking-widest text-[var(--dim)]">
            最近切换记录
            {account?.reusePriceDisplay ? (
              <span className="ml-2 normal-case tracking-normal">重新启用 {account.reusePriceDisplay}/次</span>
            ) : null}
          </h3>
          {data.historyError ? (
            <p role="alert" className="mt-2 text-sm text-[var(--warn)]">
              记录读取失败：{data.historyError}
            </p>
          ) : data.history.length > 0 ? (
            <ul className="mt-1 divide-y divide-[var(--border)]">
              {data.history.map((h) => (
                <HistoryRow
                  key={`${h.email}-${h.createdAt ?? ""}`}
                  item={h}
                  isCurrent={mailbox?.email === h.email}
                  reusing={reuseMut.isPending}
                  onReuse={() => reuseMut.mutate(h.email)}
                />
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-[var(--dim)]">暂无切换记录。</p>
          )}

          {/* ---- compatible formats ---- */}
          <div className="mt-4 border-t border-[var(--border)] pt-3 text-xs text-[var(--dim)]">
            <p>
              mail.tm 兼容格式：<span className="mono break-all">{data.compatMailtmBase}</span>
              （末尾加 /dot 或 /gmail 换类型，与当前邮箱是同一个）
            </p>
            <p className="mt-1">
              Guerrilla 兼容格式：<span className="mono break-all">{data.compatGuerrillaBase}</span>
              （ajax.php 前加 /dot 或 /gmail 换类型；完整地址含密钥，需要时在聊天里向绘里酱索取）
            </p>
          </div>

          <RegistrationForm sites={sites} currentEmail={mailbox?.email ?? null} />
          <RegistrationList registrations={data.registrations} />
        </>
      ) : null}
    </section>
  );
}

function HistoryRow({
  item,
  isCurrent,
  reusing,
  onReuse,
}: {
  item: HistoryItem;
  isCurrent: boolean;
  reusing: boolean;
  onReuse: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="mono break-all text-sm">{item.email}</span>
      <span className="text-xs text-[var(--dim)]">
        {MAILBOX_TYPE_META[item.type]?.label ?? item.type} · {fmtTempDate(item.createdAt)} · {item.costDisplay}
      </span>
      {isCurrent ? (
        <span
          className="rounded-full px-2 py-0.5 text-xs font-medium"
          style={{ background: "var(--ok-bg)", color: "var(--accent-text)" }}
        >
          当前使用中
        </span>
      ) : item.reusable ? (
        <button
          type="button"
          className={btnSmall}
          onClick={onReuse}
          disabled={reusing}
          aria-label={`重新启用邮箱 ${item.email}`}
        >
          {reusing ? "启用中…" : "重新启用"}
        </button>
      ) : (
        <span className="text-xs text-[var(--dim)]">不可重新启用</span>
      )}
    </li>
  );
}

function RegistrationForm({
  sites,
  currentEmail,
}: {
  sites: Site[];
  currentEmail: string | null;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [siteId, setSiteId] = useState<number>(sites[0]?.id ?? 0);
  const [email, setEmail] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Keep the email field on the current mailbox address until the user
  // types their own (the mailbox can rotate when switched or reused).
  useEffect(() => {
    if (!emailTouched && currentEmail) setEmail(currentEmail);
  }, [currentEmail, emailTouched]);

  const create = useMutation({
    mutationFn: async () =>
      await api.createRegistrationRequest({
        siteId,
        emailSource: "native",
        email: email.trim(),
        password,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["tempmail"] });
      setPassword("");
      setNote("");
      setError(null);
    },
    onError: (e) => setError(e.message),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!siteId) return setError("先选一个要注册的站点");
    if (!email.trim() || !email.includes("@")) return setError("邮箱地址不对，要包含 @");
    if (!password) return setError("密码不能为空");
    create.mutate();
  };

  return (
    <div className="mt-4 border-t border-[var(--border)] pt-3">
      <button
        type="button"
        className={btnGhost}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open ? "收起" : "＋ 用这个邮箱注册新账号"}
      </button>
      {open ? (
        <form onSubmit={submit} className="mt-3 grid grid-cols-2 gap-3" aria-label="用临时邮箱注册新账号">
          <div>
            <label className={labelCls} htmlFor="reg-site">注册站点</label>
            <select
              id="reg-site"
              className={inputCls}
              value={siteId}
              onChange={(e) => setSiteId(Number(e.target.value))}
            >
              {sites.length === 0 ? <option value={0}>暂无站点</option> : null}
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="reg-email">注册邮箱（当前临时邮箱）</label>
            <input
              id="reg-email"
              className={inputCls}
              {...FIELDS.createRegistrationRequest.email}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setEmailTouched(true);
              }}
              placeholder="临时邮箱地址"
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelCls} htmlFor="reg-password">设置密码</label>
            <input
              id="reg-password"
              type="password"
              className={inputCls}
              {...FIELDS.createRegistrationRequest.password}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="新账号的登录密码"
              autoComplete="new-password"
            />
          </div>
          <div>
            <label className={labelCls} htmlFor="reg-note">备注（可选）</label>
            <input
              id="reg-note"
              className={inputCls}
              {...FIELDS.createRegistrationRequest.note}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如：用邀请链接注册"
            />
          </div>
          {error ? (
            <p role="alert" className="col-span-2 text-sm text-[var(--warn)]">{error}</p>
          ) : null}
          <div className="col-span-2">
            <button type="submit" className={btnPrimary} disabled={create.isPending}>
              {create.isPending ? "提交中…" : "提交注册请求"}
            </button>
            <p className="mt-2 text-xs text-[var(--dim)]">
              提交后绘里酱会用这个邮箱去站点注册、收验证码完成验证，并把账号密码存进凭证管理器用于登录，注册完这里会标成「已注册」。注意先确认邮箱没被切换，注册途中切换邮箱会收不到验证码。
            </p>
          </div>
        </form>
      ) : null}
    </div>
  );
}

function RegistrationList({ registrations }: { registrations: Registration[] }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: async (id: number) => await api.cancelRegistrationRequest({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["tempmail"] }),
    onError: (e) => setError(e.message),
  });
  if (registrations.length === 0) return null;
  return (
    <div className="mt-4">
      <h3 className="text-sm font-medium tracking-widest text-[var(--dim)]">注册请求</h3>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-[var(--warn)]">{error}</p>
      ) : null}
      <ul className="mt-2 divide-y divide-[var(--border)]">
        {registrations.map((r) => {
          const st = REG_STATUS[r.status];
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span
                className="rounded-full px-2 py-0.5 text-xs font-medium"
                style={{ background: st.bg, color: st.color }}
              >
                {st.label}
              </span>
              <span className="text-sm font-medium">{r.siteName}</span>
              <span className="mono break-all text-sm">{r.email}</span>
              <span className="flex items-center gap-1 text-xs text-[var(--dim)]">
                密码 ••••••••
                <CopyButton text={r.password} label={`复制 ${r.siteName} 的注册密码`} buttonText="复制密码" />
              </span>
              <span className="text-xs text-[var(--dim)]">
                {fmtDateTime(r.createdAt)} 提交
                {r.resolvedAt ? ` · ${fmtDateTime(r.resolvedAt)} 处理` : ""}
                {r.note ? ` · ${r.note}` : ""}
              </span>
              {r.status === "pending" ? (
                <button
                  type="button"
                  className={btnSmall}
                  onClick={() => cancel.mutate(r.id)}
                  disabled={cancel.isPending}
                >
                  取消
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ================= forms ================= */

function RecordForm({
  account,
  site,
  onDone,
  onError,
}: {
  account: Account;
  site: Site;
  onDone: () => void;
  onError: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [reward, setReward] = useState(site.dailyReward ?? "");
  const [balance, setBalance] = useState(account.balance ?? "");
  const [note, setNote] = useState("");
  const record = useMutation({
    mutationFn: async () =>
      await api.recordCheckin({
        accountId: account.id,
        reward: reward.trim() || undefined,
        balanceAfter: balance.trim() || undefined,
        note: note.trim() || undefined,
        source: "manual",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["board"] });
      onDone();
    },
    onError: (e) => onError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    record.mutate();
  };
  return (
    <form onSubmit={submit} className="mt-3 grid grid-cols-2 gap-3 rounded-md bg-[var(--surface-alt)] p-3 sm:grid-cols-4">
      <div>
        <label className={labelCls} htmlFor={`reward-${account.id}`}>到账奖励</label>
        <input id={`reward-${account.id}`} className={inputCls} {...FIELDS.recordCheckin.reward} value={reward} onChange={(e) => setReward(e.target.value)} placeholder="$20" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`balance-${account.id}`}>签到后余额</label>
        <input id={`balance-${account.id}`} className={inputCls} {...FIELDS.recordCheckin.balanceAfter} value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="$0.00" />
      </div>
      <div className="col-span-2 sm:col-span-1">
        <label className={labelCls} htmlFor={`note-${account.id}`}>备注</label>
        <input id={`note-${account.id}`} className={inputCls} {...FIELDS.recordCheckin.note} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="flex items-end gap-2">
        <button type="submit" className={btnPrimary} disabled={record.isPending}>
          {record.isPending ? "保存中…" : "保存签到"}
        </button>
      </div>
    </form>
  );
}

function SiteEditForm({
  site,
  onDone,
  onDelete,
  deleting,
}: {
  site: Site;
  onDone: () => void;
  onDelete: () => void;
  deleting: boolean;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(site.name);
  const [url, setUrl] = useState(site.url);
  const [type, setType] = useState<CheckinType>(site.checkinType);
  const [reward, setReward] = useState(site.dailyReward ?? "");
  const [inviteUrl, setInviteUrl] = useState(site.inviteUrl ?? "");
  const [inviteReward, setInviteReward] = useState(site.inviteReward ?? "");
  const [resetTime, setResetTime] = useState(site.resetTime);
  const [note, setNote] = useState(site.note ?? "");
  const [enabled, setEnabled] = useState(site.enabled);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () =>
      await api.updateSite({
        id: site.id,
        name: name.trim(),
        url: url.trim(),
        checkinType: type,
        dailyReward: reward.trim() || null,
        inviteUrl: inviteUrl.trim() || null,
        inviteReward: inviteReward.trim() || null,
        resetTime,
        note: note.trim() || null,
        enabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["board"] });
      onDone();
    },
    onError: (e) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("站点名称不能为空");
    if (!url.trim()) return setError("站点网址不能为空");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(resetTime)) return setError("重置时间要是 HH:MM，如 00:00");
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="mx-4 mt-3 grid grid-cols-2 gap-3 rounded-md bg-[var(--surface-alt)] p-3">
      <div>
        <label className={labelCls} htmlFor={`site-name-${site.id}`}>站点名称</label>
        <input id={`site-name-${site.id}`} className={inputCls} {...FIELDS.updateSite.name} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-url-${site.id}`}>网址</label>
        <input id={`site-url-${site.id}`} className={inputCls} {...FIELDS.updateSite.url} value={url} onChange={(e) => setUrl(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-type-${site.id}`}>签到方式</label>
        <select id={`site-type-${site.id}`} className={inputCls} value={type} onChange={(e) => setType(e.target.value as CheckinType)}>
          <option value="login">登录即签到</option>
          <option value="button">点按钮签到</option>
          <option value="manual">手动签到</option>
        </select>
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-reward-${site.id}`}>每日奖励</label>
        <input id={`site-reward-${site.id}`} className={inputCls} {...FIELDS.updateSite.dailyReward} value={reward} onChange={(e) => setReward(e.target.value)} placeholder="$20" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-invite-${site.id}`}>邀请链接</label>
        <input id={`site-invite-${site.id}`} className={inputCls} {...FIELDS.updateSite.inviteUrl} value={inviteUrl} onChange={(e) => setInviteUrl(e.target.value)} placeholder="留空 = 待补充" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-invite-reward-${site.id}`}>邀请奖励</label>
        <input id={`site-invite-reward-${site.id}`} className={inputCls} {...FIELDS.updateSite.inviteReward} value={inviteReward} onChange={(e) => setInviteReward(e.target.value)} placeholder="如 $50/人" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-reset-${site.id}`}>每日重置时间</label>
        <input id={`site-reset-${site.id}`} className={inputCls} {...FIELDS.updateSite.resetTime} value={resetTime} onChange={(e) => setResetTime(e.target.value)} placeholder="00:00" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`site-note-${site.id}`}>备注</label>
        <input id={`site-note-${site.id}`} className={inputCls} {...FIELDS.updateSite.note} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <label className="flex min-h-8 items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} aria-label="启用这个站点" />
        启用这个站点
      </label>
      {error ? (
        <p role="alert" className="col-span-2 text-sm text-[var(--warn)]">{error}</p>
      ) : null}
      <div className="col-span-2 flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>
          {save.isPending ? "保存中…" : "保存站点"}
        </button>
        <button type="button" className={btnGhost} onClick={onDelete} disabled={deleting}>
          {deleting ? "删除中…" : "删除站点"}
        </button>
      </div>
    </form>
  );
}

function AddSiteForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [type, setType] = useState<CheckinType>("login");
  const [reward, setReward] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [inviteReward, setInviteReward] = useState("");
  const [resetTime, setResetTime] = useState("00:00");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: async () =>
      await api.addSite({
        name: name.trim(),
        url: url.trim(),
        checkinType: type,
        dailyReward: reward.trim() || undefined,
        inviteUrl: inviteUrl.trim() || undefined,
        inviteReward: inviteReward.trim() || undefined,
        resetTime,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["board"] });
      onDone();
    },
    onError: (e) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("站点名称不能为空");
    if (!url.trim()) return setError("站点网址不能为空");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(resetTime)) return setError("重置时间要是 HH:MM，如 00:00");
    add.mutate();
  };
  return (
    <form
      onSubmit={submit}
      className="mt-4 grid grid-cols-2 gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
      aria-label="添加站点"
    >
      <div>
        <label className={labelCls} htmlFor="new-site-name">站点名称</label>
        <input id="new-site-name" className={inputCls} {...FIELDS.addSite.name} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 freegg.app" />
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-url">网址</label>
        <input id="new-site-url" className={inputCls} {...FIELDS.addSite.url} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-type">签到方式</label>
        <select id="new-site-type" className={inputCls} value={type} onChange={(e) => setType(e.target.value as CheckinType)}>
          <option value="login">登录即签到</option>
          <option value="button">点按钮签到</option>
          <option value="manual">手动签到</option>
        </select>
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-reward">每日奖励</label>
        <input id="new-site-reward" className={inputCls} {...FIELDS.addSite.dailyReward} value={reward} onChange={(e) => setReward(e.target.value)} placeholder="$20" />
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-invite">邀请链接</label>
        <input id="new-site-invite" className={inputCls} {...FIELDS.addSite.inviteUrl} value={inviteUrl} onChange={(e) => setInviteUrl(e.target.value)} placeholder="留空 = 待补充" />
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-invite-reward">邀请奖励</label>
        <input id="new-site-invite-reward" className={inputCls} {...FIELDS.addSite.inviteReward} value={inviteReward} onChange={(e) => setInviteReward(e.target.value)} placeholder="如 $50/人" />
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-reset">每日重置时间</label>
        <input id="new-site-reset" className={inputCls} {...FIELDS.addSite.resetTime} value={resetTime} onChange={(e) => setResetTime(e.target.value)} placeholder="00:00" />
      </div>
      <div>
        <label className={labelCls} htmlFor="new-site-note">备注</label>
        <input id="new-site-note" className={inputCls} {...FIELDS.addSite.note} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error ? (
        <p role="alert" className="col-span-2 text-sm text-[var(--warn)]">{error}</p>
      ) : null}
      <div className="col-span-2">
        <button type="submit" className={btnPrimary} disabled={add.isPending}>
          {add.isPending ? "添加中…" : "添加站点"}
        </button>
      </div>
    </form>
  );
}

function AddAccountForm({ siteId, onDone }: { siteId: number; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [siteUserId, setSiteUserId] = useState("");
  const [balance, setBalance] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: async () =>
      await api.addAccount({
        siteId,
        label: label.trim(),
        siteUserId: siteUserId.trim() || undefined,
        balance: balance.trim() || undefined,
        inviteUrl: inviteUrl.trim() || undefined,
        inviteCode: inviteCode.trim() || undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["board"] });
      onDone();
    },
    onError: (e) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return setError("账号名称不能为空");
    add.mutate();
  };
  return (
    <form onSubmit={submit} className="mx-4 mt-3 grid grid-cols-2 gap-3 rounded-md bg-[var(--surface-alt)] p-3" aria-label="添加账号">
      <div>
        <label className={labelCls} htmlFor={`acc-label-${siteId}`}>账号名称</label>
        <input id={`acc-label-${siteId}`} className={inputCls} {...FIELDS.addAccount.label} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="GitHub 用户名" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`acc-uid-${siteId}`}>站点用户 ID</label>
        <input id={`acc-uid-${siteId}`} className={inputCls} {...FIELDS.addAccount.siteUserId} value={siteUserId} onChange={(e) => setSiteUserId(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`acc-bal-${siteId}`}>当前余额</label>
        <input id={`acc-bal-${siteId}`} className={inputCls} {...FIELDS.addAccount.balance} value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="$0.00" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`acc-invite-${siteId}`}>邀请链接</label>
        <input id={`acc-invite-${siteId}`} className={inputCls} {...FIELDS.addAccount.inviteUrl} value={inviteUrl} onChange={(e) => setInviteUrl(e.target.value)} placeholder="留空 = 待补充" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`acc-invite-code-${siteId}`}>邀请码</label>
        <input id={`acc-invite-code-${siteId}`} className={inputCls} {...FIELDS.addAccount.inviteCode} value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`acc-note-${siteId}`}>备注</label>
        <input id={`acc-note-${siteId}`} className={inputCls} {...FIELDS.addAccount.note} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {error ? (
        <p role="alert" className="col-span-2 text-sm text-[var(--warn)]">{error}</p>
      ) : null}
      <div className="col-span-2">
        <button type="submit" className={btnPrimary} disabled={add.isPending}>
          {add.isPending ? "添加中…" : "添加账号"}
        </button>
      </div>
    </form>
  );
}

function AccountEditForm({ account, onDone }: { account: Account; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(account.label);
  const [siteUserId, setSiteUserId] = useState(account.siteUserId ?? "");
  const [balance, setBalance] = useState(account.balance ?? "");
  const [inviteUrl, setInviteUrl] = useState(account.inviteUrl ?? "");
  const [inviteCode, setInviteCode] = useState(account.inviteCode ?? "");
  const [note, setNote] = useState(account.note ?? "");
  const [enabled, setEnabled] = useState(account.enabled);
  const [error, setError] = useState<string | null>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["board"] });
  const save = useMutation({
    mutationFn: async () =>
      await api.updateAccount({
        id: account.id,
        label: label.trim(),
        siteUserId: siteUserId.trim() || null,
        balance: balance.trim() || null,
        inviteUrl: inviteUrl.trim() || null,
        inviteCode: inviteCode.trim() || null,
        note: note.trim() || null,
        enabled,
      }),
    onSuccess: () => {
      invalidate();
      onDone();
    },
    onError: (e) => setError(e.message),
  });
  const del = useMutation({
    mutationFn: async () => await api.deleteAccount({ id: account.id }),
    onSuccess: invalidate,
    onError: (e) => setError(e.message),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return setError("账号名称不能为空");
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="mt-3 grid grid-cols-2 gap-3 rounded-md bg-[var(--surface-alt)] p-3">
      <div>
        <label className={labelCls} htmlFor={`e-label-${account.id}`}>账号名称</label>
        <input id={`e-label-${account.id}`} className={inputCls} {...FIELDS.updateAccount.label} value={label} onChange={(e) => setLabel(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`e-uid-${account.id}`}>站点用户 ID</label>
        <input id={`e-uid-${account.id}`} className={inputCls} {...FIELDS.updateAccount.siteUserId} value={siteUserId} onChange={(e) => setSiteUserId(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`e-bal-${account.id}`}>余额</label>
        <input id={`e-bal-${account.id}`} className={inputCls} {...FIELDS.updateAccount.balance} value={balance} onChange={(e) => setBalance(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`e-invite-${account.id}`}>邀请链接</label>
        <input id={`e-invite-${account.id}`} className={inputCls} {...FIELDS.updateAccount.inviteUrl} value={inviteUrl} onChange={(e) => setInviteUrl(e.target.value)} placeholder="留空 = 待补充" />
      </div>
      <div>
        <label className={labelCls} htmlFor={`e-invite-code-${account.id}`}>邀请码</label>
        <input id={`e-invite-code-${account.id}`} className={inputCls} {...FIELDS.updateAccount.inviteCode} value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} />
      </div>
      <div>
        <label className={labelCls} htmlFor={`e-note-${account.id}`}>备注</label>
        <input id={`e-note-${account.id}`} className={inputCls} {...FIELDS.updateAccount.note} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <label className="flex min-h-8 items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} aria-label="启用这个账号" />
        启用这个账号
      </label>
      {error ? (
        <p role="alert" className="col-span-2 text-sm text-[var(--warn)]">{error}</p>
      ) : null}
      <div className="col-span-2 flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={save.isPending}>
          {save.isPending ? "保存中…" : "保存账号"}
        </button>
        <button type="button" className={btnGhost} onClick={() => del.mutate()} disabled={del.isPending}>
          {del.isPending ? "删除中…" : "删除账号"}
        </button>
      </div>
    </form>
  );
}
