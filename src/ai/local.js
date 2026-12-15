/** 明确的本地操作不进入模型历史，离线时也能执行。 */
export function localIntent(message, offline = false) {
  const history = message.match(/^整理记录(?:[：:]\s*(.*))?$/);
  if (history) return { type: 'history', query: history[1]?.trim().toLowerCase() || '' };
  if (/^(?:本地)?查重$/.test(message)) return { type: 'duplicates' };
  const explicit = /^(?:本地搜索|本地找|帮我找文件|找文件)\s*[:：]\s*/;
  if (!offline && !explicit.test(message)) return null;
  let query = message.replace(explicit, '').replace(/^(?:请)?(?:帮我)?(?:搜索|查找|找找|找)\s*/, '').trim();
  const recent = query.match(/^近(\d{1,3})天\s*/);
  if (recent) query = query.slice(recent[0].length).trim();
  const format = query.match(/(?:^|\s)\.?(pdf|docx?|pptx?|xlsx?|txt|md|jpe?g|png|zip)$/i);
  if (format) query = query.slice(0, format.index).trim() || '.' + format[1];
  return { type: 'search', query, extensions: format ? [format[1]] : [], sinceDays: Number(recent?.[1]) || 0 };
}

export async function runLocal(task, tools, signal, readContent) {
  const run = async (name, args) => {
    signal.throwIfAborted();
    const result = await tools.run(name, args);
    signal.throwIfAborted();
    if (!result.ok) throw new Error(result.error);
    return result;
  };
  if (task.type === 'duplicates') {
    const result = await run('find_duplicates', {});
    const files = result.groups.flatMap((group, i) => group.files.map((file) => ({
      ...file, sizeText: group.sizeText, why: `第 ${i + 1} 组 · 内容相同`,
    })));
    return { files, label: `本地查重 · 检查了 ${result.checked} 项，显示 ${result.groups.length} / ${result.totalGroups} 组，范围 1–64 MB` };
  }
  const query = task.query;
  if (!query || query.length > 80) throw new Error('请输入 1 到 80 字的搜索词，多项条件用空格分开');
  const filters = { query, limit: 40, extensions: task.extensions, sinceDays: task.sinceDays };
  const indexed = await run('search_index', filters);
  const matches = new Map(indexed.matches.map((file) => [file.path, file]));
  let scope = '本地索引';
  if (matches.size < 6) {
    const scan = await run('search_files', { ...filters, content: readContent, signal });
    for (const file of scan.matches) if (!matches.has(file.path)) matches.set(file.path, file);
    scope += ` + 限时扫描 ${scan.scanned} 项${readContent ? '（含正文）' : ''}`;
  }
  const files = [...matches.values()].slice(0, 40);
  const more = indexed.total > files.length || matches.size > files.length;
  return { files, label: `${scope} · ${files.length ? `显示 ${files.length} 项${more ? '，可增加关键词缩小范围' : ''}` : '本次未命中，试试缩短关键词或检查授权目录'}` };
}
