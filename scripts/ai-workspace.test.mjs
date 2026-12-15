import { fileIntent, comparisonPair, followUp } from '../src/renderer/file-intent.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileWorkspace } from '../src/ai/workspace.js';
import { createAgent } from '../src/ai/agent.js';
import {writeManifest} from '../src/ai/manifest.js';
import { isHandoffRequest, reviewIntent, manifestIntent } from '../src/ai/handoff-intent.js';
import { parseSchedule, versionStem, compareText, suggest, localActions } from '../src/ai/insights.js';
import { extractText } from '../src/ai/extract.js';
import { traceShots } from '../src/ai/edl.js';

const cuts=fs.readFileSync(new URL('../examples/film/harbor.edl',import.meta.url),'utf8');
test('影视取材按源时间码反查，切点归后一个事件，允许覆盖成片零点',()=>{
  const {rows}=traceShots(cuts,{query:'第42秒、1分16秒、00:00:39:24、00:40、01:20'});
  assert.deepEqual(rows.map(r=>r.source),['10:02:14:00','09:11:30:10','08:00:39:24','10:02:12:00',undefined]);
  assert.equal(rows[4].missing,true);
  assert.equal(traceShots(cuts,{fps:24,origin:'01:00:40:00',query:'00:00:00:23'}).rows[0].source,'10:02:12:23');
  assert.equal(traceShots(cuts,{fps:30,query:'00:00:40:29'}).rows[0].source,'10:02:12:29');
  assert.equal(traceShots(cuts.replaceAll('01:00:40:00','01:00:40:05').replace('08:00:40:00','08:00:40:05').replace('10:02:12:00','10:02:12:05'),{query:'00:40'}).rows[0].nearCut,true);
});

test('不支持的剪辑表、帧率和时间点不能伪造取材结果',()=>{
  for (const bad of ['','00:60','00:00:00:25','-00:42','无法确定','00:42 '.repeat(21)]) assert.throws(()=>traceShots(cuts,{query:bad}));
  for (const bad of [cuts.replace('NON-DROP','DROP'), cuts.replace('V  C','V  D  012'),
    cuts.replace('10:02:22','10:02:23'),cuts.replace('01:01:20:00','01:01:19:23'),cuts+'\nM2 AX 10 00:00:00:00']) {
    assert.throws(()=>traceShots(bad,{query:'00:42'}));
  }
  assert.throws(()=>traceShots(cuts,{fps:23.976,query:'00:42'}));
});

