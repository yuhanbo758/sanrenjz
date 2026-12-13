# 三人聚智

三人聚智 —— 集快捷启动、实用工具、AI 助手、Python 程序管理与自动化工作流于一体的桌面效率平台。

重点打通 Python 程序、AI 能力与效率插件。通用可视化工作流编辑器仍在规划中。以原效率工具为主框架，保留全局搜索、超级面板、窗口管理、插件存储和程序小店，增加独立的 Python 管理模块。

当前配置版本为 **0.2.5**，公开仓库为 [yuhanbo758/sanrenjz](https://github.com/yuhanbo758/sanrenjz)，正式版安装包入口为 [GitHub Releases](https://github.com/yuhanbo758/sanrenjz/releases)。只有对应的多平台构建及检查全部通过才会发布。两个来源项目保持独立；仓库修复是否包含在已发布包中，以 Release 来源提交为准。

## 使用

- 默认进入“效率工具”；切换“py程序”后，共用搜索框会保留查询词。全局快捷搜索可以找到两种插件。
- 点击“打开插件”，添加单个 Python 文件、Python 插件文件夹、效率插件文件夹或 ZIP。导入不会自动运行。
- Python 默认未配置，安装包不含 Python。到“设置 → Python 环境”添加解释器、检查本机环境或一键安装。
- 自选解释器支持 Python 3.9 及以上。Windows x64 一键安装使用官方 PythonCore 3.14.10 完整运行时，安装在应用目录的 `runtime/python`，不修改系统 PATH。
- 用户选择的解释器不兼容某个插件时，需要选择该插件支持的解释器；不会静默更换。缺少依赖时先列出安装计划，经确认后安装到所选环境。
- “设置 → 插件管理”统一管理效率工具和 Python 插件，可按类型筛选；显示与自启动独立保存，隐藏后仍可在管理列表恢复。勾选自启动在下次启动主程序时生效。
- Python 环境页按当前解释器、环境获取、候选和诊断分组；候选标记当前使用，检查/安装有进度和取消反馈。常规设置支持 Python 插件配置目录的更改、打开和恢复默认，独立即时保存。
- 插件和环境页的操作即时生效，点击“完成”退出；常规偏好和快捷键点击“保存设置”生效。切换设置页保留尚未保存的输入。
- 主界面可用插件名和清单中的功能指令筛选卡片，支持中文拼音、首字母和空格分词。
- 快捷搜索支持插件名和命令的全拼、首字母、中英文拆词、常用说法和简单英文纠错，例如输入 tpys、合并PDF 或语音转文字。先比较不同查询词的覆盖数量，覆盖相同再按插件、命令、片段的顺序排列。已知等价命令合并显示。
- 在快捷搜索中点星号收藏插件或命令，右键结果或按 Ctrl+K（macOS 也可用 ⌘K）设置别名、清除记录或关闭记录。空搜索展示收藏和最近成功使用的条目。同等相关时常用项优先。最多保存 50 个最近使用的插件和命令，关闭记录并保存会清除使用统计，保留收藏和别名。搜索词和文本片段不写入使用记录。
- 插件市场支持按安装状态、可更新、收费方式和关键词组合筛选，更新由用户逐项触发。
- 日志可以从 Python 卡片或环境设置打开。分享日志前检查程序自身输出是否包含个人信息。
- 顶部“日志”在两类页面常显，统一查看效率插件和 Python 程序的当前会话日志，支持类型与插件筛选、实时追加、刷新和导出当前筛选。
- “设置 → 数据导入”支持从旧效率工具和 Python 程序管理导入插件、配置及插件偏好，可自动检测或手动选择旧版目录。先备份、只补缺少项，保留现有配置并列出冲突；不迁移登录状态、全局快捷键或旧自启动设置，也不复制整套 Python 环境。
- 头像菜单中的“检查更新”只检查本项目的正式 Release，按系统和架构选择安装包，下载及打开安装前均校验大小与 SHA256；检查不会自动下载或安装。Windows 显式启动安装；macOS 点击“安装并重启”后校验、准备并自动替换应用，安装目录须可写，用户数据保持独立；Linux 定位 AppImage，由用户完成替换。0.1.11 及更早版本首次升级到 0.1.12 仍需手动安装一次，后续才能使用新流程。
- 程序小店与主界面共用内置商店会话，支持 HttpOnly Cookie 登录；两类会员独立查询。服务暂时不可用时显示待确认并支持刷新，避免将网络故障当成退出登录。

快捷键录入支持直接点击 `Alt+Space` 预设；保存时检查组合键占用，失败保留原设置。Windows 启动器会设置当前控制台 UTF-8。

## 本地开发与打包

```powershell
npm ci --ignore-scripts
node node_modules/electron/install.js
npx --no-install electron-builder install-app-deps
npm start
npm run test:merge
npm run audit:privacy
npm run audit:public
npm run build-win
```

本地安装包输出在 `dist/public-package-时间戳/`。所有 electron-builder 调用均强制使用 `--publish never`，本地构建不会推送 Git 或上传 Release。

GitHub Actions 配置为推送 `main` 或手动运行时构建 Windows x64、macOS Intel x64、macOS Apple Silicon arm64 和 Linux x64。四个目标的构建、隐私审计及原生隔离运行检查全部通过后，独立发布任务才会按版本通道创建 Release，稳定版本正常发布并设为 Latest，上传 7 个安装包、SHA256 清单和来源清单。版本由维护者手动更新，不自动递增，不覆盖已有公开标签或资产，也不启用旧产品更新通道；详情见 [GitHub 自动打包](docs/GitHub自动打包.md)。

自 `0.2.0` 起，版本按 `0.2.0 → 0.2.1`、`0.2.9 → 0.3.0` 递增，末位只使用 0～9。`npm run version:next` 只预览下一版本，发布获授权后使用 `npm run version:bump` 同步两个版本文件；Actions 校验版本一致性，不自动修改版本。

Windows 提供 NSIS EXE；两种 macOS 架构分别提供 DMG 和 ZIP；Linux 提供 AppImage 和 tar.gz。当前包没有 Windows 正式代码签名，macOS 仅采用 ad-hoc 签名、未经 Developer ID 签名及 Apple 公证。构建结果以对应 Actions 运行和 Release 来源提交为准，不代表安装升级、Gatekeeper 或真实设备权限已完成验收。

扫描命令、精确误报复核及原始报告保护规则见 [隐私保护](docs/隐私保护.md)。

默认包只包含 `config/public-plugins.json` 允许的 40 个效率插件和 4 个 Python 插件。私有插件、真实配置、日志、迁移备份及可下载运行时排除 Git 和默认包。

明确选择私有插件制作个人包：

```powershell
npm run build:personal -- --win --include tools:插件目录名,python:插件目录名
```

只允许 `config/private-plugins.json` 已登记的目录；个人包不上传。不要把公开包和个人包混用。

macOS/Linux 保留手动解释器支持，不提供一键安装 Python。四目标会在对应架构 runner 上检查实际打包程序；目标设备安装、升级与平台权限仍需独立验证。

## 数据与兼容

- 主设置位于系统应用数据目录下的 `sanrenjz/settings.json`，与旧应用隔离。
- 效率插件开发目录 `app/software`，Python 插件开发目录 `app/python-software`；Windows 安装态继续使用安装目录下的 `plugins` 和 `python-plugins`，macOS/Linux 使用新应用用户数据目录下的同名目录，避免修改应用签名内容或 AppImage 只读挂载。
- 效率插件数据默认在用户数据目录的 `plugin-data`；Python 配置默认在 `python-plugin-configs`，也可选择其他独立目录。
- 保留 `plugin.json`、Python `settings.json`、旧 Python 配置环境变量及 `.enc` 格式。标准 Windows VBS 启动器读取新应用所选环境；自定义启动器不会被静默覆盖，迁移报告会明确提示。
- Windows NSIS 升级保留两类插件、.runtime、旧配置目录和按需安装的 Python；成功恢复资料并提交后，独立清理整个固定备份目录。安装失败保留恢复材料；清理未完成会提示保留位置并允许重试，不回滚或阻塞已完成的安装。macOS 继续使用独立的 DMG 校验与应用替换流程。

来源记录在本地 `docs/merge-baseline.json`；架构说明见 [合并架构](docs/合并架构.md)，验证证据见 [验收报告](docs/验收报告.md)。

0.1.1 快捷键及日志修复细节见 [修复验证](docs/修复验证-0.1.1.md)。

0.1.2 将 Python 插件整合到“设置 → 插件管理”，支持按类型筛选、显示、自启动、日志和移除；验证见 [插件管理整合](docs/修复验证-0.1.2.md)。

0.1.3 优化设置界面、Python 环境反馈和配置目录管理，并修复快捷搜索多词排序；验证见 [更新记录](docs/更新验证-0.1.3.md)。

0.1.4 全面回归并修复 Python 流式日志、启动失败传递、中文输入法搜索及设置并发保存问题；验证见 [全面回归记录](docs/全面回归-0.1.4.md)。

0.1.5 压缩顶部两行导航，在“Python 环境”左侧增加“日志”快捷入口；验证见 [导航优化记录](docs/导航优化-0.1.5.md)。

0.1.6 将日志入口扩展到效率工具页面，并统一两类日志采集、筛选和导出；验证见 [统一日志记录](docs/统一日志-0.1.6.md)。

0.1.8 增加独立正式版更新检查、HttpOnly Cookie 登录同步，以及“设置 → 数据导入”；实现及本地修复边界见 [修复记录](docs/更新登录与数据导入修复-2026-11-05.md)，发布范围见 [0.1.8 发布说明](docs/发布说明-0.1.8.md)。

0.1.9 修复默认头像资源与重启后的显示，支持在客户端选择本机头像、恢复程序 logo；完善旧插件程序识别和导入，支持用户自行安装的非开源插件。数据和图片仅留在用户本机，公开安装包继续排除私有插件及 Python 运行时，详见 [0.1.9 发布说明](docs/发布说明-0.1.9.md)。

0.1.12 增加 macOS“安装并重启”，保留失败恢复材料并确认新版宿主启动，详见 [Mac 一键更新](docs/macos-one-click-update-20261110.md)。

0.2.0 修复 Windows 安装中断后被旧备份阻挡的问题，确认安装后才备份并独立归档旧恢复材料；Windows NSIS 与 Mac DMG/ZIP 分别验收，详见 [0.2.0 发布说明](docs/发布说明-0.2.0.md)。

0.2.1 修复插件 .runtime 深层文件在备份后超过 Windows Shell 路径限制而复制失败的问题，备份、恢复和清理均支持长路径，详见 [0.2.1 发布说明](docs/发布说明-0.2.1.md)。

0.2.2 将 Windows 覆盖升级改为固定目录事务，旧卸载器不再遍历用户深层目录；重试复用原事务，取消或失败恢复旧程序及安装记录，历史备份集中收纳，详见 [0.2.2 发布说明](docs/发布说明-0.2.2.md)。

0.2.3 在 Windows 资料恢复成功后独立核验并清理整个固定备份目录，失败或发现历史独有、冲突资料时保留材料；清理警告不回滚或阻塞已完成安装。Mac 更新流程继续独立维护，详见 [0.2.3 发布说明](docs/发布说明-0.2.3.md)。

<!-- sanrenjz-promotion:start -->

## 👨‍💻 作者信息

**余汉波** - 编程爱好者-量化交易和效率工具开发

- **GitHub**: [@yuhanbo758](https://github.com/yuhanbo758)

- **Email**: yuhanbo@sanrenjz.com

- **Website**: [三人聚智](https://www.sanrenjz.com)

## 🌐 相关链接

- 🏠 [项目主页](https://www.sanrenjz.com)

- 📚 [在线文档](https://docs.sanrenjz.com)（财经、代码和库文档等）

- 🛒 [插件商店](https://shop.sanrenjz.com)（个人开发的所有程序，包括开源和不开源）


## 联系我们

[联系我们 - 三人聚智-余汉波](https://www.sanrenjz.com/contact_us/)

三人聚智：[sanrenjz - 三人聚智-余汉波](https://www.sanrenjz.com/sanrenjz/)

![三码合一](https://gdsx.sanrenjz.com/image/sanrenjz_yuhanbolh_yuhanbo758.png?imageSlim&t=1ab9b82c-e220-8022-beff-e265a194292a)

![余汉波打赏码](https://gdsx.sanrenjz.com/image/%E6%89%93%E8%B5%8F%E7%A0%81%E5%90%88%E4%B8%80.png?imageSlim)

## 🙏 致谢

感谢所有为本项目贡献代码和想法的开发者们！

---
**⭐ 如果这个项目对您有帮助，请给它一个 Star！**

<!-- sanrenjz-promotion:end -->
