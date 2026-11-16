# 当前规则与执行回执试点

本试点将既有 Profile、阶段状态、用户决策和执行记录组合成当前有效上下文，并在 Codex 阶段派发入口校验。它复用已有明确授权；不要求用户为每个工具调用重复批准。尚未采用的项目维持锁定契约，`context` 只观察，不把缺少记录解释为通过。

## 使用范围

适用于按 Profile 顺序向前、允许回退的阶段链，包括绑定到父任务的 workstream。其他流程图明确拒绝采用。独立 Quick 继续使用其已有任务协议；此试点不为 Quick 增设全套阶段。角色仍按 Profile 的 `role_sequence` 组织；工具校验阶段所需角色的完成覆盖，尚不调度顺序或自动启动代理。

| 数据 | 权威位置 | 用途 |
| --- | --- | --- |
| Profile、当前阶段/角色 | 既有锁、state、agents | 当前责任和必需产物 |
| 有效决定、待处理变更 | state 的索引及其原始来源 | 识别当前阻塞和适用范围 |
| 采用记录 | `.planning/agt/procedure.json` | 显式启用校验 |
| 范围授权、阶段接受 | 当前 state 同目录的 `gates.json` | 保存来源、范围、产物摘要与角色回执 |
| 执行事实 | `.planning/agt/model-runs/<task_id>.json` | 区分待启动、已启动、已复核 |

`context` 是上述数据的即时投影，不另存一份“最新阶段”。详细规则和产物由路径按需加载；历史叙事不进入每次任务包。阶段接受记录绑定上游接受摘要；需求重新接受后，旧下游接受不能直接沿用。

## 观察与采用

从基座运行，项目路径可以是具体 worktree：

```bash
node adapters/workflow/agt-workflow.mjs context --project ../product
node adapters/workflow/agt-workflow.mjs check --project ../product
node adapters/workflow/agt-workflow.mjs check --complete --project ../product
```

`check` 校验当前派发；`--complete` 校验当前阶段的接受与全部执行结案。校验未通过或未采用时退出 2，输入/结构错误退出 1。命令均不迁移阶段。进入终态仍检查前序阶段接受，不给终态虚构专业角色。

采用前比较产品锁、当前 Profile 和变更，记录已有用户授权；不要在正在工作的旧项目上悄悄启用。三个写入命令都使用 `--input <JSON文件>`：

```bash
node adapters/workflow/agt-workflow.mjs adopt --project ../product --input adoption.json
node adapters/workflow/agt-workflow.mjs authorize --project ../product --input authorization.json
node adapters/workflow/agt-workflow.mjs approve --project ../product --input acceptance.json
```

采用输入示例：

```json
{"source":{"path":".planning/decisions/procedure.md","quote":"在 M005 采用当前规则与执行回执试点。"}}
```

授权输入示例；`quote` 必须是现有来源中唯一出现的原文，不能为了通过校验杜撰：

```json
{
  "id": "DEC-M005-DESIGN",
  "scope": {"task":"M005","workstream":null,"stages":["uiux-design"]},
  "source": {"path":".planning/milestones/M005/inputs/user-direction.md","quote":"继续完成 M005 的设计阶段。"}
}
```

已有连续执行授权可列出其真正覆盖的多个阶段，并在后续复用。阶段工作授权与阶段结果接受分别记录；“继续设计”不自动等于“接受设计并开始实施”。同一授权 ID 重试是幂等的，修改范围须用新 ID；引用文档追加无关内容不会使原授权失效。来源文字删除或改写则要求重新核对。

阶段接受输入示例：

```json
{
  "id": "ACCEPT-M005-DESIGN",
  "scope": {"task":"M005","workstream":null,"stage":"uiux-design"},
  "source": {"path":".planning/milestones/M005/inputs/user-direction.md","quote":"接受 M005 本轮完整设计交付。"},
  "roles": {"uiux/base":{"mode":"delegated","tasks":["M005-design-review"]}}
}
```

工具检查当前/上游产物摘要、当前阻塞、所有必需角色、实际任务回执及其授权/上游版本。技术设计和实施等多角色阶段须覆盖全部 `allowed_roles`。workstream 输入填写准确父任务及 workstream ID，不能借用父任务或其他需求的接受记录。

