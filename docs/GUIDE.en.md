# MIMICAT user guide

[Home](../README.en.md) · [简体中文](GUIDE.md)

## Which feature do I need?

| What you want to do | Feature | What you get |
| --- | --- | --- |
| Check a delivery before sending | [Handoff review](#handoff-review) | Unmatched references, supporting text and version changes |
| Find a file by a phrase you remember | [Local search](#local-search) | Results you can open or locate in their folders |
| Keep related files together across folders | [Project collections](#project-collections) | A reusable list of links to the originals |
| Check whether two downloads are identical | [Duplicate detection](#duplicate-detection) | Likely duplicates grouped by content |
| See what changed between two drafts | [Version comparison](#version-comparison) | Side-by-side passages with additions, deletions, and edits |
| Sort downloads by purpose or file type | [Filing preview](#filing-preview) | A list of proposed moves with editable destinations |
| Find a file after moving it | [History and undo](#history-and-undo) | Recent moves and an option to undo the latest batch |
| Avoid missing a deadline buried in a message | [File to action](#file-to-action) | Editable tasks and events with supporting text |
| Describe a task with specific constraints | [AI assistant](#ai-assistant) | Answers, tool results, or a file plan for your review |
| Keep tasks and playback controls handy | [Desktop cat and widgets](#desktop-cat-and-widgets) | Notes, calendar, and music cards you can position independently |

**From a search to a follow-up task.** Enter `项目：设计服务合同` to find design contracts. Click 对比版本 to review changes, then 从对照版提取待办 to extract tasks from the comparison copy. You can reopen previous results to check the source.

## Handoff review

Drop the five files from the three folders in [the sample handoff](../examples/research-handover) into the workspace. Enter `帮我检查交接资料，看看缺件和版本变化` to ask the AI agent to check references and compare versions. Click 交接核对 for the same combined check entirely on your computer without a model.

<p align="center">
  <img src="preview-handoff.png" width="610" alt="A referenced figure is absent from the five selected files. Two revisions show a different source and peak value.">
</p>

The drawing notes mention `curve-3b.svg`, which is absent from this batch. The report shows the source and two changes to Figure 3b. Drop in an additional file and use the recheck button to include it without reselecting the rest.

Review only checks the 1–20 selected files. Older references are listed separately. Matching uses common extensions and filenames, including spaces and parentheses. Numeric version suffixes and draft/final labels help pair revisions. Confirm ambiguous pairs yourself. Each file is limited to 30 MB and the first 20,000 characters. Only 80 distinct references are listed. Scans, unusual names and truncated text may lead to errors.

Try `检查交接资料，查漏、对比版本并提取待办` with the [two sample delivery notes](../examples/pilot/工程交付) to review references, compare drafts and prepare tasks from the later version. Review the proposed tasks before writing them to notes or the calendar.

## Transfer manifests

Choose 1–200 files and type `生成交接清单` to calculate SHA-256 hashes locally. Preview filenames, sizes, hashes and annotations before saving the JSON manifest. Transfer the originals separately. A saved project can store file roles, source relationships and up to eight custom fields per file.

Recipients select their own copies and use 交接清单 → 导入清单并复核 to check a trusted manifest. The results distinguish matching content, renames, changes, absent and extra files. A digest verifies bytes against a snapshot. Confirm the origin of the manifest independently.

[Five sample scenarios in Chinese](PILOT.md) · [Feedback template](../.github/ISSUE_TEMPLATE/scenario.md)

### Three research files, one search

Enter `项目：睡眠质量` to find material on sleep quality. The survey matches by filename. The proposal and interview guide match because they mention the phrase in the text. Click 保存集合 to reopen all three from one collection while keeping the originals in their folders.

<p align="center">
  <img src="preview-project.png" width="580" alt="One spreadsheet matches by filename and two Word documents match by content">
</p>

[Try document comparison with two sample files](#quick-start) · [Supported formats and limits](#how-it-works) · [Changelog in Chinese](../CHANGELOG.md)

## Local search

A system-generated filename is easy to forget. You may still remember a client name, a phrase, or roughly when you last edited the file. **Local search** (本地找文件) combines keywords, modification dates, and file types. Enable local content reading to search extractable text as well.

- **Expense claims.** Enter `本地搜索：近7天 发票 PDF` to find PDFs matching “invoice” (发票) modified in the last seven days.
- **Meeting decisions.** Search for `本地搜索：灰度发布` to find minutes mentioning a phased rollout, even when the files are named by date.
- **Saved screenshots.** Turn on image text recognition (图片文字) and search for an event name or venue shown in a screenshot. Results depend on image quality and the Windows OCR language pack.

Local search and duplicate detection cover your chosen libraries and individually dropped files. Use the scope menu to narrow a search to one library or subfolder. Adding a folder outside the current scope requires confirmation. A time-limited scan can miss files that haven’t been indexed. If you know where a file is, drag it in directly.

## Project collections

**Keep files you use together one click away.** Type a keyword in the chat box, click 项目集合, and check whether each match came from the filename, path, or document text. Use 编辑集合 to change the selection or name, then click 保存集合. Open an original from the collection or remove its link without deleting the file.

Finance may organize invoices by month while a project lead looks for them by client. A collection supports both ways of finding the same files without creating copies that can fall out of date.

- **Academic research.** Search for 睡眠质量 (sleep quality) to bring together a survey from Downloads, an interview guide from the desktop, and a proposal from Documents.
- **Client handoff.** Link a contract, estimates, and sign-off records for one client while preserving the existing finance and project folders.
- **Job applications.** Keep a collection for each company with the job description, the résumé you submitted, and the relevant portfolio.

## Duplicate detection

Enter `本地查重`. MIMICAT groups files by size, compares content hashes, and shows the location of each potential duplicate. This catches renamed copies and separates files that share a name but have different contents.

- **Repeated downloads.** Check whether `Training.pdf` and `Training (1).pdf` are copies of the same attachment.
- **Consolidating backups.** Authorize a backup folder and a working folder to check which archives already have a second copy.

The time-limited local scan covers files from 1 to 64 MB. It lists candidates without deleting anything. Use version comparison to inspect differences between distinct files.

## Version comparison

A filename like “final” can survive several rounds of edits. Drop in two files or search for a shared filename under 版本对比. When a pair is clear, the differences appear immediately. Use 更换文件 to change the pair or the swap button to reverse the comparison. Choose manually if several pairs are possible.

- **Contract review.** The fee is unchanged, but the final payment window went from 7 to 30 days after acceptance. Included revisions went from 2 rounds to 5. Check both clauses against the source text.
- **Product requirements.** Compare drafts before and after a review to spot removed acceptance criteria and newly added requirements.
- **Collaborative writing.** Compare the draft you sent with the copy you received. Read the changed passages before deciding which version to keep.

<p align="center">
  <img src="preview-compare.png" width="634" alt="Two design contracts differ in their final payment terms and number of included revision rounds">
</p>

Click 发送摘录并解读 (send excerpts for AI analysis) for a summary of key changes and possible implications. Identical text can hide changes to images, formatting, or signatures. Check the originals for those details and confirm approval status separately.

## Filing preview

**Use filing when you want to move files on disk.** Drag in the files, select 预览归档, and choose or create a library if prompted. Review each destination, uncheck any files you want to leave in place, then confirm the moves.

The same documents could be filed by purpose or by format. Seeing the destinations first lets you adjust a whole group or make an exception for one file.

| Situation | How to handle it |
| --- | --- |
| Travel expenses | Smart mode recognizes filename cues such as “invoice” and “receipt.” Check the proposed 财务/发票 folder and uncheck the itinerary you’re still editing. |
| A cluttered Downloads folder | Choose file type (按文件类型) to separate installers, archives, and spreadsheets, then review each group. |
| Documents from several clients | Choose topic first (主题优先). A configured model can suggest groups using permitted information. Local rules and type-based suggestions remain available without a model. |
| Recurring monthly reports | With a tool-capable model, try “Remember a rule to file spreadsheets with ‘Monthly Statement’ in the name under Finance/Statements.” Check the destination in your next preview. |

## History and undo

Look up a keyword from an old or new path to find one item without reversing the entire batch. History shows up to 40 moves and renames that can still be verified across the latest 30 conversations.

- **Locate one file.** Enter `整理记录：发票` to see where an invoice went.
- **Reverse a misplaced batch.** At the bottom of the panel, use 最近一批 to try to undo the latest moves and renames. The most recent undo record survives an app restart.

Sending a file to the Recycle Bin requires separate confirmation. Restore it through the system Recycle Bin. An interrupted batch won’t automatically roll back completed moves.

## File to action

Drop a document or screenshot into chat, or paste a message. Click 文件转行动 to see draft tasks with suggested dates, times, and destinations. Click a draft to edit it, check Notes (便签), Calendar (日历), or both, and click 确认写入.

**Expand the draft to see the source so you can verify the date and time.** “Next Friday” depends on when the message was sent. You may also want a reminder well before a registration deadline.

| Source | How to use it |
| --- | --- |
| Interview invitation | Save the invitation to both Calendar and Notes. Get a timed reminder and keep “Bring portfolio” visible. |
| Screenshot of a registration notice | Extract the deadline using Windows OCR. Check the numbers, set a reminder a day earlier, and open the screenshot from the saved task. |
| Meeting minutes | Save “Submit budget spreadsheet” as a task. If the deadline is unclear, use Notes until you know when to schedule it. |

<p align="center">
  <img src="preview-actions.png" width="634" alt="An editable draft displays the interview time and a request to bring a portfolio">
</p>

Documents and screenshots can link back to the original file. Pasted messages retain an excerpt without a file link. MIMICAT doesn’t monitor chats or system notifications. Calendar reminders need a specific future time and the app must be running. Completing a note leaves its calendar event in place.

## AI assistant

With a model that supports tool calling, describe the goal and any exceptions in one request. The agent can inspect folders, search files, and read permitted excerpts. For moves, renames, folder creation, and transfers to the Recycle Bin, it presents a plan and waits for your review.

| Task | What to ask | What to check |
| --- | --- | --- |
| Inspect an unfamiliar folder | “List large files, old installers, and duplicate attachments in Downloads.” | Review the folder contents before deciding what to handle. |
| Rename selected files | “Prefix the names of Word files on my desktop starting with ‘Interview’ with ‘Reviewed-’. Leave everything else alone.” | Check each old and new name in the preview. |
| Ask about a document | Select a file and ask “What proof do I need for reimbursement? Show the relevant passages.” | Allow excerpt sharing and verify important details in the original. |
| Tidy up rough notes | “Turn these meeting notes into tasks, reminders, and other notes on my desktop.” | Keep timed commitments separate from general information. |

Requests to write notes, save rules, or rearrange widgets may take effect immediately. The app asks separately before sharing clipboard text with a model.

## Desktop cat and widgets

Click the floating cat to open the file workspace beside it. Drag the cat to another monitor and the workspace opens there next time. Drop files directly onto the cat, right-click for the menu, or click the heart to pet it.

<p align="center">
  <img src="preview-cat.png" width="184" alt="Floating desktop cat"><br>
  <img src="preview-ask.png" width="560" alt="Local mode with a search box, project collections and version comparison">
</p>

The workspace adjusts to its contents by default. Drag the bottom edge or the bar below the conversation to set a fixed height, even with an empty chat. Drag the bottom-right corner to resize both dimensions. The height stays in place when you hide and reopen the workspace until you quit the app. **Double-click any resize handle to restore automatic height.**

| Feature | When to use it |
| --- | --- |
| Cat and tray icon | Right-click the tray icon or press `Ctrl + Shift + Space` to open the workspace while writing or in a meeting. |
| Notes | Keep ideas, shopping lists, or daily tasks visible. Check items off, star important lines, or add reminders. |
| Calendar | Schedule meetings, presentations, and deliveries. Open a linked source file from a file-based event. |
| Widget layout | Move and resize cards or place them on a second display. With a model, try “Arrange my notes and calendar on the right.” |
| Music | Play local audio, or pause and skip tracks in players that register with the system media session while you work. |

![Desktop widgets for notes, calendar events, and music](preview-widgets.png)

## Find a source shot by timecode

**“Reuse the aerial at 00:42 from last year's film.”** With a matching CMX 3600 edit decision list (EDL), look up the clip name, reel, source timecode and source in/out points. Copy a pull list for the next editor.

Download [try-mimicat.html](../examples/film/try-mimicat.html) and open the saved file locally. The offline demo uses a fictional timeline. Change `00:42` to `00:39` to cross a cut. No installation, media upload or API key required. In the desktop app, enter `film demo` or drop an EDL and enter `00:42, 01:16`.

<img src="preview-film.png" width="540" alt="Desktop EDL lookup showing source timecodes for two shots">

Single video track, straight cuts, non-drop integer 24/25/30 fps only. Check the frame rate and sequence origin. You need the matching EDL. Filename matches alone cannot confirm original media.

[Report an EDL lookup issue](../.github/ISSUE_TEMPLATE/film.md). Use fictional events and remove all private information.

## Quick start

### Try it on Windows x64

1. If you have the Windows app archive, extract it in full, keep the `resources` directory alongside `MIMICAT.exe`, and run the executable. For a GitHub source ZIP, [run from source](#run-from-source) first.
2. Skip the optional folder scan. Press `Ctrl + Shift + Space` or right-click the desktop cat or tray icon to open the file workspace (文件工作台).
3. Drag in the two fictional drafts from `examples`, or download [contract v1](../examples/设计服务合同-v1.txt) and [v2](../examples/设计服务合同-v2.txt) and drop them together. Click 版本对比 to compare payment terms (7 → 30 days) and included revisions (2 → 5 rounds). You can leave the parent folder private.
4. Clear the selection and try `本地搜索：海风书店`. The bookstore’s name appears only in the text of the two drafts. To remove the references, open 设置 → 文件库 → 单独拖入的文件.

### Choose your libraries

- **Main library** (选择主库) sets the default filing destination. Changing it removes the previous main library grant.
- **Additional libraries** under Settings → Libraries (设置 → 文件库) include the folders you select and their subfolders in searches.
- **One-time scan** (仅扫描一次) previews file counts, sizes, and common types for your selection of Desktop, Downloads, and Documents. It saves no results. Confirm 加入补充库 separately to include folders in future searches. Reopen the prompt from 设置 → 文件库 → 扫描常用文件夹.

### Run from source

Install Node.js and pnpm on Windows x64. Open a terminal in the folder containing `package.json`. The development environment uses Node.js 24 and pnpm 11.

```sh
pnpm install
pnpm start
```

The launcher builds the React UI and starts Electron using the Windows executable, `electron.exe`. A Linux x64 packaging script is also available. The build has yet to be tested on a physical Kylin Linux machine.

## AI and privacy

### Connect a model

1. Click the desktop cat, then the gear (设置) at the top right of the workspace. Switch from 文件库 to **AI 服务**. If you see only a switch, turn on 启用文件工作台.
2. Choose a provider and a model that supports tool calling. For a preset provider, **去获取 Key** opens its website so you can create a key.
3. Verify the destination above **API Key**, paste your key and click **保存并测试** (Save and test). Look for 连接成功, the model name and response time. Return to the workspace to [try a file task](#ai-assistant).

<img src="preview-settings.png" width="520" alt="The AI service tab with the empty API Key field below the provider instructions">

**Custom endpoint**　Select 自定义, enter your model name, and expand 高级设置. Enter an OpenAI Chat Completions compatible base URL under API 地址. Use HTTPS for remote services. Press Enter to save and verify the destination before entering your key. Changing the provider or address clears the old key and disables excerpt sharing.

**Disabled button**　Check that the key field has a value, the address is saved and any previous test has finished. **If the test fails**, verify the provider, model name, destination and key. Enter the key only in settings. Redact keys, private endpoints and file paths before sharing screenshots or logs.

### What the model receives

| Mode | What happens to your data |
| --- | --- |
| Local search, duplicate checks, collections, text comparison, rule-based filing, and task extraction | These run on your computer without a model request. Screenshot recognition uses Windows OCR and the relevant language pack. |
| Handoff review | The 交接核对 button and the exact command `交接核对` run locally. When the input shows 仅发送指令和数量, the model receives your instruction and attachment count without attached paths, text or history. Other questions use the regular chat policy. |
| Model conversations and online filing | Your messages, pasted text, filenames, paths, sizes, timestamps, and tool results may go to the selected provider. Unless you enable ongoing sharing, MIMICAT asks before sending excerpts. |
| AI analysis on a result card | Enable local reading and connect a model. Click 发送摘录并解读 to request analysis. You can grant permission for this task alone. Declining keeps local results. For PSD files, export a PNG first to use OCR. |

When the model asks to inspect a path outside your libraries, you can decline or allow a single read. The prompt explains what the provider may receive. Local content reading and image text recognition are on by default. Indexes, excerpts, conversations, and project references are stored on your computer. Grant access only to folders you need and review paths and content before sharing screenshots or logs. See [Data and permissions](PRIVACY.md) (Chinese).

## How it works

MIMICAT uses Electron and React. The desktop cat, file panel, and widgets communicate with the main process through a preload script. The main process handles file access, model requests, operation checks, and local storage.

| Module | Implementation |
| --- | --- |
| [Local search](../src/ai/local.js) and [text extraction](../src/ai/extract.js) | Queries the index first and runs a time-limited scan when needed. Reads text, PDFs with a text layer, DOCX, PPTX, XLSX, EPUB, HTML, and RTF. For scanned pages, provide screenshots for Windows OCR. |
| [Project collections](../src/ai/workspace.js) | Matches names, paths, and readable content. Each project holds up to 200 references. Files moved outside the app may need to be linked again. |
| [Comparison and task extraction](../src/ai/insights.js) | Compares SHA-256 hashes, then aligns text using a longest common subsequence algorithm. Each file is limited to 30 MB. Comparison covers up to 20,000 characters and 700 segments per file. Tasks retain source evidence, and dates and times are parsed locally. |
| [Classification](../src/ai/classify.js) and [rules](../src/ai/rules.js) | Suggests destinations using rules, filenames, and types. A model can help group by topic. The user confirms what to move. |
| [Agent](../src/ai/agent.js) and [tools](../src/ai/tools.js) | The model can request directory listings and permitted file information. After a successful `propose_plan` call, the agent pauses for review. |
| [Path checks](../src/ai/paths.js) and [execution](../src/ai/plans.js) | Validates resolved paths against the allowed folders and rechecks size and modification time before execution. Reports and skips files that have changed. |

## Development and testing

| Command | Purpose |
| --- | --- |
| `pnpm test` | Run unit tests |
| `pnpm ai:e2e` | Exercise mock-model and keyless workflows in isolated test directories |
| `pnpm build` | Build the renderer into `app/` |
| `pnpm package` | Package the Windows x64 application |
| `pnpm check:public` | Scan the public file list for common sensitive data |
| `pnpm package:source` | Export the listed source files without Git history or local app data |

When reporting an issue, include your OS version, steps to reproduce, expected behavior, and actual results. Please use fictional sample files to reproduce issues involving private data.

Additional guides in Chinese cover [file workflows](skills/file-workflows.md), [classification evaluation](eval/README.md), and the [Windows native module](../native/README.md).

## Project status

**v0.35.0-rc.2** targets Windows x64 with a Simplified Chinese interface. MIMICAT runs on a single computer without an account. Cloud sync and team collaboration are unavailable. The Linux x64 build still needs testing on Kylin hardware.

## Contributing

Issues and pull requests are welcome. Run these checks before opening a PR.

```sh
pnpm install
pnpm test
pnpm ai:e2e
pnpm e2e
pnpm check:public
```

- Preserve file operation previews, confirmation prompts, and undo support for recent moves and renames.
- Use fictional samples when reproducing issues involving private files. Never commit API keys, personal indexes, conversation logs, or real file paths.
- Describe the user-visible change and known limitations in the PR.

## License and credits

MIMICAT’s original code, documentation, and interface artwork are available under the [MIT License](../LICENSE). The cat is drawn with [SVG and CSS](../src/renderer/cat.jsx). A [build script](../scripts/make-icons.py) generates the application icons.

Thanks to [React Desktop](https://github.com/mxyg/react-desktop), [Phosphor Icons](https://phosphoricons.com/), and the other open source projects used here. DeskBox inspired the desktop card interactions. Noto Sans SC is distributed under the [SIL OFL 1.1](../src/renderer/fonts/NotoSansSC-OFL.txt). See the [third-party notices](../THIRD_PARTY_NOTICES.md).
