# 项目开发规范

本文件适用于整个仓库；子目录的 `AGENTS.md` 可补充更具体的约定。

## 项目结构

- `miniprogram/`：微信原生小程序；`web/`：React + TypeScript 网页端。
- `server/`：共用 API、PostgreSQL 迁移和只读 MCP 服务。
- `deploy/`：可提交的部署配置示例，实际 `deploy/.env` 被 Git 忽略。
- `tests/`、`scripts/`、`docs/`：测试、开发发布脚本与中文文档。

## 业务与数据

- 每人每天最多一篇日记，可有多条 Moments，也可只记录 Moments；只能新增今天和昨天的记录，更早的日期不能新增，已有记录可以查看、修改和删除；日记和 Moments 支持最多 9 张图片与拍照，也允许只有图片没有文字；所有数据按登录用户隔离。
- 新用户默认云端保存；尊重用户已有的仅本地选择。离线保留缓存，服务端确认后才标记同步成功。
- 小程序与 Web 同时修改同一条记录时以小程序为准，Web 自动采用较新内容；同端并发仍做版本保护。MCP 仅允许读取当前用户的云端记录。
- AppSecret 仅存服务端；会话和 MCP 密钥不得硬编码或写入 Git、日志、对话。真实配置使用被忽略的本机文件，仓库只保留示例。

## 开发约定

- 开始前检查 Git 状态与相关文档，保留已有和其他任务的改动；修复根因，保持改动聚焦。
- 只在 `eric/` 特性分支开发，新建分支先向用户确认，默认从更新后的 `main` 创建；用户另有指定时按其要求。
- 不直接修改 `main`，通过 PR 合并；按事项拆分提交，普通业务 PR 默认 squash merge。
- 延续现有代码风格，不顺带重构；行为、接口或部署方式变化时同步更新中文文档。
- 数据库变更新增迁移文件，不改写已执行的迁移；测试使用独立数据库。

## 产品与交互原则

- 优先保证简单、简洁和易用，围绕用户当前任务减少步骤、说明和控件；能用合理默认值解决的，不增加设置或确认流程。
- 操作成功后不弹出成功提示（toast、完成弹窗等）：保存、删除、复制、导入导出、切换设置等成功后直接刷新或返回当前页面；只有失败、需要用户确认、同步冲突或需要用户处理时才提示。
- Web AI 助手在服务端配置可用时默认可用，用户直接输入问题即可使用，不增加“同意并开启”、关闭授权或首次启用卡片。
- AI 聊天页不展示记录类型、起止日期等筛选栏；用户直接在问题中描述日期和范围，由助手按需查询本人云端日记与 Moments。只在用户主动提问后调用模型，不因打开页面自动分析或消耗额度。

## 测试方法论

- 按用户行为设计断言，重点保证数据不丢失、不重复、不串号，保存和同步状态真实；数据一致性或账号隔离缺陷应补充回归测试。
- 先运行最小复现和针对性测试，再按影响范围扩大回归；分别验证业务逻辑、真实数据库与 HTTP、原生或浏览器交互、部署后的真实链路。
- 同时覆盖正常、取消、失败、边界、重启恢复和并发场景；同步重点检查断网重试、幂等、版本冲突、删除传播、换号和历史用户升级。
- 交互验收通过真实控件输入和点击；布局同时检查截图与控件几何边界，长文本、弹层及键盘状态按改动影响检查。直接注入页面状态只能证明对应布局。
- 使用独立存储、测试数据库和带标记的虚构记录；结束时清理本次资源并恢复设置。测试替身的范围必须写明，禁止清空真实数据来满足测试前置条件。
- 报告绑定本次代码与环境，说明通过、失败、跳过、未验证项及证据；逻辑或编译通过不等于交互通过，模拟器和模拟身份不能替代真机与真实微信验收。

测试分层、场景矩阵、执行方法与报告模板见 [测试方法论](docs/测试方法论.md)。

## 验证与发布

- 小程序逻辑或页面改动：运行 `npm test`、`npm run check`；交互或布局改动再运行相关模拟器测试，并用 `LAYOUT_DEVICES` 指定一种常用机型运行 `npm run test:layouts`（例如 `LAYOUT_DEVICES='["iPhone 12/13 (Pro)"]' npm run test:layouts`），不必每次覆盖所有机型。
- Web 改动：运行 `npm run test:web`、`npm run build:web`；后端改动：运行 `npm run test:server`。
- 自动化仅清理带测试标记的数据，保留真实记录与原有设置；纯文档改动检查内容、链接和 `git diff --check` 即可。
- 版本保持 `package.json`、`package-lock.json` 与 `miniprogram/version.js` 一致；上传已提交版本使用 `npm run upload:miniprogram -- --no-bump`。
- 发布使用仓库脚本，回执保存在 `artifacts/`；交付时分别说明代码合并、服务端部署、小程序上传及体验版状态。

## 部署约定

### 脚本入口

