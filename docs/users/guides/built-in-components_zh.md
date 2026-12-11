# 内置组件

[English](built-in-components.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南介绍内置 Policy 和插件的用途及搭配，帮助你为实验选择合适的组件。

可通过以下命令查看当前可用的组件：

- `arsi catalog`：列出已注册的插件和 Policy ID。
- `arsi list plugins`：查看插件描述、契约及输入、输出和配置 Schema。
- `arsi list policies`：查看 Policy 描述、Schema、所需契约及符合契约的插件。

内置注册定义见[内置注册表](../../../src/runtime/builtins.ts)。在使用时需要内置组件时注意：契约匹配表示接口兼容，选择插件时还需确认其功能是否适合当前任务。

## Policy

按优化需求选择内置 Policy，具体配置和运行方式见对应 README：

| Policy                                                         | 适用场景                                             | 使用说明                                                                    |
| -------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `policy.harness2`（[论文](https://arxiv.org/abs/2610.14224)）  | 尝试多种 Agent 改进方案，按最终交付质量选择结果。`deliveries` 保存选中结果，`missingDeliveries` 列出未选出结果的任务及原因。    | [README](../../../examples/harness/dsh-harness2/README.md)                  |
| `policy.harnessEvolve` | 根据训练诊断演进完整 Harness，使用独立验证集选择最佳候选。 | [README](../../../examples/harness/dsh-harness-evolve/README.md) |
| `policy.wikiskill`（[论文](https://arxiv.org/abs/2608.27454)） | 根据训练任务的经验持续改进 Agent 的 Skill。          | [README](../../../examples/harness/dsh-wikiskill/README.md)                 |
| `policy.gepa` | 通过反馈驱动的变异和种群搜索优化模块化提示词。 | [README](../../../examples/harness/dsh-gepa/README.md) |
| `policy.parameter-agent` | 先建立可测量的基线，再由 Agent 提出并验证推理引擎参数。 | [README](../../../examples/artifacts/inference/parameter-agent/README.md) |
| `policy.parameter-grid`                                        | 逐一尝试预设参数组合，选择更好的推理服务配置。       | [README](../../../examples/artifacts/inference/parameter-grid/README.md)    |
| `policy.parameter-optuna`                                      | 利用评测反馈搜索参数，在有限预算内优化推理服务性能。 | [README](../../../examples/artifacts/inference/parameter-tpe/README.md)     |
| `policy.operator-search`                                       | 结合正确性检查与性能反馈，优化 Triton-Ascend 算子。  | [README](../../../examples/artifacts/kernel/transpose-copy/README.zh-CN.md) |
| `policy.gym-rsi`                                               | 运行 Gym 训练搜索，并用 Gym 锁定 holdout 门禁冻结候选。 | [README](../../../examples/harness/dsh-gym-gaia/README.md)                  |

Agent、Grid 和 Optuna 都会在搜索前评测初始配置一次。请提供能正常启动的配置，并为基线预留一次 evaluation run。基线评测失败时，实验停止。

`policy.parameter-agent` 按顺序直接调用 `evaluator.inferencebench` 评测每个候选。已确认且完成清理的启动失败记为失败 Measurement，并拒绝该候选；SDK 评测失败、取消、收集不完整或清理状态不明会停止实验。失败基线不能启动搜索。默认的 `selector.inference` 允许 Policy 在全部性能目标达成前保留有改善的候选。输出始终保留当前最优版本的 `candidateRef` 和 `measurementRef`，由 `candidateFeasible` 表示其是否满足配置的约束；即使 `status` 为 `no-feasible-configuration`，这些引用也会保留。

## Loop 组件

| 角色        | 内置组件                                        | 用途                                                                  | 常用场景                                     |
| ----------- | ----------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------- |
| Application | [`application.agentbundle`](#application)       | 管理 Agent Bundle 的文件版本和运行实例。                              | 优化提示词、Skill 和 Agent 代码。            |
| Application | [`application.inference`](#application)         | 管理推理服务的配置版本和运行实例。                                    | 调整批处理、并发等服务参数。                 |
| Application | [`application.kernel`](#application)            | 管理 Triton-Ascend 算子源码版本和评测工作目录。                       | 优化 NPU 算子代码。                          |
| Proposer    | `proposer.agent`                                | 根据优化目标和执行证据调用模型修改文件。                              | 改进提示词、Skill 或代码。                   |
| Debugger / Proposer / Ledger | `debugger.harness-evolve`, `proposer.harness-evolve`, `ledger.harness-evolve` | 诊断训练轨迹，一次交付候选与改动清单，并分别跟踪当前候选和验证最佳候选。 | `policy.harnessEvolve` |
| Proposer    | `proposer.operator`                             | 根据源码分析、评测或性能分析结果生成和修复算子候选。                  | 迭代改进算子实现。                           |
| Proposer    | `proposer.grid`                                 | 按预设取值逐一生成参数组合。                                          | 取值有限、组合较少的参数搜索。               |
| Proposer    | `proposer.optuna`                               | 通过 Optuna 提出参数组合并接收评测反馈。                              | 在有限预算内逐步调优。                       |
| Proposer | `proposer.pareto-evolution` | 通过反馈提案、Pareto 采样和基于血缘的交叉演化提示词模块。 | 根据训练与验证任务的反馈优化提示词。 |
| Evaluator   | `evaluator.agentbench`                          | 运行 Agent 基准任务并保存得分与执行证据。                             | 检验提示词、Skill 或代码修改的效果。         |
| Evaluator   | `evaluator.inferencebench`                      | 对推理服务执行基准测试，测量吞吐量、延迟等指标。                      | 比较不同服务配置的性能。                     |
| Evaluator   | `evaluator.operatorbench`                       | 通过 Evaluator SDK 检查算子正确性、测量耗时，并按需采集性能分析数据。 | 判断算子修改是否正确、是否更快。             |
| Evaluator   | `evaluator.gym`（`mode: evaluate`）             | 向 Gym 发送候选目录、摘要和类型，并记录测量结果。                    | 在 Gym 管理的训练或验证 split 上测量 AgentBundle 候选。 |
| Evaluator   | `evaluator.gym`（`mode: promote`）              | 在 Gym 锁定 holdout 上比较冻结候选与 incumbent。                     | 在搜索结束后执行严格提升的发布门禁。         |
| Selector    | `selector.metric`                               | 按指定指标及约束比较候选。                                            | 依据成功率、吞吐量或延迟等数值选择更优版本。 |
| Selector    | `selector.inference`                            | 先改善约束违反程度，再在目标范围内优化主指标。                        | 优化推理性能，并保留逐步接近延迟目标的有效进展。 |
| Selector    | `selector.artifact`                             | 让模型按评审标准比较匿名展示的报告等交付内容。                        | 用 `select` 提交胜出标签，在最终回复中说明理由。                         |
| Agent 后端  | [`agent.pi`](configuration_zh.md#pi-后端)       | 通过 Pi 执行提案生成、内容评审和经验总结等任务。                      | 使用自选模型服务驱动优化流程。               |
| Agent 后端  | [`agent.codex`](configuration_zh.md#原生-cli-后端) | 通过本机 Codex 执行提案生成、内容评审和经验总结等任务。               | 复用已有的 Codex 登录和配置。                |
| Agent 后端  | [`agent.claudecode`](configuration_zh.md#原生-cli-后端) | 通过本机 Claude Code CLI 执行 Agent 任务。                            | 用原生 Skills 和子 Agent 执行编辑任务。 |
| Agent 后端  | [`agent.dsh`](configuration_zh.md#原生-cli-后端)     | 通过官方 DSH headless CLI 执行优化 Agent 任务。                       | 复用 DSH 原生配置和工具。                    |
| Agent 后端 | [`agent.opencode`](configuration_zh.md#原生-cli-后端) | 通过本机 OpenCode V2 CLI 执行 Agent 任务。 | 用原生模型配置和工具编辑候选文件。 |

`proposer.agent` 默认使用 `evidenceView: execution`。设置 `evidenceView: training` 后，可从 `context/runs/` 读取脱敏轨迹，从 `context/measurements.json` 读取反馈及轨迹路径，从 `context/metrics.json` 读取指标值和单位。`training-summary` 保留反馈和指标，并提供有界执行预览。Memory 和 Reflection 默认使用 `training`，Harness² 显式选择 `execution` 以保持对评判结果盲测。详见 [Evidence](../concepts/architecture_zh.md#evidence)。

`selector.inference` 与 `selector.metric` 使用相同的 `contract.selector-metrics` 接口和配置字段。尚有约束未满足时，只要所有约束的违反程度都不增加，且至少一项减小，就可以接受候选。违反程度完全相同时，主指标必须改善并超过配置的门槛。已满足的约束必须保持满足；全部达标后，在保持达标的前提下优化主指标，不再退回未达标候选。标记 `prerequisite: true` 的约束始终是硬性要求，并在目标值比较前执行。只有完整、可比较且包含所需指标的测量才能用于选择。

`summarizer.operator` 通过 `register_insight` 记录去重后的经验，并从最终回复中读取总结。

## Application

Recipe 可通过 `application.config.verification` 开启契约和 JavaScript 源码检查。DSH Harness 演进示例保护 `HARNESS_CONTRACT.md`，并在候选进入评测前校验声明的 Hook 和 Tool 导出。

Application 根据初始内容创建候选版本，检查并提交修改，并为评测准备和释放运行实例。`application.agentbundle` 管理 Agent Bundle，`application.inference` 管理推理服务配置与实例，`application.kernel` 管理 Triton-Ascend 算子源码与评测工作目录。算子基线中由 `entryFile` 指定的入口文件需要提供可调用的 `kernel_function`，环境与配置见[算子优化示例](../../../examples/artifacts/kernel/transpose-copy/README.zh-CN.md)。

### 修改范围（Target）

这一节配置的是：**优化时允许修改哪些文件、允许哪些操作，以及文件大小和一次提交的上限**。内置 `application.agentbundle`、`application.inference` 和 `application.kernel` 用 Target 文件保存这些规则。

在 Recipe 中通过 `application.config.target.schema` 指定规则文件：

```yaml
# Recipe excerpt
application:
  plugin: application.agentbundle
  config:
    target: { schema: ./target.yaml }
    baseline: { directory: ./baseline }
```

这里的 `baseline` 是初始文件目录，`target.yaml` 定义允许的修改。具体定义与准备方式见快速入门中的 [Baseline](../getting-started_zh.md#baseline) 和 [Target](../getting-started_zh.md#target)。

| 要限制什么         | Target 字段                                                  | 填写方式                                                       |
| ------------------ | ------------------------------------------------------------ | -------------------------------------------------------------- |
| 哪些文件可以改     | `entries[].path`、`entries[].kind`、`entries[].include`      | 指定文件或目录，以及目录内的匹配规则，如只匹配 `*/SKILL.md`。  |
| 允许哪些操作       | `entries[].changes`                                          | 从 `create`、`modify`、`delete` 中选择允许的操作。             |
| 哪些文件必须保护   | `protected`                                                  | 列出禁止修改的文件或路径模式，如 `bundle.yaml`、`agent.yaml`。 |
| 单个文件可以多大   | `entries[].content.maxBytes`                                 | 按字节设置文件大小上限。                                       |
| 一次提交可以改多少 | `constraints.maxChangedFiles`、`constraints.maxChangedBytes` | 分别限制变更文件数和这些文件的内容总大小（字节）。             |

Application 在提交新候选前检查实际文件改动，超出范围、包含未授权操作或超过已配置上限时，会拒绝这次提交。文件大小、变更文件数和总内容大小的上限按需填写，省略时 Target 不设置对应上限。具体规则见[文件修改检查实现](../../../src/plugins/shared/file-application/target.ts)。

## 自进化组件

### Memory

Runtime 在配置的串行边界调用 Memory 插件，校验证据生成的快照，并向后续获授权的绑定提供活动版本。WikiSkill 在训练评测后触发，Harness² 在任务结束后触发。参见 [Memory 使用指南](memory_zh.md)。

### Reflection

Runtime 在配置的边界调用 Reflection 插件，校验授权范围内的资源修改，并为后续调用激活修订。使用 `proposer.agent` 的 Policy 通过 `proposer: '*'` 授权该绑定的本地 `prompt`、`skills` 和 `subagents` 资源。Harness² 分别授权 Invariant 与 Domain Proposer。Operator Search 仅授权两个绑定上的 `promptsDirectory` 和 `promptFile`。Recipe 可设置 `reflection: false` 关闭 Reflection。参见 [Reflection 使用指南](reflection_zh.md)。

### 推理配置候选

远程推理从 `remote.parametersFile`（默认 `tuning.json`）读取一个 JSON 候选。
`policy.parameter-agent` 只编辑 `config.parameterFile`，启动器保持固定。Policy 接收可配置
的 `goal` 与给提案器的 `selection` 说明。启动器可以解释嵌套选项和环境设置，无需
上传引擎源码或构建脚本。

框架保留服务端点参数（`host`、`port`、`served_model_name`、
`data_parallel_rpc_port`），其他引擎选项由启动器与引擎校验。未启用启动校准时，
显存利用率可以调优。质量、精度与上下文长度要求仍写在提示词中，不自动保证准确率。

指标约束支持 `exclusiveMax: true` 表示严格上界。`selector.inference` 在尚未可行时，
可以接受约束违反量减少、其他违反量不增加的候选；可行后用 `minRelativeImprovement`
判断主指标收益。指标名称、阈值与优化方向由 Recipe 配置，selector 不硬编码目标。
失败候选可直接拒绝，不伪造数值；未知或取消状态仍是错误。

推理 Measurement 另附公开环境摘要。使用这两种训练视图的提案器都可以通过
`context/metrics.json` 获取摘要、来源 artifact 引用以及完整指标值和单位。
摘要包含已报告的引擎软件、设备标识、验证状态、SDK/运行时身份和标量负载配置；
不包含凭据、主机名、端点或私有原生配置。缺失信息仍为未知；版本信息不证明候选
选项已生效，仍需运行证据确认。没有该扩展的旧 Measurement 仍可读取，只是不提供环境摘要。
