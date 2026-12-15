import fs from 'node:fs';

// 清单仅记录名称、内容指纹与用户确认的关系。任何输入值都不得被当成路径访问。
const format = 'mimicat-handoff/1';
const canonical = name => name.normalize('NFC').toLowerCase();
const check = (ok,message) => { if (!ok) throw new Error(message); };
function field(value,max) {
  check(typeof value === 'string' && value.length <= max && !/[\x00-\x1f]/.test(value),'清单文字无效或过长');
  return value.trim();
}

export function annotations(input, count) {
  check(Array.isArray(input) && input.length === count,'文件与资料关系数量不一致');
  const items = input.map((item,index)=>{
    const from = item?.from ?? [];
    check(Array.isArray(from) && from.length<=count && from.every(n=>Number.isInteger(n) && n>=0 && n<count && n!==index),'来源引用无效');
    const fields = item?.fields ?? [];
    check(Array.isArray(fields) && fields.length<=8,'每份文件最多 8 个自定义字段');
    const pairs = fields.map(pair=>{
      const name=field(pair?.key,32);
      check(name,'请填写自定义字段名');
      return {key:name,value:field(pair.value,160)};
    });
    check(new Set(pairs.map(p=>p.key)).size===pairs.length,'同一文件的字段名不能重复');
    return {role:field(item?.role ?? '',48),from:[...new Set(from)],fields:pairs};
  });
  const visited = new Set(), stack = new Set();
  function visit(i) {
    check(!stack.has(i),'资料来源不能循环引用');
    if (visited.has(i)) return;
    stack.add(i);
    items[i].from.forEach(visit);
    stack.delete(i);
    visited.add(i);
  }
  items.forEach((_,i)=>visit(i));
  return items;
}

export function decodeManifest(data) {
  check(data?.format === format && Array.isArray(data.files) && data.files.length && data.files.length<=200,'请选择 MIMICAT 交接清单（1–200 份）');
  const details = annotations(data.files,data.files.length);
  const files = data.files.map((item,i)=>{
    const name = field(item?.name,255);
    check(name===item.name,'文件名不能含首尾空白');
    check(name && name!=='.' && name!=='..' && !/[\\/:]/.test(name),'清单文件名不得包含路径');
    check(Number.isSafeInteger(item.size) && item.size>=0 && /^[0-9a-f]{64}$/.test(item.sha256) && typeof item.sha256==='string','文件大小或 SHA-256 无效');
    return {name,size:item.size,sha256:item.sha256,...details[i]};
  });
  return {format,project:field(data.project ?? '',48),files};
}

// 一律新建文件，避免覆盖原件或已有基准。
export function writeManifest(target,data) {
  const manifest=decodeManifest(data);
  check(/\.json$/i.test(target),'请保存为 JSON 文件');
  try { fs.writeFileSync(target,JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600}); }
  catch { throw new Error('保存失败，请选择可写位置和未使用的文件名'); }
}

export async function fingerprint(files,details,project,digest,verify,signal,allowPartial=false) {
  check(files.length>0,'请先选择要交接的文件');
  const metadata = annotations(details ?? files.map(()=>({})),files.length);
  const rows=[], unread=[];
  for (const [i,ref] of files.entries()) {
    signal.throwIfAborted();
    verify(ref,true);
    let sha256;
    try { sha256=await digest(ref.path,signal); }
    catch {
      signal.throwIfAborted();
      if (!allowPartial) throw new Error(ref.name+' 无法读取，未生成清单');
      unread.push(ref.name);
      continue;
    }
    verify(ref,true);
    rows.push({name:ref.name,size:ref.size,sha256,...metadata[i]});
  }
  signal.throwIfAborted();
  files.forEach(ref=>verify(ref,true));
  // 接收端可报告所有候选均不可读，不能把它们当作已核对。
  if (!rows.length && allowPartial) return {manifest:{format,project,files:[]},unread};
  return {manifest:decodeManifest({format,project,files:rows}),unread};
}

// 一份实物只能抵一项。先分配同名同内容，再找异名相同，最后判断错件。
export function reconcile(expected, actual, unread=[]) {
  const remaining = new Set(actual.files);
  const rows = expected.files.map(file=>({file}));
  const sameName = (a,b)=>canonical(a.name)===canonical(b.name);
  const equal = (a,b)=>a.size===b.size && a.sha256===b.sha256;
  for (const [status,match] of [
    ['verified',(a,b)=>sameName(a,b)&&equal(a,b)],
    ['renamed',equal],
    ['changed',sameName],
  ]) {
    for (const row of rows) {
      if (row.status) continue;
      const hit = [...remaining].find(f=>match(row.file,f));
      if (!hit) continue;
      remaining.delete(hit);
      row.status=status;
      row.actual=hit;
    }
  }
  for (const row of rows) {
    if (!row.status) row.status=unread.some(name=>sameName({name},row.file))?'unread':'absent';
  }
  return {project:expected.project,rows,extra:[...remaining],unread};
}
