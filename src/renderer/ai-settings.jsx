import React, { useEffect, useRef, useState } from 'react';
import { Desktop, DownloadSimple, FileText, ShieldCheck } from '@phosphor-icons/react';
import { AI_PROVIDERS, findProvider, inferProvider } from '../ai/providers.js';

const api = window.cairn;

const folderIcons = { desktop: Desktop, downloads: DownloadSimple, documents: FileText };

export function CommonFolders({ welcome, onDone, onLibrary }) {
  const [folders, setFolders] = useState([]);
  const [selected, setSelected] = useState([]);
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api.commonFolders('list').then(response => {
      if (response.folders?.length) setFolders(response.folders);
      else setError(response.error || '系统未提供常用文件夹，请在文件库中手动选择。');
    }).catch(() => setError('无法获取常用文件夹'));
  }, []);

  const run = async action => {
    if (busy || !selected.length) return;
    setBusy(action);
    setError('');
    try {
      const response = await api.commonFolders(action, selected);
      if (response.canceled) return;
      if (!response.ok) setError(response.error || '操作失败，请重试');
      else if (action === 'preview') setResults(response.results);
      else onLibrary();
    } catch { setError('操作失败，请重试'); }
    finally { setBusy(''); }
  };
  const canAdd = folders.some(item => !item.managed && selected.includes(item.id))
    && selected.every(id => results.some(result => result.id === id && !result.error));
  return (
    <section className="common-folders" aria-labelledby="common-title">
      <h2 id="common-title">{welcome ? '先选一个主库' : '扫描常用文件夹'}</h2>
      {welcome && <div className="common-primary">
        <p>主库用于归档，由你指定位置。也可以稍后告诉猫猫「在 D 盘建个主库」。</p>
        <button type="button" className="ai-set-mini primary" disabled={!!busy} onClick={async () => {
          setBusy('library'); setError('');
          try {
            const result = await api.aiPickLibrary();
            if (result?.ok) onLibrary();
            else if (!result?.canceled) setError(result?.error || '无法设置主库');
          } catch (err) { setError(err.message); }
          finally { setBusy(''); }
        }}>选择主库</button>
      </div>}
      <p>{welcome ? '也可以先试扫常用文件夹。只统计你勾选的目录，不会将它们设为主库。'
        : '选择想了解的目录，查看文件数量、占用空间和常见类型。'}</p>
      <div className="common-options">
        {folders.map(({ id, label, path, managed }) => {
          const Icon = folderIcons[id];
          const result = results.find(item => item.id === id);
          const checked = selected.includes(id);
          return (
            <label className={checked ? 'checked' : ''} key={id}>
              <Icon size={22} weight="duotone" aria-hidden="true" />
              <span>
                <b>{label}{managed && <em>已在库中</em>}</b>
                <small title={path}>{path}</small>
                {result && <strong>{result.error || [
                  (result.limited ? '至少 ' : '') + result.count + ' 个文件', result.size,
                  ...result.top.map(([type, count]) => type + ' ' + count),
                ].join(' · ')}</strong>}
              </span>
              <input type="checkbox" checked={checked} disabled={!!busy} aria-label={label}
                onChange={() => {
                  setError('');
                  setSelected(checked ? selected.filter(value => value !== id) : [...selected,id]);
                  setResults(results.filter(item => item.id !== id));
                }} />
            </label>
          );
        })}
      </div>
      <aside><ShieldCheck size={17} weight="fill" />仅在本机统计，不读正文、不保存扫描结果、不移动文件。</aside>
      <p className="common-limit">每个目录最多查看 4 层、2,000 个文件，限时 3 秒，结果仅供参考。</p>
      <div aria-live="polite">
        {busy === 'preview' && <p>正在本机统计所选目录…</p>}
        {canAdd && !busy && <p>想在以后搜索这些文件？将所选目录加入补充库，按设置建立本机索引。</p>}
        {error && <p className="ai-set-test bad" role="alert">{error}</p>}
      </div>
      <footer>
        <button type="button" className="common-skip" disabled={!welcome && !!busy} onClick={onDone}>
          {welcome ? (results.length ? '完成' : '跳过') : '返回文件库'}
        </button>
        <button type="button" disabled={!!busy || !selected.length}
          className={'ai-set-mini' + (!canAdd ? ' primary' : '')} onClick={() => run('preview')}>
          {busy === 'preview' ? '扫描中…' : '仅扫描一次'}
        </button>
        {canAdd && <button type="button" className="ai-set-mini primary" disabled={!!busy}
          onClick={() => run('add')}>加入补充库…</button>}
      </footer>
    </section>
  );
}