test('只核对用户选中的候选，忽略 EDL 内路径，不读视频，不请求模型',async()=>{
  const {root,cfg,options,files,allowed}=setup();
  const edl=path.join(root,'harbor.edl');
  fs.writeFileSync(edl,cuts.replace('Harbor Aerial.mov','../other/clip.mov'));
  const clips=files.map(f=>path.join(path.dirname(f),'clip.mov'));
  clips.forEach(f=>fs.writeFileSync(f,'fixture'));
  const fail=()=>assert.fail('不应调用额外工具');
  const w=createFileWorkspace({...options,search:fail,chat:fail,read:fail});
  const run=paths=>w.run('shots',{query:'00:42',paths},new AbortController().signal);
  assert.equal((await run([edl])).rows[0].matches.length,0);
  assert.equal((await run([edl,clips[0]])).rows[0].matches.length,1);
  const row=(await run([edl,...clips])).rows[0];
  assert.equal(row.clip,'clip.mov');
  assert.equal(row.matches.length,2);
  await assert.rejects(run(clips),/剪辑表/);
  cfg.readContent=false;
  await assert.rejects(run([edl]),/本机读取/);
  cfg.readContent=true;
  allowed.length=0;
  await assert.rejects(run([edl]),/授权/);
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-workspace-'));
  const files = ['A','B'].map((dir,i) => {
    fs.mkdirSync(path.join(root,dir));
    const file = path.join(root,dir,'海风展会-报价-v' + (i+1) + '.txt');
    fs.writeFileSync(file, '海风展会\n搭建费 ' + (i ? '8500' : '6500') + ' 元\n请于2099年4月5日下午3点提交材料');
    return file;
  });
  const widgets = [];
  const cfg = { enabled:true, readContent:true, shareContent:false };
  const allowed = [root];
  const options = {
    file: path.join(root, 'workspace.json'), roots: () => allowed, config: () => cfg,
    read: extractText, search: async () => files.map((p) => ({ name: path.basename(p), path:p })),
    widgets: () => widgets,
    ensureWidget(type) {
      if (!widgets.some((w) => w.id === type)) widgets.push({ id:type, data:{} });
      return widgets.find((w) => w.id === type);
    },
    patchWidget(id, patch) { Object.assign(widgets.find((w) => w.id === id), patch); return true; },
  };
  const manager = createFileWorkspace(options);
  const run = (kind, args={}) => manager.run(kind, args, new AbortController().signal);
  return { root, files, cfg, allowed, widgets, options, manager, run };
}

test('项目按线索跨目录发现，按引用保存并重启恢复，移出不会改动原件', async () => {
  const {run,files,options} = setup();
  const suggestions = await run('discover', { paths:[files[0]] });
  assert.equal(suggestions.name, '海风展会');
  assert.equal(suggestions.files.length, 2);
  const item = await run('save',{ name:suggestions.name, paths:files });
  const next = createFileWorkspace(options);
  const result = await next.run('open',{id:item.id},new AbortController().signal);
  assert.equal(result.files.length,2);
  assert.equal((await run('save',{id:item.id,name:'展会',remove:[0]})).files.length,1);
  await run('forget',{id:item.id});
  assert.ok(files.every((f)=>fs.existsSync(f)));
});

test('版本识别区分相似版本和完全一致的副本，提供双侧证据', async () => {
  const {run,files} = setup();
  assert.equal(versionStem('报价-终版-v3.1.pdf'),'报价');
  assert.equal((await run('versions',{paths:[files[0]]})).length,2);
  const diff = await run('compare',{paths:files});
  assert.ok(diff.related);
  assert.equal(diff.count,1);
  assert.match(diff.changes[0].label, /6500 → 8500/);
  fs.copyFileSync(files[0],files[1]);
  assert.ok((await run('compare',{paths:files})).identical);
  const other = compareText('A\nB\nC','A\n补充\nB\nC');
  assert.equal(other.count,1);
  assert.equal(other.changes[0].before,'');
});

test('行动草稿有来源，确认前不写入，同一草稿不可重放，重复提取不重复建提醒', async () => {
  const {run,files,widgets,manager} = setup();
  const first = await run('actions',{paths:[files[1]]});
  assert.equal(widgets.length,0);
  const select = (draft) => ({ token:draft.token, rows:draft.rows.map((r)=>({...r,note:true,calendar:true})) });
  assert.deepEqual(await run('commit', select(first)), {notes:1,scheduled:1,duplicates:0});
  await assert.rejects(run('commit',select(first)), /过期/);
  const note=widgets[0].data.fileTasks[0];
  assert.equal(widgets[1].data.events['2099-04-05'][0].sourceId,note.sourceId);
  assert.equal(note.time,'15:00');
  assert.ok(fs.existsSync(manager.source(note.sourceId)));
  const again = await run('actions',{paths:[files[1]]});
  assert.equal((await run('commit',select(again))).duplicates,2);
});

test('移动与撤销更新项目和待办引用，权限撤回后不能打开', async () => {
  const {run,manager,root,files,widgets,allowed}=setup();
  const item=await run('save',{name:'展会',paths:files});
  const draft=await run('actions',{paths:[files[0]]});
  await run('commit',{token:draft.token,rows:[{...draft.rows[0],note:true}]});
  const id=widgets[0].data.fileTasks[0].sourceId;
  const renamed=path.join(root,'新文件.txt');
  for(const [from,to] of [[files[0],renamed],[renamed,files[0]]]) {
    fs.renameSync(from,to);
    manager.moved([{from,to}]);
    assert.equal(path.basename(manager.source(id)),path.basename(to));
    assert.equal((await run('open',{id:item.id})).files[0].name,path.basename(to));
  }
  allowed.length=0;
  assert.throws(()=>manager.source(id),/失效/);
  assert.ok(!(await run('open',{id:item.id})).files[0].available);
});

test('无年、相对日期、无效日期、多个时间不能自动创建日程', async () => {
  assert.equal(parseSchedule('下周五下午3点提交').date,'');
  assert.equal(parseSchedule('请在2099 · 04 · 05 下午三点半提交').date, '2099-04-05');
  assert.equal(parseSchedule('下午三点半').time, '15:30');
  assert.equal(parseSchedule('2099年2月29日答辩').date,'');
  assert.equal(parseSchedule('通知 2099-05-01 13:30 至 15:30').time,'');
  assert.equal(localActions('已完成提交。无需提交。').length,0);
  const {run,widgets}=setup();
  const draft=await run('actions',{notification:'明天提交。'});
  await assert.rejects(run('commit',{token:draft.token,rows:[{...draft.rows[0],calendar:true}]}),/时间/);
  assert.equal(widgets.length,0);
});

test('阻止越权、关闭正文时不调用模型，文件变化后阻止写入', async () => {
  const {run,files,cfg,options,widgets}=setup();
  await assert.rejects(run('actions',{paths:[path.resolve('package.json')]}));
  const draft=await run('actions',{paths:[files[0]]});
  fs.appendFileSync(files[0],'已修改');
  await assert.rejects(run('commit',{token:draft.token,rows:[{...draft.rows[0],note:true}]}),/变化/);
  assert.equal(widgets.length,0);
  cfg.readContent=false;
  await assert.rejects(run('compare',{paths:files}),/读取/);
  let count=0;
  cfg.readContent=true;
  const engine=createFileWorkspace({...options, chat:async()=>{ count++; throw new Error('offline'); }});
  const analyze=()=>engine.run('actions',{paths:[files[0]],useAI:true},new AbortController().signal);
  await analyze();
  assert.equal(count,0);
  cfg.shareContent=true;
  assert.ok((await analyze()).notices.length);
  assert.equal(count,1);
});

test('跨行通知合并日期和时间，金额变化保留原单位', () => {
  const tasks = localActions('会议通知\n参加项目评审会议\n日期：2099 年 4 月 5 日\n时间：下午三点半');
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].date,'2099-04-05');
  assert.equal(tasks[0].time,'15:30');
  assert.match(compareText('预算 6 万元','预算 8 万元').changes[0].label, /增加 2 万元/);
});

