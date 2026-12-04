// Actions for 中转站签到 — a check-in board for relay stations (中转站).
//
// Data model: sites → accounts → checkins (+ pending requests).
// "Checked in today" is always derived from stored check-in rows against
// the current Asia/Shanghai calendar day, so the board can never go stale.
// The actual browser sign-in (GitHub login in the cloud browser) is done by
// the agent in chat; this artifact records requests and results.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// ---------- time helpers (Asia/Shanghai, fixed UTC+8, no DST) ----------

const SH_OFFSET_MS = 8 * 60 * 60 * 1000;

function shanghaiParts(d: Date): { y: number; mo: number; da: number; h: number; mi: number; s: number } {
  const shifted = new Date(d.getTime() + SH_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    mo: shifted.getUTCMonth() + 1,
    da: shifted.getUTCDate(),
    h: shifted.getUTCHours(),
    mi: shifted.getUTCMinutes(),
    s: shifted.getUTCSeconds(),
  };
}

function dayKey(d: Date): string {
  const p = shanghaiParts(d);
  const mm = String(p.mo).padStart(2, "0");
  const dd = String(p.da).padStart(2, "0");
  return `${p.y}-${mm}-${dd}`;
}

/** Next instant (after `from`) whose Shanghai wall time equals resetTime "HH:MM". */
function nextResetAt(from: Date, resetTime: string): Date {
  const [hh = 0, mm = 0] = resetTime.split(":").map(Number);
  const p = shanghaiParts(from);
  let candidate = Date.UTC(p.y, p.mo - 1, p.da, hh, mm, 0) - SH_OFFSET_MS;
  if (candidate <= from.getTime()) candidate += 24 * 60 * 60 * 1000;
  return new Date(candidate);
}

// ---------- shared shapes ----------

const okResponse = z.object({ ok: z.literal(true) });

const accountShape = z.object({
  id: z.number(),
  label: z.string(),
  siteUserId: z.string().nullable(),
  balance: z.string().nullable(),
  inviteUrl: z.string().nullable(),
  inviteCode: z.string().nullable(),
  balanceUpdatedAt: z.string().nullable(),
  balanceRefreshRequested: z.boolean(),
  note: z.string().nullable(),
  enabled: z.boolean(),
  checkedToday: z.boolean(),
  lastCheckinAt: z.string().nullable(),
  lastReward: z.string().nullable(),
  lastBalanceAfter: z.string().nullable(),
  pendingRequestId: z.number().nullable(),
});

const boardResponse = z.object({
  serverNow: z.string(),
  todayKey: z.string(),
  sites: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      url: z.string(),
      checkinType: z.enum(["login", "button", "manual"]),
      dailyReward: z.string().nullable(),
      inviteUrl: z.string().nullable(),
      inviteReward: z.string().nullable(),
      resetTime: z.string(),
      note: z.string().nullable(),
      enabled: z.boolean(),
      nextResetAt: z.string(),
      accounts: z.array(accountShape),
    }),
  ),
  history: z.array(
    z.object({
      id: z.number(),
      accountLabel: z.string(),
      siteName: z.string(),
      checkedAt: z.string(),
      reward: z.string().nullable(),
      balanceAfter: z.string().nullable(),
      source: z.enum(["agent", "manual", "scheduled"]),
      note: z.string().nullable(),
    }),
  ),
  stats: z.object({
    siteCount: z.number(),
    accountCount: z.number(),
    checkedToday: z.number(),
    pendingCount: z.number(),
    nextResetAt: z.string().nullable(),
  }),
});

type Board = z.infer<typeof boardResponse>;

async function loadBoard(ctx: Ctx): Promise<Board> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const today = dayKey(now);

  const siteRows = await db
    .select()
    .from(schema.sites)
    .orderBy(asc(schema.sites.sortOrder), asc(schema.sites.id));
  const accountRows = await db
    .select()
    .from(schema.accounts)
    .orderBy(asc(schema.accounts.sortOrder), asc(schema.accounts.id));
  const checkinRows = await db
    .select()
    .from(schema.checkins)
    .orderBy(desc(schema.checkins.checkedAt))
    .limit(500);
  const pendingRows = await db
    .select()
    .from(schema.requests)
    .where(and(eq(schema.requests.status, "pending"), eq(schema.requests.dayKey, today)));

  const lastByAccount = new Map<number, (typeof checkinRows)[number]>();
  for (const c of checkinRows) {
    if (!lastByAccount.has(c.accountId)) lastByAccount.set(c.accountId, c);
  }
  const pendingByAccount = new Map<number, number>();
  for (const r of pendingRows) pendingByAccount.set(r.accountId, r.id);

  const siteNameById = new Map(siteRows.map((s) => [s.id, s.name]));
  const accountById = new Map(accountRows.map((a) => [a.id, a]));

  let accountCount = 0;
  let checkedToday = 0;

  const sites = siteRows.map((s) => {
    const reset = nextResetAt(now, s.resetTime);
    return {
      id: s.id,
      name: s.name,
      url: s.url,
      checkinType: s.checkinType,
      dailyReward: s.dailyReward,
      inviteUrl: s.inviteUrl,
      inviteReward: s.inviteReward,
      resetTime: s.resetTime,
      note: s.note,
      enabled: s.enabled === 1,
      nextResetAt: reset.toISOString(),
      accounts: accountRows
        .filter((a) => a.siteId === s.id)
        .map((a) => {
          const last = lastByAccount.get(a.id);
          const done = last !== undefined && dayKey(last.checkedAt) === today;
          if (s.enabled === 1 && a.enabled === 1) {
            accountCount += 1;
            if (done) checkedToday += 1;
          }
          return {
            id: a.id,
            label: a.label,
            siteUserId: a.siteUserId,
            balance: a.balance,
            inviteUrl: a.inviteUrl,
            inviteCode: a.inviteCode,
            balanceUpdatedAt: a.balanceUpdatedAt ? a.balanceUpdatedAt.toISOString() : null,
            balanceRefreshRequested: a.balanceRefreshRequestedAt !== null,
            note: a.note,
            enabled: a.enabled === 1,
            checkedToday: done,
            lastCheckinAt: last ? last.checkedAt.toISOString() : null,
            lastReward: last ? last.reward : null,
            lastBalanceAfter: last ? last.balanceAfter : null,
            pendingRequestId: pendingByAccount.get(a.id) ?? null,
          };
        }),
    };
  });

  const history = checkinRows.slice(0, 40).map((c) => {
    const acc = accountById.get(c.accountId);
    return {
      id: c.id,
      accountLabel: acc ? acc.label : `#${c.accountId}`,
      siteName: acc ? (siteNameById.get(acc.siteId) ?? "") : "",
      checkedAt: c.checkedAt.toISOString(),
      reward: c.reward,
      balanceAfter: c.balanceAfter,
      source: c.source,
      note: c.note,
    };
  });

  let nextReset: Date | null = null;
  for (const s of siteRows) {
    if (s.enabled !== 1) continue;
    const r = nextResetAt(now, s.resetTime);
    if (nextReset === null || r.getTime() < nextReset.getTime()) nextReset = r;
  }

  return {
    serverNow: now.toISOString(),
    todayKey: today,
    sites,
    history,
    stats: {
      siteCount: siteRows.filter((s) => s.enabled === 1).length,
      accountCount,
      checkedToday,
      pendingCount: pendingRows.length,
      nextResetAt: nextReset ? nextReset.toISOString() : null,
    },
  };
}

