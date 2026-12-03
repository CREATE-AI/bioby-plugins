# 观测统计模块设计

- **状态：** 草案
- **日期：** 2026-12-03
- **实现仓库：** `bioby-plugins`（私有），目录 `regenic-insights/`
- **公开仓：** 不进入 `regenic` 默认构建，不引用该包
- **分工：** `regenic` 推出记录变更；本包维护自己的分析库，实现报表、口径和页面
- **包的加载：** 与 CRM 连接器一样，作为独立依赖包由后端加载。统计用自己的 `contributes.insights`，不进入渠道驱动或执行器登记

本文是观测统计的设计。内核只把记录的变化按顺序推给本包。本包把变化写进自己的分析库，在库里计算指标，提供固定报表和下钻。

---

## 1. 问题

观测统计要单独成模块，代码放在 `bioby-plugins`，与开源的 Regenic 隔离。公开构建默认不带，本机用环境变量指向私有包后才出现。

统计需要跨时间、跨会话、跨链路的汇总，每个数字都要能点回原始记录。直接在权威库上查询有三个问题：

1. 工单、运行、投递的状态是原地更新的，库里没有历史，答不了「某时刻是什么状态」，翻页也不稳定。
2. 首次响应、未回复这类指标要按会话逐条比对消息，每次查询都要扫全部消息。
3. 要让私有包在权威库上查询，内核就得提供一套通用查询协议。协议的语义一改就是破坏性变更，统计口径也会被拉回开源仓库。

所以内核只提供一条只追加的变更流。本包订阅这条流，在自己的分析库里保存需要的记录和状态历史，并在写入时算好指标。

统计是「去向」的一种呈现，不新增五个环节以外的用户概念。

首版只支持桌面端连本机 sidecar 内核。连远端内核时不出现统计入口；远端部署另行设计。

---

## 2. 目标

1. 内核提供变更流：消息、会话、工单、运行、投递的每一次新增、修改、删除，按顺序推出，可以从任意位置续读。
2. 本包维护自己的分析库，不读权威库。分析库可以随时删掉，再从变更流重建。
3. 首版是两张固定报表和链路页上的内嵌数字。口径固定，只开放少量筛选。每个数字都能下钻到明细，再打开原始记录。
4. 自定义分析先同步到用户的飞书多维表格，用飞书的仪表盘来做。是否自建看板编辑器，看同步后的使用情况再定。
5. 不向第三方开放数据源、组件或排版插口。对外只有这一个私有包。

---

## 3. 非目标

- 把报表、口径或分析库放进 `regenic`。
- 内核提供通用查询协议，或解释报表、指标、看板。
- 本包读权威库，或向权威库写入。
- 首版做自定义看板编辑器、视图、切片器。
- 用户建表、改记录、通用公式、接入外部数据库。
- 在统计里调用模型。分类必须来自记录上已经写好的标准判断字段。
- 首版做阈值触发、定时推送、MCP 和 CLI。

---

## 4. 放置与隔离

```text
regenic 权威库
   │ 写入同一事务内追加变更
   ▼
regenic 变更流（只追加，全局有序）
   │ 订阅、续读
   ▼
bioby-plugins/regenic-insights
  分析库      本包自己的 SQLite 文件，在 dataDir 里
  物化        首次响应、未回复、状态历史……写入时计算
  报表与下钻  固定报表、链路摘要
  ui/         统计页面
   │
   ▼
regenic 桌面端
  内嵌统计页面
  链路页显示摘要数字
  打开原记录
```

包名 `@bioby/regenic-insights`。`package.json` 声明：

```json
{
  "regenic": {
    "plugin": true,
    "id": "@bioby/regenic-insights",
    "displayName": "观测统计",
    "engines": { "regenic": "1.0" },
    "contributes": {
      "insights": {
        "server": "insightsServer",
        "ui": "./dist/ui/",
        "change_feed": "1"
      }
    }
  }
}
```

- `server` 是包主入口里的导出名字，由后端进程加载。
- `ui` 是含 `index.html` 的目录。后端只把这个目录里的文件挂到页面地址，拒绝目录之外的路径。
- `change_feed` 是本包依赖的变更流主版本，见第 5.4 节。
- 包以依赖包的方式引用 `@regenic/domain` 里已公开的类型。不得依赖 `apps/api` 或 `apps/desktop` 的内部模块。

