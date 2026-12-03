# Antigravity Rings (`agy-rings`)

[中文](#中文) · [English](#english)

Minimal Codex-style dual-ring context & quota plugin for Google Antigravity Desktop — zero dependencies, zero `app.asar` patches, seamlessly matching Antigravity's native UI.

极简风格的 Google Antigravity 桌面端双圆环插件——零依赖、不修改 `app.asar`，自然融入 Antigravity 原生界面。

---

## Preview / 效果预览

<p align="center">
  <img src="assets/composer.png" alt="Dual rings in the Antigravity composer footer" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/context-popover.png" alt="Context window hover card" width="92%" />
      <br />
      <sub>Context Window / 上下文占用</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/quota-popover.png" alt="Model quota hover card" width="92%" />
      <br />
      <sub>5h & Weekly Quotas / 5 小时与每周额度</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="assets/sidebar.png" alt="Sidebar presets and stepless sliders" width="340" />
  <br />
  <sub>Sidebar Presets & Fine-Tuning / 侧栏挡位与无级微调</sub>
</p>

---

## 中文

### 简介
* **双圆环极简指示**：在输入框底栏右侧安静呈现两个原生风格小圆环，分别对应当前对话的上下文占用与模型额度（5 小时 + 每周）。常态保持克制中性灰，仅在预警或告急时变色提醒。
* **原生质感悬停卡片**：鼠标悬停即可查看简洁明了的上下文用量与配额剩余及重置倒计时，排版和字体与 Antigravity 原生界面保持一致。
* **挡位预设与无级微调**：右侧面板提供三套推荐挡位，并支持对任意挡位单独无级微调圆环粗细、灰度与字体粗细，实时生效。

### 安装（Windows）
1. 安装插件到 Antigravity 本地插件目录：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
   ```
2. 为用户快捷方式添加本机调试参数（用于在不修改软件本体的前提下挂载底栏圆环）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\enable-cdp.ps1
   ```
3. **完全退出** Antigravity，再从已更新的快捷方式重新打开，并在 **Plugins / Customizations** 中启用 **Antigravity Rings**。

### 卸载与还原
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -UndoCdp
```
重启 Antigravity 即可恢复原样。

### 安全与隐私
* 纯本地只读读取本机对话数据与配额接口，零外部网络请求，不上传任何信息。
* `--remote-debugging-port=0` 仅监听本机回环地址（`127.0.0.1`），建议仅在个人信任设备上使用。

---

## English

### Overview
* **Minimal Dual Rings**: Adds two understated, native-styled rings to the right side of the composer footer — one for live conversation context usage and one split ring for 5-hour / weekly remaining quotas. Stays monochrome gray during normal use and gently shifts color only when running low or high.
* **Native Hover Cards**: Hover either ring for a clean, native-styled summary of context usage or remaining model quotas with reset countdowns.
* **Presets & Stepless Tuning**: Open the **Antigravity Rings** side panel to switch between three curated presets or fine-tune ring stroke, gray shade, and font weight per preset in real time.

### Installation (Windows)
1. Install the plugin into Antigravity's local plugins directory:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
   ```
2. Add the local debugging flag to your user shortcuts (enables mounting the footer rings without patching `app.asar`):
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\enable-cdp.ps1
   ```
3. **Quit Antigravity completely**, relaunch from the updated shortcut, and enable **Antigravity Rings** under **Plugins / Customizations**.

### Uninstall
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -UndoCdp
```
Restart Antigravity to restore the original interface.

### Privacy & Security
* 100% local and read-only — reads only local conversation telemetry and loopback quota endpoints with zero external requests.
* `--remote-debugging-port=0` binds strictly to `127.0.0.1`; recommended for personal, trusted machines only.

---

## Tests / 测试

```powershell
node --test test/core.test.mjs
```

## License

[MIT](./LICENSE)
