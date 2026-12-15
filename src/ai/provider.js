/**
 * OpenAI 兼容的模型客户端。默认 DeepSeek;任何兼容 /chat/completions 的服务都能用。
 * 只用主进程的 fetch,API Key 不经过渲染层。
 */

export class AiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'AiError';
    this.code = options.code || 'ai_error';
    this.status = options.status || 0;
    this.retryable = Boolean(options.retryable);
    this.detail = options.detail || '';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function joinContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') return String(part.text ?? part.content ?? '');
      return '';
    }).join('');
  }
  return content == null ? '' : String(content);
}

function normalizeToolCalls(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((call) => call && typeof call === 'object').map((call, index) => {
    const fn = call.function && typeof call.function === 'object' ? call.function : {};
    let args = fn.arguments ?? call.arguments ?? '{}';
    if (typeof args !== 'string') args = JSON.stringify(args);
    return {
      id: String(call.id || `call_${index}_${Date.now().toString(36)}`),
      type: 'function',
      function: { name: String(fn.name || ''), arguments: args },
    };
  }).filter((call) => call.function.name);
}

export function parseResponsesError(status, text) {
  let detail = String(text || '').slice(0, 400);
  try {
    const parsed = JSON.parse(text);
    detail = parsed?.error?.message || parsed?.message || detail;
  } catch { /* 保留原文 */ }
  if (status === 401 || status === 403) {
    return new AiError('API Key 无效或没有权限,去设置里检查一下', { status, code: 'auth', detail });
  }
  if (status === 404) {
    return new AiError('接口地址不对(404),检查 API 地址,OpenAI 兼容地址通常以 /v1 结尾', { status, code: 'not_found', detail });
  }
  if (status === 429) {
    return new AiError('模型服务限流或额度用完了,过一会儿再试', { status, code: 'rate_limit', detail, retryable: true });
  }
  if (status >= 500) {
    return new AiError('模型服务暂时不可用,稍后再试', { status, code: 'server', detail, retryable: true });
  }
  return new AiError(`模型请求失败(${status})`, { status, code: 'http', detail });
}

async function fetchWithTimeout(url, init, timeoutMs, outerSignal, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => controller.abort(new Error('cancelled'));
  try {
    if (outerSignal) {
      if (outerSignal.aborted) controller.abort(new Error('cancelled'));
      else outerSignal.addEventListener('abort', onAbort, { once: true });
    }
    return await fetchImpl(url, { ...init, redirect: 'error', signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onAbort);
  }
}

/**
 * @returns {Promise<{message: {role:'assistant', content:string, tool_calls:any[]}, usage?: any, model?: string}>}
 */
export async function chatCompletion({
  config, messages, tools = [], signal = null, fetchImpl = fetch, timeoutMs = 60000, maxTokens = 4096,
}) {
  if (!config?.baseUrl) throw new AiError('还没有配置 API 地址', { code: 'config' });
  if (!config?.apiKey) throw new AiError('还没有填 API Key', { code: 'config' });

  const url = `${String(config.baseUrl).replace(/\/+$/, '')}/chat/completions`;
  const body = {
    model: config.model,
    messages,
    temperature: Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 0.3,
    max_tokens: maxTokens,
    stream: false,
  };
  if (tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal?.aborted) throw new AiError('已取消', { code: 'aborted' });
    let response;
    try {
      response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
      }, timeoutMs, signal, fetchImpl);
    } catch (error) {
      if (signal?.aborted) throw new AiError('已取消', { code: 'aborted' });
      if (String(error?.message || '').includes('timeout')) {
        throw new AiError('模型响应超时,检查网络或换一个模型', { code: 'timeout', retryable: true });
      }
      lastError = new AiError('连不上模型服务,检查网络和 API 地址', { code: 'network', detail: String(error?.message || error) });
      if (attempt < 2) { await sleep(700 * (attempt + 1)); continue; }
      throw lastError;
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const error = parseResponsesError(response.status, text);
      if (error.retryable && attempt < 2) {
        lastError = error;
        await sleep(900 * (attempt + 1));
        continue;
      }
      throw error;
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new AiError('模型返回的内容不是合法 JSON', { code: 'bad_json' });
    }
    const choice = payload?.choices?.[0];
    const message = choice?.message;
    if (!message) {
      throw new AiError('模型没有返回消息', { code: 'empty', detail: String(payload?.error?.message || '') });
    }
    return {
      message: {
        role: 'assistant',
        content: joinContent(message.content),
        tool_calls: normalizeToolCalls(message.tool_calls),
      },
      usage: payload.usage || null,
      model: payload.model || config.model,
    };
  }
  throw lastError || new AiError('模型请求失败', { code: 'unknown' });
}

