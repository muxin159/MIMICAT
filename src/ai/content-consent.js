// Only the main process can approve a disclosure. Tool arguments never grant access.
// The task object is new for every message and is never serialized.
export async function reviewContent(name, result, task, ask) {
  if (!result?.ok) return result;
  const direct = name === 'read_text_file';
  const info = name === 'file_info';
  const search = name === 'search_files' || name === 'search_index';
  if (!direct && !info && !search) return result;
  const field = direct ? 'content' : info ? 'preview' : 'snippet';
  const rows = direct ? [result] : info ? result.entries : result.matches;
  const excerpts = rows.filter(row => row[field]);
  if (!excerpts.length) return result;
  task.approved ??= new Map();
  const known = row => task.approved.get(row.path)?.includes(row[field]);
  const pending = excerpts.filter(row => !known(row));
  if (pending.length && !task.declined) {
    const allowed = await ask(pending.map(row => ({ path: row.path, chars: row[field].length })));
    task.signal.throwIfAborted();
    if (allowed) {
      task.private = true;
      for (const row of pending) task.approved.set(row.path, row[field]);
    } else task.declined = true;
  }
  if (excerpts.every(known)) return result;
  const note = '用户选择本次不发送正文。请仅用已获准的信息继续，不要重复请求。';
  if (direct) return { ok: false, error: note };
  if (info) return { ...result, note, entries: rows.map(row => {
    if (!row.preview || known(row)) return row;
    const { preview, ...metadata } = row;
    return metadata;
  }) };
  // A match by content can itself reveal private information, even without a snippet.
  const matches = rows.filter(row => !row.snippet || known(row));
  return { ...result, matches, total: matches.length, note };
}
