---
vsr: 1
kind: plan
id: magpie-plugin-center
title: magpie 插件中心与跨语言边界
repo: magpie
created: 2026-12-14
---

# magpie 插件中心与跨语言边界

> 仓库 yetone/magpie（Go + JavaScript），锚定 HEAD 6a9b0c26。所有路径相对仓库根目录。
> 这条路线只回答一件事：**magpie 里「插件」和「跨语言」到底有几层，每一层谁在跑、谁在管、失败会怎样。**
> 先把地图立住，后面三篇（Go 包、运行时、一次请求）都挂在这张地图上。

## 1. 先把「插件」这个词拆开

@file plugins/all/all.go 1-20
@file internal/pluginrt/pluginrt.go 1-20
@file internal/plugin/store.go 1-17
@note magpie 的「插件」是两套完全不同的东西：内置插件（编译进同一个二进制，plugins/ 下的 Go 包，plugins.yml 开关）和社区插件（OpenCode 的 npm 包，Bun 子进程里跑）。两套代码没有共用接口，唯一的交汇点是内置插件 plugins/middleware 把社区插件的 JS 中间件接进网关。
@learn 同一个词在一个项目里可以指两套机制；先分清「编译进本体的功能开关」和「外部可下载的第三方代码」，再读代码。
@habit 读任何项目先做术语表：这个词在文档里指哪一层。

## 2. 内置插件：注册表长什么样

@file internal/pluginrt/pluginrt.go 27-33
@file internal/pluginrt/pluginrt.go 35-85
@file internal/pluginrt/pluginrt.go 88-102
@file internal/pluginrt/pluginrt.go 138-162
@note Manifest 是一个内置插件的全部契约：ID、API 范围（caret，宿主是 1.0）、Requires/Provides（服务）、Essential、InUse、Apply、Parts、Client、Settings。注册靠 init 里的 pluginrt.Register；重复 ID 直接 panic。只有 main.go 通过 plugins/all 导入全部插件，所以核心代码和核心测试可以在一个插件都没有的情况下编译运行。
@learn 「数据声明 + init 自注册」把功能注册收敛到一处；Manifest 的字段就是插件能力的全部清单。
@habit 读注册表先读字段注释，字段名往往就是系统能力表。

## 3. 内置插件：生命周期先关后开

@file internal/pluginrt/pluginrt.go 205-219
@file internal/pluginrt/pluginrt.go 221-316
@file internal/pluginrt/pluginrt.go 318-342
@file internal/pluginrt/pluginrt.go 344-364
@note Reconcile 分两段：先把「不再要的 + 依赖了某个将关服务」的传递闭包算出来，按 apply 顺序倒序 dispose；再反复扫描 apply，直到没有新的能起来。状态五种：off/pending/active/failed/disposed。Apply panic 只失败自己，已注册的东西全部回滚。
@learn 生命周期按依赖「先关后开」：关时倒序撤服务，开时反复扫描直到稳定；单插件失败必须隔离。
@habit 看到启动/关闭逻辑，先找顺序保证与失败隔离，而不是只看 happy path。

## 4. 内置插件：开关文件与四层合成

@file internal/pluginrt/config.go 24-50
@file internal/pluginrt/config.go 126-196
@file internal/pluginrt/config.go 197-218
@file internal/pluginrt/config.go 334-362
@note plugins.yml 只有三样：preset（all/essentials）、settled（升到哪一版默认值）、plugins（用户改过的行）。Compose 逐字段叠四层：default → preset → user → in use（InUse>0 强制开）。Settle 给新装用户写 all；用户手改的非法值被 Schema 挡掉但文件不删。
@learn 配置分层合成并记住每个值的来源，才能既尊重用户又自动兜底。
@habit 读配置先找「优先级」和「非法值怎么办」。

## 5. 社区插件：一个 Bun 子进程 + 一条 JSON 行协议

@file internal/plugin/store.go 1-17
@file internal/plugin/host.js 1-27
@file internal/plugin/host.go 1266-1318
@file internal/plugin/host.go 1319-1400
@note 社区插件是 OpenCode 的 npm 包。Go 侧 internal/plugin 负责安装、起停、配额、持久化；Bun 侧 host.js 负责 import 插件、发请求、切帧。协议是一行一个 JSON：{id, method, params} 请求，{id, result}/{id, error} 回复；fetch 先发 head，再若干 base64 chunk，最后 result:null；abort 取消，credit 归还读者已读的额度。
@learn 跨语言子进程要先把「协议、取消、流控、上限」写进协议，而不是事后补。
@habit 看到 exec.Cmd 起子进程，先找两端的协议定义和谁负责收尸。

## 6. 社区插件：能力面与它不能做的事