const resetTimeField = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "重置时间要是 HH:MM 格式，如 00:00");

// ---------- temp mail (VSLLM Gmail temp-mail API) ----------
// Documented by the user: native API at https://vsllm.cc/api/tempmail/v1
// with Bearer key auth and a { success, code, message, data } envelope.
// Core flow: POST /switch mints a new Gmail alias (the old one dies),
// GET /latest?wait=60 long-polls for the newest message and returns its
// auto-extracted code / verification link. The API key lives only here on
// the server; clients only ever see the masked form. The same key also
// serves the mail.tm / Guerrilla compatible bases, whose masked forms are
// shown in the UI for reference.

// Public copy: the VSLLM temp-mail API key is NOT in this repo.
// Set it on the server via the VSLLM_TEMPMail_API_KEY environment variable.
const TEMPMAIL_API_KEY = process.env.VSLLM_TEMPMail_API_KEY ?? "";
const TEMPMAIL_BASE = "https://vsllm.cc/api/tempmail/v1";
const TEMPMAIL_KEY_MASKED = TEMPMAIL_API_KEY
  ? `${TEMPMAIL_API_KEY.slice(0, 7)}••••••${TEMPMAIL_API_KEY.slice(-4)}`
  : "未配置";
const MAILTM_COMPAT_MASKED = `${TEMPMAIL_BASE}/mailtm/${TEMPMAIL_KEY_MASKED}`;
const GUERRILLA_COMPAT_MASKED = `${TEMPMAIL_BASE}/guerrilla/${TEMPMAIL_KEY_MASKED}/ajax.php`;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function strOr(v: unknown, fallback: string): string {
  return strOrNull(v) ?? fallback;
}

function numOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function unixToIso(v: unknown): string | null {
  if (typeof v === "number" && v > 0) return new Date(v * 1000).toISOString();
  return strOrNull(v);
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

/** Fallback 6-digit code extraction, used only when the API's own
 *  auto-extracted `code` field is empty. */
function extractCode(text: string): string | null {
  const labelled = text.match(
    /(?:验证码|校验码|动态码|验证代码|verification code|security code|passcode|one-time code|code)[^0-9]{0,30}(\d{6})/i,
  );
  if (labelled?.[1]) return labelled[1];
  const any = text.match(/\b(\d{6})\b/);
  return any?.[1] ?? null;
}

/** Documented error codes → the message the UI should show. */
function apiErrorMessage(code: string | null, message: string | null, retryAfter: number | null): string {
  switch (code) {
    case "invalid_key":
      return "临时邮箱密钥无效（invalid_key），需要在网站的临时邮箱页面重新生成密钥，旧密钥已失效";
    case "rate_limited":
      return `请求太频繁（rate_limited）${retryAfter ? `，请 ${retryAfter} 秒后重试` : "，请稍后重试"}`;
    case "insufficient_balance":
      return "额度不足（insufficient_balance），请先给临时邮箱账户充值再试";
    case "no_mailbox":
      return "还没有邮箱（no_mailbox），先切换生成一个新邮箱";
    case "mailbox_unavailable":
      return "当前邮箱不可用（mailbox_unavailable），请重新切换邮箱";
    default:
      return message ? `临时邮箱接口出错：${message}` : `临时邮箱接口出错（${code ?? "unknown"}）`;
  }
}

/** Calls the native API and returns the envelope's `data` object, throwing
 *  a user-readable Error for documented error codes and transport failures. */
async function fetchApi(
  path: string,
  init?: { method?: string; body?: unknown },
  timeoutMs = 20_000,
): Promise<Record<string, unknown>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${TEMPMAIL_BASE}${path}`, {
      method: init?.method ?? "GET",
      signal: ctrl.signal,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${TEMPMAIL_API_KEY}`,
        ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error("临时邮箱接口超时，请重试");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const raw = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = asRecord(JSON.parse(raw) as unknown);
  } catch {
    json = null;
  }
  if (!json) throw new Error(`临时邮箱接口返回内容无法解析（HTTP ${res.status}）`);
  if (json.success !== true) {
    const data = asRecord(json.data);
    const retryRaw = data?.retry_after ?? json.retry_after;
    throw new Error(
      apiErrorMessage(
        strOrNull(json.code),
        strOrNull(json.message),
        typeof retryRaw === "number" ? retryRaw : null,
      ),
    );
  }
  return asRecord(json.data) ?? {};
}

const mailboxInfo = z.object({
  email: z.string(),
  type: z.string(),
  createdAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  available: z.boolean(),
  expired: z.boolean(),
});

type MailboxInfo = z.infer<typeof mailboxInfo>;