/**
 * 流式对话。SSE 里同时处理 content 和 tool_calls 增量。
 * 调用方(Agent)负责把 onDelta 的片段实时送到界面。
 */
export async function streamChatCompletion({
  config, messages, tools = [], signal = null, fetchImpl = fetch, timeoutMs = 120000, maxTokens = 4096, onDelta = () => {},
}) {
  if (!config?.baseUrl) throw new AiError('还没有配置 API 地址', { code: 'config' });
  if (!config?.apiKey) throw new AiError('还没有填 API Key', { code: 'config' });

  const url = `${String(config.baseUrl).replace(/\/+$/, '')}/chat/completions`;
  const body = {
    model: config.model,
    messages,
    temperature: Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 0.3,
    max_tokens: maxTokens,
    stream: true,
  };
  if (tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  let response;
  try {
    response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    }, timeoutMs, signal, fetchImpl);
  } catch (error) {
    if (signal?.aborted) throw new AiError('已取消', { code: 'aborted' });
    if (String(error?.message || '').includes('timeout')) {
      throw new AiError('模型响应超时,检查网络或换一个模型', { code: 'timeout', retryable: true });
    }
    throw new AiError('连不上模型服务,检查网络和 API 地址', { code: 'network', detail: String(error?.message || error) });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw parseResponsesError(response.status, text);
  }

  // 有些兼容服务忽略 stream=true 直接回普通 JSON;当成非流式结果处理。
  const contentType = String(response.headers?.get?.('content-type') || '');
  if (contentType.includes('application/json')) {
    let payload;
    try { payload = await response.json(); } catch { payload = null; }
    const message = payload?.choices?.[0]?.message;
    if (!message) throw new AiError('模型没有返回消息', { code: 'empty' });
    return {
      message: {
        role: 'assistant',
        content: joinContent(message.content),
        tool_calls: normalizeToolCalls(message.tool_calls),
      },
      usage: payload.usage || null,
      model: payload.model || config.model,
      streamed: false,
    };
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new AiError('模型服务不支持流式输出', { code: 'stream_unsupported' });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const calls = [];
  let buffer = '';
  let content = '';
  let usage = null;
  let model = config.model;

  const consume = (rawLine) => {
    const line = String(rawLine || '').trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let chunk;
    try { chunk = JSON.parse(data); } catch { return; }
    if (chunk?.error) throw new AiError(String(chunk.error.message || '模型流式返回错误'), { code: 'stream' });
    if (chunk.model) model = chunk.model;
    if (chunk.usage) usage = chunk.usage;
    const delta = chunk.choices?.[0]?.delta;
    if (!delta) return;
    if (delta.content) {
      const piece = joinContent(delta.content);
      if (piece) { content += piece; onDelta(piece); }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        const index = Number.isInteger(call.index) ? call.index : calls.length;
        if (!calls[index]) calls[index] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        const slot = calls[index];
        if (call.id) slot.id = call.id;
        if (call.function?.name && !slot.function.name.endsWith(call.function.name)) slot.function.name += call.function.name;
        if (call.function?.arguments) slot.function.arguments += call.function.arguments;
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        consume(line);
        newline = buffer.indexOf('\n');
      }
    }
    if (buffer.trim()) consume(buffer);
  } catch (error) {
    if (signal?.aborted) throw new AiError('已取消', { code: 'aborted' });
    if (error instanceof AiError) throw error;
    throw new AiError('流式响应中断', { code: 'stream', detail: String(error?.message || error) });
  } finally {
    try { reader.releaseLock(); } catch { /* 忽略 */ }
  }

  return {
    message: {
      role: 'assistant',
      content,
      tool_calls: normalizeToolCalls(calls.filter(Boolean)),
    },
    usage,
    model,
    streamed: true,
  };
}

export async function testConnection({ config, fetchImpl = fetch, timeoutMs = 20000 }) {  const started = Date.now();
  const result = await chatCompletion({
    config,
    messages: [{ role: 'user', content: '只回复 ok' }],
    tools: [],
    fetchImpl,
    timeoutMs,
    maxTokens: 8,
  });
  return {
    ok: true,
    model: result.model,
    latencyMs: Date.now() - started,
    reply: String(result.message.content || '').slice(0, 40),
  };
}
