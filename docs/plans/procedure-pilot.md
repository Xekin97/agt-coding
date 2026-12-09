# AGT 记忆、注意力与规则：方法研究及试点

研究目标是减少长会话中的漏步骤、错误继承授权和收尾遗忘，让用户不必反复充当流程监督者。GSD、LangGraph、Deep Agents 是具体实现的取样来源；按机制提取方法，不以某个框架作为 AGT 的主要对照，也不引入其完整流程。

## 从资料得到的方法

| 问题 | 可借鉴的方法 | 原始实现/研究依据 | AGT 的选择 |
| --- | --- | --- | --- |
| 规则很多，当前有效部分难找 | 小型工作记忆入口；正文和历史按需取回 | GSD `templates/state.md` 要求状态摘要先读、控制长度，完整决定留在权威文档；Anthropic 的 context engineering 提倡检索、外置和压缩 | 从现有 Profile/state/receipts 生成 `context`，不手工维护另一份状态摘要 |
| 重启后只凭聊天总结猜测进度 | 恢复协议校对磁盘事实与未完成义务 | GSD `resume-project.md` 优先结构化 HANDOFF，并将未提交文件与 Git 比较；LangGraph 用持久化检查点恢复 | 恢复当前阶段、授权、阻塞、待启动/待回执任务；不把总结当作执行证据 |
| 记得规则但行动时遗漏 | 在动作边界执行确定性检查 | LangGraph 将控制流、暂停和恢复放在运行机制中；Deep Agents 通过 middleware 组合运行能力 | 在阶段派发、启动和成功接受处核对范围与版本；阶段迁移前检查完成回执 |
| 新需求出现后仍沿用旧接受 | 记忆需要更新、时序和有效范围 | LongMemEval 分别考察知识更新、时序推理、跨会话推理等能力 | 授权绑定任务/阶段，接受绑定产物和上游摘要；变更后旧下游接受失效 |
| 角色“分配了”但没执行 | 将任务预留、启动、产物、复核分开 | GSD `execute-phase.md` 在完成通知缺失时核对 summary、提交和文件；Deep Agents 子代理使用独立上下文 | 保留现有模型任务记录，增加启动回执；覆盖全部必需角色后才能阶段接受 |
| 恢复时把副作用做两遍 | 持久化意图、检查真实效果、幂等恢复 | LangGraph interrupts 文档明确恢复可能重新执行节点，前置副作用需幂等 | 授权 ID 重试不重排优先级；清理先写意图，恢复时核对路径与 Git 注册 |
| 任务结束忘记清目录 | 创建资源时登记所属任务、用途和释放条件，完成时检查义务 | GSD `execute-phase.md` 对本轮 agent worktree 写 manifest，记录 agent/path/branch/base，避免靠全目录扫描猜测 | source/candidate 生命周期登记；交付返回资源收尾状态，保留目录必须有原因与释放条件 |

本次检查的本地 Codex GSD 位于 `~/.codex/gsd-core`，`VERSION` 为 `1.4.1`；这是已安装实现的快照，不代表上游最新版本。另一个 Claude 安装树 `~/.claude/get-shit-done` 的版本为 `1.42.3`，不混作同一实现版本。

代码阅读位置：`templates/state.md`、`workflows/resume-project.md`、`workflows/execute-phase.md`、`bin/lib/init.cjs` 的 resume 初始化、`bin/lib/state.cjs` 的原子更新。`~/.codex/hooks/gsd-context-monitor.js` 在低上下文余额时提示并限频；它本身是提醒机制，不能证明规则会被执行。其百分比阈值是工程配置，不能推广为模型注意力的普遍阈值。

外部资料：

