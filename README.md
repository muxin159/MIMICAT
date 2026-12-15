<p align="center">
  <img src="docs/readme/banner-zh.png" width="100%" alt="MIMICAT 桌面悬浮猫 · Windows 本地优先 AI 文件管理器">
</p>

# MIMICAT · 让 AI 找回文件，核对版本和附件

**客户又发来一份「最终版」。改了哪几处？提到的附件都在吗？还有什么要跟进？** 把两版文档和附件拖给桌面猫，说一句「查漏、对比版本并提取待办」，MIMICAT 就会把改动原文、待核实的附件和待办草稿放进同一份报告。

MIMICAT 是一款面向 Windows 的本地优先 AI 文件管理器。即使只记得文档里的一句话，也可以按内容搜回原件，把散落在不同目录里的文件存成一个项目集合。集合只保存引用，原件留在原处。

接入支持工具调用的模型后，你指定目标和文件范围，Agent 选择工具，MIMICAT 在本机执行。访问范围外的目录需要你授权。移动文件、改名或移入回收站前，工作台会等你确认方案。**本地搜索、版本对比和附件核对无需 API Key。** [如何配置 API Key？](#配置-api-key)

<p align="center">
  <a href="#试跑书展示例"><img src="docs/readme/demo-zh.svg" height="32" alt="试跑示例"></a>
  <a href="#从源码运行"><img src="docs/readme/run-zh.svg" height="32" alt="源码运行"></a>
  <a href="docs/AI-NATIVE.md"><img src="docs/readme/agent-zh.svg" height="32" alt="Agent 原理"></a>
  <a href="LICENSE"><img src="docs/readme/mit-zh.svg" height="32" alt="MIT 许可"></a>
  <a href="README.en.md"><img src="docs/readme/lang-zh.svg" height="32" alt="English"></a>
</p>

## MIMICAT 适合什么工作

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <strong>按主题找回三份资料</strong><br>
      <a href="docs/preview-project.png"><img src="docs/preview-project.png" width="100%" alt="睡眠质量问卷按文件名匹配，开题报告和访谈提纲按正文匹配"></a>
    </td>
    <td width="33%" align="center" valign="top">
      <strong>对照两版合同的原文</strong><br>
      <a href="docs/preview-compare.png"><img src="docs/preview-compare.png" width="100%" alt="两份设计合同的尾款期限和修改次数逐行对照"></a>
    </td>
    <td width="33%" align="center" valign="top">
      <strong>交接前查漏并追到出处</strong><br>
      <a href="docs/preview-handoff.png"><img src="docs/preview-handoff.png" width="100%" alt="交接核对演示报告列出缺少的图表和两处数据变化"></a>
    </td>
  </tr>
</table>

- **学生和研究者**　输入 `项目：睡眠质量`，找回问卷、开题报告和访谈提纲。每条结果都标出命中了文件名、路径还是正文。[保存为项目集合](docs/GUIDE.md#项目集合)
- **独立创作者**　客户发回了修订合同。对照两版原文，看看尾款期限是否从 7 天改成了 30 天，免费修改是否从 2 轮改成了 5 轮。[查看合同对比](docs/GUIDE.md#版本对比)
- **办公和项目团队**　交接前核对文档引用的附件，收到文件后按清单复核副本，区分改过名的文件和同名但内容不同的文件。[交接清单与接收复核](docs/GUIDE.md#交接清单与接收复核)
- **影视后期团队**　客户想复用去年成片第 42 秒的航拍镜头。用该版 EDL 剪辑决策表反查素材名、卷号和源时间码。[试用影视取材示例](docs/FILM.md)

## 一次交接如何完成

书店发来了第二版书展方案。印刷厂还在等数量，同事需要最新的场地和展位表。你可以把这三件事放在同一次核对里。

1. **选文件。** 把[书展方案 v1](examples/book-fair/书展方案-v1.txt) 和 [v2](examples/book-fair/书展方案-v2.txt) 拖到悬浮猫上，先不加展位表。也可以按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> 打开工作台。
2. **说出目标。** 输入 `查漏、对比版本并提取待办`。接入模型后，Agent 选择核对步骤，本机工具按版本号配对，检查文中的文件名并对照文字。
3. **看原文。** 海报从 **30 张改为 50 张**，地点从**一楼大厅改为二楼展厅**。报告还会标出两版都提到、本批却没选中的 `展位表.csv`。点「查看出处」可返回引用它的文件。
4. **补交并复核。** 拖入[展位表.csv](examples/book-fair/补交/展位表.csv)，点「加入所选 1 份并复核」。待核实项从 **1 变成 0**，无需重选两版方案。
5. **决定要写入什么。** 新版要求「请在布展前确认印刷数量」，但没写具体时间。你可以把草稿存为便签，也可以补上时间再写入日历。

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <strong>补交前 · 两份方案，有一份附件待核实</strong><br>
      <a href="docs/readme/review.png"><img src="docs/readme/review.png" width="100%" alt="补交前，两版方案有两处变化，展位表待核实，印刷数量待确认"></a></td>
    <td width="50%" align="center" valign="top">
      <strong>补交后 · 附件名称已匹配，待办仍是草稿</strong><br>
      <a href="docs/readme/recheck.png"><img src="docs/readme/recheck.png" width="100%" alt="补交后，三份文件中展位表按名称匹配，待核实项为零"></a></td>
  </tr>
</table>

<sub>以上两图来自桌面应用演示模式，使用模拟模型和仓库内的虚构文件。点击可看大图。</sub>

### 试跑书展示例

下载并解压源码，在根目录用 Node.js 24 运行一条命令。无需安装依赖、启动桌面应用或连接模型。

```sh
node scripts/demo.mjs
```

脚本会用[同一批文件](examples/book-fair)验证两处文字变化、附件补交前后的状态和待办草稿。这一步只验证本机工具。[查看执行代码](scripts/demo.mjs)

## 本机工具和 Agent 如何分工

| 你想做什么 | 在工作台里怎么做 | 什么时候需要你决定 |
| --- | --- | --- |
| [按内容找文件](docs/GUIDE.md#本地找文件) | 输入 `本地搜索：近7天 发票 PDF`，按时间、类型和关键词筛选。开启 Windows OCR 后还可以搜截图文字。 | 选择搜索范围，需要时添加补充库。 |
| [核对交接资料](docs/AI-NATIVE.md#交接核对) | 选中 1–20 份文件，描述要检查的内容。也可直接点「交接核对」在本机运行。 | 同名附件或多版候选无法唯一匹配时，核对原件并选定版本。 |
| [批量整理文件](docs/GUIDE.md#归档预览) | 接入模型后说「给主库里文件名以‘访谈’开头的 Word 文档加上‘已整理-’前缀，其他文件别动」。Agent 列出改名前后的路径。 | 审阅方案再执行。最近一批移动或改名可以[尝试撤销](docs/GUIDE.md#整理记录与撤销)。 |
| [跟进下一步](docs/GUIDE.md#文件转行动) | 从选定的新版提取待办草稿，查看来源文件和原句。 | 核对时间和内容，选择写入便签或日历。 |

## 怎样判断核对结果

**「本批未见」只说明选中的文件里没有匹配到这个名字。** 文件可能在别处，也可能改过名。版本号能帮你排列先后，哪一版获得了批准仍要由你确认。文字对比只覆盖可提取的内容，图片、版式和签章仍需查看原件。

需要确认接收方拿到的副本内容一致时，发出前可以生成 [SHA-256 交接清单](docs/GUIDE.md#交接清单与接收复核)。接收方拿到原件和可信清单后，在自己的目录独立复核。清单不包含原件。

## MIMICAT 和常用文件工具

| 从哪个问题开始 | 可以从这里入手 |
| --- | --- |
| Windows 上这个文件在哪？ | [Everything](https://www.voidtools.com/support/everything/) 搜索文件和文件夹。 |
| 怎样给本地资料加标签、分类浏览？ | [TagSpaces](https://github.com/tagspaces/tagspaces) 用标签管理文件和目录。 |
| 两个文件或目录有什么不同，怎样合并？ | [WinMerge](https://winmerge.org/) 可视化比较并合并差异。 |
| 这一批资料发出去前，还要核对什么？ | **MIMICAT** 把版本变化、引用附件和待办放进同一份报告，补交后可以继续复核。 |

## 文件与隐私

- **你指定范围。** 首次启动默认不扫描桌面、下载和文档。拖入单个文件只授权该文件，授权会在本机保留，可在设置中撤销。长期使用时，选择主库和补充库。Agent 探索库外路径前会请求许可。
- **本机保存，按需联网。** 索引、项目引用和会话保存在本机。输入框显示「仅发送指令和数量」时，专用核对请求只附带这次输入和文件数。写在指令中的敏感信息也会发送。
- **普通对话和在线归档**可能把文件名、路径或工具结果发给所选模型服务。默认在需要发送正文片段时询问，可拒绝或仅允许本次任务。[查看完整数据与权限说明](docs/PRIVACY.md)

## 从源码运行

**v0.35.0-rc.2** · Windows x64 · 简体中文界面 · Node.js 24 · pnpm 11

在包含 `package.json` 的目录执行以下命令。

```sh
pnpm install
pnpm start
```

启动后单击悬浮猫，工作台会在它旁边打开。可以跳过常用目录扫描，直接拖入示例。

**第一次归档**可以点「选择主库」，也可以告诉猫猫「在 D 盘建个主库」。确认后才会创建或使用 D:\MIMICAT 资料库，不会授权整块磁盘。建库指令在本机处理，无需 API Key。

### 配置 API Key

**单击悬浮猫 → 工作台右上角的齿轮「设置」→「AI 服务」→「API Key」。** 只用本地功能可以跳过这一步。

1. 选择服务商和支持工具调用的模型。还没有密钥时，点「去获取 Key」到所选服务商的官网创建。
2. 核对「请求将发送到」后面的地址，把自己的密钥粘贴到 **API Key** 输入框。
3. 点 **保存并测试**。应用会向该地址发送一条「只回复 ok」的测试消息，不附带本地文件。看到「连接成功」后，回到工作台试试「找出主库里的重复文件，先列出来」。

<details>
<summary>查看 API Key 输入框截图</summary>

<img src="docs/preview-settings.png" width="520" alt="设置中的 AI 服务页，API Key 输入框在去获取 Key 下方，右侧是保存并测试按钮">

</details>

密钥只需填在应用里。请勿写进源码、聊天消息或 GitHub Issue。[自定义地址与连接排查](docs/GUIDE.md#ai-与隐私) · [Agent 指令示例](docs/GUIDE.md#ai-管家)

### 开发

<details>
<summary>开发与测试</summary>

```sh
pnpm test
pnpm build
pnpm ai:e2e
```

桌面测试使用独立的临时目录，覆盖模拟模型和无密钥场景。[开发说明](docs/GUIDE.md#开发与测试)

</details>

## 文档与参与

[完整使用指南](docs/GUIDE.md) · [Agent 执行原理](docs/AI-NATIVE.md) · [格式与限制](docs/GUIDE.md#实现原理) · [更新日志](CHANGELOG.md) · [贡献指南](docs/GUIDE.md#贡献)

欢迎用[问题与功能建议模板](.github/ISSUE_TEMPLATE/scenario.md)描述一件难处理的文件任务。请附上系统版本、复现步骤和预期结果。用虚构文件替代真实资料，避免公开私人路径、客户名称和密钥。

## 许可证

MIMICAT 采用 [MIT 许可证](LICENSE)。依赖与资源的许可见[第三方声明](THIRD_PARTY_NOTICES.md)。
