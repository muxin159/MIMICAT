import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { changeCredentials, endpoint, normalizeAiConfig, publicAiConfig, readAiConfig, writeAiConfig } from '../src/ai/config.js';
import { inferProvider } from '../src/ai/providers.js';
import { accessScope, guardPath, collectFiles, fileIdentity, previewFolder } from '../src/ai/paths.js';
import { withLibrary, shouldOfferFolders } from '../src/ai/config.js';
import { createFileIndex } from '../src/ai/index.js';
import { createToolbox } from '../src/ai/tools.js';
import { libraryIntent } from '../src/ai/library-intent.js';
import { authorizeLibrary, validateLibraryTarget } from '../src/ai/library.js';
import { reviewContent } from '../src/ai/content-consent.js';
import { createAgent } from '../src/ai/agent.js';
import { applyPlan, undoBatch, validatePlan } from '../src/ai/plans.js';

test('对话建库只采用用户明确给出的盘符或文件夹', () => {
  for (const text of ['在D盘建个主库', '帮我在 d 盘建立一个库', '在 D 盘创建文件库']) {
    assert.deepEqual(libraryIntent(text), { primary: true, target: 'D:\\MIMICAT 资料库' });
  }
  assert.deepEqual(libraryIntent('把 E:\\客户资料\\文件 A 设为补充库'), { primary: false, target: 'E:\\客户资料\\文件 A' });
  assert.equal(libraryIntent('建立主库 F:\\新文件').target, 'F:\\新文件');
  assert.equal(libraryIntent('在 D 盘建立一个叫视频的库').target, 'D:\\视频');
  assert.equal(libraryIntent('请在 E:\\资料 下创建主库').target, 'E:\\资料');
  assert.equal(libraryIntent('在主库里新建一个项目文件夹'), null);
  assert.equal(libraryIntent('创建主库').ask, true);
  assert.equal(libraryIntent('在D盘或E盘建库').ask, true);
  for (const text of ['别建库', '不要在C盘建立主库', '如何创建主库', '整理主库', '查找下载文件']) assert.equal(libraryIntent(text), null);
  for (const target of ['E:\\','E:\\..\\测试','E:\\用户\\.密钥','E:\\NUL','E:\\文件夹.','E:\\Windows\\目录','E:\\文件:流','库名','\\\\远程\\目录']) {
    assert.throws(() => validateLibraryTarget(target));
  }
});

test('建库确认前无读写，拒绝或配置变化不会创建目录，授权后不会移动已有文件', { skip: process.platform !== 'win32' }, async t => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-main-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const target = path.join(base, '项目', '未创建');
  let calls = 0;
  const options = { current: () => true, save: value => { calls++; return value; },
    confirm: async () => { assert.equal(fs.existsSync(target),false); return false; } };
  assert.equal((await authorizeLibrary(target, options)).canceled,true);
  assert.equal(fs.existsSync(path.dirname(target)),false);
  options.confirm = async () => true;
  await assert.rejects(authorizeLibrary(target, {...options,current:()=>false}),/重新确认/);
  assert.equal(calls,0);
  assert.equal(await authorizeLibrary(target, options),target);
  fs.writeFileSync(path.join(target,'原件.txt'),'原件');
  await authorizeLibrary(target, options);
  assert.equal(fs.readFileSync(path.join(target,'原件.txt'),'utf8'),'原件');
  const alias = path.join(base,'链接');
  fs.symlinkSync(target,alias,'junction');
  await assert.rejects(authorizeLibrary(path.join(alias,'绕过'),options), /链接/);
  assert.equal(fs.existsSync(path.join(target,'绕过')),false);
});

