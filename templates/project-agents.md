<!-- BEGIN AGT MANAGED PROJECT -->
## AGT 管理与 AI 交付要求

本项目由 AGT 管理。AI 执行本项目的功能、修复、测试、配置和文档等实现需求时，优先使用 AGT 交付流程；用户无需显式输入 Skill 名称。

- 项目清单与版本锁：`.planning/agt/project.yaml`；使用其中的 `agt.git_revision` 或既有 `agt_base.git_revision` 及锁定 Profile，不为字段改名重写旧清单。
- AGT 基座目录：`{{AGT_PATH}}`，相对当前产品仓库根目录解析；清单采用 `agt.path` 或既有 `agt_base.repository` 本地路径。
- AGT 上游仓库：`{{AGT_REPOSITORY}}`；新版清单使用 `agt.repository`，旧本地路径字段不当作远端地址。

### 开始工作前

1. 读取项目清单和本次任务入口，核对基座目录。若路径失效，检查本产品工作区的同级 `agt-coding/` 及用户已指定的位置；在 Git worktree 中还需通过 `git worktree list --porcelain` 定位主工作区，检查其记录的基座。核对 Git 来源及 `core/role-contract.md`、`.agents/skills/`，不能仅凭目录同名使用其他项目的基座。
2. 找不到对应 AGT 目录时，明确向用户请求 clone 上述上游的最新仓库（默认分支最新内容）到产品仓库之外的同级 `agt-coding/` 或用户指定目录。请求中说明“本项目由 AGT 管理，但对应基座缺失”，列出实际仓库地址、目标路径和拟执行的 `git clone <repository> <directory>`。已有同范围授权时直接执行；目标已存在且不匹配时不得覆盖。恢复前可继续只读定位，暂缓依赖 AGT 契约的实现；克隆失败时报告实际错误，不绕过流程继续交付。
3. 获取最新仓库后，依据项目锁定 revision / Profile 及已明确采用的兼容增量恢复适用版本（必要时使用独立 Git worktree），再读取和执行其契约与 Skills。不得用最新 HEAD 静默替换版本锁或已批准流程；锁定版本不可获取时明确报告缺口，提出版本恢复或显式升级方案，不伪造锁。核对并更新实际基座位置；若项目清单缺失，先恢复项目记录，不能把本项目当作未管理项目重新初始化。
4. 基座可用后，读取适用版本的 `core/role-contract.md` 与 `core/workflow-control.md`，再按上下文读取规则定位当前状态、交接及必要正文。已采用 workstream 时用上下文解析器定位本需求，不能回退写项目级状态；不默认全文加载所有历史。
5. 若存在 `.planning/agt/procedure.json`，按已采用版本的 `core/procedure.md` 运行 `agt-workflow context`，先核对当前有效授权、阻塞和未完成角色执行；阶段迁移前运行 `check --complete`。适用版本缺少该能力时报告版本冲突，不删除采用记录或跳过检查。没有采用记录时维持原锁定流程，不从缺少回执推定阶段已接受。

### 实现需求的流程选择

- 先检查已有任务；对进行中任务的补充或后续步骤继续其原计划，不重复创建 Quick 或里程碑。
- 范围明确的小修复、小增强、测试、配置或文档任务，优先使用 `$agt-quick`：短计划、实施、针对性验证、文档回写和任务收尾。已完成里程碑不妨碍独立 Quick，也不因此重开里程碑。
- 多需求、需要完整产品／设计／技术／实现／验收协作的交付，使用 AGT 里程碑流程；阶段激活、审批和迁移按 `$agt-stage-gate` 及现有授权执行，不因收到新需求就自动新建里程碑或跨阶段。
- 已采用需求 workstream 的工作留在其绑定范围，遵循 `$agt-workstream` 的状态与租约。Quick、分支交付及其他可选能力仅在锁定契约支持且已采用时使用；缺少能力时提出最小采用方案，不静默迁移。
- Skill 未在当前会话自动发现时，从适用基座的 `.agents/skills/<skill-name>/SKILL.md` 读取入口。基座缺失走上述恢复步骤，不以 Skill 未列出为由跳过 AGT。
- 明确的用户实现请求已授权其范围内的常规工作；沿用已有决定，不重复确认。新业务／技术决定、阶段验收及 Git／发布操作仍按各自授权处理。用户明确指定其他方式时说明与现有 AGT 状态的关系并遵从其范围，不伪造 AGT 完成记录。
- 支持资源收尾的版本在交付后运行 `agt-delivery resources --id <本任务>`；在已有清理授权内处理可删除 worktree，需保留的目录记录用途、责任人与释放条件。代码已交付和工作目录已收尾分别报告。
<!-- END AGT MANAGED PROJECT -->