@file internal/plugin/host.js 1783-1860
@file internal/plugin/host.js 2119-2161
@file internal/plugin/host.js 2164-2210
@file internal/plugin/page.go 20-56
@note 装载并行、单个插件失败不拖垮 host；auths 决定同一个 provider id 由哪个插件签入（第三方包永远不能从 @magpie-community 包手里抢走，除非用户在 prefer 里指定）；config/auth/provider/tool/search/chat.headers 是插件能挂的钩子；package.json 的 magpie.page 变成一个沙箱 iframe（sandbox allow-scripts + 随机 token + CSP）。
@learn 第三方代码的接入点要逐项设边界：谁能改请求、谁不能；页面只能读声明过的权限。
@habit 读第三方代码的接入点，先列「它能改什么、不能改什么」。

## 7. 第三种执行面：moejs，进程内的纯 Go 引擎

@file internal/jsmod/jsmod.go 1-56
@file internal/middleware/middleware.go 1-20
@file internal/agentplug/agentplug.go 1-20
@file internal/coderun/script.go 1-30
@note 热路径上的 JS 不跑 Bun，跑 moejs：一个纯 Go 的 JavaScript 引擎，编进 magpie 自己的进程。它有三个调用面：网关中间件（每个流式事件约一微秒，一次回复几千个事件，往返 Bun 太贵）、agent 插件（每个 agent 一个长期运行时）、run_code 与浏览器脚本（另起 helper 进程，可被整体杀掉）。
@learn 同一个引擎可以有两种进程模型：进程内快但杀不掉，子进程慢一点但能整体回收；选哪种看这段代码值不值得信任。
@habit 看到「为什么不用 X」，先找延迟/隔离的算术，而不是听结论。

## 8. moejs 的编译入口与运行时形状

@file internal/jsmod/jsmod.go 20-56
@file internal/middleware/middleware.go 263-291
@file internal/middleware/middleware.go 306-335
@file internal/coderun/script.go 111-140
@note 插件源码先被 moejs.Compile 编成 *moejs.Module，再用 moejs.Link 把 import 链起来——只接受 ./ 与 ../，且必须落在插件目录内，因为运行时没有 node_modules。执行时装进 *moejs.Runtime；裸运行时没有定时器、没有 fetch、没有 Node API，能力全靠宿主 SetGlobal。超时靠 Interrupt，而 Interrupt 与下一次调用之间不能串味，这是 disarm 那段时序存在的理由。
@learn 把依赖解析从运行时挪到发布时（要求插件自己打包），换来运行时不需要文件系统与网络。
@habit 读引擎封装，先看它给宿主留了哪些「必须自己补」的能力。

## 9. UI 侧：两套插件页面

@file internal/gui/assets/kernel.js 1-14
@file internal/gui/assets/kernel.js 15-38
@file internal/gui/assets/kernel.js 62-110
@file internal/gui/pluginpage.go 247-266
@note 内置插件的页面走 kernel.js：magpie.plugin(id, setup) 注册，slots.add("page", …) 把页面插进 index.html 的模板位置，hook 抛错只坏自己那一页（错误边界 + Try again）。社区插件的页面走 iframe：sandbox="allow-scripts"、opaque origin、每次运行一个 token、CSP 只放行它自己的文件。
@learn 同一个窗口里可以有两套完全不同的隔离级别：同作用域（可信、共享全局）与 iframe（不可信、opaque origin）。
@habit 看到「UI 插件」，先问它和主页面是不是同一个 JS 作用域。

## 10. 一张表记住四条边界

@file internal/pluginrt/pluginrt.go 91-101
@file internal/plugin/host.go 170-240
@file internal/middleware/middleware.go 58-65
@file internal/plugin/page.go 98-106
@note 四条边界：内置插件是编译期边界（同一进程、同一地址空间，靠接口与测试守）；社区插件是进程边界（子进程 + 进程树 + 协议配额）；moejs 是语言边界（同进程、但只有一个受控的 JS 全局）；插件页面是浏览器边界（opaque origin + CSP）。没有一条是操作系统级沙箱。
@learn 隔离有很多层，成本与强度成正比；先看项目实际需要哪一层。
@habit 读「沙箱」相关代码，先 grep 具体机制名（seccomp/AppContainer/sandbox），再看文档怎么说。

## 11. 怎么验证

@file internal/pluginrt/pluginrt_test.go 94-142
@file docs/subsystems/plugin-runtime.md 1-14
@file docs/subsystems/gateway-middleware.md 1-5
@file docs/subsystems/provider-plugins.md 1-14
@note 三条权威文档分别对应内置插件、网关中间件、社区插件；TestPluginsImportOnlyCore 用 AST 扫描守住「核心不 import 插件、插件不互相 import、plugins/all 收齐所有插件」。读完用这三份文档 + 这一个测试当验收。
@learn 用测试和权威文档当验收，比凭记忆复述可靠。
@habit 读完一个子系统，去它的测试里找作者认为最重要的不变量。
