/**
 * 离线演示 / 测试用的假模型。只在 CAIRN_AI_MOCK=1 时启用,永远不会自己打开。
 *
 * 行为:
 *   1. 用户提问 → 调用 folder_overview / search_files(真实本地工具);
 *   2. 拿到结果 → 生成一个真实的 propose_plan(或总结搜索结果);
 * 这样截图、e2e 和单测都能覆盖真实链路,而不需要 API Key。
 */
import path from 'node:path';

const call = (name, args) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{
    id: `mock_${name}_${Math.random().toString(36).slice(2, 8)}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }],
});

const text = (content) => ({ role: 'assistant', content, tool_calls: [] });

function parseTool(message) {
  try { return JSON.parse(message?.content || '{}'); } catch { return null; }
}

function planFromOverview(overview) {
  const root = overview?.roots?.[0]?.path;
  if (!root) return null;
  const buckets = new Map();
  const push = (dirName, file) => {
    const list = buckets.get(dirName) || [];
    if (list.length < 6) list.push(file);
    buckets.set(dirName, list);
  };
  const topLevel = (overview.roots || []).flatMap((root) => root.entries || []).filter((file) => file && !file.dir);
  const candidates = topLevel.length ? topLevel : (overview.newest || []);
  for (const file of candidates) {
    if (!file?.path) continue;
    const category = file.category;
    if (category === '图片') push('图片', file);
    else if (['文档', 'PDF', '表格', '演示'].includes(category)) push('文档', file);
    else if (['安装包', '压缩包'].includes(category)) push('安装包', file);
    else push('归档', file);
  }
  if (!buckets.size) return null;

  const operations = [];
  const usedDirs = new Set();
  for (const [dirName, files] of buckets) {
    const toDir = path.join(root, dirName);
    if (!usedDirs.has(toDir)) {
      operations.push({ op: 'mkdir', path: toDir, reason: `按类型新建「${dirName}」` });
      usedDirs.add(toDir);
    }
    for (const file of files) {
      operations.push({
        op: 'move', from: file.path, toDir,
        reason: `${file.category} · ${file.ageDays ?? 0} 天前修改`,
      });
    }
  }
  const oldInstaller = (overview.oldInstallers || []).find((file) => !Array.from(buckets.values()).some((list) => list.some((item) => item.path === file.path)));
  if (oldInstaller) {
    operations.push({ op: 'trash', path: oldInstaller.path, reason: `${oldInstaller.ageDays} 天前的安装包,应该用不上了` });
  }
  if (!operations.some((entry) => entry.op === 'move')) return null;

  const folders = [...buckets.keys()];
  return {
    title: `桌面整理:按类型归 ${folders.length} 组`,
    summary: `桌面上的文件会按类型进「${folders.join('」「')}」;每个文件都保留原名,整理后可以一键撤销。`,
    operations,
  };
}

export function createMockProvider() {
  return {
    async chat({ messages, tools }) {
      const last = messages[messages.length - 1];
      if (last?.role === 'user' && /文件归档器/.test(String(last.content || ''))) {
        const prompt = String(last.content || '');
        const start = prompt.indexOf('文件(');
        const arrayStart = prompt.indexOf('[', start);
        const arrayEnd = prompt.lastIndexOf(']');
        let files = [];
        try { files = JSON.parse(prompt.slice(arrayStart, arrayEnd + 1)); } catch { files = []; }
        const groups = new Map();
        for (const file of files) {
          const signal = `${file.name || ''} ${file.content || ''}`;
          let folder = '收件箱';
          if (/客户A|128000/.test(signal)) folder = '项目/客户A';
          else if (/客户Z/.test(signal)) folder = '项目/客户Z';
          else if (/图片/.test(file.category || '')) folder = '资料/图片';
          else if (/文档|PDF|表格|演示/.test(file.category || '')) folder = '资料/文档';
          const group = groups.get(folder) || { folder, reason: '按内容/主题', files: [] };
          group.files.push(file.path);
          groups.set(folder, group);
        }
        return {
          message: { role: 'assistant', content: JSON.stringify({ groups: [...groups.values()] }) },
          model: 'mock',
        };
      }
      if (last?.role === 'user') {
        const text = String(last.content || '');
        if (tools?.some(t=>t.function.name === 'review_handoff') && /交接|查漏|缺件/.test(text)) {
          return {message:call('review_handoff',{focus:/只查漏/.test(text)?'references':'both'}),model:'mock'};
        }
        if (/剪贴板/.test(text)) {
          return { message: call('read_clipboard', { maxChars: 2000 }), model: 'mock' };
        }
        if (/便签/.test(text) && /(待办|提醒|其他|整理)/.test(text)) {
          return {
            message: call('add_structured_note', {
              todos: ['给客户 A 回电话，带上报价单', '把合同发给客户 B', '买猫粮'],
              reminders: [
                { text: '给客户 A 回电话', when: new Date(Date.now() + 6 * 3600000).toISOString() },
                { text: '把合同发给客户 B', when: new Date(Date.now() + 2 * 86400000).toISOString() },
              ],
              others: ['客户 A 的报价单在桌面'],
            }),
            model: 'mock',
          };
        }
        const paths = [...text.matchAll(/^- (.+)$/gm)]
          .map((match) => match[1].trim())
          .filter((value) => /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/'));
        if (paths.length) {
          return { message: call('file_info', { paths }), model: 'mock' };
        }
        if (/摆|排一下|排到|放到屏幕|布局/.test(text) && /便签|日历|音乐|组件/.test(text)) {
          const types = [['note', /便签/], ['calendar', /日历/], ['music', /音乐/]]
            .filter(([, pattern]) => pattern.test(text))
            .map(([type]) => type);
          const wanted = types.length ? types : ['note', 'calendar'];
          return {
            message: call('arrange_widgets', { items: wanted.map((type) => ({ type, anchor: 'right-top' })) }),
            model: 'mock',
          };
        }
        if (/重复/.test(text)) {
          return { message: call('find_duplicates', {}), model: 'mock' };
        }
        if (/找|搜|在哪儿|在哪|哪份/.test(text)) {
          const quoted = text.match(/[「"']([^」"']{1,40})[」"']/);
          const query = quoted?.[1] || text.replace(/[帮我找一下搜索查找文件哪儿在哪份在哪]/g, '').trim().slice(0, 20) || '文件';
          return { message: call('search_files', { query, content: true, limit: 20 }), model: 'mock' };
        }
        return { message: call('folder_overview', {}), model: 'mock' };
      }
      if (last?.role === 'tool') {
        const payload = parseTool(last);
        if (payload?.scannedFiles != null) {
          const plan = planFromOverview(payload);
          if (plan) return { message: call('propose_plan', plan), model: 'mock' };
          return { message: text('这个文件夹挺干净的,暂时不用整理。'), model: 'mock' };
        }
        if (Array.isArray(payload?.matches)) {
          if (!payload.matches.length) return { message: text(`没找到「${payload.query}」。要不换个关键词,或者告诉我大概是什么时候的文件?`), model: 'mock' };
          const names = payload.matches.slice(0, 3).map((file) => `\`${file.name}\``).join('、');
          return { message: text(`找到 ${payload.matches.length} 个,最像的是 ${names}。要打开哪个?`), model: 'mock' };
        }
        if (Array.isArray(payload?.entries)) {
          const names = payload.entries.slice(0, 4).map((file) => `\`${file.name}\`(${file.sizeText || file.category})`).join('、');
          return { message: text(`看了 ${payload.entries.length} 个文件:${names}。要整理、改名还是先讲讲它们?`), model: 'mock' };
        }
        if (Array.isArray(payload?.placed)) {
          const names = payload.placed.map((item) => item.name).join('、');
          return { message: text(`摆好了:${names} 已经到右边。想换位置直接说。`), model: 'mock' };
        }
        if (typeof payload?.text === 'string' && payload?.chars != null) {
          if (!payload.text.trim()) return { message: text('剪贴板是空的,先复制点东西吧。'), model: 'mock' };
          return { message: call('add_note', { text: payload.text.slice(0, 2000), append: true }), model: 'mock' };
        }
        if (payload?.sections && typeof payload.sections === 'object') {
          const sections = payload.sections;
          return { message: text(`便签整理好了:待办 ${sections.todos || 0} 项、提醒 ${sections.reminders || 0} 条、其他 ${sections.others || 0} 条。`), model: 'mock' };
        }
        if (payload?.ok && typeof payload?.widget === 'string') {
          return { message: text(`已经写进「${payload.widget}」了。要再加提醒吗?`), model: 'mock' };
        }
        if (Array.isArray(payload?.groups)) {
          if (!payload.groups.length) return { message: text('没有找到内容相同的文件,挺干净的。'), model: 'mock' };
          return { message: text(`找到 ${payload.groups.length} 组疑似重复,最多能省 ${payload.groups[0].wastedText}。要我把要删的列成方案吗?`), model: 'mock' };
        }
        return { message: text('好,我看到了。'), model: 'mock' };
      }
      return { message: text('喵,我在。'), model: 'mock' };
    },
    // 模拟流式:一次性把最终文本作为一段 delta 发出,UI 走同一套事件。
    async stream(args) {
      const result = await this.chat(args);
      const content = result?.message?.content || '';
      if (content) args?.onDelta?.(content);
      return { ...result, streamed: true };
    },
  };
}
