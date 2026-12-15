# MIMICAT 架构

> 0.27.0 起收纳格已移除,只保留猫、日历、便签、音乐和设置。下面带“格子”的段落是旧实现的记录,不再出现在发布版。

## 一句话

**所有格子、组件在同一个透明桌面 overlay 里**;猫、设置、菜单、拖拽幽灵仍是独立窗口。主进程是唯一的数据写者,渲染层只发 mutation。

## 窗口

```
main2.js
├─ catSurfaces   Map<displayId, BrowserWindow>  每块屏一个,alwaysOnTop,命中猫/气泡/菜单时才接管鼠标
├─ overlayWin    一个透明的虚拟桌面 overlay     所有格子和组件共用,按格子矩形 setShape
├─ settingsWin   设置窗口,按需打开
├─ aiWin         AI 悬浮框(640 宽、高度随内容 116–620),普通悬浮层,可拖动/收起
├─ popupMenu     弹出菜单窗口(独立 React 渲染 + 原生 setShape)
├─ filePreview   跨格拖拽幽灵,205×46,跟随光标
└─ moveGuide     拖动/缩放对齐辅助线,一个窗口按光标所在屏移动
```

所有窗口都是 frameless + transparent + skipTaskbar;overlay `focusable: true`(便签、改名、日程输入需要键盘),猫 `focusable: false`。overlay 用 `setShape` 把窗口区域裁成所有格子/组件的矩形(带 24px 阴影余量),空白桌面仍然可以点图标。Windows 用 `desktopBottom` 把整个 overlay 固定在桌面图标宿主之上、普通窗口之下。

### 桌面层级

- overlay 整体固定在桌面层,**不因为点击某个格子而改变层级**;
- 点击格子只会让 overlay 获得键盘焦点,`focus` 时仍然调用 `desktopBottom` 保持最底;
- 不再有每格窗口、每格 `blur` 降层、每格 PowerShell 调度。

### 透明度

- 设置 `boxTransparency` 是 0–90 的整数,0 最实、90 最透;
- `Box` 计算 `--box-alpha = 1 - value/100`,`styles.css` 的 `.box` / `.box.no-blur` 都用这个变量做背景 alpha;
- 设置按 settings 广播到 overlay,滑杆拖动即时生效。

`app2.jsx` 按 URL query 选 surface:`cat` / `overlay` / `settings` / `popup-menu` / `move-guides` / `file-preview` / `desktop-hint`。旧 `box` / `widget` surface 只保留给 `CAIRN_LEGACY_WINDOWS=1` 或 e2e 对照。

## store 与 IPC

主进程 `store` 单写者,写盘后广播 `cairn:store`:

```
cairn:load                          → store
cairn:patch-box(id, patch)          → 合并 box,写盘,广播,syncWindows
cairn:patch-widget(id, patch)       → 同上
cairn:patch-settings(patch)
cairn:add-box({x,y}) / add-widget(type,{x,y})
cairn:box-remove(id) / remove-widget(id)   → 确认后解散格子 / 删除组件
cairn:win-drag-start/end            → 主进程记录抓取偏移,16ms watcher 移动窗口
cairn:surface-resize-start/end      → 缩放由主进程直接 setContentBounds
cairn:cat-menu                     → 弹出菜单(撸猫 / 新建 / 设置 / 退出)
cairn:box-menu / widget-menu        → 弹出菜单
cairn:pet / reset-pets
cairn:media-*                       → 系统音乐状态、歌词、控制
cairn:file-preview-*                → 跨格拖拽幽灵
cairn:drop-slot                     → 双向:主进程发局部坐标,目标格子回报插入位
cairn:box-drop-out                  → 把文件移进目标格子并写 fileOrder
cairn:notice                        → 猫冒泡 / 格子 toast(提醒、结果)
```

## 跨格拖拽插入

1. 源格子 `pointerdown` 记录文件组,主进程 `file-preview-start` 打开幽灵并让 PowerShell 跟踪光标下的窗口句柄。
2. 光标进入目标格子时,主进程把窗口局部坐标 `{x,y,count}` 发到目标渲染层。
3. 目标渲染层用图标 DOM 算最近图标、前后位置和插入线,回报 `{index, order}`;`order` 是目标当前视觉顺序的绝对路径数组。
4. 松手后源格子调 `box-drop-out`;主进程真正 `moveInto`,把得到的落点路径按 `index` 插进 `order`,`sortKey='manual'`,写盘并通知目标刷新。
5. 幽灵停在桌面空白处时不做插入,文件放回桌面。

