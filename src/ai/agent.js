/**
 * Agent 循环:模型 ⇄ 工具。
 *
 * 关键约束:propose_plan 一旦成功,循环立刻暂停,把方案交给用户确认;
 * 只有主进程收到 apply 之后才会真正动文件。这样模型永远无法"偷偷"改文件。
 */
import { buildSystemPrompt } from './prompt.js';
import { reviewTool } from './handoff.js';

const MAX_TOOL_CHARS = 24000;
const MAX_HISTORY = 36;

let seq = 0;
const nextId = (prefix) => `${prefix}-${Date.now().toString(36)}-${(seq += 1)}`;

function clip(value, max = MAX_TOOL_CHARS) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…(结果太长,已截断)`;
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return null;
  }
}

/** 保留最近的对话,并且不把 tool 消息和它的 assistant 调用拆开。 */
function trimHistory(messages) {
  if (messages.length <= MAX_HISTORY) return messages;
  let start = messages.length - MAX_HISTORY;
  while (start < messages.length && messages[start].role !== 'user') start += 1;
  if (start >= messages.length) return messages.slice(-MAX_HISTORY);
  return messages.slice(start);
}

function summarizeReview(report) {
  return {ok:true,total:report.files.length,unresolved:report.references.filter(r=>!r.historyOnly && r.status !== 'matched').length,pairs:report.changes.length};
}

function friendly(error) {
  const message = String(error?.message || error || '未知错误');
  return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

/**
 * 修复中断后的历史:assistant 的每个 tool_call 后面必须有对应的 tool 消息,
 * 否则下一次请求会被 OpenAI 兼容服务直接拒绝。
 */
function fillMissingToolResults(messages) {
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue;
    const ids = new Set(message.tool_calls.map((call) => call.id));
    let cursor = index + 1;
    while (cursor < messages.length && messages[cursor].role === 'tool') {
      ids.delete(messages[cursor].tool_call_id);
      cursor += 1;
    }
    if (!ids.size) continue;
    const filler = [...ids].map((id) => ({
      role: 'tool',
      tool_call_id: id,
      content: JSON.stringify({ ok: false, error: '执行被中断,这一项没有结果' }),
    }));
    messages.splice(cursor, 0, ...filler);
    index = cursor + filler.length - 1;
  }
}

export function createAgent({ provider, toolbox, getRoots, getConfig, getLibrary, config = {}, onEvent = () => {}, now = () => new Date() }) {
  const messages = [];
  let activeTask = null;
  const transcript = [];
  let running = false;
  let controller = null;
  let pending = null;

  const emit = (event) => {
    try { onEvent(event); } catch { /* 界面挂了不影响执行 */ }
  };

  const addItem = (item) => {
    const entry = { id: nextId('item'), at: Date.now(), ...item };
    transcript.push(entry);
    if (transcript.length > 120) transcript.splice(0, transcript.length - 120);
    emit({ type: 'item', item: entry });
    return entry;
  };

  const setRunning = (value) => {
    running = value;
    emit({ type: 'state', running: value, planId: pending?.plan?.id || null });
  };

  function pushAssistant(message) {
    const entry = {
      role: 'assistant',
      content: message.content || '',
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    };
    messages.push(entry);
    return entry;
  }

  function toolLabel(name, args, result) {
    if (name === 'review_handoff') return result.ok ? '已在本机核对 ' + result.total + ' 份附件 · ' + result.unresolved + ' 项引用待核实 · 对比 ' + result.pairs + ' 组版本' : '交接核对未完成';
    if (name === 'folder_overview') return args?.path ? `看了 ${String(args.path).split(/[\\/]/).pop()}` : '查看了已授权的文件库';
    if (name === 'search_files') {
      const count = Array.isArray(result?.matches) ? result.matches.length : 0;
      return `搜索「${String(args?.query || '')}」· ${count} 个结果`;
    }
    if (name === 'search_index') {
      const count = Array.isArray(result?.matches) ? result.matches.length : 0;
      return `索引「${String(args?.query || '')}」· ${count} 个结果`;
    }
    if (name === 'list_directory') return `列了 ${String(args?.path || '').split(/[\\/]/).pop() || '文件夹'}`;
    if (name === 'read_text_file') return (result?.ok ? '读了 ' : '未读取 ') + (String(args?.path || '').split(/[\\/]/).pop() || '文件');
    if (name === 'request_library') return '等待选择主库';
    if (name === 'file_info') return `看了 ${Array.isArray(result?.entries) ? result.entries.length : 0} 个文件`;
    if (name === 'read_clipboard') return '读了剪贴板';
    if (name === 'find_duplicates') return `查了重复文件 · ${Array.isArray(result?.groups) ? result.groups.length : 0} 组`;
    if (name === 'propose_plan') return '整理了方案';
    if (name === 'open_path') return '打开了文件';
    if (name === 'reveal_path') return '定位了文件';
    if (name === 'add_note') return '写进便签';
    if (name === 'add_structured_note') return '整理进便签';
    if (name === 'add_reminder') return '加了提醒';
    if (name === 'add_calendar_event') return '加到日历';
    if (name === 'arrange_widgets') return `摆了 ${Array.isArray(result?.placed) ? result.placed.length : 0} 个组件`;
    if (name === 'remember_rule') return result?.ok ? `记住规则「${result.rule?.label || ''}」` : '规则没记住';
    return name;
  }

  async function run(userText, options = {}) {
    const text = String(userText ?? '').trim();
    if (!text) return { status: 'empty' };
    if (running) return { status: 'busy' };

    pending = null;
    const historyStart = messages.length;
    messages.push({ role: 'user', content: text.slice(0, 4000) });
    addItem({ role: 'user', text: text.slice(0, 4000) });
    controller = new AbortController();
    const task = { signal: controller.signal, historyStart };
    activeTask = task;
    setRunning(true);
    emit({ type: 'status', text: '想一想…' });

    try {
      const runtime = typeof getConfig === 'function' ? getConfig() : config;
      // 明确的交接任务只发送当前指令和数量，不附路径、目录、历史消息或正文。
      if (options.reviewOnly) {
        emit({type:'status', text:'选择本机核对步骤…'});
        let focus = 'both', fallback = false;
        try {
          const response = await provider.chat({
            config:runtime, signal:controller.signal, tools:[reviewTool], timeoutMs:12000,
            messages:[
              {role:'system',content:'调用 review_handoff 选择核对范围。只查漏选 references，只比较版本选 versions，综合检查选 both。仅调用工具。'},
              {role:'user',content:text.slice(0,4000)},
            ],
          });
          const call = response.message?.tool_calls?.find(c=>c.function?.name === 'review_handoff');
          const chosen = parseArgs(call?.function?.arguments)?.focus;
          if (['both','references','versions'].includes(chosen)) focus = chosen;
          else fallback = true;
        } catch { fallback = true; }
        controller.signal.throwIfAborted();
        emit({type:'status',text:'在本机核对附件…'});
        const report = await options.review(options.exactFocus || focus,controller.signal);
        report.route = fallback ? 'fallback' : 'agent';
        controller.signal.throwIfAborted();
        if (fallback) report.notices.unshift('模型未能选择步骤，已回退到本地核对');
        const result = summarizeReview(report);
        addItem({role:'tool',name:'review_handoff',label:toolLabel('review_handoff',{},result),ok:true});
        emit({type:'handoff',report});
        messages.push({role:'assistant',content:toolLabel('review_handoff',{},result)});
        emit({type:'status',text:''});
        setRunning(false);
        return {status:'done'};
      }
      const roots = typeof getRoots === 'function' ? getRoots() : (runtime.roots || []);
      const libraryRoot = typeof getLibrary === 'function' ? getLibrary() : '';
      fillMissingToolResults(messages);
      const system = buildSystemPrompt({ roots, libraryRoot, now: now() });
      let emptyRetried = false;
      for (let step = 0; step < (runtime.maxSteps || 8); step += 1) {
        if (controller.signal.aborted) throw new Error('已取消');
        const request = {
          config: runtime,
          messages: [{ role: 'system', content: system }, ...trimHistory(messages)],
          tools: options.review ? [...toolbox.specs,reviewTool] : toolbox.specs,
          signal: controller.signal,
          step,
        };
        let streamItem = null;
        let streamed = '';
        const onDelta = (piece) => {
          if (!piece) return;
          if (!streamItem) {
            streamItem = addItem({ role: 'assistant', text: '', streaming: true });
            emit({ type: 'assistant-start', id: streamItem.id });
          }
          streamItem.text += piece;
          streamed += piece;
          emit({ type: 'assistant-delta', id: streamItem.id, text: piece });
        };

        let response;
        try {
          if (runtime.stream !== false && typeof provider.stream === 'function') {
            response = await provider.stream({ ...request, onDelta });
          } else {
            response = await provider.chat(request);
          }
        } catch (error) {
          if (!streamed && !controller.signal.aborted) {
            // 服务不支持流式、或者第一段还没出来就失败:回退普通请求。
            response = await provider.chat(request);
            streamItem = null;
          } else {
            if (streamItem) {
              streamItem.streaming = false;
              emit({ type: 'assistant-end', id: streamItem.id, text: streamItem.text });
            }
            throw error;
          }
        }

        if (controller.signal.aborted) throw new Error('已取消');
        const message = response.message;
        pushAssistant(message);
        let content = String(message.content || '');
        if (streamItem) {
          const item = streamItem;
          streamItem = null;
          if (content) {
            item.text = content;
            item.streaming = false;
            emit({ type: 'assistant-end', id: item.id, text: content });
          } else {
            const index = transcript.indexOf(item);
            if (index >= 0) transcript.splice(index, 1);
            emit({ type: 'assistant-remove', id: item.id });
          }
        } else if (content) {
          addItem({ role: 'assistant', text: content, muted: Boolean(message.tool_calls?.length) });
        } else if (!message.tool_calls?.length && !emptyRetried) {
          // 模型偶尔在读完工具结果后返回空消息。去掉这条空 assistant,提醒一次再继续。
          emptyRetried = true;
          messages.pop();
          messages.push({
            role: 'user',
            content: '请根据上面的工具结果直接完成用户请求。需要整理/移动/改名文件就现在调用 propose_plan;不需要就简短回答。不要空回复。',
          });
          emit({ type: 'status', text: '再整理一下…' });
          continue;
        } else if (!message.tool_calls?.length) {
          content = '喵?我没想好怎么回答,再说一次?';
          addItem({ role: 'assistant', text: content });
        }

        if (!message.tool_calls?.length) {
          emit({ type: 'status', text: '' });
          setRunning(false);
          return { status: 'done', text: content };
        }

        for (const call of message.tool_calls) {
          if (controller.signal.aborted) throw new Error('已取消');
          const name = call.function?.name;
          const args = parseArgs(call.function?.arguments);
          emit({ type: 'status', text: `${name === 'propose_plan' ? '整理方案' : '动手'}…` });
          let result;
          if (!args) {
            result = { ok: false, error: '工具参数不是合法 JSON' };
          } else if (name === 'review_handoff' && options.review) {
            const report = await options.review(args.focus,controller.signal);
            controller.signal.throwIfAborted();
            result = summarizeReview(report);
            emit({type:'handoff',report});
          } else {
            result = await toolbox.run(name, args, task);
          }
          if (controller.signal.aborted) throw new Error('已取消');
          messages.push({ role: 'tool', tool_call_id: call.id, content: clip(result) });
          const files = [];
          if ((name === 'search_files' || name === 'search_index') && Array.isArray(result?.matches)) {
            for (const file of result.matches) files.push(file);
          } else if (name === 'file_info' && Array.isArray(result?.entries)) {
            for (const file of result.entries.filter((entry) => !entry.error).slice(0, 8)) {
              files.push({ name: file.name, path: file.path, sizeText: file.sizeText });
            }
          } else if (name === 'find_duplicates' && Array.isArray(result?.groups)) {
            for (const group of result.groups.slice(0, 3)) {
              for (const file of (group.files || []).slice(0, 3)) files.push({ name: file.name, path: file.path, sizeText: group.sizeText });
            }
          }
          addItem({
            role: 'tool',
            name,
            label: toolLabel(name, args || {}, result),
            ok: result?.ok !== false,
            detail: result?.error || '',
            ...(files.length ? { files } : {}),
          });

          if (name === 'request_library' && result?.ok) {
            fillMissingToolResults(messages);
            emit({ type: 'permission', kind: 'library', message: '需要先设置主库。可以选择文件夹，或直接发消息「在 D 盘建一个主库」。' });
            emit({ type: 'status', text: '' });
            setRunning(false);
            return { status: 'library' };
          }
          if (name === 'review_handoff' && result?.ok) {
            fillMissingToolResults(messages);
            emit({type:'status',text:''});
            setRunning(false);
            return {status:'done'};
          }
          if (name === 'propose_plan' && result?.ok && result.plan) {
            pending = { plan: result.plan, toolCallId: task.private ? null : call.id };
            // 同一轮里排在方案后面的调用不再执行,补一条 tool 结果保持历史合法。
            for (const rest of message.tool_calls.slice(message.tool_calls.indexOf(call) + 1)) {
              messages.push({
                role: 'tool',
                tool_call_id: rest.id,
                content: JSON.stringify({ ok: false, error: '方案已生成,等待用户确认,这一项没有执行' }),
              });
            }
            emit({ type: 'plan', plan: result.plan });
            emit({ type: 'status', text: '' });
            setRunning(false);
            return { status: 'plan', plan: result.plan };
          }
        }
      }
      const text2 = '这个任务比预想的复杂,我先停一下。可以换个更具体的说法,或者分两步来。';
      addItem({ role: 'assistant', text: text2 });
      emit({ type: 'status', text: '' });
      setRunning(false);
      return { status: 'limit', text: text2 };
    } catch (error) {
      const aborted = controller?.signal.aborted;
      const message = aborted ? '已取消' : friendly(error);
      fillMissingToolResults(messages);
      emit({ type: 'status', text: '' });
      addItem({ role: 'error', text: message });
      emit({ type: 'error', message, code: error?.code || '' });
      setRunning(false);
      return { status: aborted ? 'aborted' : 'error', error: message };
    } finally {
      // Do not replay a one-task excerpt or the model's paraphrase on a later turn.
      if (task.private) messages.splice(historyStart);
      activeTask = null;
      controller = null;
    }
  }

  function preview(plan) {
    if (running || pending) throw new Error('请先完成当前任务');
    pending = { plan };
    emit({ type: 'plan', plan });
  }

  /** 用户确认/取消方案后调用:补上 tool 结果,保持对话历史合法。 */
  function resolvePlan(outcome, files = []) {
    if (!pending) return null;
    const { plan, toolCallId } = pending;
    if (toolCallId) messages.push({
      role: 'tool',
      tool_call_id: toolCallId,
      content: clip({ ok: outcome?.ok !== false, status: outcome?.status || 'resolved', ...outcome }),
    });
    if (outcome?.status === 'applied') {
      const summary = outcome.summary || {};
      addItem({
        role: 'result',
        planId: plan.id,
        files,
        title: files.length ? '整理结果' : plan.title,
        text: `已整理 ${summary.moved || 0} 个文件${summary.renamed ? `、改名 ${summary.renamed} 个` : ''}${summary.trashed ? `、回收 ${summary.trashed} 个` : ''}${summary.failed ? `,${summary.failed} 个失败` : ''}`,
        undoable: Boolean(outcome.undoable),
      });
    }
    pending = null;
    emit({ type: 'state', running, planId: null });
    return plan;
  }

  function abort() {
    try { controller?.abort(); } catch { /* 忽略 */ }
  }

  function reset() {
    abort();
    messages.length = 0;
    transcript.length = 0;
    pending = null;
    emit({ type: 'reset' });
  }

  /** 恢复一段已保存的对话;不重放工具执行,只恢复可见消息和模型上下文。 */
  function restore(session = {}) {
    abort();
    messages.length = 0;
    transcript.length = 0;
    pending = null;
    for (const message of Array.isArray(session.messages) ? session.messages : []) {
      messages.push({ ...message });
    }
    emit({ type: 'reset' });
    for (const item of Array.isArray(session.transcript) ? session.transcript : []) {
      const entry = { ...item };
      transcript.push(entry);
      emit({ type: 'item', item: entry });
    }
  }

  return {
    run,
    preview,
    resolvePlan,
    abort,
    reset,
    restore,
    record: addItem,
    get running() { return running; },
    get pending() { return pending; },
    get transcript() { return transcript; },
    get history() { return activeTask?.private ? messages.slice(0, activeTask.historyStart) : messages; },
  };
}
