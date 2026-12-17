import { defineLocaleTables } from "@regenic/domain";

export const crmLocaleTables = defineLocaleTables({
  en: {
    "catalog.opsTitle": "CRM ops review",
    "catalog.orderTitle": "CRM order review",
    "catalog.channelLabel": "CRM",
    "catalog.opsDescription":
      "Private plugin. Pulls in-scope email-submit PENDING_REVIEW tasks. How many run at once is Recipe max concurrent.",
    "catalog.orderDescription":
      "Private plugin. Pulls in-scope orders waiting for human AI review. How many run at once is Recipe max concurrent.",
    "catalog.credentialHint":
      "CRM base URL is required. The caller key is optional here; leave it blank to keep using REGENIC_CRM_SHARED_SECRET. The reporting-ops JWT stays in REGENIC_CRM_TOKEN.",
    "field.baseUrl": "CRM base URL",
    "field.baseUrl.placeholder": "https://crm-host/api",
    "field.sharedSecret": "Caller key",
    "field.sharedSecret.placeholder": "Same as INTERNAL_AUTH_REGENIC_SHARED_SECRET",
    "field.sharedSecret.hint":
      "Sent as X-Regenic-Key. Leave blank to keep using REGENIC_CRM_SHARED_SECRET. Do not paste the reporting-ops JWT here.",
    "present.ops": "Email submit review",
    "present.order": "Order internal review",
    "kind.opsReview": "Email submit review",
    "kind.orderReview": "Order AI review",
    "probe.loaded": "Private CRM connector is loaded. Set the CRM base URL in the connector form.",
    "probe.legacyUrl":
      "Legacy REGENIC_CRM_BASE_URL is set. Save the connector form to move it into config.",
    "probe.noEnvUrl": "CRM base URL is not on the process env. Set it in the connector form.",
  },
  zh: {
    "catalog.opsTitle": "CRM 运营待审",
    "catalog.orderTitle": "CRM 订单内审",
    "catalog.channelLabel": "CRM",
    "catalog.opsDescription":
      "私有插件。范围内邮件提报 PENDING_REVIEW 都会同步。同时开跑几条在 Recipe「同时处理」。",
    "catalog.orderDescription":
      "私有插件。范围内待人工内审订单都会同步。同时开跑几条在 Recipe「同时处理」。",
    "catalog.credentialHint":
      "CRM 基址必填。调用方密钥选填，留空则继续用环境变量 REGENIC_CRM_SHARED_SECRET。提报运营 JWT 仍用 REGENIC_CRM_TOKEN。",
    "field.baseUrl": "CRM 基址",
    "field.baseUrl.placeholder": "https://crm-host/api",
    "field.sharedSecret": "调用方密钥",
    "field.sharedSecret.placeholder": "与 INTERNAL_AUTH_REGENIC_SHARED_SECRET 相同",
    "field.sharedSecret.hint":
      "请求头 X-Regenic-Key。留空则继续用环境变量 REGENIC_CRM_SHARED_SECRET。不要把提报运营 JWT 填在这里。",
    "present.ops": "邮件提报待审",
    "present.order": "订单 AI 内审",
    "kind.opsReview": "邮件提报待审",
    "kind.orderReview": "订单 AI 内审",
    "probe.loaded": "私有 CRM 连接器已加载。请在连接器表单填写 CRM 基址。",
    "probe.legacyUrl":
      "仍有旧的 REGENIC_CRM_BASE_URL。保存连接器表单后会写进 config。",
    "probe.noEnvUrl": "进程环境没有 CRM 基址。请在连接器表单填写。",
  },
});
