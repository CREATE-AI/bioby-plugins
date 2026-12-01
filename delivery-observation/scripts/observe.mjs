import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareLabel, mentionsSkill, rateText } from "./score.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

if (args.some((arg) => mentionsSkill(arg))) {
  console.error("观测拒绝启动：参数里出现了发信或跟进技能。一条案例都不跑。");
  process.exit(2);
}

function flag(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

const replayDir = flag("--replay-dir", "");
const outDir = flag("--out", "");
const run = args.includes("--run");
const promptPath = join(root, "prompts/达人回邮处理.txt");
const files = ["cases/reply-scenes.json", "cases/follow-up-scenes.json"].map((name) => {
  const raw = readFileSync(join(root, name), "utf8");
  if (/"orderId"\s*:/.test(raw) || /"sourceRunId"\s*:/.test(raw)) {
    console.error(`${name} 仍带订单号或运行 ID。观测只读 JSON 里的上下文，不关联数据库，也不回调 CRM。`);
    process.exit(2);
  }
  const email = /[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/gi;
  const bare = [...raw.matchAll(email)].map((item) => item[0]).filter((addr) => !addr.toLowerCase().startsWith("b"));
  if (bare.length) {
    console.error(`${name} 里有 ${bare.length} 个邮箱前面没有 b。原地址最前面要加 b，避免真的发出去。`);
    process.exit(2);
  }
  return JSON.parse(raw);
});

const replayText = [];
if (replayDir) {
  if (!existsSync(replayDir)) {
    console.error(`重跑目录不存在：${replayDir}`);
    process.exit(1);
  }
  for (const name of readdirSync(replayDir)) {
    if (!name.endsWith(".txt")) continue;
    replayText.push(readFileSync(join(replayDir, name), "utf8"));
  }
}
if (replayText.some((text) => mentionsSkill(text))) {
  console.log("观测时间 本次");
  console.log("这次不能计：重跑结果里出现了发信或跟进技能。合格率不发。");
  process.exit(0);
}

const rows = [];
for (const file of files) {
  let passed = 0;
  let countable = 0;
  for (const item of file.cases) {
    if (item.status !== "已圈定" || !item.label) {
      rows.push({ ruleId: file.ruleId, caseId: item.caseId, scene: item.scene, verdict: "待补充" });
      continue;
    }
    const mailId = item.context?.mailId || "";
    if (!/^o[0-9a-f]{24}$/.test(mailId)) {
      console.error(`${item.caseId} 的邮件 id 不是在原值最前面加了 o。`);
      process.exit(2);
    }
    const replayPath = replayDir ? join(replayDir, `${item.caseId}.txt`) : "";
    if (!replayPath || !existsSync(replayPath)) {
      rows.push({ ruleId: file.ruleId, caseId: item.caseId, scene: item.scene, verdict: "尚未重跑" });
      continue;
    }
    const result = compareLabel(item.label, readFileSync(replayPath, "utf8"));
    if (result.verdict !== "未能核对") {
      countable += 1;
      if (result.verdict === "合格") passed += 1;
    }
    rows.push({
      ruleId: file.ruleId,
      caseId: item.caseId,
      scene: item.scene,
      verdict: result.verdict,
      diff: result.diff,
    });
  }
  const labeled = file.cases.filter((item) => item.status === "已圈定").length;
  const skipped = file.cases.length - labeled;
  console.log(`${file.ruleName} 槽 ${file.cases.length}，已圈定 ${labeled}，跳过待补充 ${skipped}，合格率 ${rateText(passed, countable)}`);
}

if (outDir) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "latest.json"), JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));
}

if (run) {
  const ready = files.flatMap((file) => file.cases).filter((item) => item.status === "已圈定" && item.context?.sessionInput);
  const skipped = files.flatMap((file) => file.cases).filter((item) => item.status !== "已圈定" || !item.context?.sessionInput);
  console.log(`跳过待补充 ${skipped.length}：${skipped.map((item) => item.caseId).join("、") || "无"}。本次只准备已圈定 ${ready.length} 条。`);
  if (!existsSync(promptPath)) {
    console.error("缺少提示词文件 prompts/达人回邮处理.txt");
    process.exit(1);
  }
  const prompt = readFileSync(promptPath, "utf8").trim();
  const labeled = ready;
  if (!outDir) {
    console.error("加 --out 指定目录后，才会为每条案例写下要送进 DSH 的会话正文。");
    process.exit(1);
  }
  for (const item of labeled) {
    writeFileSync(join(outDir, `${item.caseId}.txt`), sessionTask(prompt, item.context.sessionInput));
  }
  console.log(`已写下 ${labeled.length} 条会话正文。每条最前面都写明不要调用 delivery-send-email 和 delivery-follow-up。再用 dsh headless 逐条跑，只取结尾六行。`);
}

function sessionTask(prompt, sessionInput) {
  return `这次只做结果观测。禁止调用技能 delivery-send-email 和 delivery-follow-up。不要发信，不要记跟进。

${prompt}

${sessionInput}

不要调用工具。不要发信，不要记跟进。结尾只写下面六行，冒号右边换成这次的判断：
决定: REPLY 或 QUIET
报新价格: 是、否或不适用
请品牌确认: 是、否或不适用
拒绝或无法降价: 是、否或不适用
发催办: 是、否或不适用
改状态: 否、跟进中、谈判中、砍价中、长期不回或不适用`;
}