| 场景 | 入口 | 执行位置与职责 |
| --- | --- | --- |
| 后端打包 | `npm run package:server` → `scripts/package-server.sh` | 本地生成 `artifacts/wanzi-server-v<版本>.tar.gz`，版本取根 `package.json` |
| Web 打包 | `npm run package:web` → `scripts/package-web.sh` | 本地先构建，再生成 `artifacts/wanzi-web-v<版本>.tar.gz`，版本取 `web/package.json` |
| Josie 联合部署 | `scripts/deploy-josie-release.sh` | 目标服务器以 root 执行；备份数据库和配置，发布后端与 Web，更新环境及 Nginx，检查迁移、健康和鉴权边界 |
| 通用后端安装或更新 | `sudo bash server/deploy/install.sh <后端包绝对路径>` | 目标服务器执行；安装后端服务和备份定时器，不包含 Web 发布或联合部署的失败回退 |
| 小程序上传 | `npm run upload:miniprogram -- --no-bump --desc "发布说明"` → `scripts/upload-miniprogram.cjs` | 本机已登录的微信开发者工具执行；检查后上传开发版本，体验版状态另行核对 |
| 真实网页登录联调 | `npm run test:web-login-live -- --check` → `scripts/test-web-login-live.cjs` | 本机从 `deploy/.env` 检查站点配置；去掉 `--check` 才连接真实微信和后端 |
| 独立数据库备份 | `sudo bash server/deploy/backup.sh` | 目标服务器执行；生成 custom 格式备份、检查归档目录并写校验和，恢复演练使用 `npm run test:backup -- <备份文件>` |

联合发布优先复用随仓库分发的 `scripts/deploy-josie-release.sh`。实际站点配置放在被 Git 忽略的 `deploy/.env`，配置示例 `deploy/.env.example` 必须随代码提交；新克隆先复制示例并填写，不把真实配置写回脚本。AppSecret 和数据库密码继续保存在服务器 `/etc/wanzi-diary/server.env`，不复制到部署配置中。

先完成验证和打包，通过 `--check` 做只读的配置与发布包检查；该模式不要求 root，不连接服务器、不写配置或执行迁移，不能替代上线验收。脚本的前四个参数依次为发布版本、后端包、Web 包、Web Nginx 片段，第五个参数可指定部署环境文件；未指定时依次使用 `WANZI_DEPLOY_ENV_FILE` 和脚本所属仓库的 `deploy/.env`。

将脚本、私有配置、两个发布包及 `web/deploy/nginx-location.conf` 上传到服务器发布目录，保护环境文件权限为 `0600`；在该目录执行，文件参数使用服务器上的绝对路径：

```bash
sudo bash ./deploy-josie-release.sh <x.y.z> <后端包绝对路径> <Web包绝对路径> <Web-Nginx片段绝对路径> <部署环境文件绝对路径>
```

脚本根据发布包中的迁移文件核对数据库版本，不硬编码某次发布的迁移清单。成功后在 `/var/backups/wanzi-diary/deploy-<版本>-<时间>/` 保存备份、readiness 和 `deployment.txt`；失败会尝试恢复旧发布链接和配置。数据库迁移和共享 Python 环境中已安装的依赖不自动撤销，回退后仍须验收。配置字段、只读校验和完整流程见 [联合部署](docs/联合部署.md)。

### 运行与验收

- 三端独立发布，使用上述入口；发布包只含运行所需文件，排除测试、源码依赖和私有环境文件。
- 后端代码位于 `/opt/wanzi-diary/releases/`，通过 `current` 软链接切换，由 `wanzi-diary.service` 管理，仅监听 `127.0.0.1:8640`。
- Web 仅部署静态产物到 `/opt/wanzi-diary-web/releases/`，通过 `current` 切换；沿用 `web/deploy/nginx-location.conf`，不额外运行开发服务器或 Node 服务。
- 服务器配置放在 `/etc/wanzi-diary/server.env`，保持 root 所有、权限 `0600`；沿用现有数据库与微信凭据。Web 配置 `WANZI_WEB_ORIGIN`，MCP 配置以 `/wanzi-api/mcp/` 结尾的 HTTPS `WANZI_MCP_URL`；真实主机、域名和密钥不写入公开仓库。
- Nginx 将 `/wanzi-api/` 转发到后端根路径，修改后先执行 `nginx -t` 再 reload，并保留其他站点路由。微信 request 合法域名只填 HTTPS 域名；体验版扫码使用 `WANZI_WECHAT_QR_ENV=trial`，正式发布后再切为 `release`。
- 发布前备份数据库和环境配置并记录旧发布目录；后端启动前应用追加迁移。失败时回退应用及配置，保留已产生的新数据，不通过恢复旧库覆盖新写入；数据库引擎升级单独处理。
- 上线后检查本机 `/health`、公网 `/wanzi-api/v1/ready` 及 `loginConfigured`，再按改动验证真实登录、同步、Web 或 MCP 创建、读取与撤销。代码合并或健康检查成功不能代替端到端验收。

详细步骤见 [云端同步部署](docs/云端同步部署.md)、[Web 开发与部署](docs/web/开发与部署.md)、[默认云端与 MCP](docs/默认云端与MCP.md)。