function parseMailbox(r: Record<string, unknown>): MailboxInfo {
  const exp = r.expires_at;
  return {
    email: strOr(r.email, ""),
    type: strOr(r.type, "plus"),
    createdAt: unixToIso(r.created_at),
    expiresAt: typeof exp === "number" && exp > 0 ? new Date(exp * 1000).toISOString() : null,
    available: r.available === true,
    expired: r.expired === true,
  };
}

const accountInfo = z.object({
  balanceDisplay: z.string().nullable(),
  enabled: z.boolean(),
  customSuffixPriceDisplay: z.string().nullable(),
  reusePriceDisplay: z.string().nullable(),
  types: z.array(
    z.object({
      type: z.string(),
      priceDisplay: z.string().nullable(),
      dailyFree: z.number(),
      freeLeft: z.number(),
      perMinute: z.number(),
      usedInMinute: z.number(),
      available: z.boolean(),
      bonus: z.number(),
    }),
  ),
});

type AccountInfo = z.infer<typeof accountInfo>;

function parseAccount(d: Record<string, unknown>): AccountInfo {
  const typesRaw = Array.isArray(d.types) ? d.types : [];
  return {
    balanceDisplay: strOrNull(d.balance_display),
    enabled: d.enabled === true,
    customSuffixPriceDisplay: strOrNull(d.custom_suffix_price_display),
    reusePriceDisplay: strOrNull(d.reuse_price_display),
    types: typesRaw
      .map((t) => {
        const r = asRecord(t);
        return {
          type: strOr(r?.type, ""),
          priceDisplay: strOrNull(r?.price_display),
          dailyFree: numOr(r?.daily_free, 0),
          freeLeft: numOr(r?.free_left, 0),
          perMinute: numOr(r?.per_minute, 0),
          usedInMinute: numOr(r?.used_in_minute, 0),
          available: r?.available === true,
          bonus: numOr(r?.bonus, 0),
        };
      })
      .filter((t) => t.type !== ""),
  };
}

const tempMessageSummary = z.object({
  id: z.string(),
  from: z.string(),
  fromName: z.string().nullable(),
  subject: z.string(),
  receivedAt: z.string().nullable(),
  folder: z.string().nullable(),
});

const tempMessageDetail = tempMessageSummary.extend({
  text: z.string(),
  code: z.string().nullable(),
  link: z.string().nullable(),
  attachments: z.array(z.string()),
});

type TempMessageDetail = z.infer<typeof tempMessageDetail>;

function parseMessageSummary(r: Record<string, unknown>): z.infer<typeof tempMessageSummary> {
  const rawId = r.id;
  return {
    id: typeof rawId === "number" || typeof rawId === "string" ? String(rawId) : "",
    from: strOr(r.from, "未知发件人"),
    fromName: strOrNull(r.from_name),
    subject: strOr(r.subject, "（无主题）"),
    receivedAt: unixToIso(r.received_at),
    folder: strOrNull(r.folder),
  };
}

function parseMessageDetail(r: Record<string, unknown>): TempMessageDetail {
  const base = parseMessageSummary(r);
  const text = strOrNull(r.text) ?? stripHtml(strOr(r.html, ""));
  const attachmentsRaw = Array.isArray(r.attachments) ? r.attachments : [];
  return {
    ...base,
    text,
    code: strOrNull(r.code) ?? extractCode(text),
    link: strOrNull(r.link),
    attachments: attachmentsRaw.map((a) => {
      if (typeof a === "string") return a;
      const rec = asRecord(a);
      return strOrNull(rec?.filename) ?? strOrNull(rec?.name) ?? "附件";
    }),
  };
}

/** Raw quota units → ¥ display (500000 units = ¥1, per the API's own
 *  price_display fields). Zero cost means the switch was free. */
function costDisplay(cost: number): string {
  if (cost === 0) return "免费";
  return `¥${Number((cost / 500_000).toFixed(6))}`;
}

const tempMailResponse = z.object({
  keyMasked: z.string(),
  fetchedAt: z.string(),
  mailbox: mailboxInfo.nullable(),
  mailboxError: z.string().nullable(),
  account: accountInfo.nullable(),
  accountError: z.string().nullable(),
  messages: z.array(tempMessageSummary),
  messagesError: z.string().nullable(),
  history: z.array(
    z.object({
      email: z.string(),
      type: z.string(),
      createdAt: z.string().nullable(),
      cost: z.number(),
      costDisplay: z.string(),
      reusable: z.boolean(),
    }),
  ),
  historyError: z.string().nullable(),
  compatMailtmBase: z.string(),
  compatGuerrillaBase: z.string(),
  registrations: z.array(
    z.object({
      id: z.number(),
      siteId: z.number(),
      siteName: z.string(),
      emailSource: z.enum(["mailtm", "guerrilla", "native"]),
      email: z.string(),
      password: z.string(),
      note: z.string().nullable(),
      status: z.enum(["pending", "done", "cancelled"]),
      createdAt: z.string(),
      resolvedAt: z.string().nullable(),
    }),
  ),
});

type TempMail = z.infer<typeof tempMailResponse>;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : "读取失败";
}

