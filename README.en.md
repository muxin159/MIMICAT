<p align="center">
  <img src="docs/readme/banner-en.png" width="100%" alt="MIMICAT desktop cat · A local-first AI file manager for Windows">
</p>

# MIMICAT · Find files and review drafts with AI

**Your client just sent another “final” draft. What changed? Did they include every attachment? What do you need to do next?** Drop both versions and the attachments on the desktop cat. Ask for a handoff review and MIMICAT brings the original passages, unmatched references and suggested tasks into one report.

MIMICAT is a local-first AI file manager for Windows. If you remember a phrase but forgot the filename, search by content. Collect related files from different folders in one project without moving the originals.

Connect a model that supports tool calling, choose the files and describe the job. The agent selects tools and MIMICAT runs them on your computer. It asks before exploring a folder outside your scope or carrying out a plan to move, rename or recycle files. **Local search, text comparison and attachment checks work without an API key.** [Set up an API key](#set-up-an-api-key)

<p align="center">
  <a href="#try-the-book-fair-demo"><img src="docs/readme/demo-en.svg" height="32" alt="Try the demo"></a>
  <a href="#run-from-source"><img src="docs/readme/run-en.svg" height="32" alt="Run from source"></a>
  <a href="docs/GUIDE.en.md#how-it-works"><img src="docs/readme/agent-en.svg" height="32" alt="How it works"></a>
  <a href="LICENSE"><img src="docs/readme/mit-en.svg" height="32" alt="MIT License"></a>
  <a href="README.md"><img src="docs/readme/lang-en.svg" height="32" alt="简体中文"></a>
</p>

## What MIMICAT is for

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <strong>Find three files by topic</strong><br>
      <a href="docs/preview-project.png"><img src="docs/preview-project.png" width="100%" alt="A survey matched by name, a proposal and an interview guide matched by content"></a>
    </td>
    <td width="33%" align="center" valign="top">
      <strong>Compare contract terms</strong><br>
      <a href="docs/preview-compare.png"><img src="docs/preview-compare.png" width="100%" alt="Payment terms and revision allowances compared side by side"></a>
    </td>
    <td width="33%" align="center" valign="top">
      <strong>Trace a missing attachment</strong><br>
      <a href="docs/preview-handoff.png"><img src="docs/preview-handoff.png" width="100%" alt="A demo review traces a missing chart and two changes to the underlying data"></a>
    </td>
  </tr>
</table>

- **Students and researchers** can search for a topic such as sleep quality and recover a survey, proposal and interview guide. Each result shows whether the filename, path or text matched. [Save a collection](docs/GUIDE.en.md#project-collections)
- **Independent creators** can check a revised client contract. In the example, the payment window grows from 7 to 30 days and the number of included revisions rises from 2 to 5. [Compare two drafts](docs/GUIDE.en.md#version-comparison)
- **Project teams** can check references before sending a folder and verify copies on receipt. A manifest distinguishes a renamed file from a different file with the same name. [Verify a transfer](docs/GUIDE.en.md#transfer-manifests)
- **Post-production teams** can look up the aerial shot at 00:42 in last year's cut. With the matching edit decision list (EDL), MIMICAT shows the source clip, reel and timecode. [Try the footage lookup](docs/GUIDE.en.md#find-a-source-shot-by-timecode)

## How a handoff works

A bookstore has revised its book fair plan. The printer needs the final poster count, and the crew needs the venue and booth list. The desktop UI and sample files are in Simplified Chinese. You can paste the command below.

1. **Select the drafts.** Drop [v1](examples/book-fair/书展方案-v1.txt) and [v2](examples/book-fair/书展方案-v2.txt) on the cat, leaving out the booth list for now. You can also open the workspace with <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>.
2. **Describe the job.** Enter `查漏、对比版本并提取待办` (“Check attachments, compare drafts and extract tasks”). With a model connected, the agent chooses the checks. Local tools pair the drafts by version number, check file references and compare the text.
3. **Check the sources.** The order changes from **30 to 50 posters** and the venue moves from the **first-floor lobby to the second-floor exhibition hall**. Both drafts mention `展位表.csv`, which is absent from the selection. Click **查看出处** to open the source.
4. **Add the missing file.** Drop in [the booth list](examples/book-fair/补交/展位表.csv) and click **加入所选 1 份并复核**. The unresolved count falls from **1 to 0** without reselecting either draft.
5. **Decide what to save.** The new draft says to confirm the print quantity before setup but gives no time. Save a note or add a time before writing a calendar entry.

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <strong>Before · Two drafts and one unmatched reference</strong><br>
      <a href="docs/readme/review.png"><img src="docs/readme/review.png" width="100%" alt="Two changed passages, one unmatched reference and a draft task to confirm the print quantity"></a></td>
    <td width="50%" align="center" valign="top">
      <strong>After · The filename matches and the task is still a draft</strong><br>
      <a href="docs/readme/recheck.png"><img src="docs/readme/recheck.png" width="100%" alt="The booth list now matches by name, with zero unresolved references"></a></td>
  </tr>
</table>

<sub>Click either screenshot to enlarge it. Both were captured in the desktop app's demo mode using a simulated model and fictional files from this repository.</sub>

### Try the book fair demo

Download and extract the source. With Node.js 24, run this command from the repository root. No dependency installation, desktop app or model connection is required.

```sh
node scripts/demo.mjs
```

The [script](scripts/demo.mjs) checks both edits, the missing and resupplied attachment, and the draft task using [the same files](examples/book-fair). It tests the local tools only. The output is in Chinese.

## How the agent and local tools work together

| Task | How it works | Your decision |
| --- | --- | --- |
| [Search by content](docs/GUIDE.en.md#local-search) | Enter `本地搜索：近7天 发票 PDF` to find invoice PDFs modified in the last seven days. Windows OCR can also make screenshot text searchable. | Choose the search scope or add a library. |
| [Review a handoff](docs/GUIDE.en.md#handoff-review) | Select 1–20 files and describe the checks. Click **交接核对** to run a local review directly. | Resolve ambiguous filenames and choose the right pair of drafts when needed. |
| [Organize a batch](docs/GUIDE.en.md#filing-preview) | Ask the agent to prefix only the interview documents in your main library. Review the original and proposed paths side by side. | Approve the plan before it runs. You can [attempt to undo](docs/GUIDE.en.md#history-and-undo) the latest batch of moves or renames. |
| [Follow up](docs/GUIDE.en.md#file-to-action) | Extract draft tasks from the selected revision and check the original lines. | Confirm task details and choose a note or calendar entry. |

## What the report establishes

**An unmatched reference means no file in this selection matched that name.** The file may be elsewhere or have a different name. Version numbers help order drafts, but only you can confirm which version was approved. Text comparison covers extractable text. Inspect the originals for images, layout and signatures.

To verify that the recipient has the same file contents, generate a [SHA-256 manifest](docs/GUIDE.en.md#transfer-manifests) before sending. The recipient can verify their local copies against a trusted manifest. The original files travel separately.

## MIMICAT and related tools

| Your question | Where to start |
| --- | --- |
| Where is this file on Windows? | [Everything](https://www.voidtools.com/support/everything/) searches files and folders. |
| How can I tag and browse local material? | [TagSpaces](https://github.com/tagspaces/tagspaces) organizes files and folders with tags. |
| How can I inspect and merge changes between files or folders? | [WinMerge](https://winmerge.org/) offers visual comparison and merging. |
| What needs attention before I send this batch? | **MIMICAT** shows changes, referenced attachments and draft tasks together. Add another file to recheck the same batch. |

## Files and privacy

- **You choose the scope.** MIMICAT does not scan Desktop, Downloads or Documents by default. Dropping a file grants access to that file alone until you revoke it in settings. Choose a main library and optional additional folders for ongoing use. The agent asks before exploring outside that scope.
- **Local storage and model requests.** Indexes, project references and sessions stay on your machine. When **仅发送指令和数量** appears, the dedicated review request includes only your instruction and the file count as user data. Anything you type into the instruction goes with it.
- **General chat and online filing** may send filenames, paths or tool results to the selected model provider. By default, MIMICAT asks before sending excerpts. You can decline or allow them for the current task. [Data and permissions](docs/GUIDE.en.md#ai-and-privacy)

## Run from source

**v0.35.0-rc.2** · Windows x64 · Simplified Chinese UI · Node.js 24 · pnpm 11

From the directory containing `package.json`, run the following commands.

```sh
pnpm install
pnpm start
```

Click the cat to open the workspace beside it. Skip the optional folder scan and drop in the samples.

**Choose a main library** with 选择主库 or type “在 D 盘建个主库”. After you confirm, MIMICAT creates or uses D:\MIMICAT 资料库. Access covers that folder and its subfolders. This command runs locally without an API key.

### Set up an API key

**Click the cat → Settings (设置) in the top-right corner of the workspace → AI service (AI 服务) → API Key.** Skip this step for local features.

1. Choose a provider and a model that supports tool calling. Click **去获取 Key** to create a key on the provider’s website if needed.
2. Check the destination shown above **API Key**, then paste your own key into the field.
3. Click **保存并测试** (Save and test). MIMICAT sends a short “reply only with ok” prompt to that address without attaching local files. When you see **连接成功**, return to the workspace and ask “List duplicate files in my main library.”

<details>
<summary>See the API Key field</summary>

<img src="docs/preview-settings.png" width="520" alt="The API Key field and Save and test button on the AI service tab">

</details>

Enter your key only in the app. Keep it out of source files, chat messages and GitHub issues. [Custom endpoints and troubleshooting](docs/GUIDE.en.md#ai-and-privacy) · [Example prompts](docs/GUIDE.en.md#ai-assistant)

### Development

<details>
<summary>Development and testing</summary>

```sh
pnpm test
pnpm build
pnpm ai:e2e
```

Desktop tests use a temporary profile and cover simulated-model and no-key workflows. [Development guide](docs/GUIDE.en.md#development-and-testing)

</details>

## Documentation and contributions

[User guide](docs/GUIDE.en.md) · [How it works](docs/GUIDE.en.md#how-it-works) · [Agent execution in Chinese](docs/AI-NATIVE.md) · [Changelog](CHANGELOG.md) · [Contributing](docs/GUIDE.en.md#contributing)

Use the [issue template](.github/ISSUE_TEMPLATE/scenario.md) to describe a file task you find difficult. Include your OS version, steps to reproduce and expected outcome. Use fictional files and omit private paths, client names and credentials.

## License

MIMICAT is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependency and asset licenses.