test('拒绝后移除预览和正文匹配，同一任务不重复打扰', async () => {
  const task = { signal: new AbortController().signal };
  let prompts = 0;
  const deny = async rows => { prompts++; assert.equal(rows.length,2); return false; };
  const details = await reviewContent('file_info',{ok:true,entries:[{path:'a',preview:'摘录'},{path:'b',preview:'原文'}]},task,deny);
  assert.deepEqual(details.entries,[{path:'a'},{path:'b'}]);
  for (const name of ['search_index','search_files']) {
    const result = await reviewContent(name,{ok:true,total:2,matches:[{path:'a',snippet:'内容'},{path:'b'}]},task,deny);
    assert.deepEqual(result.matches,[{path:'b'}]);
    assert.equal(result.total,1);
  }
  const read = await reviewContent('read_text_file',{ok:true,path:'a',content:'摘录'},task,deny);
  assert.equal(read.ok,false);
  assert.equal(prompts,1);
});

test('仅本次授权允许 Agent 自动继续，后续消息不重发正文或引用内容', async () => {
  let step = 0;
  const secret = '虚构的摘录用于单测';
  const seen = [];
  const agent = createAgent({
    provider: { async chat({messages}) {
      seen.push(JSON.stringify(messages));
      if (step++ === 0) return {message:{role:'assistant',content:'',tool_calls:[
        {id:'r1', type:'function',function:{name:'read_text_file',arguments:'{}'}}]}};
      return {message:{role:'assistant',content:step === 2 ? secret : '新问题'}};
    } },
    toolbox: { specs: [], run(name,args,task) {
      return reviewContent(name,{ok:true,path:'示例.txt',content:secret},task,async()=>true);
    } },
  });
  assert.equal((await agent.run('总结这份材料')).status,'done');
  assert.ok(seen[1].includes(secret));
  assert.equal(JSON.stringify(agent.history).includes(secret),false);
  await agent.run('接下来呢');
  assert.equal(seen[2].includes(secret),false);
});

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-privacy-'));
  const file = path.join(dir, 'ai-config.json');
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value) => Buffer.from(value.split('').reverse().join('')),
    decryptStringAsync: async (buf) => ({ result: buf.toString().split('').reverse().join('') }),
  };
  return { dir, file, storage, apiKey: randomUUID() };
}

test('旧版配置迁移，读取和修改普通设置保留密钥，渲染层不接收密文', async () => {
  const { file, apiKey, storage } = fixture();
  fs.writeFileSync(file, JSON.stringify({ apiKey, model:'example' }));
  const config = await readAiConfig(file, storage);
  assert.equal(config.keyStatus, 'protected');
  assert.ok(!fs.readFileSync(file,'utf8').includes(apiKey));
  assert.ok(!('encryptedKey' in publicAiConfig(config)));
  writeAiConfig(file, { ...config, hotkey:false });
  assert.equal((await readAiConfig(file,storage)).apiKey, apiKey);
  const locked = await readAiConfig(file, {});
  assert.equal(locked.keyStatus, 'locked');
  writeAiConfig(file,locked);
  assert.equal((await readAiConfig(file,storage)).apiKey, apiKey);
});

test('没有系统加密能力时新密钥仅在内存使用，短密钥不会被提示完整显示', async () => {
  const { file, storage } = fixture();
  const old = normalizeAiConfig({});
  const credentials = await changeCredentials(old, { apiKey:'demo' }, { ...storage, getSelectedStorageBackend:()=> 'basic_text' });
  const next = writeAiConfig(file, { ...old, ...credentials });
  assert.equal(next.keyStatus,'session');
  assert.ok(!JSON.stringify(publicAiConfig(next)).includes('demo'));
  assert.ok(!fs.readFileSync(file,'utf8').includes('demo'));
  assert.equal((await readAiConfig(file, storage)).apiKey, '');
});

test('切换厂商、修改地址、解密结果端点不匹配时拒绝沿用旧密钥',async()=>{
  const {file,storage,apiKey}=fixture();
  const old=normalizeAiConfig({shareContent:true});
  const config=writeAiConfig(file,{...old,...await changeCredentials(old,{apiKey},storage)});
  const baseUrl='https://example.org/v1';
  for(const patch of [{baseUrl},{provider:'custom'}]){
    const next=await changeCredentials(config,patch,storage);
    assert.equal(next.apiKey,'');
    assert.equal(next.encryptedKey,'');
    assert.equal(next.shareContent,false);
  }
  writeAiConfig(file,{...config,baseUrl});
  assert.equal((await readAiConfig(file,storage)).apiKey,'');
  await assert.rejects(changeCredentials(config,{baseUrl:'http://example.org/v1'},storage),/HTTPS/);
  assert.equal(endpoint('http://localhost:8000/v1/'),'http://localhost:8000/v1');
  assert.equal(endpoint('https://example.org/v1?token=example'),'');
  assert.equal(inferProvider('https://example.org/deepseek.com'),'custom');
});