本包和内核运行在同一个后端进程中。本包拿不到权威库的路径和连接，只通过变更流取数。同进程意味着这仍是约定，由代码评审检查：本包不引用内核的存储包。

---

## 5. 变更流（内核提供）

### 5.1 端口

```ts
interface ChangeFeedPort {
  version: string;
  kinds(): ChangeKindSchema[];
  read(input: ChangeReadInput): Promise<ChangePage>;
  onAvailable(listener: () => void): () => void;
}

interface ChangeKindSchema {
  kind: ChangeKind;
  fields: Array<{
    name: string;
    type: "time" | "enum" | "ref" | "number" | "duration" | "boolean" | "string";
    multi?: boolean;
  }>;
}

type ChangeKind = "message" | "conversation" | "work_item" | "work_run" | "delivery";

type ChangeReadInput =
  | { after: string; limit?: number }
  | { snapshot: true; cursor?: string; limit?: number };

interface ChangePage {
  epoch: string;
  changes: RecordChange[];
  next: string;
  has_more: boolean;
}

interface RecordChange {
  seq: string;
  kind: ChangeKind;
  op: "upsert" | "delete";
  record_id: string;
  at: string;
  record?: Record<string, unknown>;
}
```

### 5.2 语义

1. **顺序：** 每条变更带全局递增的 `seq`。同一条记录的变更按发生顺序出现。
2. **整条状态：** `upsert` 带上该记录变化之后的完整字段，不是差量。本包不需要合并历史。
3. **删除：** 消息被删除、记录被清理或回收时，推出 `delete`。本包必须把它从分析库里删掉或标记为已删除，统计里不再计入。
4. **至少一次：** 同一条变更可能重复送达。本包按 `(kind, record_id, seq)` 去重，重复写入不改变结果。
5. **续读：** 本包保存读到的 `next`，下次用 `after` 续读。`has_more` 为假时追到头了，之后等 `onAvailable` 通知再读。
6. **快照：** 首次启用或需要重建时，用 `snapshot` 翻完当前全部记录。快照最后一页返回的 `next` 是续读起点，快照期间发生的变化从这里补上。
7. **纪元：** 内核换库、清库或切换数据目录时，`epoch` 改变。本包发现 `epoch` 与上次不同，丢弃分析库，从快照重建。
8. **保留：** 内核只保留一段时间的变更。`after` 早于保留范围时，`read` 返回「需要重建」，本包走快照。
9. **范围：** 首版只有本机单用户，流里是该用户的全部记录。组织阶段要按用户可见范围过滤，届时另定。
10. **不含正文：** 消息只给统计用的字段，不给正文和附件。

### 5.3 首批字段

| `kind` | 字段 | 说明 |
| --- | --- | --- |
| `message` | `thread_id`、`source`、`actor_id`、`occurred_at`、`direction`、`record_class` | `direction` 为入站或出站。`record_class` 区分对话消息与工单类记录、Agent 运行产生的记录。修订是对同一 `record_id` 的 `upsert`；删除是 `delete` |
| `conversation` | `thread_id`、`display_name`、`source`、`last_activity_at` | — |
| `work_item` | `thread_id`、`recipe_id`、`unit_kind`、`status`、`created_at`、`updated_at` | — |
| `work_run` | `work_item_id`、`recipe_id`、`executor_type`、`trigger_kind`、`status`、`created_at`、`updated_at` | 每次状态变化都是一条 `upsert` |
| `delivery` | `work_item_id`、`recipe_id`、`kind`、`status`、`attempts`、`created_at`、`updated_at` | — |

内核前置工作：

| 工作 | 原因 |
| --- | --- |
| 新建只追加的变更表，与业务写入在同一事务里追加 | 工单、运行、投递现在原地更新，没有可以续读的变化记录。现有的上下文投影 outbox 只覆盖消息事件，是任务队列，不是变更流 |
| 消息入库时从正文取出方向，写在事件上 | 方向现在只在正文的 `MessageSurface` 里；`direction_tags` 由连接器选填，不能代替 |
| 消息入库时写下记录类 | 事件表里混有非对话记录 |
| 消息删除时推出 `delete` | 删除现在是一条新的 `tombstone` 事件，原消息仍是 `create` |