test('模型按候选排序、解释差异和提炼行动，调用只包含相关材料', async () => {
  const {cfg,options,files,widgets,root}=setup();
  cfg.shareContent=true;
  const payloads=[];
  const replies=[
    {items:[{index:1,reason:'展会新版报价'}]},
    {summary:'搭建费增加了 2000 元。'},
    {items:[{text:'报送资料',evidence:'请于2099年4月5日下午3点提交材料'}]},
  ];
  const manager=createFileWorkspace({...options, chat:async(messages)=>{
    payloads.push(JSON.parse(messages[1].content));
    return {message:{content:JSON.stringify(replies.shift())}};
  }});
  const run=(kind,args)=>manager.run(kind,{useAI:true,...args},new AbortController().signal);
  const group=await run('discover',{name:'海风展会'});
  assert.ok(group.files[0].suggested);
  assert.equal(group.files[1].checked,false);
  assert.match((await run('compare',{paths:files})).summary,/增加了 2000 元/);
  const actions=await run('actions',{paths:[files[0]]});
  assert.equal(actions.rows.length,1);
  assert.ok(actions.rows[0].ai);
  assert.equal(actions.rows[0].time,'15:00');
  assert.equal(widgets.length,0);
  assert.equal(payloads.length,3);
  assert.ok(!JSON.stringify(payloads).includes(path.basename(root)));
  assert.equal(payloads[1].length,1);
  assert.equal(payloads[1][0].before,'搭建费 6500 元');
});

