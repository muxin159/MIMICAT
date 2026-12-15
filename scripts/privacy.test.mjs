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
import { applyPlan, undoBatch, validatePlan } from '../src/ai/plans.js';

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
