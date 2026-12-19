# 墨阅 · 标注版（Windows 桌面版）

本地优先的 EPUB / MOBI / PDF 阅读器，支持多色标注、文字笔记、整本书书评与分享长图，以及 **EPUB/MOBI 左右翻页模式下的鼠标滚轮翻页**。

![桌面阅读界面](screenshots/desktop-reader.png)

## 安装包

安装包和源码包发布在 GitHub Releases：

https://github.com/Samalkene/moyue-reader/releases

最新版本：`v1.1.0`。仓库中不提交 `dist/` 下的安装包；从 Releases 下载即可。

更新内容见 [CHANGELOG.md](CHANGELOG.md)。

- 适用于 Windows 10 / 11 **64 位**
- 按用户安装，**不需要管理员权限**
- 约 92 MB，安装后约 300 MB
- 不联网、不上传书籍；所有解析和笔记都在本机完成
- 安装包未做代码签名，首次运行 Windows 可能提示「未知发布者 / Windows 已保护你的电脑」。点击「更多信息 → 仍要运行」即可

## 文件关联

安装程序会注册以下文件类型：

| 扩展名 | 类型 |
| --- | --- |
| `.epub` | EPUB 电子书 |
| `.mobi` | MOBI 电子书 |
| `.azw` | AZW 电子书 |
| `.azw3` | AZW3 电子书 |
| `.pdf` | PDF 文档 |

安装后：

- 右键文件 →「打开方式」会出现「墨阅」
- 双击文件时，Windows 可能询问用哪个程序打开；选择「墨阅」并勾选「始终使用此应用」即可设为默认
- 也可以打开 Windows「设置 → 应用 → 默认应用」，按文件类型选择「墨阅」

Windows 10/11 会保护用户已有的默认应用选择，安装程序不会静默替换你当前的 PDF 阅读器（例如 Edge/Adobe）。如果某个文件类型原本没有默认程序，安装器注册后可能直接由墨阅打开；如果已有默认程序，请按上面的方式手动切换。

应用内「关于墨阅」里也有「默认应用设置」按钮，可直接打开 Windows 的默认应用页面。

## 鼠标滚轮翻页

- 在 **EPUB / MOBI 的左右翻页模式**中，鼠标滚轮向下翻到下一页，向上回到上一页。
- 默认开启，可在阅读界面的 **设置 → 鼠标滚轮翻页** 中关闭。
- 上下滚动模式仍保持正常滚动；PDF 保持连续滚动，不强制整页跳转。

## 数据保存在哪里

桌面版使用自己的本地数据目录：

```text
%APPDATA%\MoyueReader
```

书架、阅读进度、标注和笔记都保存在这里。

**重要：桌面版和原来的浏览器版不是同一份存储。** 浏览器版里已有的书架和笔记不会自动出现在桌面版中。迁移方式：

1. 在浏览器版打开「标注与笔记」抽屉，逐本导出 JSON；
2. 在桌面版打开同一本书，使用「导入」恢复标注和笔记；
3. 原书文件需要重新添加到桌面版书架（桌面版会记住文件路径，之后可直接从书架打开）。

如果只是把安装包发给新用户，对方从空书架开始即可。

## 卸载

Windows「设置 → 应用 → 已安装的应用」中找到「墨阅」卸载，或运行安装目录里的 `Uninstall 墨阅.exe`。卸载程序会随安装包一起安装。

卸载时会弹出询问：

> 是否同时删除墨阅的书架、阅读进度、标注、笔记和缓存？

- 选择「是」：删除 `%APPDATA%\MoyueReader`，包括书架索引、阅读进度、标注、笔记和缓存
- 选择「否」：保留这些数据，重新安装后仍可继续使用

静默卸载（`/S`）默认保留数据；如果需要同时删除，可运行：

```text
Uninstall 墨阅.exe /S --delete-app-data
```

卸载程序会删除：

- 安装目录和卸载程序自身
- 开始菜单/桌面快捷方式
- 应用注册的 ProgID、`OpenWithProgids` 和扩展名默认值
- 应用级注册表项：`RegisteredApplications`、`Software\MoyueReader`、`Applications\墨阅.exe`

但**不会自动恢复安装前的默认应用**。Windows 没有可靠的接口让卸载程序还原用户此前的默认程序选择；如果卸载前把墨阅设为了 `.pdf` 等的默认程序，卸载后 Windows 可能提示你重新选择打开方式，请在系统设置里选回原来的程序。

应用没有单独的业务日志文件；缓存、崩溃报告等都在 `%APPDATA%\MoyueReader` 里，会随该目录一起删除。Windows 资源管理器的“最近使用”打开方式列表可能存在缓存，如果卸载后仍短暂看到墨阅名称，重启资源管理器或重新选择一次打开方式即可刷新。

## 从源码构建

需要 Node.js 和 pnpm，以及一个已解压的 Electron 38 x64 运行时（放在 `build/electron`）。如果还没有运行时，可以先执行：

```powershell
powershell -ExecutionPolicy Bypass -File tools\fetch-electron.ps1
```

当前构建机使用本地缓存，具体命令：

```powershell
# 安装构建依赖（仅 electron-builder）
pnpm install

# 构建 NSIS 安装包
pnpm exec electron-builder --win nsis --x64
```

`package.json` 的 `build` 字段包含：

- `fileAssociations`：五种文件类型
- `nsis.perMachine: false`：按用户安装
- `win.requestedExecutionLevel: "asInvoker"`：不请求管理员权限
- `electronDist`：指向本地 Electron 运行时

## 已知限制

- 仅提供 Windows x64 安装包
- 未做代码签名，公开分发时建议购买 Authenticode 代码签名证书，或上架 Microsoft Store
- 没有自动更新功能
- 固定版式 EPUB 的标注能力与浏览器版一致，受原书版式限制
- 安装包不包含任何书籍、笔记或第三方字体；第三方组件许可见 `app/THIRD-PARTY-NOTICES.md`

## 目录

```text
app/                 网页阅读器（随安装包分发）
electron/main.js     桌面主进程：协议、单实例、文件打开、文件关联
electron/preload.js  安全的渲染进程桥接
build/icon.ico       应用图标
screenshots/         桌面版截图
dist/                安装包与解包产物
package.json         Electron / electron-builder 配置
```

## 许可

项目代码以 MIT 许可发布。第三方依赖与许可见 [app/THIRD-PARTY-NOTICES.md](app/THIRD-PARTY-NOTICES.md)。