async function loadTempMail(ctx: Ctx): Promise<TempMail> {
  const db = ctx.db<typeof schema>();

  let mailbox: MailboxInfo | null = null;
  let mailboxError: string | null = null;
  try {
    mailbox = parseMailbox(await fetchApi("/mailbox"));
  } catch (e) {
    mailboxError = errText(e);
  }

  let account: AccountInfo | null = null;
  let accountError: string | null = null;
  try {
    const d = await fetchApi("/account");
    account = parseAccount(d);
    if (!mailbox) {
      const mb = asRecord(d.mailbox);
      if (mb && strOrNull(mb.email)) mailbox = parseMailbox(mb);
    }
  } catch (e) {
    accountError = errText(e);
  }

  let messages: z.infer<typeof tempMessageSummary>[] = [];
  let messagesError: string | null = null;
  try {
    const d = await fetchApi("/messages");
    const arr = Array.isArray(d.messages) ? d.messages : [];
    messages = arr
      .map((m) => parseMessageSummary(asRecord(m) ?? {}))
      .filter((m) => m.id !== "");
  } catch (e) {
    messagesError = errText(e);
  }

  let history: TempMail["history"] = [];
  let historyError: string | null = null;
  try {
    const d = await fetchApi("/history");
    const items = Array.isArray(d.items) ? d.items : [];
    history = items
      .map((h) => {
        const r = asRecord(h) ?? {};
        const cost = numOr(r.cost, 0);
        return {
          email: strOr(r.email, ""),
          type: strOr(r.type, "plus"),
          createdAt: unixToIso(r.created_at),
          cost,
          costDisplay: costDisplay(cost),
          reusable: r.reusable === true,
        };
      })
      .filter((h) => h.email !== "");
  } catch (e) {
    historyError = errText(e);
  }

  const regRows = await db
    .select()
    .from(schema.registrationRequests)
    .orderBy(desc(schema.registrationRequests.createdAt))
    .limit(30);

  return {
    keyMasked: TEMPMAIL_KEY_MASKED,
    fetchedAt: new Date().toISOString(),
    mailbox,
    mailboxError,
    account,
    accountError,
    messages,
    messagesError,
    history,
    historyError,
    compatMailtmBase: MAILTM_COMPAT_MASKED,
    compatGuerrillaBase: GUERRILLA_COMPAT_MASKED,
    registrations: regRows.map((r) => ({
      id: r.id,
      siteId: r.siteId,
      siteName: r.siteName,
      emailSource: r.emailSource,
      email: r.email,
      password: r.password,
      note: r.note,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    })),
  };
}