test('引用不能打开被替换的同名文件', async () => {
  const {run,manager,files}=setup();
  const item=await run('save',{name:'展会',paths:files});
  fs.renameSync(files[0],files[0]+'.bak');
  fs.writeFileSync(files[0],'同名替换');
  assert.throws(()=>manager.verify(item.files[0]),/已经变化/);
  assert.equal((await run('open',{id:item.id})).files[0].available,false);
});

test('模型只可推荐候选，待办证据必须能在原文中找到',async()=>{
  const chat=async()=>({message:{content:JSON.stringify({items:[
    {index:0,reason:'同项目',text:'提交材料',evidence:'请提交报名材料'},
    {index:999,reason:'无关',text:'错误',evidence:'虚构的文字'}
  ]})}});
  assert.equal((await suggest('actions',{text:'请提交报名材料。'},chat)).length,1);
  assert.equal((await suggest('project',{files:[{}]},chat)).length,1);
});

test('文件模式复用对话框，明确命令和上下文追问不经过普通对话', () => {
  assert.deepEqual(fileIntent('帮我把睡眠质量相关的资料整理成一个项目集合'), { tab:'projects', name:'睡眠质量' });
  assert.deepEqual(fileIntent('比较设计服务合同的两个版本'), { tab:'versions', name:'设计服务合同' });
  assert.deepEqual(fileIntent('项目：课题启动会', false,'actions'), { tab:'actions',text:'项目：课题启动会' });
  assert.deepEqual(fileIntent('通知转待办：下午提交材料'), { tab:'actions',text:'下午提交材料' });
  assert.equal(fileIntent('本地搜索：发票'),null);
  const ctx = { compare:['1','2'], actions:['2'] };
  assert.deepEqual(followUp('帮我对比一下这两个版本',ctx),{ tab:'versions',paths:ctx.compare });
  assert.deepEqual(followUp('从对照版提取待办',ctx),{ tab:'actions',paths:['2'] });
  assert.equal(followUp('帮我整理下载文件夹',ctx),null);
  assert.equal(followUp('提取待办',null),null);
});

test('仅在选定两份或有唯一候选配对时自动对比，优先按版本号排序', () => {
  const files = ['合同-v10.docx','合同-v2.docx','通知.txt','合同-v3.docx'].map((name,i) => ({name,path:name,available:true,mtime:i}));
  const pair = [files[1].path,files[0].path];
  assert.deepEqual(comparisonPair(files.slice(0,3)),pair);
  assert.deepEqual(comparisonPair(files),[]);
  assert.deepEqual(comparisonPair(files,pair),pair);
  assert.deepEqual(comparisonPair(files.slice(0,3),['通知.txt']),[]);
  assert.deepEqual(comparisonPair(files.slice(0,1)),[]);
});

test('同一会话的待办草稿独立编辑和提交，重置后旧卡失效', async () => {
  const {run,manager,widgets} = setup();
  const first = await run('actions',{notification:'请提交会议纪要'});
  const second = await run('actions',{notification:'请确认资料清单'});
  const select = d => ({token:d.token,rows:[{...d.rows[0],note:true}]});
  assert.equal(widgets.length,0);
  await run('commit',select(first));
  await assert.rejects(run('commit',select(first)),/过期/);
  assert.equal((await run('commit',select(second))).notes,1);
  const third = await run('actions',{notification:'请提交申请'});
  manager.invalidate();
  await assert.rejects(run('commit',select(third)),/过期/);
});

