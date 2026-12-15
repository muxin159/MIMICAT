/**
 * 服务商模板:给设置页用的纯数据,不依赖 Node / Electron。
 * 目标是让第一次用的人不用自己猜 Base URL、模型名和 Key 在哪。
 */
export const AI_PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    badge: '推荐',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    models: ['deepseek-flash'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    docsUrl: 'https://api-docs.deepseek.com/',
    hint: '国内直连、便宜,默认模型 deepseek-flash。',
    steps: ['打开 DeepSeek 开放平台并登录', '左侧 API Keys → 创建 API Key', '复制 sk- 开头的 Key(只显示一次)'],
  },
  {
    id: 'moonshot',
    name: 'Kimi / Moonshot',
    badge: '',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    docsUrl: 'https://platform.moonshot.cn/docs/',
    hint: '长文本能力好,适合读长文档/合同。',
    steps: ['登录 Moonshot 开放平台', '控制台 → API Key 管理', '新建 API Key 并立即复制'],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    badge: '',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4-air'],
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    docsUrl: 'https://docs.bigmodel.cn/',
    hint: 'glm-4-flash 有免费额度,适合先试。',
    steps: ['打开智谱开放平台并登录', 'API Keys 管理页创建 Key', '复制 Key 并粘贴到上方'],
  },
  {
    id: 'dashscope',
    name: '阿里通义',
    badge: '',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/',
    hint: '阿里云百炼,OpenAI 兼容模式。',
    steps: ['登录阿里云百炼控制台', '右上角 API-KEY → 创建', '复制完整 Key(注意地域)'],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    badge: '',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    keyUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs/',
    hint: '需要能访问 OpenAI 的网络环境。',
    steps: ['登录 OpenAI Platform', 'API keys → Create new secret key', '复制 Key(只显示一次)'],
  },
  {
    id: 'custom',
    name: '自定义',
    badge: '',
    baseUrl: '',
    model: '',
    models: [],
    keyUrl: '',
    docsUrl: '',
    hint: '任何 OpenAI 兼容接口:填 /v1 地址和模型名即可。',
    steps: ['向服务商确认 Base URL 和模型名', '确认兼容 /chat/completions', '填入地址、模型和 Key'],
  },
];

export function findProvider(id) {
  return AI_PROVIDERS.find((provider) => provider.id === id) || null;
}

/** 配置里没存 provider 时,按 Base URL 猜一个,避免老配置显示成错的服务商。 */
export function inferProvider(baseUrl = '', model = '') {
  if (baseUrl) {
    try {
      const origin = new URL(baseUrl).origin;
      return AI_PROVIDERS.find((provider) => provider.baseUrl && new URL(provider.baseUrl).origin === origin)?.id || 'custom';
    } catch { return 'custom'; }
  }
  return AI_PROVIDERS.find((provider) => provider.models.includes(String(model)))?.id || 'custom';
}
