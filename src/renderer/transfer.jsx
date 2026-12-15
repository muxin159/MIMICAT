import React, { useState } from 'react';

const statusText = {
  verified:'名称与内容一致', renamed:'改名 · 内容一致', changed:'同名 · 内容不同',
  absent:'本批未见', unread:'无法读取',
};

function Metadata({file,files}) {
  return <>
    {file.role && <span> · {file.role}</span>}
    {file.from.length>0 && <div>来源 · {file.from.map(n=>'#'+(n+1)+' '+files[n].name).join('、')}</div>}
    {file.fields.map(p=><div key={p.key}>{p.key} · {p.value}</div>)}
  </>;
}

function Verification({result}) {
  const {project,rows,extra,unread} = result;
  const same = rows.filter(r=>r.status==='verified').length;
  return <section className="fd-verification">
    <strong>{project || '接收复核'} · {same}/{rows.length} 项名称与内容一致</strong>
    <div className="fd-hint">仅与所选清单的 SHA-256 核对。请另行确认清单来源可信。</div>
    {rows.map(({file,status,actual},i)=><details key={i} className={status==='verified'?'':'fd-attention'}>
      <summary>#{i+1} {file.name} · {statusText[status]}{status==='renamed' && ' → '+actual.name}</summary>
      <Metadata file={file} files={rows.map(r=>r.file)}/>
      <div className="fd-hint">预期 {file.size} 字节 · {file.sha256}</div>
      {actual && <div className="fd-hint">实际 {actual.size} 字节 · {actual.sha256}</div>}
    </details>)}
    {extra.length>0 && <p>清单外 · {extra.map(f=>f.name).join('、')}</p>}
    {unread.length>0 && <p>无法读取 · {unread.join('、')}</p>}
  </section>;
}

