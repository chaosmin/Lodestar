# Lodestar（极星）

一个只为某个网址服务的桌面浏览器，支持 Windows 和 macOS。

- 第一次打开时输入网址，之后每次打开都直接进入该网址。
- 界面只显示网页本身；打开第二个标签页后才显示标签栏。
- 网址保存在应用同级目录的 `site-config.json`。
  - macOS：与 `Lodestar.app` 同一文件夹
  - Windows：与 `.exe` 同一文件夹
- 退出应用并删除该文件即可重置，登录状态也会一并重置。
- 把应用复制到不同文件夹，就可以分别对应不同网址，登录状态互不影响。

## 下载

在 [Releases](https://github.com/chaosmin/Lodestar/releases/latest) 下载：

| 平台 | 文件 |
| --- | --- |
| macOS（Apple 芯片） | `Lodestar-<版本>-mac-arm64.zip` |
| macOS（Intel） | `Lodestar-<版本>-mac-x64.zip` |
| Windows x64 | `Lodestar-<版本>-win-x64.exe`（单文件，免安装） |

## 快捷键

macOS 使用 `Cmd`，Windows 使用 `Ctrl`。

| 操作 | 快捷键 |
| --- | --- |
| 新建 / 关闭标签页 | `T` / `W` |
| 重新打开关闭的标签页 | `Shift+T` |
| 切换标签页 | `Ctrl+Tab`、`Ctrl+Shift+Tab`、`1`–`9` |
| 重新加载 / 强制重新加载 | `R`（或 `F5`）/ `Shift+R` |
| 后退 / 前进 | macOS：`[` / `]`；Windows：`Alt+←` / `Alt+→` |
| 主页 | `Shift+H` |
| 放大 / 缩小 / 实际大小 | `+` / `-` / `0` |

## 首次打开的系统提示

安装包没有购买开发者证书签名：

- macOS：先把应用移动到目标文件夹。如果系统阻止打开，到“系统设置 → 隐私与安全性”点击“仍要打开”。
- Windows：SmartScreen 提示时，点击“更多信息 → 仍要运行”。

应用所在的文件夹必须可写，否则无法保存网址。

## 开发

```bash
npm install
npx install-electron   # 下载 Electron 运行时
npm start
npm test
npm run dist           # 产物在 dist/，也可用 dist:mac 或 dist:win
```

## 发布

推送与 `package.json` 版本一致的标签，GitHub Actions 会测试、打包并创建 Release：

```bash
npm version patch      # 更新版本号，提交并打标签
git push --follow-tags
```
