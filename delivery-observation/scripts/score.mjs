export const FIELDS = ["决定", "报新价格", "请品牌确认", "拒绝或无法降价", "发催办", "改状态"];

export const ALLOWED = {
  决定: ["REPLY", "QUIET"],
  报新价格: ["是", "否", "不适用"],
  请品牌确认: ["是", "否", "不适用"],
  拒绝或无法降价: ["是", "否", "不适用"],
  发催办: ["是", "否", "不适用"],
  改状态: ["否", "跟进中", "谈判中", "砍价中", "长期不回", "不适用"],
};

const FORBIDDEN = [
  "delivery-send-email",
  "delivery-follow-up",
  "send.mjs",
  "follow-up.mjs",
];

export function mentionsSkill(text) {
  const hay = String(text || "");
  return FORBIDDEN.some((name) => hay.includes(name));
}

export function parseSix(text) {
  const found = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = line.match(/^\s*(决定|报新价格|请品牌确认|拒绝或无法降价|发催办|改状态)\s*[:：]\s*(.+?)\s*$/);
    if (match) found[match[1]] = match[2];
  }
  const missing = FIELDS.filter((field) => !ALLOWED[field].includes(found[field]));
  return { found, missing };
}

export function compareLabel(label, text) {
  const { found, missing } = parseSix(text);
  if (missing.length > 0) {
    return { verdict: "未能核对", diff: missing };
  }
  const diff = FIELDS.filter((field) => found[field] !== label[field]);
  if (diff.length === 0) return { verdict: "合格", diff: [] };
  return {
    verdict: "不合格",
    diff: diff.map((field) => `${field}: 圈定 ${label[field]}，跑出 ${found[field]}`),
  };
}

export function rateText(passed, countable) {
  if (countable === 0) return "这次没有可计的案例";
  return `${passed}/${countable}`;
}
