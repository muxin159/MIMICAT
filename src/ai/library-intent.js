// Shared by the composer and the main process. Never infer a drive from cwd.
export function libraryIntent(input) {
  const text = String(input || '').trim().replace(/[。！!]+$/, '');
  const library = /主库|补充库|文件库|资料库|建库|(?:建|设|设为|作为|添加)(?:立|置)?(?:一?个)?库|(?:名为|叫).+的库/;
  const verb = /创建|新建|建立?|设置|设为|设成|改为|改成|换到|放在|放到|加为|添加|作为|当作|指定|选为|用作|开个/;
  if (!library.test(text) || !verb.test(text) ||
      /不要|别建|不建|不用|不想|取消|如何|怎么|能否|是否|[?？]|删除|移除|数据库|主库(?:中|内|里|下)?\s*(?:创建|新建|建立|建个)|建(?:立)?(?:一?个)?文件夹/.test(text)) return null;
  const primary = !text.includes('补充库');
  const choices = [...text.matchAll(/(?<![A-Za-z0-9])([A-Za-z])\s*(?:盘|[:：](?=[\\/]|$))/g)];
  const ask = { primary, ask: true };
  if (choices.length !== 1 || /[\r\n]|\\\\|\.{2}[\\/]|[\\/]\./.test(text)) return ask;
  const match = choices[0];
  const drive = match[1].toUpperCase() + ':\\';
  const tail = text.slice(match.index + match[0].length);
  if (/^\s*[\\/]/.test(tail)) {
    // Quoted paths can contain spaces. Stop at an instruction after the path.
    const part = tail.trimStart().slice(1).split(/["'“”」』，,。；;]|(?:设置|设|选|改|加)为|设成|当作|用作|作为|(?:下|里)?\s*(?:建立|创建|新建|建个)(?=.{0,18}库)/)[0].trim();
    if (part) return { primary, target: drive + part.replaceAll('/', '\\').replace(/\\$/, '') };
  }
  const named = text.match(/(?:叫做?|取名为?|名为|命名为)\s*["“「]?([^"”」，,。；;]+)[”"」]?/);
  const name = named?.[1]?.replace(/的(?:主|补充|文件|资料)?库$/, '').trim();
  return { primary, target: drive + (name || (primary ? 'MIMICAT 资料库' : 'MIMICAT 补充库')) };
}
