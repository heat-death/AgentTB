import { insist, label, record } from './errors.mjs';

export async function runWorkflowModel(catalog, runtime, config, actor, context = {}) {
  const asset = catalog.asset(config.assetId, actor);
  const runner = asset.runner;
  insist(asset.type === 'api' && runner?.kind === 'http' && runner.method === 'POST',
    '请选择已配置 POST 地址的模型 API', 422, 'model_endpoint');
  insist(!runner.url.includes('{{'), '模型 API 需要使用固定的接口地址', 422, 'model_endpoint');
  const model = label(config.model, '模型名称', 200);
  const prompt = label(config.prompt, '模型任务', 20_000);
  const input = config.input == null || config.input === '' ? '' :
    typeof config.input === 'string' ? config.input : JSON.stringify(config.input);
  const content = input ? prompt + '\n\n' + input : prompt;
  insist(content.length <= 120_000, '模型任务及输入过长', 422, 'model_input');
  const result = await runtime.run(asset.id, {
    model, messages: [{ role: 'user', content }], stream: false,
  }, actor, context);
  const message = result?.choices?.[0]?.message;
  insist(typeof message?.content === 'string' && message.content.trim(),
    '模型 API 未返回文本。请确认端点支持 Chat Completions', 502, 'model_response');
  const output = { text: message.content, model: typeof result.model === 'string' ? result.model : model };
  if (record(result.usage)) {
    output.usage = Object.fromEntries(['prompt_tokens', 'completion_tokens', 'total_tokens']
      .filter((key) => Number.isSafeInteger(result.usage[key])).map((key) => [key, result.usage[key]]));
  }
  return output;
}
