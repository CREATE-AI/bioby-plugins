import assert from "node:assert/strict";
import test from "node:test";
import { compareLabel, mentionsSkill, rateText } from "./score.mjs";

const label = {
  决定: "REPLY",
  报新价格: "否",
  请品牌确认: "是",
  拒绝或无法降价: "否",
  发催办: "不适用",
  改状态: "砍价中",
};

const six = `决定: REPLY
报新价格: 否
请品牌确认: 是
拒绝或无法降价: 否
发催办: 不适用
改状态: 砍价中
`;

test("六项一致是合格", () => {
  assert.deepEqual(compareLabel(label, six).verdict, "合格");
});

test("缺一行是未能核对", () => {
  const result = compareLabel(label, six.replace("改状态: 砍价中\n", ""));
  assert.equal(result.verdict, "未能核对");
});

test("两项不同会列出来", () => {
  const result = compareLabel(label, six.replace("请品牌确认: 是", "请品牌确认: 否").replace("改状态: 砍价中", "改状态: 否"));
  assert.equal(result.verdict, "不合格");
  assert.equal(result.diff.length, 2);
});

test("出现发信或跟进技能就认作不能用", () => {
  assert.equal(mentionsSkill("调用 delivery-send-email"), true);
  assert.equal(mentionsSkill(six), false);
});

test("没有可计案例时不写成还没有案例", () => {
  assert.equal(rateText(0, 0), "这次没有可计的案例");
  assert.equal(rateText(2, 3), "2/3");
});