export function Transfer({files,run,project,onSaved,attachments=[],initialPreview}) {
  const [name,setName] = useState(project?.name||'');
  const [details,setDetails] = useState(()=>files.map(f=>f.metadata||{role:'',fields:[],from:[]}));
  const [index,setIndex] = useState(0);
  const [preview,setPreview] = useState(initialPreview);
  const [saved,setSaved] = useState(false);
  const [receipt,setReceipt] = useState(null);
  const [incoming,setIncoming] = useState(null);
  const selected=details[index];
  const paths=files.map(f=>f.path);
  const combined=[...new Set([...paths,...attachments])];
  const update = patch => {
    setDetails(prev=>prev.map((d,i)=>i===index?{...d,...patch}:d));
    setPreview(null); setSaved(false);
  };
  const verify = (manifest,items=paths)=>run(async call=>{
    setReceipt(null);
    setReceipt(await call('verifyManifest',{paths:items,manifest}));
  });
  const load = file => run(async call=>{
    setReceipt(null); setIncoming(null);
    if (file.size>3*1024*1024) throw new Error('清单不能超过 3 MB');
    let manifest;
    try { manifest=JSON.parse(await file.text()); } catch { throw new Error('请选择有效的 JSON 清单'); }
    const result=await call('verifyManifest',{paths,manifest});
    setIncoming(manifest); setReceipt(result);
  });
  return <div className="fd-transfer">
    <div className="fd-line">
      <strong className="fd-grow">{files.length} 份原件 · 本机校验</strong>
      <label className="fd-import">导入清单并复核
        <input type="file" accept=".json" aria-label="导入清单并复核" onChange={e=>{
          const file=e.target.files?.[0]; e.target.value=''; if(file) load(file);
        }}/>
      </label>
    </div>
    <div className="fd-hint">接收方先选择收到的文件，再导入对方的 JSON 清单。仅核对这批文件，清单不会授予访问权限。</div>
    {receipt && <><Verification result={receipt}/>
      <button onClick={()=>verify(incoming,combined)} disabled={combined.length>200}>重新复核{combined.length>paths.length?' · 包含新增选择共 '+combined.length+' 份':''}</button>
    </>}
    <details open={!receipt}>
      <summary>交付方 · 资料关系与清单</summary>
      {!project && <input className="fd-wide" aria-label="清单名称" placeholder="项目名（可选）" maxLength={48} value={name}
        onChange={e=>{setName(e.target.value);setPreview(null);setSaved(false);}}/>}
      <select className="fd-wide" aria-label="选择要标注的文件" value={index} onChange={e=>setIndex(Number(e.target.value))}>
        {files.map((f,i)=><option value={i} key={f.path}>#{i+1} {f.name} · {f.path}</option>)}
      </select>
      <input className="fd-wide" aria-label="资料角色" maxLength={48} placeholder="资料角色，如原始数据、处理脚本、最终图" value={selected.role} onChange={e=>update({role:e.target.value})}/>
      {files.length>1 && <details>
        <summary>从哪些文件生成 · 已关联 {selected.from.length} 份</summary>
        {files.map((f,i)=>i!==index && <label key={i}><input type="checkbox" checked={selected.from.includes(i)}
          onChange={e=>update({from:e.target.checked?[...selected.from,i]:selected.from.filter(n=>n!==i)})}/>#{i+1} {f.name}</label>)}
      </details>}
      {selected.fields.map((pair,i)=><div key={i} className="fd-line">
        {['key','value'].map(k=><input key={k} className="fd-grow" aria-label={k==='key'?'字段名':'字段值'} maxLength={k==='key'?32:160}
          placeholder={k==='key'?'字段，如图号':'内容，如 3b'} value={pair[k]}
          onChange={e=>update({fields:selected.fields.map((p,j)=>j===i?{...p,[k]:e.target.value}:p)})}/>)}
        <button aria-label="删除字段" onClick={()=>update({fields:selected.fields.filter((_,j)=>i!==j)})}>×</button>
      </div>)}
      <div className="fd-line">
        <button className="fd-link" disabled={selected.fields.length>=8} onClick={()=>update({fields:[...selected.fields,{key:'',value:''}]})}>＋ 自定义字段</button>
        {project && <button onClick={()=>run(async call=>onSaved(await call('metadata',{id:project.id,expected:project.updated,details})))}>保存到集合</button>}
        <button className="primary" onClick={()=>run(async call=>{
          setSaved(false); setPreview(null);
          setPreview(await call('manifest',{paths,name,details}));
        })}>计算 SHA-256 并预览</button>
      </div>
      <small>{project?'保存到集合后可在本机重用。':'临时标注随卡片关闭而清除。'}生成指纹需要完整读取所选文件。</small>
      {preview && <section className="fd-preview">
        <strong>清单快照 · {preview.project || '未命名'} · {preview.files.length} 项</strong>
        <p>仅包含下列名称、字节数、SHA-256 和标注。请检查手填字段中的隐私信息。原件需另行交付。</p>
        {preview.files.map((f,i)=><div key={i}>#{i+1} {f.name}<Metadata file={f} files={preview.files}/>
          <div className="fd-hint">{f.size} 字节 · {f.sha256}</div></div>)}
        <button className="primary" onClick={()=>run(async call=>setSaved((await call('exportManifest',{manifest:preview})).saved))}>导出 JSON 清单</button>
        {saved && <span> 已保存</span>}
      </section>}
    </details>
  </div>;
}

export function BatchTransfer({request,run,attachments,setCaption}) {
  const [files,setFiles]=useState([]);
  const [initialPreview,setPreview]=useState(null);
  React.useEffect(()=>{run(async call=>{
    const result=await call('discover',{paths:request.paths,onlySelected:true});
    setFiles(result.files); setCaption(result.files.length+' 份');
    if(request.reviewOptions?.manifest==='preview') setPreview(await call('manifest',{paths:request.paths}));
  });},[]);
  return files.length ? <Transfer key={initialPreview?'preview':'edit'} {...{files,run,attachments,initialPreview}}/> : null;
}
