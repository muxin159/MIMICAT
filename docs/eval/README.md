# 分类评测

`pnpm eval` 用来在**真实文件**上量分类质量。它只读,不移动、不删除、不改任何文件。

## 跑一次

```bash
# 离线:规则 + 格式兜底,0 token
pnpm eval --dir "C:\Users\me\Downloads" --limit 30

# 已在环境中设置密钥，允许发送路径、名称和正文摘录
pnpm eval --dir "C:\Users\me\Downloads" --limit 30 --mode hybrid --online --share-content

# 有标注:输出完全匹配 / 目标前缀准确率
pnpm eval --dir "C:\Users\me\Downloads" --ground-truth docs/eval/example.json --min-accuracy 80
```

环境变量:

- `MIMICAT_AI_KEY` 或 `DEEPSEEK_API_KEY`(不落盘、不打印)
- `MIMICAT_AI_BASE_URL`(默认 `https://api.deepseek.com/v1`)
- `MIMICAT_AI_MODEL`(默认 `deepseek-flash`)

## 固定评测集

不想每次都拿真实下载目录试，可以跑仓库自带的合成评测集：

```bash
# 离线:只验证规则/格式兜底链路
pnpm eval:fixture

# 有 Key:真实内容分类,目标前缀 <90% 直接失败
pnpm eval:fixture --online --share-content
```

评测文件会生成到 `%TEMP%\mimicat-eval-fixture-随机后缀`,不碰桌面;期望结果在 `docs/eval/fixture-ground-truth.json`。覆盖:同一客户多个文件、发票、图片、安装包、压缩包、无主题随手记。改了 prompt、规则或模型后应该跑同一套并对比 JSON 输出。

## ground truth 格式

文件名 → 期望的资料库相对目录:

```json
{
  "客户A-报价单.pdf": "项目/客户A",
  "微信截图-2026.png": "资料/图片/截图",
  "Setup-2026.exe": "软件/安装包"
}
```

只统计有标注的文件;`完全匹配`要求路径完全一致,`目标前缀`允许落到子目录(例如期望 `项目/客户A`,实际 `项目/客户A/合同` 算前缀命中)。一个文件可以有多个可接受目标,例如 `"海报.png": ["设计素材/海报", "设计"]`。

## 输出指标

- 文件数 / 扫描数
- 规则命中 / 模型分组 / 格式兜底
- 正文提取数(本地解析了多少个文件)
- 模型 token 用量
- 每组目标与文件
- 准确率(有 ground truth 时)
- 总耗时

## 建议的评测集

不要只用下载目录。至少准备:

1. **日常桌面**:截图、安装包、临时文件
2. **工作文件**:客户/项目/合同/报价
3. **混合目录**:既有图片也有文档、压缩包
4. **边界**:旧文件、超大文件、扫描版 PDF、.lnk

每次改 prompt、规则或分类模式后跑同一套,把 `--json` 输出存档对比。

## 隐私

- 脚本不写入用户目录,只在 `%TEMP%/mimicat-eval-library` 里计算目标路径,不创建/不移动。
- 默认离线，即使环境中已设置密钥。指定 `--online` 时发送名称和路径，另加 `--share-content` 才会发送每份最多 900 字的摘录。只对官方默认地址读取 `DEEPSEEK_API_KEY`。评测输出可能含真实路径，请勿公开。
- 不要把含敏感信息的 ground truth 提交到公开仓库。