export const Actions = {
  getBoard: defineAction({
    description:
      "Returns the full check-in board: sites, accounts, who has checked in today (Asia/Shanghai day), pending check-in requests, recent history, and the next reset time.",
    request: z.object({}),
    response: boardResponse,
    async handler(ctx): Promise<Board> {
      return loadBoard(ctx);
    },
  }),

  seedInitial: defineAction({
    description:
      "Creates the freegg.app site with a placeholder sample account. Add your own accounts in the UI; no real account data is shipped in this public copy. No-ops if any site already exists.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean() }),
    async handler(ctx, _args): Promise<{ seeded: boolean }> {
      const db = ctx.db<typeof schema>();
      const existing = await db.select({ id: schema.sites.id }).from(schema.sites).limit(1);
      if (existing.length > 0) return { seeded: false };

      const siteRows = await db
        .insert(schema.sites)
        .values({
          name: "freegg.app",
          url: "https://freegg.app",
          checkinType: "login",
          dailyReward: "$20",
          resetTime: "00:00",
          note: "登录即签到，到账显示为充值（Daily allowance）",
          sortOrder: 0,
        })
        .returning({ id: schema.sites.id });
      const site = siteRows[0];
      if (!site) throw new Error("seedInitial: site insert returned no rows");

      const seedAccounts = [
        {
          label: "sample-account",
          siteUserId: null as string | null,
          balance: null as string | null,
          at: null as string | null,
        },
      ];
      for (const [i, sa] of seedAccounts.entries()) {
        const accRows = await db
          .insert(schema.accounts)
          .values({
            siteId: site.id,
            label: sa.label,
            siteUserId: sa.siteUserId,
            balance: sa.balance,
            note: "GitHub 账号",
            sortOrder: i,
          })
          .returning({ id: schema.accounts.id });
        const acc = accRows[0];
        if (!acc) throw new Error("seedInitial: account insert returned no rows");
        if (sa.at) {
          await db.insert(schema.checkins).values({
            accountId: acc.id,
            checkedAt: new Date(sa.at),
            reward: "$20",
            balanceAfter: sa.balance,
            source: "agent",
            note: "Daily allowance $20 已到账",
          });
        }
      }
      ctx.invalidateQueries();
      return { seeded: true };
    },
  }),

  seedAgentRouter: defineAction({
    description:
      "Creates the AgentRouter (agentrouter.org) card with no accounts. Add your own accounts in the UI; no real account data is shipped in this public copy. Idempotent: creates what is missing without duplicating rows.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean() }),
    async handler(ctx, _args): Promise<{ seeded: boolean }> {
      const db = ctx.db<typeof schema>();
      let changed = false;
      const allSites = await db.select().from(schema.sites);
      let nextSort = allSites.reduce((m, s) => Math.max(m, s.sortOrder), -1) + 1;

      // ---- AgentRouter ----
      const agNote =
        "签到方式：退出后重新登录一次，或点仪表盘的 $25 签到按钮；成功后在日志里核对 “Daily check-in successful, credit limit increased by $25”；重复退出登录不再加额";
      let ag = allSites.find((s) => s.url.includes("agentrouter.org") || s.name === "AgentRouter");
      if (!ag) {
        const rows = await db
          .insert(schema.sites)
          .values({
            name: "AgentRouter",
            url: "https://agentrouter.org",
            checkinType: "button",
            dailyReward: "$25",
            inviteUrl: null,
            inviteReward: "$50/人",
            resetTime: "00:00",
            note: agNote,
            sortOrder: nextSort++,
          })
          .returning();
        ag = rows[0];
        if (!ag) throw new Error("seedAgentRouter: AgentRouter insert returned no rows");
        changed = true;
      } else if (ag.inviteReward !== "$50/人" || ag.note !== agNote) {
        await db
          .update(schema.sites)
          .set({ inviteReward: "$50/人", note: agNote })
          .where(eq(schema.sites.id, ag.id));
        changed = true;
      }

      // No accounts are seeded in the public copy; add your own in the UI.
      const confirmed: { label: string; siteUserId: string | null; balance: string | null; at: string }[] = [];
      const agAccounts = await db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.siteId, ag.id));
      for (const [i, c] of confirmed.entries()) {
        let acc = agAccounts.find((a) => a.label === c.label);
        if (!acc) {
          const rows = await db
            .insert(schema.accounts)
            .values({ siteId: ag.id, label: c.label, sortOrder: i })
            .returning();
          acc = rows[0];
          if (!acc) throw new Error("seedAgentRouter: account insert returned no rows");
          changed = true;
        }
        if (acc.siteUserId !== c.siteUserId || acc.balance !== c.balance || acc.note !== null) {
          await db
            .update(schema.accounts)
            .set({ siteUserId: c.siteUserId, balance: c.balance, note: null })
            .where(eq(schema.accounts.id, acc.id));
          changed = true;
        }
        const when = new Date(c.at);
        const existingCheckins = await db
          .select()
          .from(schema.checkins)
          .where(eq(schema.checkins.accountId, acc.id));
        const already = existingCheckins.some((x) => dayKey(x.checkedAt) === dayKey(when));
        if (!already) {
          await db.insert(schema.checkins).values({
            accountId: acc.id,
            checkedAt: when,
            reward: "$25",
            balanceAfter: c.balance,
            source: "agent",
            note: "日志核对：每日签到成功，增加额度 $25.000000",
          });
          changed = true;
        }
        // The confirmed check-in resolves any pending request for that day.
        await db
          .update(schema.requests)
          .set({ status: "done", resolvedAt: new Date() })
          .where(
            and(
              eq(schema.requests.accountId, acc.id),
              eq(schema.requests.dayKey, dayKey(when)),
              eq(schema.requests.status, "pending"),
            ),
          );
      }

      if (changed) ctx.invalidateQueries();
      return { seeded: changed };
    },
  }),

  seedHuihuiyun: defineAction({
    description:
      "Creates the 慧慧云 station (api.huihuiyun.top, Sub2API, email/password login) with a placeholder sample account. Add your own accounts in the UI; no real account data is shipped in this public copy. Idempotent: creates what is missing without duplicating rows.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean() }),
    async handler(ctx, _args): Promise<{ seeded: boolean }> {
      const db = ctx.db<typeof schema>();
      let changed = false;
      const allSites = await db.select().from(schema.sites);
      let nextSort = allSites.reduce((m, s) => Math.max(m, s.sortOrder), -1) + 1;

      const hhNote = "Sub2API 站，邮箱密码登录；签到与邀请送的额度永久有效";
      let hh = allSites.find((s) => s.url.includes("huihuiyun.top") || s.name === "慧慧云");
      if (!hh) {
        const rows = await db
          .insert(schema.sites)
          .values({
            name: "慧慧云",
            url: "https://api.huihuiyun.top",
            checkinType: "button",
            dailyReward: "0.4~1 元随机",
            inviteUrl: null,
            inviteReward: null,
            resetTime: "00:00",
            note: hhNote,
            sortOrder: nextSort++,
          })
          .returning();
        hh = rows[0];
        if (!hh) throw new Error("seedHuihuiyun: site insert returned no rows");
        changed = true;
      } else if (hh.note !== hhNote || hh.dailyReward !== "0.4~1 元随机") {
        await db
          .update(schema.sites)
          .set({ note: hhNote, dailyReward: "0.4~1 元随机" })
          .where(eq(schema.sites.id, hh.id));
        changed = true;
      }

      const hhAccounts = await db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.siteId, hh.id));
      let acc = hhAccounts.find((a) => a.label === "sample@example.com");
      if (!acc) {
        const rows = await db
          .insert(schema.accounts)
          .values({
            siteId: hh.id,
            label: "sample@example.com",
            balance: null,
            note: null,
            sortOrder: 0,
          })
          .returning();
        acc = rows[0];
        if (!acc) throw new Error("seedHuihuiyun: account insert returned no rows");
        changed = true;
      } else if (acc.balance !== null || acc.note !== null) {
        await db
          .update(schema.accounts)
          .set({ balance: null, note: null })
          .where(eq(schema.accounts.id, acc.id));
        changed = true;
      }

      // No check-in history is seeded in the public copy.
      const confirmedDays: { at: string; balanceAfter: string | null; note: string }[] = [];
      const existingCheckins = await db
        .select()
        .from(schema.checkins)
        .where(eq(schema.checkins.accountId, acc.id));
      const haveDays = new Set(existingCheckins.map((c) => dayKey(c.checkedAt)));
      for (const d of confirmedDays) {
        const when = new Date(d.at);
        if (!haveDays.has(dayKey(when))) {
          await db.insert(schema.checkins).values({
            accountId: acc.id,
            checkedAt: when,
            reward: null,
            balanceAfter: d.balanceAfter,
            source: "agent",
            note: d.note,
          });
          changed = true;
        }
        // A confirmed check-in resolves any pending request for that day.
        await db
          .update(schema.requests)
          .set({ status: "done", resolvedAt: new Date() })
          .where(
            and(
              eq(schema.requests.accountId, acc.id),
              eq(schema.requests.dayKey, dayKey(when)),
              eq(schema.requests.status, "pending"),
            ),
          );
      }

      if (changed) ctx.invalidateQueries();
      return { seeded: changed };
    },
  }),

  seedInviteData: defineAction({
    description:
      "Placeholder in the public copy: invite links and balances are entered per account in the UI. No real invite links, invite codes, or balances are shipped. Idempotent: fills invite URL/code and the balance snapshot on matching accounts without duplicating rows and without overwriting a balance that was refreshed later.",
    request: z.object({}),
    response: z.object({ seeded: z.boolean() }),
    async handler(ctx, _args): Promise<{ seeded: boolean }> {
      const db = ctx.db<typeof schema>();
      let changed = false;
      // Snapshot timestamp used when stamping a collected balance.
      const collectedAt = new Date();

      // No invite data is shipped in the public copy.
      const known: {
        match: (s: typeof schema.sites.$inferSelect) => boolean;
        accounts: { label: string; inviteUrl: string; inviteCode: string | null; balance: string }[];
      }[] = [];

      const allSites = await db.select().from(schema.sites);
      for (const entry of known) {
        const site = allSites.find(entry.match);
        if (!site) continue;
        const siteAccounts = await db
          .select()
          .from(schema.accounts)
          .where(eq(schema.accounts.siteId, site.id));
        for (const k of entry.accounts) {
          const acc = siteAccounts.find((a) => a.label === k.label);
          if (!acc) continue;
          const patch: Partial<typeof schema.accounts.$inferInsert> = {};
          if (acc.inviteUrl !== k.inviteUrl) patch.inviteUrl = k.inviteUrl;
          if (acc.inviteCode !== k.inviteCode) patch.inviteCode = k.inviteCode;
          // Only stamp the collected balance when the account has no fresher
          // balance snapshot (a later live refresh wins).
          const hasFresher =
            acc.balanceUpdatedAt !== null && acc.balanceUpdatedAt.getTime() > collectedAt.getTime();
          if (!hasFresher && (acc.balance !== k.balance || acc.balanceUpdatedAt === null)) {
            patch.balance = k.balance;
            patch.balanceUpdatedAt = collectedAt;
          }
          if (Object.keys(patch).length > 0) {
            await db.update(schema.accounts).set(patch).where(eq(schema.accounts.id, acc.id));
            changed = true;
          }
        }
      }

      if (changed) ctx.invalidateQueries();
      return { seeded: changed };
    },
  }),

  getTempMail: defineAction({
    description:
      "Returns the temp-mail panel state from the VSLLM temp-mail API: current mailbox, account balance and per-type free quotas, the inbox list (latest 20), recent switch history, masked compatible-format base URLs, plus the registration requests recorded so far. The API key stays server-side; only a masked form is returned.",
    request: z.object({}),
    response: tempMailResponse,
    async handler(ctx): Promise<TempMail> {
      return loadTempMail(ctx);
    },
  }),

  getTempMessage: defineAction({
    description:
      "Reads one temp-mail message in full via GET /messages/{id}: body text plus the API's auto-extracted verification code and verification link.",
    request: z.object({
      id: z.string().trim().min(1, "邮件 ID 不能为空").max(120),
    }),
    response: tempMessageDetail,
    async handler(_ctx, args): Promise<TempMessageDetail> {
      const d = await fetchApi(`/messages/${encodeURIComponent(args.id)}`);
      return parseMessageDetail(d);
    },
  }),

  waitLatestMail: defineAction({
    description:
      "Long-polls GET /latest?wait=60&since=<unix seconds> on the temp-mail API: returns as soon as a newer message arrives (with its code and verification link), or message=null after the 60-second wait.",
    request: z.object({
      since: z.number().int().min(0).default(0),
    }),
    response: z.object({
      email: z.string().nullable(),
      message: tempMessageDetail.nullable(),
    }),
    async handler(_ctx, args): Promise<{ email: string | null; message: TempMessageDetail | null }> {
      const d = await fetchApi(`/latest?wait=60&since=${args.since}`, undefined, 75_000);
      const m = asRecord(d.message);
      return {
        email: strOrNull(d.email),
        message: m ? parseMessageDetail(m) : null,
      };
    },
  }),

  switchMailbox: defineAction({
    description:
      "Switches the temp mailbox via POST /switch: mints a new Gmail alias of the given type (plus = +alias, dot = dot alias, gmail = raw Gmail) and invalidates the old mailbox. suffix applies to plus only, dots to dot only.",
    request: z.object({
      type: z.enum(["plus", "dot", "gmail"]),
      suffix: z
        .string()
        .trim()
        .regex(/^[a-z0-9._-]{1,30}$/, "后缀只能是 1-30 位小写字母、数字和 . _ -")
        .optional(),
      dots: z.number().int().min(1, "点数至少 1").max(29, "点数最多 29").optional(),
    }),
    response: mailboxInfo,
    async handler(ctx, args): Promise<MailboxInfo> {
      const body: Record<string, unknown> = { type: args.type };
      if (args.type === "plus" && args.suffix) body.suffix = args.suffix;
      if (args.type === "dot" && args.dots !== undefined) body.dots = args.dots;
      const d = await fetchApi("/switch", { method: "POST", body });
      ctx.invalidateQueries();
      return parseMailbox(d);
    },
  }),

  reuseMailbox: defineAction({
    description:
      "Re-enables a previous temp mailbox via POST /reuse. Only mailboxes in the recent-10 history can be re-enabled; a raw Gmail mailbox only when nobody else is using it.",
    request: z.object({
      email: z.string().trim().min(3, "邮箱地址不对").max(200),
    }),
    response: mailboxInfo,
    async handler(ctx, args): Promise<MailboxInfo> {
      const d = await fetchApi("/reuse", { method: "POST", body: { email: args.email } });
      ctx.invalidateQueries();
      return parseMailbox(d);
    },
  }),

  createRegistrationRequest: defineAction({
    description:
      "Records a request to register a new account on a site using a temp-mail address and the given password. The agent performs the actual registration in chat and saves the credentials to the credential manager, then marks the request done.",
    request: z.object({
      siteId: z.number().int().positive(),
      emailSource: z.enum(["mailtm", "guerrilla", "native"]),
      email: z
        .string()
        .trim()
        .min(3, "邮箱地址不对")
        .max(200)
        .refine((v) => v.includes("@"), "邮箱地址要包含 @"),
      password: z.string().min(1, "密码不能为空").max(120),
      note: z.string().trim().max(300).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const siteRows = await db
        .select()
        .from(schema.sites)
        .where(eq(schema.sites.id, args.siteId))
        .limit(1);
      const site = siteRows[0];
      if (!site) throw new Error("站点不存在，可能已被删除");
      const rows = await db
        .insert(schema.registrationRequests)
        .values({
          siteId: site.id,
          siteName: site.name,
          emailSource: args.emailSource,
          email: args.email,
          password: args.password,
          note: args.note ?? null,
        })
        .returning({ id: schema.registrationRequests.id });
      const inserted = rows[0];
      if (!inserted) throw new Error("createRegistrationRequest: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  cancelRegistrationRequest: defineAction({
    description: "Cancels a pending registration request by id.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.registrationRequests)
        .set({ status: "cancelled", resolvedAt: new Date() })
        .where(
          and(
            eq(schema.registrationRequests.id, args.id),
            eq(schema.registrationRequests.status, "pending"),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  completeRegistrationRequest: defineAction({
    description:
      "Marks a registration request done after the agent has registered the account on the site and saved the credentials to the credential manager.",
    request: z.object({
      id: z.number().int().positive(),
      note: z.string().trim().max(300).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.registrationRequests.$inferInsert> = {
        status: "done",
        resolvedAt: new Date(),
      };
      if (args.note) patch.note = args.note;
      await db
        .update(schema.registrationRequests)
        .set(patch)
        .where(
          and(
            eq(schema.registrationRequests.id, args.id),
            eq(schema.registrationRequests.status, "pending"),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  requestBalanceRefresh: defineAction({
    description:
      "Flags one account as needing a live balance refresh. The agent picks the flag up in chat, reads the account's current balance on the site, and writes it back with recordBalance, which clears the flag.",
    request: z.object({ accountId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.accounts)
        .set({ balanceRefreshRequestedAt: new Date() })
        .where(eq(schema.accounts.id, args.accountId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordBalance: defineAction({
    description:
      "Writes back a freshly read balance for one account (from the agent's live session on the site), stamps the balance update time, and clears any pending balance-refresh request for that account.",
    request: z.object({
      accountId: z.number().int().positive(),
      balance: z.string().trim().min(1, "余额不能为空").max(60),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.accounts)
        .set({
          balance: args.balance,
          balanceUpdatedAt: new Date(),
          balanceRefreshRequestedAt: null,
        })
        .where(eq(schema.accounts.id, args.accountId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordCheckin: defineAction({
    description:
      "Records a completed check-in for one account (optionally with reward and balance after), updates the account balance, and resolves any pending request for that day.",
    request: z.object({
      accountId: z.number().int().positive(),
      reward: z.string().trim().max(60).optional(),
      balanceAfter: z.string().trim().max(60).optional(),
      note: z.string().trim().max(200).optional(),
      source: z.enum(["agent", "manual", "scheduled"]).default("manual"),
      checkedAt: z.string().datetime().optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const when = args.checkedAt ? new Date(args.checkedAt) : new Date();
      const rows = await db
        .insert(schema.checkins)
        .values({
          accountId: args.accountId,
          checkedAt: when,
          reward: args.reward ?? null,
          balanceAfter: args.balanceAfter ?? null,
          source: args.source,
          note: args.note ?? null,
        })
        .returning({ id: schema.checkins.id });
      const inserted = rows[0];
      if (!inserted) throw new Error("recordCheckin: insert returned no rows");
      if (args.balanceAfter) {
        await db
          .update(schema.accounts)
          .set({
            balance: args.balanceAfter,
            balanceUpdatedAt: when,
            balanceRefreshRequestedAt: null,
          })
          .where(eq(schema.accounts.id, args.accountId));
      }
      await db
        .update(schema.requests)
        .set({ status: "done", resolvedAt: new Date() })
        .where(
          and(
            eq(schema.requests.accountId, args.accountId),
            eq(schema.requests.dayKey, dayKey(when)),
            eq(schema.requests.status, "pending"),
          ),
        );
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  requestCheckin: defineAction({
    description:
      "Creates (or returns the existing) pending check-in request for an account for today, so the agent knows this account still needs signing in.",
    request: z.object({ accountId: z.number().int().positive() }),
    response: z.object({ id: z.number(), alreadyCheckedIn: z.boolean() }),
    async handler(ctx, args): Promise<{ id: number; alreadyCheckedIn: boolean }> {
      const db = ctx.db<typeof schema>();
      const today = dayKey(new Date());
      const last = await db
        .select()
        .from(schema.checkins)
        .where(eq(schema.checkins.accountId, args.accountId))
        .orderBy(desc(schema.checkins.checkedAt))
        .limit(1);
      const lastRow = last[0];
      if (lastRow && dayKey(lastRow.checkedAt) === today) {
        return { id: 0, alreadyCheckedIn: true };
      }
      const existing = await db
        .select()
        .from(schema.requests)
        .where(
          and(
            eq(schema.requests.accountId, args.accountId),
            eq(schema.requests.dayKey, today),
            eq(schema.requests.status, "pending"),
          ),
        )
        .limit(1);
      const existingRow = existing[0];
      if (existingRow) return { id: existingRow.id, alreadyCheckedIn: false };
      const rows = await db
        .insert(schema.requests)
        .values({ accountId: args.accountId, dayKey: today })
        .returning({ id: schema.requests.id });
      const inserted = rows[0];
      if (!inserted) throw new Error("requestCheckin: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id, alreadyCheckedIn: false };
    },
  }),

  cancelRequest: defineAction({
    description: "Cancels a pending check-in request by id.",
    request: z.object({ requestId: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.requests)
        .set({ status: "cancelled", resolvedAt: new Date() })
        .where(eq(schema.requests.id, args.requestId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  refreshDaily: defineAction({
    description:
      "Daily rollover: expires stale pending requests and creates a pending check-in request for every enabled account that has not checked in today (Asia/Shanghai). Run by the daily schedule.",
    request: z.object({}),
    response: z.object({
      created: z.number(),
      expired: z.number(),
      pendingTotal: z.number(),
      todayKey: z.string(),
    }),
    async handler(ctx, _args): Promise<{ created: number; expired: number; pendingTotal: number; todayKey: string }> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const today = dayKey(now);

      const stale = await db
        .select()
        .from(schema.requests)
        .where(eq(schema.requests.status, "pending"));
      let expired = 0;
      for (const r of stale) {
        if (r.dayKey < today) {
          await db
            .update(schema.requests)
            .set({ status: "cancelled", resolvedAt: now })
            .where(eq(schema.requests.id, r.id));
          expired += 1;
        }
      }

      const siteRows = await db.select().from(schema.sites).where(eq(schema.sites.enabled, 1));
      const enabledSiteIds = new Set(siteRows.map((s) => s.id));
      const accountRows = await db.select().from(schema.accounts).where(eq(schema.accounts.enabled, 1));
      const checkinRows = await db
        .select()
        .from(schema.checkins)
        .orderBy(desc(schema.checkins.checkedAt))
        .limit(500);
      const lastByAccount = new Map<number, (typeof checkinRows)[number]>();
      for (const c of checkinRows) {
        if (!lastByAccount.has(c.accountId)) lastByAccount.set(c.accountId, c);
      }
      const pendingToday = await db
        .select()
        .from(schema.requests)
        .where(and(eq(schema.requests.status, "pending"), eq(schema.requests.dayKey, today)));
      const pendingAccounts = new Set(pendingToday.map((r) => r.accountId));

      let created = 0;
      for (const a of accountRows) {
        if (!enabledSiteIds.has(a.siteId)) continue;
        const last = lastByAccount.get(a.id);
        const done = last !== undefined && dayKey(last.checkedAt) === today;
        if (!done && !pendingAccounts.has(a.id)) {
          await db.insert(schema.requests).values({ accountId: a.id, dayKey: today });
          created += 1;
        }
      }
      const total = await db
        .select()
        .from(schema.requests)
        .where(and(eq(schema.requests.status, "pending"), eq(schema.requests.dayKey, today)));
      if (created > 0 || expired > 0) ctx.invalidateQueries();
      return { created, expired, pendingTotal: total.length, todayKey: today };
    },
  }),

  addSite: defineAction({
    description: "Adds a new relay station (site) to track check-ins for.",
    request: z.object({
      name: z.string().trim().min(1, "站点名称不能为空").max(80),
      url: z.string().trim().min(1, "站点网址不能为空").max(300),
      checkinType: z.enum(["login", "button", "manual"]).default("login"),
      dailyReward: z.string().trim().max(60).optional(),
      inviteUrl: z.string().trim().max(500).optional(),
      inviteReward: z.string().trim().max(60).optional(),
      resetTime: resetTimeField.default("00:00"),
      note: z.string().trim().max(300).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .insert(schema.sites)
        .values({
          name: args.name,
          url: args.url,
          checkinType: args.checkinType,
          dailyReward: args.dailyReward ?? null,
          inviteUrl: args.inviteUrl ?? null,
          inviteReward: args.inviteReward ?? null,
          resetTime: args.resetTime,
          note: args.note ?? null,
        })
        .returning({ id: schema.sites.id });
      const inserted = rows[0];
      if (!inserted) throw new Error("addSite: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateSite: defineAction({
    description: "Updates a site's name, URL, check-in type, daily reward, reset time, note, or enabled flag.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1, "站点名称不能为空").max(80),
      url: z.string().trim().min(1, "站点网址不能为空").max(300),
      checkinType: z.enum(["login", "button", "manual"]),
      dailyReward: z.string().trim().max(60).nullable(),
      inviteUrl: z.string().trim().max(500).nullable(),
      inviteReward: z.string().trim().max(60).nullable(),
      resetTime: resetTimeField,
      note: z.string().trim().max(300).nullable(),
      enabled: z.boolean(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.sites)
        .set({
          name: args.name,
          url: args.url,
          checkinType: args.checkinType,
          dailyReward: args.dailyReward,
          inviteUrl: args.inviteUrl,
          inviteReward: args.inviteReward,
          resetTime: args.resetTime,
          note: args.note,
          enabled: args.enabled ? 1 : 0,
        })
        .where(eq(schema.sites.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteSite: defineAction({
    description: "Deletes a site together with its accounts, check-ins, and requests.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const accs = await db
        .select({ id: schema.accounts.id })
        .from(schema.accounts)
        .where(eq(schema.accounts.siteId, args.id));
      const accIds = accs.map((a) => a.id);
      const statements: BatchItem<"sqlite">[] = [];
      if (accIds.length > 0) {
        statements.push(db.delete(schema.checkins).where(inArray(schema.checkins.accountId, accIds)));
        statements.push(db.delete(schema.requests).where(inArray(schema.requests.accountId, accIds)));
      }
      statements.push(
        db.delete(schema.registrationRequests).where(eq(schema.registrationRequests.siteId, args.id)),
      );
      statements.push(db.delete(schema.accounts).where(eq(schema.accounts.siteId, args.id)));
      statements.push(db.delete(schema.sites).where(eq(schema.sites.id, args.id)));
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addAccount: defineAction({
    description: "Adds an account (login identity) to a site.",
    request: z.object({
      siteId: z.number().int().positive(),
      label: z.string().trim().min(1, "账号名称不能为空").max(80),
      siteUserId: z.string().trim().max(40).optional(),
      balance: z.string().trim().max(60).optional(),
      inviteUrl: z.string().trim().max(500).optional(),
      inviteCode: z.string().trim().max(60).optional(),
      note: z.string().trim().max(300).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .insert(schema.accounts)
        .values({
          siteId: args.siteId,
          label: args.label,
          siteUserId: args.siteUserId ?? null,
          balance: args.balance ?? null,
          inviteUrl: args.inviteUrl ?? null,
          inviteCode: args.inviteCode ?? null,
          note: args.note ?? null,
        })
        .returning({ id: schema.accounts.id });
      const inserted = rows[0];
      if (!inserted) throw new Error("addAccount: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateAccount: defineAction({
    description: "Updates an account's label, site user ID, balance, invite link/code, note, or enabled flag.",
    request: z.object({
      id: z.number().int().positive(),
      label: z.string().trim().min(1, "账号名称不能为空").max(80),
      siteUserId: z.string().trim().max(40).nullable(),
      balance: z.string().trim().max(60).nullable(),
      inviteUrl: z.string().trim().max(500).nullable(),
      inviteCode: z.string().trim().max(60).nullable(),
      note: z.string().trim().max(300).nullable(),
      enabled: z.boolean(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.accounts)
        .set({
          label: args.label,
          siteUserId: args.siteUserId,
          balance: args.balance,
          inviteUrl: args.inviteUrl,
          inviteCode: args.inviteCode,
          note: args.note,
          enabled: args.enabled ? 1 : 0,
        })
        .where(eq(schema.accounts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteAccount: defineAction({
    description: "Deletes an account together with its check-ins and requests.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.checkins).where(eq(schema.checkins.accountId, args.id)),
        db.delete(schema.requests).where(eq(schema.requests.accountId, args.id)),
        db.delete(schema.accounts).where(eq(schema.accounts.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