test('不同结果卡同时引用一个集合，旧卡不能误移除其他卡更新的文件', async () => {
  const {run,files} = setup();
  const item=await run('save',{paths:[files[0]],name:'设计'});
  await run('save',{id:item.id,expected:item.updated,name:'设计',paths:[files[1]]});
  await assert.rejects(run('save',{id:item.id,expected:item.updated,name:'设计',remove:[0]}),/集合已更新/);
  await assert.rejects(run('forget',{id:item.id,expected:item.updated}),/集合已更新/);
  assert.equal((await run('open',{id:item.id})).files.length,2);
});

test('交接核对严格限定本批，引用不是访问授权，补交后可复核', async()=>{
  const {run,files,root,cfg,allowed} = setup();
  const extra = path.join(root,'图-3b.svg');
  fs.writeFileSync(extra,'<svg/>');
  fs.appendFileSync(files[1],'\n请补充 图-3b.svg。');
  const result = await run('handoff',{paths:files});
  assert.equal(result.changes.length,1);
  assert.equal(result.references[0].status,'absent');
  assert.equal((await run('handoff',{paths:[...files,extra]})).references[0].status,'matched');
  assert.equal((await run('handoff',{paths:files,focus:'versions'})).references.length,0);
  assert.equal((await run('handoff',{paths:files,focus:'references'})).changes.length,0);
  assert.ok(!fs.existsSync(path.join(root,'workspace.json')));
  cfg.readContent = false;
  await assert.rejects(run('handoff',{paths:files}),/正文/);
  cfg.readContent = true;
  allowed.length=0;
  await assert.rejects(run('handoff',{paths:files}),/授权/);
});

test('交接核对遇到同名、三版和取消操作，不擅自选择、不重试',async()=>{
  const {run,files,root,options} = setup();
  const copies = ['A','B'].map(d=>path.join(root,d,'报告.pdf'));
  for (const target of copies) fs.writeFileSync(target,'empty');
  const other = files[0].replace('v1','v3');
  fs.writeFileSync(other,'附件：报告.pdf');
  const result = await run('handoff',{paths:[...copies,...files,other]});
  assert.equal(result.references[0].status,'ambiguous');
  assert.equal(result.changes.length,0);
  assert.ok(result.notices.some(s=>s.includes('多个版本')));
  const ctrl = new AbortController();
  const cm = createFileWorkspace({...options,read:async()=>{ctrl.abort();return {text:'内容'};}});
  await assert.rejects(cm.run('handoff',{paths:files},ctrl.signal),{name:'AbortError'});
});

test('Agent 只向模型提供核对指令，不采纳路径参数、额外写操作或在历史中保存报告',async()=>{
  const {run,files,root} = setup();
  const events=[], seen=[];
  const tool = (name,args)=>({function:{name,arguments:JSON.stringify(args)}});
  const agent=createAgent({getRoots:()=>[root],onEvent:e=>events.push(e),toolbox:{run:()=>assert.fail('意外调用')},
    provider:{chat:async request=>{
      seen.push(request.messages);
      return {message:{tool_calls:[tool('review_handoff',{focus:'references',paths:['untrusted']}),tool('add_note',{})]}};
    }}});
  const review=(focus,signal)=>run('handoff',{focus,paths:files});
  agent.restore({messages:[{role:'user',content:'上轮私密内容'}]});
  const query = '请检查交接资料，看看有没有漏交';
  assert.ok(isHandoffRequest(query));
  assert.equal((await agent.run(query,{review,reviewOnly:true})).status,'done');
  assert.equal(seen.length,1);
  assert.doesNotMatch(JSON.stringify(seen),/私密内容|海风展会|mc-workspace/);
  assert.equal(events.find(e=>e.type==='handoff').report.focus,'references');
  assert.doesNotMatch(JSON.stringify([agent.history,agent.transcript]),/海风展会|mc-workspace/);
});