`insertFileOrder` 是纯函数(`src/saved-layout.js`),有单测。

## 缩放：窗口 bounds 始终等于卡片 bounds

缩放不预先扩大窗口,也不再用 CSS 定位卡片:

- 主进程 16ms 读一次光标,算出新的 `rect`,直接 `win.setContentBounds(rect)`;
- 卡片是 `.box.embedded / .wg.embedded { inset: 0 }`,永远铺满当前窗口;
- 对齐线不画在卡片窗口里,而是复用整屏的 `moveGuide` 辅助线窗口,用绝对屏幕坐标绘制;
- 松手后 `endSurfaceResize` 再对齐一次并落盘。

这是整个窗口模型的前提:**一个对象一个原生窗口,窗口 bounds 就是对象 bounds**。之前的实现为了减少原生 resize,把窗口一次性扩到「原 bounds ∪ 屏幕 workArea」的画布,再用 CSS 把卡片定位到预览矩形里。窗口扩展后的第一帧,`inset: 0` 的卡片会先铺满画布,左上角正好是屏幕左上角——这就是「左上角闪一下格子影象」的根因。隐藏卡片、加占位轮廓都只是遮住症状;0.23.3 改回直接缩放原生窗口,从结构上消除了这个中间态。

## 虚拟系统图标

此电脑 / 网络 / 控制面板 / 回收站 / 用户文件夹是 Windows shell 命名空间项目,**没有文件系统路径**,不能像普通文件一样 rename 进格子目录。

MIMICAT 将这些图标作为虚拟条目展示。

- `box.virtuals = [{ kind }]` 存在 store 里,和文件列表一起渲染;
- `shell:MyComputerFolder` 等地址交给 `ShellIconReader.exe` 取真实 Windows 图标,缓存后通过 `cairn:system-icons` 下发;
- 双击/打开时 `explorer.exe shell:...` 启动;
- 入口在格子右键/更多 → **系统图标**;从格子右键可移除;
- Windows 上从桌面直接拖入由 `desk-drop.node` 接收 `CFSTR_SHELLIDLIST`,按 CLSID 映射成同样的 `box.virtuals`;
- 它们不参与文件拖拽、重命名、回收站,也不计入文件数。

### 原生 drop target

`native/desk-drop.cc` 编译成 `assets/desk-drop.node`,主进程加载后对每个格子的顶层 HWND 和 Chromium 子 HWND 调用 `RegisterDragDrop`:

- `CF_HDROP` → `file:<base64>` → 主进程 `addPathsToBox`,仍是真实文件移动;
- `Shell IDList Array` → `shell:<base64>` → CIDA 里 `aoffset[0]` 是父 PIDL、后面是子 PIDL,先用 `ILCombine(parent, child)` 拼成绝对 PIDL,再 `SHGetNameFromIDList(SIGDN_DESKTOPABSOLUTEPARSING)` 得到 `::{CLSID}`,映射成 `thispc/network/controlpanel/recyclebin/user`;
- `DragEnter` 不再用 `QueryGetData` 预判格式,先接受并在 Drop 时分别尝试两种格式;shell 项返回链接/复制效果,所以不会先显示禁止符号;
- `enter/leave` 驱动格子的拖入高亮;
- 使用 N-API 10 + delay-load hook 把 `node.exe` 导入重定向到 Electron 可执行文件;Electron 升级后需按 `native/README.md` 重新编译。

为什么要换掉 HTML5 drop:Chromium 对 shell 命名空间项只暴露 `Files` 外壳,`dataTransfer.files` 为空,拿不到 `CFSTR_SHELLIDLIST`;原生 target 才能读到 PIDL/CLSID。外部文件拖入也由 native 接管,内部跨格拖拽仍是 pointer 事件,不走 OLE。

### 桌面原图标收纳

系统图标进格后,如果桌面原图标还在,就是两套入口。`src/desktop-icons.js` 负责让桌面和格子**只有一套**:

- 加入 `box.virtuals` 时,读 `HKCU\...\HideDesktopIcons\NewStartPanel` / `ClassicStartMenu` 的原始值,写 1 隐藏原图标;
- 原始值记录在 `store.hiddenShellIcons`;只恢复 MIMICAT 改过的项,用户本来就隐藏的仍隐藏;
- 多个格子包含同一个图标只隐藏一次,最后一个格子移除时才恢复;
- 正常退出时全部恢复并清空记录;启动时按 `box.virtuals` 重新隐藏,并兜底恢复已经不在任何格子里的项;
- `settings.hideShellOriginals=false` 时不隐藏,保留桌面原图标;
- 通过 `desk-drop.node` 的 `SHChangeNotify(SHCNE_ASSOCCHANGED)` 刷新桌面,不重启 Explorer。

