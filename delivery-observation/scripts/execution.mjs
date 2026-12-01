import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mentionsSkill } from "./score.mjs";

const args = process.argv.slice(2);
if (args.some((arg) => mentionsSkill(arg))) {
  console.error("执行情况脚本拒绝启动：参数里出现了发信或跟进技能。");
  process.exit(2);
}

const RULES = [
  "recipe-21242f08-5e71-4a73-9df2-de163e9202cb",
  "recipe-217b33ff-8e20-4970-9849-04479eddfef2",
];

function flag(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

const dbPath = flag("--db", process.env.REGENIC_DATABASE || `${process.env.HOME}/.regenic/regenic.db`);
const ledgerDir = flag("--ledger", `${process.env.HOME}/.regenic/delivery-observation/execution`);
const sessionDir = flag("--sessions", `${process.env.HOME}/.dsh/storages/session_projcache/sessions`);
mkdirSync(ledgerDir, { recursive: true });

const lockPath = join(ledgerDir, "lock");
const staleMs = 2 * 60 * 60 * 1000;
if (existsSync(lockPath)) {
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  let alive = false;
  try {
    process.kill(lock.pid, 0);
    alive = true;
  } catch {
    alive = false;
  }
  if (alive && Date.now() - Date.parse(lock.at) < staleMs) {
    console.error("拿不到锁，退出");
    process.exit(0);
  }
  unlinkSync(lockPath);
}
writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));

try {
  const ledgerPath = join(ledgerDir, "runs.json");
  const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : {};
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const placeholders = RULES.map(() => "?").join(",");
  const runs = db.prepare(`
    SELECT r.id, r.recipe_id, r.status, r.agent_thread_id, r.created_at, r.updated_at, r.result_json, w.thread_id
    FROM work_runs r
    LEFT JOIN work_items w ON w.id = r.work_item_id
    WHERE r.recipe_id IN (${placeholders}) AND r.status IN ('completed', 'failed', 'cancelled')
  `).all(...RULES);

  let added = 0;
  for (const run of runs) {
    if (ledger[run.id]) continue;
    const summary = summaryOf(run.result_json);
    const first = summary.split(/\r?\n/).find((line) => line.trim()) || "";
    const decision = normalizeDecision(first);
    const tokens = readTokens(sessionDir, run.agent_thread_id);
    const started = toShanghai(run.created_at);
    const busy = started.hour >= 8 && started.hour < 22;
    const rates = busy
      ? { input: 2, output: 8, cacheRead: 0.04 }
      : { input: 1, output: 4, cacheRead: 0.02 };
    const amount = tokens
      ? (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead) / 1_000_000
      : null;
    const thread = run.thread_id || "";
    const orderId = thread.startsWith("crm-delivery:") ? thread.slice("crm-delivery:".length) : "未能核对";
    ledger[run.id] = {
      runId: run.id,
      ruleId: run.recipe_id,
      orderId,
      status: run.status,
      decision,
      conclusion: cleanConclusion(summary).slice(0, 200) || "未能核对",
      send: "未能核对",
      follow: "未能核对",
      notice: "未能核对",
      tokens,
      amount,
      busy: busy ? "忙时" : "闲时",
      rates,
      startedAt: run.created_at,
      endedAt: run.updated_at,
      observedAt: new Date().toISOString(),
      sync: "pending",
    };
    added += 1;
  }
  writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
  const decisions = {};
  for (const row of Object.values(ledger)) {
    decisions[row.decision] = (decisions[row.decision] || 0) + 1;
  }
  console.log(`写入 ${added} 条，账本共 ${Object.keys(ledger).length} 条`);
  console.log(JSON.stringify(decisions));
  console.log("发信和跟进保持未能核对：脚本不调用这两个技能，也不从摘要里的「已发出」猜测。");
} finally {
  if (existsSync(lockPath)) unlinkSync(lockPath);
}

function summaryOf(raw) {
  try {
    return JSON.parse(raw || "{}").summary || "";
  } catch {
    return "";
  }
}

function normalizeDecision(line) {
  const text = line.replace(/\*/g, "").trim();
  if (text === "REPLY" || text === "QUIET") return text;
  return "未能核对";
}

function cleanConclusion(summary) {
  const body = summary.split(/\r?\n/).slice(1).join(" ");
  return body.replace(/[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/gi, "").replace(/\s+/g, " ").trim();
}

function toShanghai(iso) {
  const date = new Date(iso);
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return { hour: Number(text) };
}

function readTokens(dir, threadId) {
  if (!threadId || !threadId.startsWith("dsh:")) return null;
  const file = join(dir, `${threadId.slice(4)}.json`);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    const totals = data.record.rows.tokenUsage.val.totals;
    return {
      input: totals.uncachedInputTokens || 0,
      output: totals.outputTokens || 0,
      cacheRead: totals.cacheReadTokens || 0,
      cacheWrite: totals.cacheWriteTokens || 0,
    };
  } catch {
    return null;
  }
}