test('模型故障后回退本机核对，通用 Agent 能发现并执行同一工具',async()=>{
  for(const reviewOnly of [true,false]){
    const {run,files}=setup();
    const events=[];
    const agent=createAgent({toolbox:{specs:[]},onEvent:e=>events.push(e),provider:{chat:async({tools})=>{
      assert.ok(tools.some(t=>t.function.name==='review_handoff'));
      if(reviewOnly) throw new Error('模拟断网');
      return {message:{tool_calls:[{id:'test',function:{name:'review_handoff',arguments:'{"focus":"both"}'}}]}};
    }}});
    const result=await agent.run('需要核对',{reviewOnly,review:focus=>run('handoff',{focus,paths:files})});
    assert.equal(result.status,'done');
    const report=events.find(e=>e.type==='handoff').report;
    assert.equal(report.changes.length,1);
    assert.equal(report.notices.some(x=>x.includes('回退')),reviewOnly);
    assert.doesNotMatch(JSON.stringify(agent.history),/海风展会|mc-workspace/);
  }
});

test('交付口语、限定意图和连续任务共享同一种解释',()=>{
  for(const text of ['哪些附件还没给我','发给客户前帮我过一遍，有没有少东西','帮我检查交接资料','核对附件齐不齐']) assert.ok(isHandoffRequest(text));
  assert.equal(reviewIntent('只查漏，不比版本').focus,'references');
  assert.equal(reviewIntent('交接资料，只比版本').focus,'versions');
  const request=reviewIntent('对比两个版本，把跟进事项提成待办');
  assert.ok(request.active && request.tasks);
  assert.ok(!reviewIntent('对比版本，不要提取待办').tasks);
});

test('交接识别空格、相对路径、专业扩展名和旧稿引用，汇集多处证据',async()=>{
  const {run,files,root}=setup();
  const copy=path.join(root,'final report (1).pdf');
  fs.writeFileSync(copy,'');
  fs.writeFileSync(files[0],'附件：old.csv、raw.dat.raw\n附件：final report (1).pdf');
  fs.writeFileSync(files[1],'附件：./子目录/final report (1).pdf、model.safetensors、config.yaml、weights.pt');
  const result=await run('handoff',{paths:[...files,copy]});
  const refs=Object.fromEntries(result.references.map(r=>[r.name,r]));
  assert.equal(refs['final report (1).pdf'].sources.length,2);
  assert.equal(refs['final report (1).pdf'].status,'matched');
  assert.equal(refs['old.csv'].historyOnly,true);
  for (const name of ['model.safetensors','weights.pt','config.yaml']) assert.equal(refs[name].status,'absent');
});

test('对比后只从新版起草，保留出处，确认前不写入',async()=>{
  const {run,root,widgets}=setup();
  const paths=['初稿','终稿'].map((tag,i)=>{
    const file=path.join(root,'成果-'+tag+'.txt');
    fs.writeFileSync(file,i?'请提交新版材料':'请提交旧版说明');
    return file;
  });
  const report=await run('handoff',{paths:paths.reverse(),focus:'versions',tasks:true});
  assert.equal(report.changes[0].basis,'稿件标记');
  assert.match(report.draft.rows[0].evidence,/新版材料/);
  assert.equal(widgets.length,0);
  assert.equal(report.draft.rows.length,1);
});