字段以 `kinds()` 返回为准。新增字段或新增 `kind` 时，本包读不到的字段直接忽略。

### 5.4 版本

`version` 形如 `1.2`。新增 `kind`、新增字段只升次版本。删除或改名 `kind` 与字段、改变字段类型或含义，必须升主版本。加载时内核比较本包声明的 `change_feed` 与自己的主版本，不一致则不加载，原因写进插件清单。

`regenic` 仓库为变更流维护一组符合性测试：给定一串业务写入，推出的变更固定。内核和本包发版前都要跑这组测试。

---

## 6. 分析库（本包实现）

### 6.1 存放

分析库是本包 `dataDir` 里的一个 SQLite 文件。它是派生数据，删除后能从变更流完整重建。库结构带 `schema_version`；结构变化时，本包直接重建，不做原地迁移。

### 6.2 表与物化字段

| 表 | 一行是 | 写入时算好的字段 |
| --- | --- | --- |
| `messages` | 一条对话消息（`record_class` 为对话消息，未删除） | — |
| `conversations` | 一个会话 | `first_inbound_at`、`first_response_at`、`first_response_ms`、`last_direction`、`is_unreplied` |
| `work_items` | 一张工单 | — |
| `work_runs` | 一次运行的当前状态 | `ended_at`（进入终态的时刻） |
| `work_run_states` | 一次运行的一次状态变化 | 进入该状态的时刻 |
| `deliveries` | 一次投递的当前状态 | — |

物化规则：

- **首次响应：** 会话的第一条入站消息时刻，记为 `first_inbound_at`。它之后的第一条出站消息时刻，记为 `first_response_at`。两者相减得 `first_response_ms`。最早的入站被删除时，按剩下的消息重算这个会话。
- **未回复：** `last_direction` 是该会话最后一条对话消息的方向。最后一条为入站时，`is_unreplied` 为真。
- **状态历史：** 运行每变一次状态，在 `work_run_states` 追加一行。「某时刻是什么状态」从这张表回答。
- **基线类字段**（如 `over_baseline`）在运行进入终态时计算并写下，之后不重算，历史区间不会因为新数据改写。首版不提供，见第 9 节。

数据从变更流开始记录的那一刻起才完整。快照只能给出当前状态，状态历史从首次启用开始积累。页面上标明「状态历史从某日起记录」。

### 6.3 新鲜度

页面显示「数据截至」，取分析库最后应用的那条变更的 `at`。变更通常在几秒内送达。页面提供手动刷新；后台按 `onAvailable` 追流，不需要页面轮询。

---

## 7. 报表（本包实现）

### 7.1 首版报表

两张固定报表。筛选只有：时间范围、时区、渠道、链路。

**自动化效果**（数据：`work_runs`、`work_run_states`）

| 指标 | 口径 |
| --- | --- |
| 运行次数 | 时间范围内创建的运行数，可按链路、执行器、触发方式拆分 |
| 失败率 | 终态为失败的运行 ÷ 已进入终态的运行。还在运行的不计入分母 |
| 每日趋势 | 按天统计运行次数和失败次数 |

**会话响应**（数据：`conversations`、`messages`）

| 指标 | 口径 |
| --- | --- |
| 首次响应时长 | `first_inbound_at` 落在时间范围内的会话，`first_response_ms` 的中位数与 P90。没有回复的会话不计入，单独显示数量 |
| 未回复会话 | 当前 `is_unreplied` 为真的会话数，及等待最久的会话排行 |
| 首次响应排行 | 按渠道、按会话排序 |
| 每日入站 | 按天统计入站对话消息数 |

口径规则：

- 时间区间左闭右开。相对时间（如「最近 7 天」）在查询时按所选时区换成绝对区间，周从周一开始。
- 中位数与 P90 用最近秩法。分母为 0 时显示为空，不显示 0。
- 「为 0」「没有数据」「从某日起开始记录」三种情况在图上用不同样式区分。

### 7.2 下钻