test('扫描和按路径访问都排除隐藏目录、密钥文件及应用私有数据',async()=>{
  const {dir}=fixture();
  fs.mkdirSync(path.join(dir,'.cache'));
  for(const name of ['.cache/a.txt','ai-config.json','ai-sessions.json','private.pem','credentials.json','.env','证书.p12']){
    const file=path.join(dir,name);
    fs.writeFileSync(file,'fixture');
    assert.equal(guardPath([dir],file).ok,false);
  }
  fs.writeFileSync(path.join(dir,'报价单.md'),'fixture');
  assert.deepEqual((await collectFiles(dir)).files.map(f=>f.name),['报价单.md']);
});

test('超过授权上限不静默丢弃目录',()=>{
  const {dir,file}=fixture();
  assert.throws(()=>writeAiConfig(file,{roots:Array.from({length:13},(_,i)=>path.join(dir,String(i)))}),/12/);
  assert.ok(!fs.existsSync(file));
});

test('首次运行不授权，旧版隐含目录退出范围，重新选择可持久保留', async () => {
  const { dir, file, storage } = fixture();
  const desktop = path.join(dir,'desktop');
  const primary = path.join(dir,'main');
  const extra = path.join(dir,'extra');
  assert.deepEqual((await readAiConfig(file,storage,[desktop])).roots, []);
  fs.writeFileSync(file, JSON.stringify({ roots:[desktop, primary, extra], libraryRoot: primary }));
  const migrated = await readAiConfig(file,storage,[desktop]);
  assert.deepEqual(migrated.roots,[primary, extra]);
  const updated = withLibrary(migrated, desktop, true);
  writeAiConfig(file, updated);
  const saved = await readAiConfig(file,storage,[desktop]);
  assert.deepEqual(saved.roots,[desktop,extra]);
  assert.equal(saved.libraryRoot,desktop);
  assert.deepEqual(withLibrary(saved,extra,true).roots,[extra]);
});

test('常用文件夹引导只面向尚未选择范围、没有跳过的用户', () => {
  const fresh = normalizeAiConfig({});
  assert.equal(shouldOfferFolders(fresh,{}),true);
  assert.equal(shouldOfferFolders(fresh,{commonFoldersShown:true}),false);
  for (const patch of [{enabled:false},{rootsConfigured:true},{roots:['chosen']},{managedFiles:[{}]}]) {
    assert.equal(shouldOfferFolders({...fresh,...patch},{}),false);
  }
});

test('单次扫描只汇总已选文件夹中的普通文件，不返回文件名、正文或链接目标',async()=>{
  const {main,extra} = sampleLibrary();
  fs.symlinkSync(extra,path.join(main,'link'),'junction');
  fs.writeFileSync(path.join(main,'.hidden'),'隐藏');
  fs.writeFileSync(path.join(main,'密钥.pem'),'私有');
  const summary = await previewFolder(main);
  assert.equal(summary.count,1);
  assert.deepEqual(summary.top,[['文档',1]]);
  assert.doesNotMatch(JSON.stringify(summary),/报价|同一份文档/);
  await assert.rejects(previewFolder(path.join(main,'link')),/不可用/);
  await assert.rejects(previewFolder(main,()=>true),/取消/);
});

