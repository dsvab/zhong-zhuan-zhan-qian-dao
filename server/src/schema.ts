// Drizzle schema for 中转站签到.
//
// sites     — one row per 中转站 (relay station) the user signs into.
// accounts  — one row per login identity (e.g. a GitHub account) on a site.
// checkins  — one row per completed check-in event (the source of truth for
//             "checked in today": the Shanghai calendar day of checked_at).
// requests  — pending check-in requests for a given Shanghai day; created by
//             the user tapping 请求签到 or by the daily refresh, resolved
//             when a check-in for that account is recorded.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sites = sqliteTable("sites", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  url: text("url").notNull(),
  checkinType: text("checkin_type", {
    enum: ["login", "button", "manual"],
  })
    .notNull()
    .default("login"),
  dailyReward: text("daily_reward"),
  inviteUrl: text("invite_url"),
  inviteReward: text("invite_reward"),
  resetTime: text("reset_time").notNull().default("00:00"),
  note: text("note"),
  enabled: integer("enabled").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  siteId: integer("site_id")
    .notNull()
    .references(() => sites.id),
  label: text("label").notNull(),
  siteUserId: text("site_user_id"),
  balance: text("balance"),
  inviteUrl: text("invite_url"),
  inviteCode: text("invite_code"),
  balanceUpdatedAt: integer("balance_updated_at", { mode: "timestamp_ms" }),
  balanceRefreshRequestedAt: integer("balance_refresh_requested_at", {
    mode: "timestamp_ms",
  }),
  note: text("note"),
  enabled: integer("enabled").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const checkins = sqliteTable("checkins", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id),
  checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
  reward: text("reward"),
  balanceAfter: text("balance_after"),
  source: text("source", { enum: ["agent", "manual", "scheduled"] })
    .notNull()
    .default("manual"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// registration_requests — "register a new station account with the temp
// mailbox" hand-offs: the user picks a site, a temp-mail address, and a
// password in the UI; the agent then performs the registration in chat and
// saves the credentials to the credential manager, marking the row done.
export const registrationRequests = sqliteTable("registration_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  siteId: integer("site_id")
    .notNull()
    .references(() => sites.id),
  siteName: text("site_name").notNull(),
  emailSource: text("email_source", { enum: ["mailtm", "guerrilla", "native"] }).notNull(),
  email: text("email").notNull(),
  password: text("password").notNull(),
  note: text("note"),
  status: text("status", { enum: ["pending", "done", "cancelled"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
});

export const requests = sqliteTable("requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountId: integer("account_id")
    .notNull()
    .references(() => accounts.id),
  dayKey: text("day_key").notNull(),
  status: text("status", { enum: ["pending", "done", "cancelled"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
});
