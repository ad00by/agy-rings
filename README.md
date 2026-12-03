# Antigravity Rings (`agy-rings`)

极简风格的 Google Antigravity 桌面端双圆环插件：零第三方依赖、不修改软件安装文件（零 `app.asar` 补丁），在输入框底栏右侧（权限按钮左侧）仅呈现两个克制的 Codex 极简灰圆环，与 Antigravity 原生深浅色主题、字体和 `View Usage` 卡片无缝融合。

## 功能

1. **左环 · 上下文消耗圆环（Context window）**
   - 按当前对话**已消耗比例**从 12 点钟方向顺时针填充：已消耗 `< 50%` 保持 Codex 极简灰，**≥ 50%** 变为琥珀黄 `#D4940A`，**≥ 80%** 变为低额红 `#D94B4B`。
   - 悬停弹出无标题、无横条的极简两行卡片（`Context window` / `278K / 512K`，右侧 `54% used` + 与底栏同色的圆环），字体与版式和右环卡片完全一致。
2. **右环 · 5 小时 / 每周额度分段圆环（Quota）**
   - 采用上短下长（`110°` 上半弧 5 小时 + `180°` 下半弧每周 + 左右各 `35°` 断开 + 中心小菱形）的极简结构；**满弧代表 100% 剩余**，随使用从右向左消耗变空。
   - **底栏变色**：剩余 `> 50%` 保持 Codex 极简灰，`21% ~ 50%` 变为琥珀黄 `#D4940A`，`≤ 20%` 变为低额红 `#D94B4B`（上下两段弧独立判断）。
   - **整环悬停**：完整复刻 Antigravity 原生 `View Usage` 卡片（`Gemini Models` / `Weekly limit` / `5h limit` / `Resets in ...` / `XX% left` + 绿 `#63984F` / 黄 `#D4940A` / 红 `#D94B4B` 原生圆环）。
3. **推荐挡位与无级微调（侧栏面板）**
   - 在右侧面板打开 **Antigravity Rings**，可一键切换 **极轻 / 原生（推荐，对齐 Antigravity 原生圆环粗细）/ 加粗** 3 套挡位。
   - 支持对任意选中挡位独立进行 3 项**无级调节**（实时同步到底栏生效，各挡位互不覆盖，支持单挡位恢复默认）：
     - 圆环粗细（`1.00 ~ 2.80 px`）
     - 灰色深浅（`15% ~ 75%`）
     - 卡片字体粗细（`300 ~ 600`）

## 安装（Windows）

1. 将插件复制到 Antigravity 本地插件目录：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
   ```
2. 为 Antigravity 用户快捷方式添加本机调试端口参数（用于不改本体地在输入框底栏挂载双圆环）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\enable-cdp.ps1
   ```
3. **完全退出** Antigravity，再从已更新的快捷方式重新打开。
4. 在 Antigravity 的 **Plugins / Customizations** 面板中启用 **Antigravity Rings**。

## 卸载与还原

运行卸载脚本（加 `-UndoCdp` 可一并移除快捷方式上的 `--remote-debugging-port=0` 参数）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -UndoCdp
```

重启 Antigravity 后界面即完全恢复原样。

## 测试

```powershell
node --test test/core.test.mjs
```

## 安全与隐私说明

- 所有数据仅在本地只读解析对话 SQLite 数据库与本机 Language Server 配额接口，不上传任何数据，不访问外部网络。
- `--remote-debugging-port=0` 仅监听本机回环地址（`127.0.0.1`），外网不可访问；开启期间本机其他程序理论上可访问该调试端口，建议仅在个人信任的设备上使用。

## License

[MIT](./LICENSE)