function sampleLibrary() {
  const {dir} = fixture();
  const base = fs.realpathSync.native(dir);
  const main = path.join(base,'主库');
  const extra = path.join(base,'补充');
  fs.mkdirSync(main);
  fs.mkdirSync(extra);
  const target = path.join(base,'单独报价.txt');
  const other = path.join(base,'未授权报价.txt');
  for (const file of [target,other,path.join(main,'主报价.txt'),path.join(extra,'副报价.txt')]) {
    fs.writeFileSync(file,'同一份文档');
  }
  const grant = { path:target, identity:fileIdentity(fs.statSync(target)) };
  return {base, main, extra, target, other, grant, scope:accessScope([main,extra],[grant])};
}

test('索引与限时扫描覆盖两库及精确文件，按库筛选和移除授权不会波及同级文件',async()=>{
  const {base,main,extra,target,other,scope} = sampleLibrary();
  const index = createFileIndex(path.join(base,'ai-index.json'));
  await index.scan(scope);
  assert.equal(index.size,3);
  assert.equal(index.has(other),false);
  assert.equal(index.search('报价',{scope:accessScope([extra])}).total,1);
  const tools = createToolbox({roots:scope});
  const found = await tools.run('search_files',{query:'报价'});
  assert.deepEqual(found.matches.map(f=>f.path).sort(),[path.join(main,'主报价.txt'),path.join(extra,'副报价.txt'),target].sort());
  const dupes = await tools.run('find_duplicates',{minSizeMb:0});
  assert.equal(dupes.groups[0].files.length,3);
  index.restrict(accessScope([]),()=>false);
  assert.equal(index.size,0);
  assert.deepEqual(index.roots,[]);
  assert.equal(fs.existsSync(target),true);
});

test('库外探索需单次同意，拒绝不读取，不让临时权限进入写操作',async()=>{
  const {extra,main} = sampleLibrary();
  const scope = accessScope([main]);
  const requests = [];
  let consent = false;
  const tools = createToolbox({roots:scope,callbacks:{
    requestAccess(target) {
      requests.push(target);
      return consent ? guardPath(accessScope([extra]),target) : null;
    },
  }});
  assert.equal((await tools.run('list_directory',{path:extra})).ok,false);
  consent = true;
  assert.equal((await tools.run('search_files',{query:'报价',path:extra})).matches.length,1);
  consent = false;
  assert.equal((await tools.run('folder_overview',{path:extra})).ok,false);
  assert.equal((await tools.run('propose_plan',{ operations:[{op:'mkdir',path:path.join(extra,'new')}] })).ok,false);
  assert.deepEqual(requests,[extra,extra,extra]);
});

test('单独拖入可归档并撤销，不能通过同名替换或同级路径扩权',async()=>{
  const {base,main,target,other,scope} = sampleLibrary();
  assert.equal(guardPath(scope,base).ok,false);
  assert.equal(guardPath(scope,other).ok,false);
  const plan = validatePlan({operations:[{op:'move',from:target,toDir:main}]},scope);
  assert.equal(plan.ok,true);
  const result = await applyPlan(plan.plan,{roots:scope});
  assert.equal(result.ok,true);
  assert.equal(guardPath(scope,target,{mustExist:false}).ok,false);
  assert.equal((await undoBatch(result.undo,{roots:accessScope([main])})).restored.length,0);
  assert.deepEqual((await undoBatch(result.undo,{roots:scope})).restored,[target]);
  assert.equal(guardPath(scope,target).ok,true);
  fs.renameSync(target,target+'.bak');
  fs.writeFileSync(target,'replacement');
  assert.equal(guardPath(scope,target).ok,false);
});

test('授权目录内的目录链接及被替换的根目录均不参与扫描',async()=>{
  const {main,extra,scope} = sampleLibrary();
  const link = path.join(main,'link');
  fs.symlinkSync(extra,link,'junction');
  assert.equal(guardPath(scope,path.join(link,'副报价.txt')).ok,false);
  assert.equal((await collectFiles(main,{pinned:true})).files.length,1);
  fs.renameSync(main,main+'-old');
  fs.symlinkSync(extra,main,'junction');
  assert.equal(guardPath(scope,main).ok,false);
  assert.equal((await collectFiles(main,{pinned:true})).files.length,0);
});