- 报表里的每个数字、每根柱、每个排行项都能点开明细。明细是该数字对应的那批记录：会话、消息或运行。
- 明细里的每条记录都能打开原始记录，由壳子按类型跳转：消息定位到会话中的位置，会话打开会话，运行打开运行详情。

### 7.3 链路页摘要

链路页显示这条链路最近 7 天的运行次数和失败率。点击后进入「自动化效果」，并带上这条链路作为筛选。后续再在会话列表上显示等待时长。

### 7.4 后续指标

以下指标等内核补上字段后再进报表：

| 指标 | 内核前置 |
| --- | --- |
| 运行用时（中位数 / P90）、`over_baseline` | 运行记录写入开始和结束时刻。现在只有 `created_at`、`updated_at` |
| `outcome` 分布、Agent 独立完成率、token、费用 | 运行写入 `outcome`；执行器上报 token、费用 |
| 人工介入次数、直接批准率、修改率、驳回率、审批等待时长 | 介入记录进入变更流 |
| 连接器同步延迟、失败、积压 | 同步周期记录进入变更流 |
| 发送成功率 | 投递状态里区分成功、跳过和失败 |

---

## 8. 前后端插口

### 8.1 后端

内核在当前登录会话下提供前缀 `/v1/me/insights`。未登录的请求到不了本包。

```ts
interface InsightServer {
  id: string;
  register(host: InsightServerHost): void;
  dispose(): Promise<void>;
}

interface InsightServerHost {
  route(
    method: "GET" | "POST",
    path: string,
    handler: (ctx: InsightRequest) => Promise<InsightResponse>,
  ): void;
  feed: ChangeFeedPort;
  dataDir(): string;
}

interface InsightRequest {
  path: string;
  query: Record<string, string>;
  body: unknown;
}

interface InsightResponse {
  status: number;
  body: unknown;
  content_type?: string;
}
```

- `path` 是前缀之后的相对路径。内核拒绝越出该前缀的注册。
- `register` 时本包开始追流。`dispose` 停止追流、关闭分析库，并卸掉挂上的路由。热重载时先 `dispose` 再 `register`。
- `dataDir()` 是本包专用的可写目录，放分析库和配置。

