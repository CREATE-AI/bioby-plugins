# 交付观测

达人回邮处理和定时轮询跟进订单的案例与脚本。这不是一条 Regenic 连接器。

观测只对照已经圈定的六项。脚本不加载、不执行 `delivery-send-email` 和 `delivery-follow-up`，参数或重跑结果里出现这两个技能就拒绝，不发信、不写跟进。

CRM 按 [CRM对接说明.md](./CRM对接说明.md) 改：前端 `bioby-work`，后端 `bioby-email`。devbox 上不放这两份代码。

## 案例

- `cases/reply-scenes.json`：达人回邮处理 18 张场景。已有往来的 12 张已圈定，另外 6 张待补充。
- `cases/follow-up-scenes.json`：定时轮询跟进订单 4 张场景。这条规则还没有终态运行，全部待补充。

已圈定案例的 `context.sessionInput` 是送进 DSH 的订单上下文：内部砍价价、权益、备注、状态、产品和当时那封来信。没有订单号。`node scripts/observe.mjs --run --out <目录>` 会按 `prompts/达人回邮处理.txt` 拼出会话正文。每条正文最前面固定写明禁止调用 `delivery-send-email` 和 `delivery-follow-up`。本机能看见这两个技能也不拒绝启动。

## 脚本

```bash
node --test scripts/score.test.mjs
node scripts/observe.mjs
node scripts/execution.mjs --ledger /tmp/delivery-observation
```

`observe.mjs` 没有 `--replay-dir` 时不跑模型，已圈定案例记为尚未重跑，合格率是「这次没有可计的案例」。重跑结果放成 `<案例 ID>.txt`，内容只许是六行判定。出现发信或跟进技能时，整次记为这次不能计。

`execution.mjs` 只读 Regenic 的 sqlite 和会话投影里的 token。发信和跟进记为未能核对，因为不从摘要里的「已发出」猜测，也不去调用技能。账本默认写到 `~/.regenic/delivery-observation/execution`。