串行例外使用 `{"mode":"serial","executor":"实际执行者","source":{"path":"…","quote":"明确允许串行的原文"},"evidence":["项目内证据路径"]}`，明确记为非独立执行。`quality/base` 不接受串行替代，且不能复用实施回执中的 runtime ID。这些字段不能证明实际人的身份或模型的思考独立性。

旧项目中途采用时，不从“文件存在”“status 为 approved”或旧总结补造历史代理回执。获授权迁移且存在明确的原始接受/实际阶段迁移记录时，`adopt` 可以额外接收 `baseline`：`scope` 为当前任务，`stages` 精确列出当前阶段之前的阶段；每项填写 `id`、`stage`、`source` 和项目内 `evidence` 路径。工具保存当前产物摘要，将接受标为 `historical-baseline`、角色执行标为 `not_reconstructed`；不能导入当前或未来阶段，也不生成模型运行记录。恢复投影显式列出 `historical_baseline`。没有原始依据则保持未采用，不能凭本次流程升级替产品批准结果。

## 恢复与派发

会话恢复、角色交接及阶段操作先读取 `context`。采用后，`agt-models launch/dispatch` 自动检查活动范围，并将动态上下文加入任务包；不信任调用者自填的 `procedure_context`。

原生执行遵循 `dispatch → 宿主真实启动 → started → 等待与核对 → record`。`started` 的输入是 `{"attempt":1,"runtime_id":"宿主返回的真实 ID"}`；调用方式见 [Codex 适配器](../adapters/codex/README.md)。仅登记角色或生成 spawn 参数都不会关闭执行义务。派发/启动/成功接受分别核对当前上下文；需等当前角色的结果结案后再切换角色。CLI 启动自动采集运行事件，退出 0 仍需复核。

中断后 `role_obligations` 显示待启动或待回执的任务。先核实宿主是否已经启动和产生输出，再恢复或取消；不要直接重复派发。已完成任务用 `status` 核实结果。失败和取消可在范围变化后结案，不能把过期任务硬记为成功。

`pending_user_decisions` / `open_change_requests` 中已接受、已解决、已替代的项目不重复阻塞。待定事项可用 `stages` 限定适用阶段；未知状态或只有 ID 的旧条目要求分类。明确非阻塞项需要 `blocking:false`、`scope` 和有效 `source`。这些分类必须反映真实决定，不能靠改状态消除问题。

迁移时若旧 state 正在由其他工作更新，使用 `classify --input FILE` 保存有来源的分类，不批量重写原状态。输入包含当前 `scope` 与 `items`；每项为 `kind`（decision/change）、`id`、`expected`（刚读取的完整条目，字符串 ID 写作 `{"id":"CR-123"}`）、`stages`、`blocks`（dispatch/completion，可为空）、`reason`、`source`。例如设计待接受可只阻止 `completion`，同时允许已有授权的设计修订；用户 UAT 可限定到 verification。分类绑定条目版本和来源，条目变化后需重读再分类。分类不接受产物、不启动阶段、不授予执行权限；原本的范围授权仍需通过。

阶段迁移前运行 `check --complete`，再按原守门协议更新 state/history。已有明确迁移授权继续复用，缺少新范围的授权才询问用户。该 CLI 不替代专业判断、角色激活或迁移操作。

## 保证边界

这是本地适配器校验，不是防篡改权限系统。直接改文件、绕过适配器调用工具仍可绕开；没有宿主层拦截就不能声称全局强制。原文+摘要仅证明引用存在和版本一致，不能自动证明是谁写的，也不能判断一句“可以”究竟批准了什么；协调者仍需正确解释上下文。

阶段产物在执行期间变化会使旧接受失效。最终语义整理可能删除过程交接文件，交付后使用最终 delivery summary/integration 作为完成依据；不要再以已裁剪的阶段产物重放执行期校验。资源收尾见 [交付协议](./delivery.md#资源收尾)。

门禁与任务文件写入使用锁和原子替换，但外部编辑器、直接 Git 操作不共用该锁。遗留锁须核实持有进程后处理，不以超时自动抢占。回归测试覆盖程序不变量；真实长会话的规则遵守率仍需在产品试用中测量。