本包挂这些路径：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/me/insights/ui/` | `ui` 目录里的页面和静态文件 |
| GET | `/v1/me/insights/reports/automation` | 自动化效果 |
| GET | `/v1/me/insights/reports/conversations` | 会话响应 |
| POST | `/v1/me/insights/detail` | 某个数字对应的明细，分页 |
| GET | `/v1/me/insights/recipes/:id/summary` | 链路页摘要 |
| GET | `/v1/me/insights/status` | 数据截至时刻、追流状态、是否正在重建 |

### 8.2 桌面端：统计页

页面进程是沙箱，不能加载插件目录里的脚本。统计页由后端提供，壳子内嵌打开。

1. 后端加载 `server` 成功后，引擎清单带上统计页：

```ts
interface InsightNav {
  id: string;
  nav_label: string;
  ui_path: string;
}
```

没有这段清单时，导航里不出现「统计」。

2. 桌面主进程在「统计」内容区放一个 `WebContentsView`，打开本机 sidecar 的 API 源站加上 `ui_path`。连远端内核时不放。显示该页时，视图的位置和大小贴合内容区，窗口缩放时同步更新，离开该页时隐藏。插件脚本只在这块内嵌页面里运行，不进入工作台的渲染进程。

3. 内嵌页使用单独的会话分区。第一次打开时，主进程带上桌面端已有的登录凭据，由响应写下只对 `/v1/me/insights` 有效的凭据。凭据不放进 URL，也不交给页面脚本。这个分区调用统计以外的接口时没有凭据。

4. 内嵌页加载壳子提供的预加载脚本，只暴露「打开记录」：

```ts
interface InsightOpenRecord {
  target: "message" | "thread" | "run";
  record_id: string;
  thread_id?: string;
  at?: string;
}
```

壳子按 `target` 跳转。打不开时停在统计页并提示。页面不改桌面路由。

### 8.3 桌面端：链路页摘要

链路页的摘要不用内嵌页面。壳子在链路页预留一个通用位置：请求 `recipes/:id/summary`，把返回的几项数字按文本显示。

```ts
interface InsightSummary {
  items: Array<{ label: string; value: string; hint?: string }>;
  link?: { ui_path: string };
}
```

壳子只负责显示文字和跳转到 `link`，不知道这些数字的含义。没有加载本包时，这个位置不显示。

---

## 9. 加载与缺省

后端按依赖包加载本包：读取包声明里的 `contributes.insights`，加载 `server` 导出。这和加载 CRM 连接器是同一种「加载依赖包」的做法，只是识别的声明不同，不写入渠道驱动或执行器登记。

包可以放在 `REGENIC_PLUGIN_DIR` 指向的目录里，也可以单独指向：

```bash
export REGENIC_PLUGIN_DIR="$HOME/Documents/git/bioby-plugins"
# 或只指向统计包
export REGENIC_INSIGHTS="$HOME/Documents/git/bioby-plugins/regenic-insights"
```

- 桌面端不扫描插件目录。它只看引擎清单里有没有 `InsightNav`。
- 没找到包、声明不完整、导出形状不符或变更流主版本不一致：不注册路由，清单里没有统计页，其余功能不受影响。失败原因写进现有插件清单。
- 同时只加载一个观测统计包。目录里出现多个时，使用 `REGENIC_INSIGHTS` 指向的那个；没指向则全部不加载，并记录冲突。
- 公开默认构建不扫描私有目录，也不把本包装进安装包。
- 首次启用时，本包在后台从快照建库。建好之前，页面显示「正在整理数据」和进度，不显示数字。

---

## 10. 阶段

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| 1. 变更流与固定报表 | 内核：变更表、消息方向、记录类、删除推出 `delete`、快照、纪元、符合性测试、`/v1/me/insights` 前缀与凭据、统计页内嵌、链路页摘要位置。本包：分析库、物化字段、两张固定报表、下钻、链路摘要 | 见第 11 节 |
| 2. 补字段 | 内核补运行开始与结束时刻、`outcome`、介入、同步记录进入变更流。本包增加第 7.4 节的指标和「人工介入」「系统健康」报表 | 新字段进入流后只升次版本；本包重建分析库后新指标可用 |
| 3. 同步到飞书多维表格 | 本包把分析库的明细表定时同步到用户指定的多维表格；用户在飞书里自己搭仪表盘。飞书应用凭据和表格地址保存在本包的配置里 | 同步后在飞书里能按会话做出首次响应的图；删除的消息在下一次同步后从表格里消失 |
| 4. 按需扩展 | 根据第 3 阶段的使用情况，决定是否自建看板编辑器；阈值触发链路、定时推送、MCP、CLI | 另行设计 |

---

## 11. 验收

1. 未设置插件目录时，`/v1/me/insights` 不存在，桌面导航没有统计入口，链路页没有摘要。
2. 指向本包后，首次启用自动建库。建好后两张报表有数，任一数字可以下钻，并能打开会话、消息或运行。
3. 删除一条消息后，下一次追流把它从统计里去掉：入站数减一；如果它是会话的第一条入站，该会话的首次响应会重算。
4. 运行状态变化后，`work_run_states` 多一行，失败率随之更新。
5. 删除分析库文件后重启，本包从快照重建，报表数字与删除前一致（状态历史从重建时刻起重新积累）。
6. 内核换库或清库后，本包发现纪元变化并重建，不会把两份库的数据混在一起。
7. 本包不引用 SQLite 或 PostgreSQL 的权威库驱动，也不引用内核的存储包。
8. 本包声明的 `change_feed` 主版本与内核不一致时，不加载，插件清单里写明原因。
9. 桌面端连远端内核时没有统计入口。离开统计页后，内嵌视图不可见。内嵌页的凭据不能调用统计以外的接口。

---

## 12. 待定

1. 变更流保留多久，以及本包长期停用后回来时，是否一律走快照重建。
2. 组织阶段变更流如何按用户可见范围过滤，分析库是否按用户分库。
3. 同步到飞书多维表格时，哪些字段可以出库。会话名、对方姓名是否默认不同步。
4. 自建看板编辑器的开工条件：例如第 3 阶段之后，有多少用户真的在多维表格里自己搭图。
