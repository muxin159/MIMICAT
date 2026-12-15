import { compareText } from './insights.js';

// 只对照本批文件名。文档中提到的字符串永远不用于打开路径、补搜或执行命令。
const suffix = 'csv|tsv|xlsx?|pdf|docx?|pptx?|png|jpe?g|svg|tiff?|txt|md|zip|rar|7z|json|py|ipynb|dwg|dxf|mp4|mov|psd|raw|step|stp|log|ya?ml|pt|pth|safetensors|onnx|parquet|h5|mat|bin|npy|npz';
const mention = new RegExp('(?:[\\p{L}\\p{N}_()（）.\\-]+[ \\t]+){0,12}[\\p{L}\\p{N}_()（）.\\-]+\\.(?:'+suffix+')(?![a-z0-9_])','giu');

function mentions(text, names) {
  // 不跨句、不将上一列 CSV 或相对路径当成文件名的一部分。
  const matches = [];
  const tokens = /[^，。、“”‘’"'《》【】<>:：,;；\r\n/\\!?！？|]{1,300}/gu;
  for (const part of text.matchAll(tokens)) {
    for (const m of part[0].matchAll(mention)) {
      const raw = m[0].slice(-255);
      const candidate = names.has(key(raw)) ? raw : raw.replace(/^.*?(?:文件名为|文件为|数据为|记录为|来源为|见附件|参见|详见|引用了|包含|见|使用|附上|缺少|请补充|请查看|请查收|附件为|附件是|附件|^see |^file |^attach )\s*(?=.+\.)/iu,'');
      const known = [...names.keys()].filter(n=>key(candidate).endsWith(' '+n)).sort((a,b)=>b.length-a.length);
      const name = !names.has(key(candidate)) && known.length && /^(?:please|refer to|see also|include|source|来自|原件|交付物|参考|请参考)\s/i.test(candidate)
        ? names.get(known[0])[0].name : candidate;
      matches.push({name, index:part.index+m.index,length:m[0].length});
    }
  }
  return matches;
}

function version(name) {
  const match = name.match(/^(.+?)[ _.-]*(?:v(\d{1,6}(?:\.\d{1,5}){0,3})|第(\d{1,6})版|(初稿|修订稿|修订版|终稿|最终版|定稿|draft|final))\.([^.]+)$/i);
  if (!match) return null;
  const stage = match[4]?.toLowerCase();
  const rank = stage ? (/初稿|draft/.test(stage)?1:/修订/.test(stage)?2:3) : null;
  return {group:key(match[1]+'.'+match[5]), kind:stage?'稿件标记':'版本号', value:String(rank||match[2]||match[3])};
}
function evidence(text,index,length) {
  const start = Math.max(text.lastIndexOf('\n',index-1)+1, text.lastIndexOf('。',index-1)+1, index-48);
  const end = text.slice(index+length,index+length+40).split(/[。\n]/)[0];
  return (text.slice(start,index+length)+end).trim();
}
const key = x => x.normalize('NFC').toLowerCase();

export const reviewTool = {
  type: 'function',
  function: {
    name: 'review_handoff',
    description: '在本机核对本轮附件，不修改文件。默认同时核对文中提及的文件名与同名 v1/v2 版本差异。只要求查漏或只要求比版本时选相应项。结果直接展示给用户，本轮结束。',
    parameters: { type:'object', properties:{ focus:{ type:'string', enum:['both','references','versions'] } }, required:['focus'], additionalProperties:false },
  },
};

export async function reviewHandoff(files, inspect, signal, focus = 'both') {
  if (!files.length || files.length > 20) throw new Error('交接核对每次请选择 1–20 份文件');
  if (!['both','references','versions'].includes(focus)) throw new Error('未知的核对范围');
  const names = new Map(), groups = new Map(), texts = new Map(), refs = new Map();
  const notices = [], changes = [], suggestions = [], unread = [];
  const add = (map, k, value) => map.set(k, [...(map.get(k) || []),value]);
  for (const file of files) {
    add(names,key(file.name),file);
    const v = version(file.name);
    if (v) add(groups,v.group,{file,...v});
  }
  const pairs = [];
  const older = new Map();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const order = (a,b)=>a.value.localeCompare(b.value,'en',{numeric:true});
    group.sort(order);
    const clear = group.every((item,i)=>item.kind===group[0].kind && (!i || order(group[i-1],item)!==0));
    if (!clear || group.length>2) {
      if (focus==='references') continue;
      notices.push(group[0].file.name + ' 有多个版本候选，请手动选择两份对比');
      if (clear) suggestions.push(group.slice(-2).map(x=>x.file));
      continue;
    }
    const [left,right] = group.map(x=>x.file);
    older.set(left,right);
    if (focus !== 'references') pairs.push([left,right,group[0].kind]);
  }
  const needed = focus === 'versions' ? pairs.flatMap(([a,b])=>[a,b]) : files;
  let capped = false;
  for (const file of needed) {
    signal.throwIfAborted();
    const doc = file.size <= 30 * 1024 * 1024 ? await inspect(file) : null;
    signal.throwIfAborted();
    if (!doc?.text) { unread.push(file); notices.push(file.name+' 仅按文件名核对，未读取到正文'); continue; }
    const text = doc.text.slice(0,20000);
    texts.set(file,text);
    if (focus === 'versions') continue;
    for (const {name,index,length} of mentions(text,names)) {
      const id = key(name);
      if (id === key(file.name)) continue;
      if (!refs.has(id)) {
        if (refs.size >= 80) { capped = true; continue; }
        const hits = names.get(id) || [];
        refs.set(id,{name, status:hits.length === 1 ? 'matched' : hits.length ? 'ambiguous' : 'absent',sources:[]});
      }
      const ref = refs.get(id);
      if (!ref.sources.some(s=>s.source===file)) ref.sources.push({source:file,evidence:evidence(text,index,length)});
    }
  }
  for (const ref of refs.values()) {
    for (const entry of ref.sources) {
      const newer = older.get(entry.source);
      entry.old = !!newer && texts.has(newer) && texts.get(newer).length < 20000;
    }
    ref.historyOnly = ref.sources.every(s=>s.old);
    const first = ref.sources.find(s=>!s.old) || ref.sources[0];
    ref.source = first.source;
    ref.evidence = first.evidence;
  }
  if (capped) notices.push('引用过多，仅列前 80 个不同的文件名');
  for (const [left,right,basis] of pairs) {
    signal.throwIfAborted();
    if (!texts.has(left) || !texts.has(right)) continue;
    const diff = compareText(texts.get(left),texts.get(right));
    changes.push({left,right,basis,count:diff.count,short:diff.short,examples:diff.changes.slice(0,2).map(row=>({
      before:row.before.slice(0,220),after:row.after.slice(0,220),
    }))});
  }
  return {focus, files, suggestions, unread, read:texts.size, references:[...refs.values()], changes, notices};
}
