import React, { useEffect, useState } from 'react';

function note(report) {
  return [report.name+' · '+report.fps+' fps · 成片零点 '+report.origin+' · EDL 线索，需核对原片',
    ...report.rows.map(r=>r.missing ? r.point+' · 无对应事件' :
      [r.point,'事件 '+r.id,'卷 '+r.reel,r.clip||'未注明素材名','源位置 '+r.source,
       '源区间 '+r.sourceIn+' – '+r.sourceOut,r.nearCut?'本秒内另有切点':''].filter(Boolean).join(' · '))
  ].join('\n');
}

export function ShotList({request,run,open,setCaption,attachments}) {
  const demo=!!request.reviewOptions?.demo;
  const [paths,setPaths]=useState(request.paths);
  const [query,setQuery]=useState(request.text||'');
  const [fps,setFps]=useState(25);
  const [origin,setOrigin]=useState('');
  const [report,setReport]=useState(null);
  const lookup=(chosen=paths)=>run(async call=>{
    setReport(null);
    const result=await call('shots',{paths:chosen,query,origin,fps,demo});
    setPaths(chosen);
    setReport(result);
    setCaption(result.name+' · '+result.rows.length+' 个时间点');
  });
  useEffect(()=>{ if (query) lookup(); },[]);
  const extra=[...new Set([...paths,...attachments.filter(p=>!/\.edl$/i.test(p))])];
  const reset=()=>{ setReport(null); setCaption(''); };
  return <div className="fd-review fd-shots">
    <div className="fd-hint">{demo?'内置样例 · harbor.edl':paths.find(p=>/\.edl$/i.test(p))?.split(/[\\/]/).pop()} · 仅本机处理 · 请核实帧率和成片零点</div>
    <div className="fd-line">
      <input aria-label="成片时间点" className="fd-grow" value={query} placeholder="00:42、01:16" maxLength={6000}
        onChange={e=>{setQuery(e.target.value);reset();}} onKeyDown={e=>{if(e.key==='Enter' && !e.nativeEvent.isComposing && query.trim()) lookup();}}/>
      <select aria-label="帧率" value={fps} onChange={e=>{setFps(Number(e.target.value));reset();}}>
        {[24,25,30].map(rate=><option key={rate} value={rate}>{rate} fps</option>)}
      </select>
      <button className="primary" disabled={!query.trim()} onClick={()=>lookup()}>查镜头</button>
    </div>
    <details><summary>成片零点 · {origin || (report ? '首条事件 '+report.origin : '默认首条视频事件')}</summary>
      <label>成片第一帧对应的序列时间码 <input aria-label="成片零点" value={origin} placeholder="01:00:00:00" maxLength={11}
        onChange={e=>{setOrigin(e.target.value);reset();}}/></label>
      <small> 清空恢复默认。只支持整数帧率、非跳帧、单轨直切。仅查询明确的时间点。</small>
    </details>
    {report?.rows.map((r,i)=><div className="fd-diff" key={i}>
      <b>{r.point}　{r.missing?'EDL 内无对应事件':r.clip || '未注明素材名'}</b>
      {!r.missing && <>
        <div>源时间码 <strong>{r.source}</strong>　卷 {r.reel} · 事件 {r.id}</div>
        <div className="fd-hint">源区间 {r.sourceIn} – {r.sourceOut}（不含出点）</div>
        {r.nearCut && <div className="fd-label">这一秒内还有切点，请指定到帧。</div>}
        {!demo && r.clip && <div className="fd-label">{r.matches.length>1?'有多份同名候选，请核对原片':r.matches.length?'仅名称相符，需核实来源':'所选文件中未见同名候选'}</div>}
        {r.matches.map(f=><button className="fd-link" key={f.path} title={f.path} onClick={()=>open(f,true)}>定位 · {f.path}</button>)}
      </>}
    </div>)}
    {report && <details><summary>取材单 · 可复制，不含候选路径</summary>
      <textarea readOnly rows={4} aria-label="取材单" value={note(report)} onFocus={e=>e.target.select()}/>
    </details>}
    {!demo && <div className="fd-foot">
      {extra.length>paths.length ? <button disabled={!query.trim() || extra.length>200} onClick={()=>lookup(extra)}>加入所选 {extra.length-paths.length} 份并复查</button>
        : <small>可补拖候选文件核对名称。不会沿剪辑表中的路径查找。</small>}
    </div>}
  </div>;
}