export function AiSettings({ tab = 'connection', onCommon }) {
  const [state, setState] = useState(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [providerId, setProviderId] = useState('deepseek');
  const [providerOpen, setProviderOpen] = useState(false);
  const providerRef = useRef(null);
  const [modelCustom, setModelCustom] = useState(false);
  const modelInputRef = useRef(null);
  const [apiKey, setApiKey] = useState('');
  const [keyVisible, setKeyVisible] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [failure, setFailure] = useState('');
  const [savedAt, setSavedAt] = useState(0);
  const [indexInfo, setIndexInfo] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const bump = useRef(null);

  const adopt = (snapshot) => {
    if (!snapshot || snapshot.ok === false) return;
    setState(snapshot);
    setBaseUrl(snapshot.config?.baseUrl || '');
    setModel(snapshot.config?.model || '');
    setProviderId(snapshot.config?.provider || inferProvider(snapshot.config?.baseUrl, snapshot.config?.model));
  };

  useEffect(() => {
    let alive = true;
    api.aiConfig().then((snapshot) => { if (alive) adopt(snapshot); }).catch(() => {});
    api.aiIndex?.().then((next) => { if (alive && next?.ok !== false) setIndexInfo(next); }).catch(() => {});
    const off = api.onAiConfig((config) => {
      if (!config) return;
      api.aiConfig().then(next => {
        if (alive && next?.config) { setState(next); setIndexInfo(next.index); }
      }).catch(() => {});
      setBaseUrl(config.baseUrl || '');
      setModel(config.model || '');
      setProviderId(config.provider || inferProvider(config.baseUrl, config.model));
    });
    return () => { alive = false; off(); };
  }, []);

  useEffect(() => {
    if (!providerOpen) return undefined;
    const onDown = (event) => {
      if (!providerRef.current?.contains(event.target)) setProviderOpen(false);
    };
    const onKey = (event) => { if (event.key === 'Escape') setProviderOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [providerOpen]);

  if (!state?.config) return <section className="ai-set"><p className="ai-set-note">读取 AI 配置中…</p></section>;
  const { config, managedFiles = [] } = state;
  const roots = config.roots;
  const supplements = roots.filter(root => root !== config.libraryRoot);
  const provider = findProvider(providerId) || findProvider('deepseek');
  const modelChoices = [...new Set([
    ...(provider.models || []),
    ...(model && !(provider.models || []).includes(model) ? [model] : []),
  ])];
  const libraryLabel = (() => {
    const full = String(config.libraryRoot || '');
    if (!full) return '尚未设置。也可以对猫猫说「在 D 盘建立主库」。';
    const parts = full.split(/[\\/]/).filter(Boolean);
    const docsAt = parts.findIndex((part) => /^documents$/i.test(part));
    if (docsAt >= 0 && parts.length > docsAt + 1) return `文档 / ${parts.slice(docsAt + 1).join(' / ')}`;
    return parts.length > 2 ? `… / ${parts.slice(-2).join(' / ')}` : full;
  })();
  const flashSaved = () => {
    setFailure('');
    setSavedAt(Date.now());
    clearTimeout(bump.current);
    bump.current = setTimeout(() => setSavedAt(0), 1600);
  };

  const save = async (patch, options = {}) => {
    try {
      const result = await api.aiSetConfig(patch);
      if (result?.ok !== false && result?.config) {
        setState((prev) => ({
          ...prev,
          config: result.config,
          roots: result.roots || prev.roots,
          hotkey: result.hotkey ?? prev.hotkey,
          library: result.library ?? prev.library,
          libraryReady: result.libraryReady ?? prev.libraryReady,
        }));
        if (!options.silent) flashSaved();
        return true;
      }
      setFailure(result?.error || '未能保存设置，请重试');
    } catch { setFailure('保存失败，请检查目录权限。'); }
    return false;
  };

  const confirmSwitch = () => !(config.hasKey || config.keyStatus || config.shareContent || apiKey) ||
    window.confirm('更换服务商或地址将清除当前密钥并关闭正文分享。确定继续吗？');

  const saveText = async () => {
    const patch = {};
    if (baseUrl.trim() && baseUrl.trim() !== config.baseUrl) patch.baseUrl = baseUrl.trim();
    if (model.trim() && model.trim() !== config.model) patch.model = model.trim();
    if (patch.baseUrl) {
      if (!confirmSwitch()) { setBaseUrl(config.baseUrl); return; }
      patch.provider = inferProvider(baseUrl, model);
      setTestResult(null); setApiKey(''); setKeyVisible(false);
    }
    if (Object.keys(patch).length && !await save(patch)) adopt(state);
  };

  const saveKey = async () => {
    if (!apiKey.trim() || !config.baseUrl || baseUrl.trim() !== config.baseUrl || testing) return false;
    const ok = await save({ apiKey: apiKey.trim(), expectedUrl: config.baseUrl });
    if (ok) { setApiKey(''); setKeyVisible(false); setTestResult(null); }
    return ok;
  };

  const saveKeyAndTest = async () => {
    const ok = await saveKey();
    if (ok) await runTest();
  };

  const chooseProvider = async (next) => {
    if (next.id === providerId || !confirmSwitch()) return;
    setTestResult(null); setApiKey(''); setKeyVisible(false);
    setModelCustom(false);
    const patch = next.id === 'custom' ? { provider: 'custom' }
      : { provider: next.id, baseUrl: next.baseUrl, model: next.model };
    if (!await save(patch)) adopt(state);
  };

  const openHelp = async (kind = 'key') => {
    try {
      const result = await api.aiOpenProviderHelp?.(provider.id, kind);
      if (result?.ok === false) setTestResult({ ok: false, message: result.error || '打不开帮助链接' });
    } catch {
      setTestResult({ ok: false, message: '打不开帮助链接' });
    }
  };

  const clearKey = async () => {
    if (!config.hasKey && !config.keyStatus) return;
    if (!window.confirm('清除 API Key？本地查找、查重和归档预览仍可使用。')) return;
    await save({ apiKey: '' });
    setTestResult(null);
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.aiTest();
      setTestResult({ ok: Boolean(result?.ok), message: String(result?.message || '没有响应') });
    } catch (error) {
      setTestResult({ ok: false, message: String(error?.message || error) });
    } finally {
      setTesting(false);
    }
  };

  const removeRoot = (root) => {
    const next = roots.filter((item) => item !== root);
    void save({ roots: next });
  };

  const addRoot = async () => {
    try {
      const result = await api.aiPickRoot();
      if (result?.ok) {
        setState((prev) => ({ ...prev, config: result.config, roots: result.roots }));
        flashSaved();
      } else if (!result?.canceled) setFailure(result?.error || '添加文件夹失败');
    } catch { setFailure('添加文件夹失败，请检查目录权限和 12 个目录的授权上限'); }
  };

  const pickLibrary = async () => {
    if (libraryBusy) return;
    setLibraryBusy(true);
    try {
      const result = await api.aiPickLibrary();
      if (result?.ok) {
        setState((prev) => ({
          ...prev, config: result.config, roots: result.roots,
          library: result.library, libraryReady: true,
        }));
        flashSaved();
      } else if (!result?.canceled) setFailure(result?.error || '选择资料库失败');
    } catch { setFailure('选择资料库失败，请检查目录权限和 12 个目录的授权上限'); }
    finally { setLibraryBusy(false); }
  };

  const scanIndex = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const result = await api.aiIndexScan();
      if (result?.ok) { setIndexInfo(result); setFailure(''); }
      else setFailure(result?.error || '刷新失败');
    } catch { setFailure('刷新失败，请检查目录权限'); }
    finally { setScanning(false); }
  };

  const openLibrary = async () => {
    try {
      const result = await api.aiOpenLibrary();
      if (!result?.ok) setFailure(result?.error || '无法打开资料库');
    } catch { setFailure('无法打开资料库，请重新选择位置'); }
  };

  const deleteSessions = async () => {
    if (!window.confirm('清空本机全部 AI 对话、搜索历史和对话中的整理记录？此操作无法撤销。项目、组件、文件索引和上次整理的撤销记录将保留。')) return;
    try {
      const result = await api.aiDeleteSessions();
      if (result?.ok) flashSaved();
      else setFailure(result?.error || '清空失败');
    } catch { setFailure('清空失败，请稍后重试'); }
  };

  const toggle = () => { void save({ enabled: !config.enabled }); };

  return (
    <section className="ai-set">
      {failure && <p className="ai-set-test bad" role="alert">{failure}</p>}
      {tab === 'connection' || !config.enabled ? (
        <div className="ai-set-row">
          <div className="ai-set-label"><b>启用文件工作台</b></div>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            aria-label="启用文件工作台"
            className={`crn-sw${config.enabled ? ' on' : ''}`}
            onClick={toggle}
          ><i /></button>
        </div>
      ) : null}

      {config.enabled ? (
        <div className="ai-set-body">
          {tab === 'connection' ? (
            <>
          <div className="ai-set-field">
            <span>服务商</span>
            <div className={`ai-set-select${providerOpen ? ' open' : ''}`} ref={providerRef}>
              <button
                type="button"
                className="ai-set-select-button"
                aria-haspopup="listbox"
                aria-expanded={providerOpen}
                onClick={() => setProviderOpen((value) => !value)}
              >
                <span>{provider.name}{provider.badge ? <em>{provider.badge}</em> : null}</span>
                <i>▾</i>
              </button>
              {providerOpen ? (
                <div className="ai-set-select-menu" role="listbox" aria-label="选择 AI 服务商">
                  {AI_PROVIDERS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={item.id === providerId}
                      className={item.id === providerId ? 'on' : ''}
                      onClick={() => {
                        setProviderOpen(false);
                        void chooseProvider(item);
                      }}
                    >
                      <span>{item.name}{item.badge ? <em>{item.badge}</em> : null}</span>
                      {item.id === providerId ? <b>✓</b> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div className="ai-set-field">
            <span>模型</span>
            {provider.models.length ? (
              <select
                value={modelCustom ? '__custom__' : model}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === '__custom__') {
                    setModelCustom(true);
                    requestAnimationFrame(() => modelInputRef.current?.focus());
                    return;
                  }
                  setModelCustom(false);
                  setModel(value);
                  void save({ model: value });
                }}
              >
                {modelChoices.map((name) => <option key={name} value={name}>{name}</option>)}
                <option value="__custom__">自定义模型…</option>
              </select>
            ) : null}
            {modelCustom || !provider.models.length ? (
              <input
                ref={modelInputRef}
                type="text"
                spellCheck={false}
                list="ai-model-options"
                value={model}
                placeholder={provider.model || '模型名'}
                onChange={(event) => setModel(event.target.value)}
                onBlur={saveText}
                onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
              />
            ) : null}
            <datalist id="ai-model-options">
              {modelChoices.map((name) => <option key={name} value={name} />)}
            </datalist>
          </div>

          {provider.id !== 'custom' ? (
            config.hasKey ? (
              <div className="ai-set-help compact">
                <span>当前使用 {provider.name}。换服务商或 Key 时,去官方页面重新获取。</span>
                <div className="ai-set-help-actions">
                  <button type="button" className="ai-set-mini primary" onClick={() => void openHelp('key')}>去获取 Key ↗</button>
                  <button type="button" className="ai-set-mini" onClick={() => void openHelp('docs')}>接口文档</button>
                </div>
              </div>
            ) : (
              <div className="ai-set-help">
                <div className="ai-set-help-head">
                  <b>{provider.name}</b>
                  <span>{provider.hint}</span>
                </div>
                <ol>
                  {provider.steps.map((step) => <li key={step}>{step}</li>)}
                </ol>
                <div className="ai-set-help-actions">
                  <button type="button" className="ai-set-mini primary" onClick={() => void openHelp('key')}>去获取 Key ↗</button>
                  <button type="button" className="ai-set-mini" onClick={() => void openHelp('docs')}>接口文档</button>
                  <small>Key 通常只显示一次,复制后立刻粘贴</small>
                </div>
              </div>
            )
          ) : (
            <p className="ai-set-note">
              自定义接口:填 OpenAI 兼容的 `/v1` 地址和模型名。无需 Key 即可在本地查找、查重和预览归档。
            </p>
          )}

          <label className="ai-set-field">
            <span>API Key</span>
            <small>{config.baseUrl ? '请求将发送到 ' + config.baseUrl : '请先在下方填写服务地址'}</small>
            <div className="ai-set-key">
              <input
                type={keyVisible ? 'text' : 'password'}
                spellCheck={false}
                autoComplete="off"
                autoFocus={!config.hasKey}
                value={apiKey}
                placeholder={config.hasKey ? `已保存 ${config.keyHint}` : 'sk-…'}
                onChange={(event) => setApiKey(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') void saveKeyAndTest(); }}
              />
              <button type="button" className="ai-set-mini" onClick={() => setKeyVisible((value) => !value)}>
                {keyVisible ? '隐藏' : '显示'}
              </button>
              <button type="button" className="ai-set-mini" disabled={!apiKey.trim() || !config.baseUrl || baseUrl.trim() !== config.baseUrl || testing} onClick={() => void saveKeyAndTest()}>保存并测试</button>
              {config.hasKey ? <button type="button" className="ai-set-mini" disabled={testing} onClick={() => void runTest()}>{testing ? '测试中…' : '测试'}</button> : null}
              {config.hasKey || config.keyStatus ? <button type="button" className="ai-set-mini danger" onClick={() => void clearKey()}>清除</button> : null}
            </div>
            <small>{({
              protected: '密钥已用系统密钥库加密，调用模型时用于服务商认证。',
              session: '系统密钥库不可用。密钥仅本次运行有效，退出后需重新输入。',
              locked: '已保存的密钥无法解密，请解锁系统密钥库后重启或重新输入。',
              legacy: '旧版密钥尚未加密。请解锁系统密钥库并重新保存，或清除旧密钥。',
              invalid: '旧版服务地址无效，请清除旧配置中的密钥并重新设置地址。',
            })[config.keyStatus] || '保存并测试会向上方服务地址发送认证请求。'}</small>
          </label>
          {testResult ? (
            <p className={`ai-set-test ${testResult.ok ? 'ok' : 'bad'}`} role="status">{testResult.message}</p>
          ) : null}

          <details className="ai-set-advanced" open={provider.id === 'custom'}>
            <summary>高级设置</summary>
            <label className="ai-set-field">
              <span>API 地址</span>
              <input
                type="text"
                spellCheck={false}
                value={baseUrl}
                placeholder="https://api.deepseek.com/v1"
                onChange={(event) => setBaseUrl(event.target.value)}
                onBlur={saveText}
                onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
              />
            </label>
            <p className="ai-set-note">远程服务请使用 HTTPS。本机可用 HTTP。更换地址将清除密钥并关闭正文分享。</p>
          </details>
          </>
          ) : (
          <>
          <div className="ai-set-row">
            <div className="ai-set-label">
              <b>主库 · 默认归档位置</b>
              <small title={config.libraryRoot}>{libraryLabel}{config.libraryRoot && !state.libraryReady ? ' · 暂不可用' : ''}</small>
            </div>
            <div className="ai-set-actions">
              {state.libraryReady && <button type="button" className="ai-set-mini" onClick={openLibrary}>打开</button>}
              <button type="button" className="ai-set-mini primary" disabled={libraryBusy} onClick={pickLibrary}>
                {config.libraryRoot ? '更换' : '选择主库'}
              </button>
              {config.libraryRoot && <button type="button" className="ai-set-mini" onClick={() => removeRoot(config.libraryRoot)}>移除</button>}
            </div>
          </div>
          <p className="ai-set-note">只搜索你选择的文件夹及子目录和单独拖入的文件。更换或移除库会撤销该项授权，原件留在原处。</p>
          <div className="ai-set-row">
            <div className="ai-set-label">
              <b>补充库 · {supplements.length}</b>
              <small>主库和补充库合计最多 12 个文件夹</small>
            </div>
            <div className="ai-set-actions">
              <button type="button" className="ai-set-mini" onClick={onCommon}>扫描常用文件夹</button>
              <button type="button" disabled={roots.length >= 12} className="ai-set-mini" onClick={addRoot}>添加补充库</button>
            </div>
          </div>
          {!!supplements.length && <ul className="ai-set-roots">
            {supplements.map(root => (
              <li key={root} title={root}>
                <span>{root}</span>
                {!state.roots.includes(root) && <small>不可用</small>}
                <button type="button" className="ai-set-mini" onClick={() => removeRoot(root)}>移除</button>
              </li>
            ))}
          </ul>}
          <details className="ai-set-advanced">
            <summary>单独拖入的文件 · {managedFiles.length}</summary>
            <p className="ai-set-note">保留本机引用，不访问同目录的其他文件。清空工作台选中项后仍可搜索。移除引用不会删除原件。</p>
            <ul className="ai-set-roots">
              {managedFiles.map(file => <li key={file} title={file}>
                <span>{file}</span>
                <button type="button" className="ai-set-mini" onClick={() => save({ removeFile: file })}>移除</button>
              </li>)}
            </ul>
            {!!managedFiles.length && <button type="button" className="ai-set-mini" onClick={() => {
              if (window.confirm('移除所有单文件授权？库内文件仍可搜索。')) void save({ clearFiles: true });
            }}>全部移除</button>}
          </details>

          <div className="ai-set-row">
            <div className="ai-set-label">
              <b>本机读取文件内容</b>
              <small>用于正文搜索、版本对比和文件待办提取</small>
            </div>
            <button
              type="button" role="switch" aria-checked={config.readContent !== false}
              className={`crn-sw${config.readContent !== false ? ' on' : ''}`}
              onClick={() => void save({ readContent: config.readContent === false })}
            ><i /></button>
          </div>

          <div className="ai-set-row">
            <div className="ai-set-label">
              <b>图片文字</b>
              <small>在本机识别截图文字，需 Windows OCR 语言包</small>
            </div>
            <button
              type="button" role="switch" aria-checked={config.ocrImages !== false}
              className={`crn-sw${config.ocrImages !== false ? ' on' : ''}`}
              onClick={() => void save({ ocrImages: config.ocrImages === false })}
            ><i /></button>
          </div>

          <div className="ai-set-row">
            <div className="ai-set-label">
              <b>始终允许向模型发送正文片段</b>
              <small>关闭后，对话和解读需要正文时会单独询问。文件名、路径和属性仍可能发送。更改权限将重置当前对话。</small>
            </div>
            <button type="button" role="switch" aria-label="允许向模型发送正文片段"
              disabled={!config.readContent} aria-checked={config.readContent && config.shareContent}
              className={`crn-sw${config.readContent && config.shareContent ? ' on' : ''}`}
              onClick={() => void save({ shareContent: !config.shareContent })}
            ><i /></button>
          </div>

          <details className="ai-set-advanced">
            <summary>整理方式、索引和快捷键</summary>

            <label className="ai-set-field">
              <span>整理方式</span>
              <select
                value={config.classifyMode || 'hybrid'}
                onChange={(event) => void save({ classifyMode: event.target.value })}
              >
                <option value="hybrid">智能整理(推荐)</option>
                <option value="topic">主题优先（无模型时按类型）</option>
                <option value="format">按文件类型</option>
              </select>
            </label>

            <div className="ai-set-row">
              <div className="ai-set-label">
                <b>搜索数据</b>
                <small>
                  {indexInfo
                    ? `${indexInfo.size || 0} 个文件已收录${indexInfo.updatedAt ? ` · ${new Date(indexInfo.updatedAt).toLocaleTimeString()}` : ''}`
                    : '还没建立'}
                </small>
              </div>
              <button type="button" className="ai-set-mini" disabled={scanning} onClick={() => void scanIndex()}>
                {scanning ? '扫描中…' : '刷新'}
              </button>
            </div>

            <div className="ai-set-row">
              <div className="ai-set-label">
                <b>快捷键</b>
                <small>
                  {!config.hotkey ? '已关闭,仍可从猫右键和托盘打开'
                    : state.hotkey === false ? '被其他程序占用了,可以关掉或换用右键入口'
                      : 'Ctrl / ⌘ + Shift + Space 随时叫出猫猫'}
                </small>
              </div>
              <div className="ai-set-actions">
                <button type="button" className="ai-set-mini" onClick={() => void save({ hotkey: !config.hotkey })}>
                  {config.hotkey ? '关闭快捷键' : '启用快捷键'}
                </button>
              </div>
            </div>
          </details>
          </>
          )}
        </div>
      ) : (
        <p className="ai-set-note">关闭后不会向任何模型发送文件信息,快捷键和桌面右键入口也会暂停。</p>
      )}

      {tab === 'connection' && <div className="ai-set-row">
        <div className="ai-set-label"><b>本机对话记录</b><small>含对话、搜索和工具结果，最多保存 30 段。</small></div>
        <button type="button" className="ai-set-mini danger" onClick={deleteSessions}>清空记录</button>
      </div>}
      {savedAt ? <span className="ai-set-saved">已保存</span> : null}
    </section>
  );
}
