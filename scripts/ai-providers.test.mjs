import test from 'node:test';
import assert from 'node:assert/strict';

import { AI_PROVIDERS, findProvider, inferProvider } from '../src/ai/providers.js';
import { normalizeAiConfig, publicAiConfig } from '../src/ai/config.js';

test('服务商模板:都有名称、Key 入口是 https、模型建议', () => {
  assert.ok(AI_PROVIDERS.length >= 5);
  for (const provider of AI_PROVIDERS) {
    assert.ok(provider.id);
    assert.ok(provider.name);
    if (provider.id !== 'custom') {
      assert.match(provider.baseUrl, /^https:\/\//);
      assert.match(provider.keyUrl, /^https:\/\//);
      assert.ok(provider.model);
      assert.ok(provider.steps.length >= 2);
    }
  }
  assert.equal(findProvider('deepseek').model, 'deepseek-flash');
  assert.deepEqual(findProvider('deepseek').models, ['deepseek-flash']);
  assert.equal(findProvider('nope'), null);
});

test('按 Base URL/模型推断服务商', () => {
  assert.equal(inferProvider('https://api.deepseek.com/v1', 'deepseek-flash'), 'deepseek');
  assert.equal(inferProvider('https://api.moonshot.cn/v1', 'moonshot-v1-8k'), 'moonshot');
  assert.equal(inferProvider('https://open.bigmodel.cn/api/paas/v4', 'glm-4-flash'), 'zhipu');
  assert.equal(inferProvider('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'), 'dashscope');
  assert.equal(inferProvider('https://api.openai.com/v1', 'gpt-4o-mini'), 'openai');
  assert.equal(inferProvider('http://127.0.0.1:8080/v1', 'local'), 'custom');
  assert.equal(inferProvider('http://127.0.0.1:8080/v1', 'deepseek-flash'), 'custom');
  assert.equal(inferProvider('', 'glm-4-flash'), 'zhipu');
});

test('配置保存 provider,但公开配置仍不泄露 Key', () => {
  const fixture = 'fixture-1234';
  const config = normalizeAiConfig({ provider: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', apiKey: fixture });
  assert.equal(config.provider, 'zhipu');
  const pub = publicAiConfig(config);
  assert.equal(pub.provider, 'zhipu');
  assert.equal(pub.hasKey, true);
  assert.equal(pub.keyHint.endsWith('1234'), true);
  assert.equal('apiKey' in pub, false);
});

test('拖入不自动执行、流式默认开启,不再自动学规则', () => {
  const config = normalizeAiConfig({ autoClassify: false, stream: false, learnRules: true });
  assert.equal(config.autoClassify, false);
  assert.equal(config.stream, true);
  assert.equal(config.learnRules, false);
});