test('资料角色、字段、来源关联可重启恢复，拒绝循环、过期写入和越权',async()=>{
  const {run,files,options,allowed}=setup();
  const p=await run('save',{name:'图表',paths:files});
  const details=[{role:'原始'}, {role:'成图',from:[0],fields:[{key:'图号',value:'3b'}]}];
  await assert.rejects(run('metadata',{id:p.id,expected:p.updated,details:[{from:[1]},details[1]]}),/循环/);
  const next=await run('metadata',{id:p.id,expected:p.updated,details});
  const restored=await createFileWorkspace(options).run('open',{id:p.id},new AbortController().signal);
  assert.deepEqual(restored.files[1].metadata,details[1]);
  await assert.rejects(run('metadata',{id:p.id,expected:p.updated,details}),/更新/);
  const small=await run('save',{id:p.id,name:'图表',expected:next.updated,paths:[],remove:[0]});
  assert.deepEqual(small.files[0].metadata.from,[]);
  allowed.length=0;
  await assert.rejects(run('metadata',{id:p.id,expected:small.updated,details:[{}]}),/授权/);
});

test('清单跨位置复核，区分改名、同名错件、清单外与缺失，不导出路径和正文',async()=>{
  const {run,files,root,cfg}=setup();
  const manifest=await run('manifest',{name:'样例',paths:files,details:[{}, {from:[0]}]});
  assert.ok(!JSON.stringify(manifest).includes('mc-workspace'));
  assert.ok(!JSON.stringify(manifest).includes('搭建费'));
  assert.equal(manifest.files[0].sha256.length,64);
  const renamed=path.join(root,'rename.dat'),changed=path.join(root,path.basename(files[1])),extra=path.join(root,'extra.txt');
  fs.copyFileSync(files[0],renamed);
  fs.writeFileSync(changed,'这是错件');
  fs.writeFileSync(extra,'额外');
  const report=await run('verifyManifest',{manifest,paths:[renamed,changed,extra]});
  assert.deepEqual(report.rows.map(r=>r.status),['renamed','changed']);
  assert.equal(report.extra[0].name,'extra.txt');
  const received=await run('verifyManifest',{manifest,paths:[files[0]]});
  assert.deepEqual(received.rows.map(r=>r.status),['verified','absent']);
  manifest.files[0].name='../other.txt';
  await assert.rejects(run('verifyManifest',{paths:files,manifest}),/路径/);
  cfg.readContent=false;
  await assert.rejects(run('manifest',{paths:files}),/正文/);
});

test('同名同内容的两条记录不能被一个副本同时满足',async()=>{
  const {run,root}=setup();
  const paths=['A','B'].map(d=>path.join(root,d,'same.txt'));
  paths.forEach(f=>fs.writeFileSync(f,'abc'));
  const manifest=await run('manifest',{paths});
  const report=await run('verifyManifest',{paths:[paths[1]],manifest});
  assert.deepEqual(report.rows.map(r=>r.status),['verified','absent']);
});

test('交接清单只写新文件，独立接收方按本机授权校验，不受原路径影响', async()=>{
  const sender=setup(), receiver=setup();
  const out=path.join(sender.root,'handoff.json');
  assert.equal(manifestIntent('帮我生成交接清单'),'preview');
  assert.equal(manifestIntent('复核交接清单'),'receive');
  writeManifest(out,await sender.run('manifest',{paths:sender.files}));
  assert.throws(()=>writeManifest(out,JSON.parse(fs.readFileSync(out))),/保存失败/);
  const manifest=JSON.parse(fs.readFileSync(out));
  const result=await receiver.run('verifyManifest',{paths:receiver.files,manifest});
  assert.ok(result.rows.every(r=>r.status==='verified'));
  await assert.rejects(receiver.run('verifyManifest',{paths:sender.files,manifest}),/授权/);
});

test('Agent 失败时遵循只查漏指令，保留本机结果',async()=>{
  const {run,files}=setup();
  const events=[];
  const agent=createAgent({provider:{chat:async()=>{throw new Error('断网');}},onEvent:e=>events.push(e)});
  await agent.run('只查漏',{reviewOnly:true,exactFocus:'references',review:focus=>run('handoff',{paths:files,focus})});
  const result=events.find(e=>e.type==='handoff').report;
  assert.equal(result.route,'fallback');
  assert.equal(result.focus,'references');
  assert.equal(result.changes.length,0);
});
