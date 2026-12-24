# Web 写作端

在仓库根目录安装依赖，运行 `npm run setup:local` 生成本机配置，再运行 `npm run dev:web`。本目录也提供独立 `dev`、`test`、`build`、`preview` 命令，通过 npm workspace 执行。

源代码职责：`domain.ts` 为记录规则；`repository.ts` 为按账号隔离的 IndexedDB 事务；`store.ts` 为正式记录、草稿、幂等队列和版本核对；`api.ts` 为同源 Cookie/CSRF 请求；`App.tsx` 为页面与编辑交互；`styles.css` 为墨绿纸页主题及响应式样式。

构建生成的 `dist/` 是静态页面，不需要常驻 Node 服务。离线外壳仅缓存静态资源，不缓存登录、搜索、正文或任何 API 响应。详情见 [开发与部署](../docs/web/开发与部署.md)。
