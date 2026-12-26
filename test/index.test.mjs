import test from "node:test";
import assert from "node:assert/strict";
import FreeAIPlugin, {
  PROVIDER_ID,
  BASE_URL,
  DEFAULT_MODELS,
  fetchFreeAIModels,
  createAuthorizedFetch,
} from "../index.mjs";

test("config 钩子应正确注册 freeai 供应商及预设模型且不覆盖已有配置", async () => {
  const plugin = await FreeAIPlugin();
  const cfg = {
    provider: {
      [PROVIDER_ID]: {
        models: {
          "custom/model": { id: "custom/model", name: "自定义模型" },
        },
      },
    },
  };

  await plugin.config(cfg);

  const freeai = cfg.provider[PROVIDER_ID];
  assert.equal(freeai.name, "FreeAI");
  assert.equal(freeai.npm, "@ai-sdk/openai-compatible");
  assert.equal(freeai.api, BASE_URL);
  assert.ok(freeai.models["auto/coding:free"]);
  assert.ok(freeai.models["auto/chat:free"]);
  assert.ok(freeai.models["auto/reasoning:free"]);
  assert.ok(freeai.models["custom/model"]);
});

test("auth.methods 应声明 API Key 登录方式", async () => {
  const plugin = await FreeAIPlugin();

  assert.equal(plugin.auth.provider, PROVIDER_ID);
  assert.deepEqual(plugin.auth.methods, [
    {
      type: "api",
      label: "FreeAI API Key",
    },
  ]);
});

test("auth.loader 在未登录或凭证无效时应返回空对象", async () => {
  const plugin = await FreeAIPlugin();

  assert.deepEqual(await plugin.auth.loader(async () => null), {});
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "oauth", access: "abc" })), {});
  assert.deepEqual(await plugin.auth.loader(async () => ({ type: "api", key: "   " })), {});
});

test("auth.loader 在已配置 API Key 时应返回 baseURL、apiKey 及带 Bearer 头的 fetch", async () => {
  const plugin = await FreeAIPlugin();
  const result = await plugin.auth.loader(async () => ({
    type: "api",
    key: "  fai_test_123  ",
  }));

  assert.equal(result.baseURL, BASE_URL);
  assert.equal(result.apiKey, "fai_test_123");
  assert.equal(typeof result.fetch, "function");

  let capturedHeaders = null;
  const mockFetch = createAuthorizedFetch("fai_test_123", async (_url, init) => {
    capturedHeaders = init.headers;
    return new Response("{}", { status: 200 });
  });

  await mockFetch(`${BASE_URL}/chat/completions`, { method: "POST" });
  assert.equal(capturedHeaders.get("Authorization"), "Bearer fai_test_123");
});

test("fetchFreeAIModels 应合并远程模型并在接口异常时降级返回预设模型", async () => {
  const remoteModels = await fetchFreeAIModels("fai_test_123", async (url, init) => {
    assert.equal(url, `${BASE_URL}/models`);
    assert.equal(init.headers.Authorization, "Bearer fai_test_123");
    return new Response(
      JSON.stringify({
        data: [
          {
            id: "cheaperinference/nemotron-3.5-lightning-free",
            name: "nemotron-3.5-lightning-free",
            context_length: 1000000,
            max_output_tokens: 65000,
            capabilities: { tool_calling: true, reasoning: true },
          },
          { id: "auto/coding:free", context_length: 128000 },
        ],
      }),
      { status: 200 },
    );
  });

  assert.ok(remoteModels["auto/coding:free"]);
  const nemotron = remoteModels["cheaperinference/nemotron-3.5-lightning-free"];
  assert.ok(nemotron);
  assert.equal(nemotron.limit.context, 1000000);
  assert.equal(nemotron.limit.output, 65000);
  assert.equal(nemotron.reasoning, true);
  assert.equal(nemotron.tool_call, true);

  const fallbackModels = await fetchFreeAIModels("fai_test_123", async () => {
    throw new Error("网络超时");
  });

  assert.deepEqual(Object.keys(fallbackModels), Object.keys(DEFAULT_MODELS));
});

test("provider.models 钩子应位于顶层 provider 下并在未登录时回退到 provider.models", async () => {
  const plugin = await FreeAIPlugin();

  assert.equal(plugin.provider.id, PROVIDER_ID);
  assert.equal(typeof plugin.provider.models, "function");

  const fallback = { "custom/fallback": { id: "custom/fallback", name: "Fallback" } };
  const result = await plugin.provider.models({ models: fallback }, { auth: null });
  assert.deepEqual(result, fallback);
});
