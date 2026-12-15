// Only straight cuts at an explicit integer frame rate. Never dereference EDL text.
const pad = n => String(n).padStart(2,'0');
function frames(text, fps) {
  if (!/^\d{2}:\d{2}:\d{2}:\d{2}$/.test(text)) throw Error('时间码需为 HH:MM:SS:FF');
  const [h,m,s,f] = text.split(':').map(Number);
  if (h>=24 || m>=60 || s>=60 || f>=fps) throw Error('时间码越界，请核对帧率和时间点');
  return ((h*60+m)*60+s)*fps+f;
}
function tc(n,fps) {
  const sec = Math.floor(n/fps);
  return [Math.floor(sec/3600),Math.floor(sec/60)%60,sec%60,n%fps].map(pad).join(':');
}
export function parseCuts(text,fps) {
  if (![24,25,30].includes(fps)) throw Error('只支持 24、25、30 整数帧率');
  if (/[\0\uFFFD]/.test(text)) throw Error('请使用 UTF-8 文本 EDL');
  const cuts = [];
  let current, nonDrop = false;
  const lines = text.split(/\r\n?|\n/);
  for (const [i,raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || /^TITLE:/i.test(line)) continue;
    if (/^FCM:/i.test(line)) {
      if (!/^FCM:\s*NON-DROP FRAME$/i.test(line)) throw Error('不支持跳帧时间码');
      nonDrop = true;
      continue;
    }
    const clip = /^\*\s*FROM CLIP NAME:\s*(.+)$/i.exec(line);
    if (clip && current) {
      if (current.clip) throw Error('同一事件有多条素材名，请核对剪辑表');
      current.clip = clip[1].split(/[\\/]/).pop().slice(0,512);
      if (clip[1].length>512) throw Error('素材名称过长');
      continue;
    }
    if (/^\*/.test(line)) {
      if (/(?:TIME REMAP|SPEED CHANGE|FREEZE FRAME|REVERSE MOTION)/i.test(line)) throw Error('不支持变速或定格镜头');
      continue;
    }
    const parts = line.split(/\s+/);
    const [id,reel,track,edit,...times] = parts;
    if (/^\d+$/.test(id) && /^(?:A+|A\d+|AUD)$/i.test(track)) { current=null; continue; }
    if (!/^\d{1,8}$/.test(id) || !/^(?:V|V1|AA?\/V)$/i.test(track) || edit !== 'C' ||
        times.length !== 4 || reel.length>128) {
      throw Error('第 '+(i+1)+' 行无法核对，仅支持单视频轨直切，请检查转场、变速或格式');
    }
    const [src,out,start,end] = times.map(t=>frames(t,fps));
    if (out<=src || out-src!==end-start || start<(cuts.at(-1)?.end??0)) {
      throw Error('第 '+(i+1)+' 行有区间重叠、倒序或源片与时间线时长不一致');
    }
    current = {id,reel,src,out,start,end,clip:''};
    cuts.push(current);
  }
  if (!nonDrop || !cuts.length) throw Error('需要标明 FCM: NON-DROP FRAME 且包含视频直切的 CMX 3600 EDL');
  return cuts;
}

export function traceShots(text,{fps=25,origin='',query=''}={}) {
  const cuts=parseCuts(text,fps);
  const zero=origin ? frames(origin,fps) : cuts[0].start;
  if (typeof query!=='string' || query.length>6000) throw Error('请缩短取材指令');
  const points=Array.from(query.replaceAll('：',':').matchAll(/(?<![\d:.+-])(\d+(?::\d+){1,3}|(?:\d+\s*分\s*)?\d+\s*秒)(?![\d:.])/g),m=>m[1]);
  if (!points.length || points.length>20) throw Error('请指定 1–20 个成片时间点，例如 00:42、01:16');
  const rows = points.map(point=>{
    let offset;
    if (point.endsWith('秒')) {
      const parts=point.split('分').map(s=>parseInt(s,10));
      if (parts.length===2 && parts[1]>=60) throw Error('请检查分钟后的秒数');
      offset = parts.reduce((total,n)=>60*total+n,0)*fps;
    }
    else {
      const fields=point.split(':');
      if (fields.some(s=>s.length>2)) throw Error('请使用 MM:SS、HH:MM:SS 或 HH:MM:SS:FF');
      if (fields.length===2) fields.unshift('00');
      if (fields.length===3) fields.push('00');
      offset=frames(fields.map(s=>pad(Number(s))).join(':'),fps);
    }
    if (offset>=86400*fps) throw Error('时间点超出一天');
    const frame=zero+offset;
    const cut=cuts.find(c=>c.start<=frame && frame<c.end);
    if (!cut) return {point,missing:true};
    return {point,id:cut.id,reel:cut.reel,clip:cut.clip,record:tc(frame,fps),source:tc(cut.src+frame-cut.start,fps),
      sourceIn:tc(cut.src,fps),sourceOut:tc(cut.out,fps),
      nearCut:point.split(':').length<4 && cut.end<frame+fps};
  });
  return {rows,origin:tc(zero,fps),count:cuts.length,fps};
}