### 顶栏与列表

- 整条 `.box-head` 都是拖动区,名字 span 也参与;`beginWindowDrag` 有 4px 阈值,所以双击名字仍然改名,单击不会误拖;
- 按钮和重命名 input 各自 `stopPropagation`,不会触发窗口拖动;
- 列表模式不生成 `fields`;库的非卡片 item 默认是纵向图标+名字,所以列表态用 CSS 把每个 item 改成 `position:absolute` 下的整宽 `flex-direction:row`,左侧 20px 图标、右侧单行文件名,避免又变回竖排。
- 列表模式不再生成 `fields`,CSS 列也改成单列,只显示文件名。

## 多格子性能

- **Z 序批量处理**:Windows 桌面层用 `zDesktopBatch` 一次处理所有窗口句柄;0.25.1 起优先走 `desk-drop.node` 的 `desktopBottom`(进程内 `SetWindowPos`),不再每次失去焦点都 spawn 一个 PowerShell;只有原生模块不可用时才回退 PowerShell。
- **遮挡后停止渲染**:格子/组件 `backgroundThrottling: true`;它们常被普通软件或全屏窗口挡住,隐藏时继续 60fps 是纯 GPU/CPU 浪费。
- **单 overlay**:0.26 起所有格子和组件共用一个 overlay renderer。实测同一份 20 格子 + 组件数据从约 30 进程 / 27 renderer / 3.5 GB 降到 **8 进程 / 5 renderer / 约 812 MB**(剩余 renderer 是每屏猫、设置等)。代价是整层不能按单个格子独立抬升,这是刻意的取舍。
- **图标缓存**:`boxFiles` 以 `path + mtime + size` 缓存图标/缩略图(上限 1200 条),重复打开、移动后刷新不再重复跑 `ShellIconReader.exe` 和缩略图解码。
- **快捷方式图标裁剪**:`.lnk` 的 256×256 画布里如果真实图形很小,按 alpha 找内容边界并放大,避免显示成空方块 + 小点。
- **拖拽乐观更新**:主进程移动文件后先广播 `cairn:files-hint`(源格移除、目标格先插占位),再让 `boxFiles` 异步补图标,减少“消失一下再出现”。
- **磨砂可关**:每个格子窗口的 `backdrop-filter` 都吃 GPU;设置 `boxBlur=false` 时加 `.box.no-blur`,去掉滤镜并把背景不透明度提到 0.94/0.97。
- **网格铺满**:用 `ResizeObserver` 测内容宽度,按 `contentWidth / floor(contentWidth / cellW)` 均分列宽,避免右侧固定留白;同时去掉 `scrollbar-gutter: stable` 的常驻预留。

## 便签 / 日历 / 提醒

- 便签正文是 `contentEditable`,标题下方的工具栏直接操作 DOM:
  - `待办` 插入 `span.nt-chk` 可勾选待办,点击切换 ☐/☑ 并给整行加 `.nt-done`
  - `删除线` 用 `execCommand('strikeThrough')` 给选中文字加删除线
  - `标星` 给光标所在行加 `.nt-star`
  - `日期` 插入当天日期
  - `提醒` 打开提醒面板;面板和添加表单都可以取消/关闭,按 Esc 也能退出
- 保存时同时写 `data.html` 和纯文本 `data.text`;提醒存 `data.reminders = [{id, at(ms), text, done, firedAt?}]`。
- 日历存 `data.events = { 'YYYY-MM-DD': [{id, time, text, done, firedAt?}] }`,标记存 `data.marks = { 'YYYY-MM-DD': true }`。
- 主进程每 15 秒扫描两类数据,到点写 `firedAt`、发 Electron `Notification`、并 `notify('⏰ …')` 让猫冒泡;超过 1 小时的旧提醒只标记不打扰。

## AI 管家

`src/ai/` 是一层独立于窗口模型的模块,主进程持有唯一实例:

- `service.js` 管理文件工作台、配置、会话、IPC、方案确认与撤销。主进程通过 `config.js` 和系统密钥库处理密钥。系统密钥库不可用时，新输入的密钥仅在本次运行期间有效。工作台高度可手动调整。
- `agent.js`:模型 ⇄ 工具循环。`propose_plan` 一成功就暂停并把方案发给渲染层,模型无法继续执行;用户确认后才由 `service.applyPending` 调 `plans.applyPlan`。
- `tools.js`:只读工具(`folder_overview` / `list_directory` / `search_files` / `search_index` / `read_text_file` / `file_info` / `read_clipboard` / `find_duplicates`)、方案工具(`propose_plan`)、轻写入(便签 / 提醒 / 日历 / 摆组件 / 打开 / 定位)。`file_info` 是拖文件进悬浮框后的入口,`read_clipboard` 只读用户主动提到的剪贴板,`arrange_widgets` 只移动 MIMICAT 自己的小组件。
- `classify.js` / `rules.js`:拖入自动归档的分类 skill。规则先命中;没命中时按格式或调用一次模型做内容分组;目标都落在资料库根目录下。
- `extract.js` / `pdf.js` / `zip.js` / `content.js`:本地正文提取(文本、PDF、docx/pptx/xlsx、图片 OCR),结果按 path+mtime+size 缓存,供分类和内容搜索使用。
- `index.js`:文件索引(`ai-index.json`),启动后后台增量扫描,分类/整理/撤销后立即更新;并缓存正文 snippet;`search_index` 先查索引。
- `provider.js` 同时支持普通与 SSE 流式;Agent 按 delta 推送 `assistant-delta`。
- `plans.js`:`validatePlan` 和 `applyPlan` 各校验一次路径、存在性、冲突、数量(≤100)和大小(≤8GB);`undoBatch` 逆序还原。
- `paths.js`:根目录白名单、`realpath` 越界检查、隐藏/系统文件过滤、遍历限额。
- `provider.js`:OpenAI 兼容 `/chat/completions`,错误映射成中文;`mock.js` 是离线假模型(只走 `CAIRN_AI_MOCK=1`)。

首次启动没有默认授权目录。桌面、下载和文档由用户按需勾选。授权范围包括用户指定的文件库和单独授权的文件。探索范围外的路径前需要另行授权，详见[数据与权限](PRIVACY.md)。`folder_overview` 读取目录信息，`propose_plan` 只返回方案。方案支持 `move / rename / mkdir / trash`，其中 `trash` 必须提供原因并使用系统回收站。

AI 窗口的 IPC:

```
cairn:ai-state / ai-send / ai-cancel          → 会话与停止
cairn:ai-pulse                                → 桌面脉冲(本地计数,不调模型)
cairn:ai-resize                               → 渲染层量高后调整悬浮框高度
cairn:ai-plan-apply / ai-plan-cancel / ai-undo → 方案确认与撤销
cairn:ai-config-get / set / test / pick-root  → 设置(仅设置窗口和 AI 窗口可写)
cairn:ai-library-tree / ai-open-library       → 资料库目录结构 / 打开资料库
cairn:ai-event / ai-config                    → 主进程推送
cairn:open-ai                                 → 从猫/托盘打开
```

## 音乐

- Windows:PowerShell + WinRT `GlobalSystemMediaTransportControlsSessionManager` 常驻轮询,输出 JSON;`media-clock.js` 做播放进度外推、网易云时间轴修正。
- 网易云歌词:SMTC 的 `Genres` 里能读到 `NCM-<id>` 时,用公开歌词接口按 ID 取逐句歌词;没有 ID 时用歌名/歌手/时长匹配。
- QQ 音乐 / 酷狗 / Spotify:只读系统媒体会话,不做账号登录,也没有公开歌曲 ID,所以只有歌名/歌手/控制,没有在线歌词。
- 本地音乐:自定义协议 `mimicat-media://`,支持 Range;同名 `.lrc` 由 `lyrics.js` 解析。
- 打开播放器:`openMusicApp(key)` 先查 Windows `App Paths`、常见安装目录、`PATH`;Store 应用用 SMTC 的 AUMID 走 `shell:AppsFolder`;最后才试已注册的 `orpheus://` / `qqmusic://` / `kugou://` / `spotify:` 协议。Linux 用 `which` 找命令后 detached 启动。

## 测试

- `pnpm test`:纯 Node 单测(`scripts/*.test.mjs`),含 AI 路径守卫 / 方案执行撤销 / Agent 循环
- `pnpm ai:e2e`:AI 管家端到端(离线假模型:方案 → 确认 → 执行 → 撤销)
- `pnpm e2e`:用 `CAIRN_TEST=1` 起一次性 profile,通过 CDP 分别连猫/组件/设置窗口,覆盖 58 项
- `pnpm shot`:用 `CAIRN_SHOT_DIR` 起截图模式,主进程自己截图后退出
