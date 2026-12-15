// 文件快捷操作和明确的自然语言请求共用入口。只读分析不绑定模型或自动写入。
export function fileIntent(text, hasFiles = false, mode = '') {
  const value = text.trim();
  const query = value.replace(/^(?:请)?(?:帮我)?(?:把|将)?/, '');
  if (mode === 'actions') return { tab: mode, text: value.replace(/^(?:文件转行动|通知转待办|提取待办|提取行动)[：:]\s*/, '') };
  if (/^(?:再)?(?:比较|对比)(?:一下)?(?:这两|两)?(?:份|个|版)?(?:文件|版本)?[。？?]?$/.test(query)) return { tab: 'versions' };
  const project = query.match(/^(?:创建|新建|查找|智能)?项目(?:集合)?[：:]\s*(.+)$/)
    || query.match(/^(.{1,48}?)(?:相关的?)?(?:文件|资料)?(?:整理成|建成|做成|收进)(?:一个)?项目集合$/);
  if (project) return { tab: 'projects', name: project[1].trim() };
  const version = query.match(/^(?:版本对比|对比版本|找版本|比较版本)[：:]\s*(.+)$/)
    || query.match(/^(?:对比|比较|查找)(.{1,48}?)的?(?:两个|不同|各个)?版本[。？?]?$/);
  if (version) return { tab: 'versions', name: version[1].trim() };
  const action = query.match(/^(?:文件转行动|通知转待办|提取待办|提取行动)[：:]\s*([\s\S]+)$/);
  if (action) return { tab: 'actions', text: action[1] };
  if (/^(?:我的)?项目集合$/.test(query) || (hasFiles && /^(?:这些文件)?(?:加入|新建|创建)(?:一个)?项目集合$/.test(query))) return { tab: 'projects' };
  if (/^(?:文件转行动|提取待办|提取行动)$/.test(query) || (hasFiles && /提取待办|提取行动|转成待办|转为日程/.test(query))) return { tab: 'actions' };
  if (/^(?:版本对比|对比版本)$/.test(query) || (hasFiles && /对比|比较|版本差异|有什么不同|改了什么/.test(query))) return { tab: 'versions' };
  if (mode) return { tab:mode, name:value };
  return null;
}

// 只有当前展开卡片能提供后续操作的文件，普通对话不会携带这些路径。
export function followUp(text, context) {
  if (!context) return null;
  const query = text.trim().replace(/^(?:请)?(?:帮我)?(?:再)?/, '');
  if (context.compare && (query === '版本对比' || /^(?:比较|对比)(?:一下)?(?:这两|两)?(?:份|个|版)?(?:文件|版本)?[。？?]?$/.test(query))) {
    return { tab:'versions', paths:context.compare };
  }
  if (context.actions && /^(?:从对照版|从新版|从这些文件中)?(?:提取待办|提取行动|转成待办|文件转行动)[。？?]?$/.test(query)) {
    return { tab:'actions', paths:context.actions };
  }
  return null;
}

// 只在明确选了两份或候选唯一时直接对比。多个候选时优先识别唯一一对同名版本。
export function comparisonPair(files, selected = []) {
  const candidates = files.filter(f => f.available);
  const explicit = candidates.filter(f => selected.includes(f.path));
  const pool = explicit.length >= 2 ? explicit : candidates;
  let pair = pool;
  if (pool.length > 2) {
    const groups = new Map();
    for (const file of pool) {
      const stem = file.name.replace(/\.[^.]+$/, '').replace(/[ _.-]*(?:v\d+(?:\.\d+)*|初稿|终稿|修订版|最终版|定稿|draft|final|\(\d+\))$/i, '').toLowerCase();
      if (!stem) continue;
      if (!groups.has(stem)) groups.set(stem, []);
      groups.get(stem).push(file);
    }
    const matches = [...groups.values()].filter(group => group.length > 1);
    if (matches.length !== 1 || matches[0].length !== 2) return [];
    pair = matches[0];
  }
  if (pair.length !== 2 || (explicit.length === 1 && !pair.includes(explicit[0]))) return [];
  const [a,b] = pair;
  const version = f => f.name.match(/v(\d+(?:\.\d+)*)\.[^.]+$/i)?.[1];
  const order = version(a) && version(b)
    ? version(a).localeCompare(version(b), 'en', { numeric: true })
    : a.mtime - b.mtime;
  return (order > 0 ? [b,a] : [a,b]).map(f => f.path);
}