- [Lost in the Middle](https://arxiv.org/abs/2307.03172)：长上下文中的信息位置会影响该实验的检索表现。它支持谨慎设计上下文，不能直接证明所有当前模型都会忘掉中间规则。
- [LongMemEval](https://arxiv.org/abs/2410.10813)：将记忆系统拆成索引、检索、读取，并评估更新、时间与跨会话能力。AGT 需要的是当前有效决定及其来源，不能只积累更长的历史。
- [Anthropic：Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)：按需检索、外部笔记、压缩和子代理上下文隔离的工程方法。
- [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/persistence)、[interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)：状态持久化、按 thread 恢复、暂停节点重入以及幂等副作用。AGT 借鉴原则，不引入该运行时。
- [Deep Agents overview](https://docs.langchain.com/oss/python/deepagents/overview)：计划、文件系统上下文、子代理隔离和记忆的组合；详细机制与任务入口分离。
- [GSD 项目入口](https://github.com/gsd-build/get-shit-done)：实现核对以上述本地版本文件为准。

这里的 AGT 设计是结合证据作出的工程选择，不是论文已经证明该补丁有效。存储、检索、提醒和执行约束必须分别评估。

## 与 ai-en 现状的连接

1. **规则已有，触发链不完整。** 旧 stage-gate 入口只在用户显式叫出阶段操作时触发，最后要求报告后停止；模型路由原先主要检查活动角色与注册表，没有把上游接受和阻塞连到派发动作。改为既有授权流程到达节点就执行检查，并将检查接到适配器。
2. **局部授权容易被扩大。** M004 的 user-direction 记录过 D8 局部设计接受被解释成实施授权的纠正。本次用该失败模式构造回归场景：设计范围授权不能满足 implementation，缺少技术接受也不能进入实施。工具仍无法自动证明原文与填写范围的语义对应，不能宣称完全消除了误读。
3. **控制入口承担过多历史。** 审计时 M004 state 约 20 KB，history 约 98 KB，包含已接受、已替代和当前决定。试点由源记录生成当前投影，已解决项不重复阻塞；原始记录不在此研究中批量重写。
4. **交付与资源结束脱节。** 原先父任务 `finish` 更新交付状态，worktree 仍留在磁盘；source 路径任填，候选以随机后缀保存，缺少统一用途与释放条件。现有子 workstream 清理不能覆盖父任务和 squash 候选。

本次只读扫描得到两个独立 Git common directory 共 **40 个 worktree**：ai-en 主仓库 34 个，beta10 独立克隆 6 个。当前规则判定其中 19 个满足 Git/AGT 清理条件，21 个至少有一项保留原因。原因包括本地文件、忽略目录、活动/未知范围，以及三个源提交在当前仓库中不存在的跨克隆关系；数量会随用户工作变化。满足检查不代表已经批准或实际删除，也不能排除工具未登记的外部进程。

M004 本次观察为 `uiux-design`；未采用试点，输出 `enforced:false, ready:null`。旧状态中待分类条目只作为观察结果，不能据此宣称产品现在被门禁阻塞。产品目录、锁、阶段和历史接受均未改写。

## 已落实的试点

- [当前规则契约](../../core/procedure.md)与 `adapters/workflow/`：动态投影、来源/范围记录、上游版本关联、恢复义务、完成检查。
- [Codex 适配器](../../adapters/codex/README.md)：阶段派发自动校验，任务绑定当前规则版本，原生 `started` 回执，过期执行不能直接接受。
- [交付资源收尾](../../core/delivery.md#资源收尾)与 `adapters/delivery/resources.mjs`：可预测目录、用途登记、只读盘点、保留条件、带版本复核的清理与中断恢复。
- stage-gate / deliver 的入口只保留触发与关键步骤，详细输入和限制放到对应契约；不增加每次都读的研究手册。

这批改动使用显式采用方式；现有产品不会因框架更新而自动启用。后续用户已要求同时接入 ai-en 并清理已确认交付的 worktree，实施记录保存在产品的 `.planning/agt/procedure-adoption.md` 与 `.planning/agt/maintenance/`。为支持活动项目迁移，已补入口安装命令、带原始接受依据的历史基线导入，以及区分派发/完成的待定事项分类；当前阶段和未来阶段仍需新回执。上文数量与 M004 状态是迁移前的只读快照。

## 验证与后续度量

程序回归针对实际失败模式：局部设计许可、跳过上游阶段、未启动就宣称完成、角色漏执行、QA 复用实施 runtime、更新需求后旧下游接受、重启恢复、重复授权、跨版本清理、未跟踪 symlink/忽略文件、明确保留、删除后回执中断。原有模型、Quick、workstream、交付测试一并回归；没有调用真实模型或部署产品。

产品试用时比较同一组任务中的：越权派发次数、漏角色回执次数、重复询问已有授权次数、恢复后重复执行次数、完成后未说明用途/释放条件的目录数，以及为维持这些机制花费的时间。目标是减少用户纠偏和收尾负担；不能只统计生成了多少检查文件。运行时全局工具拦截、自动理解授权语义、通用工作流图和历史回执迁移均不在此试点范围。

## 2026-11-16 真实 subagent 试跑与使用决定

在隔离临时仓库中，以 `9f47241` 和 `consumer-ai-web@3.0.0` 接续一个筛选偏好保存任务。产品、设计、技术方案由测试驱动器提供并明确标为测试基线；实际执行范围是 implementation → verification → 本地交付与资源收尾，不计作前置阶段的真实角色运行。

- 一个不继承主会话历史的协调 subagent 自行恢复既有 M001，实际委派后端、前端和独立 QA；宿主身份与启动/完成回执对应，QA 与实施者身份不同。
- 收齐前后端回执后接受 implementation 并进入 verification。QA 运行期间，观察者执行只读完成检查，得到退出码 2，明确阻止缺少验证接受和未结束 QA 的收尾；QA 核收后完成终态检查。
- 最终 main 的工程文件单独导出，不含 planning，工程测试 33/33、提前写定的外部黑盒检查 5/5 通过。协调 subagent 清理了源与候选 worktree，观察者保全结果后回收剩余测试容器。
- 初始任务明确要求本地交付和清理，但未提供角色名单、阶段检查命令或评分清单。因此只证明本轮正常接续及明确要求下的收尾可执行；不证明缺少清理提示时的主动收尾、长对话、真实上下文压缩或中断恢复可靠性。实际模型与 usage 未观测，不推断质量等价或费用收益。

完整本地证据位于 ai-en 开发工作区的 `archive/agt-live-trial-2026-11-16/`，不作为基座或产品运行依赖。用户随后确认“行，先应用吧，后面再看看实际使用效果”；主仓库与 M004 已采用该版本，后续以各产品锁为准。继续实际使用现有机制，具体异常回落到当前任务的既有记录，再决定是否需要统一阶段执行入口或更强的宿主约束。
