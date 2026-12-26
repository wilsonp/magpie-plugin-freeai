// FreeAI 供应商基础常量定义
const PROVIDER_ID = "freeai";
const PROVIDER_NAME = "FreeAI";
const BASE_URL = "https://www.freeai.com/api/v1";

/**
 * FreeAI 默认预设的自动路由模型列表
 * 说明：即使用户尚未拉取远程模型列表，也可直接使用这三个核心路由模型
 */
const DEFAULT_MODELS = {
  "auto/coding:free": {
    id: "auto/coding:free",
    name: "Auto Coding (Free)",
    limit: {
      context: 128000,
    },
  },
  "auto/chat:free": {
    id: "auto/chat:free",
    name: "Auto Chat (Free)",
    limit: {
      context: 128000,
    },
  },
  "auto/reasoning:free": {
    id: "auto/reasoning:free",
    name: "Auto Reasoning (Free)",
    limit: {
      context: 128000,
    },
  },
};

/**
 * 复制默认模型配置，避免外部修改污染常量对象
 * @returns {Record<string, object>} 默认模型映射表
 */
function cloneDefaultModels() {
  const result = {};
  for (const [id, model] of Object.entries(DEFAULT_MODELS)) {
    result[id] = {
      ...model,
      limit: model.limit ? { ...model.limit } : undefined,
    };
  }
  return result;
}

/**
 * 将 FreeAI /v1/models 接口返回的模型条目转换为 Magpie / OpenCode 标准模型结构
 * @param {object} item 接口返回的单个模型对象
 * @returns {object | null} 标准化后的模型对象，无效时返回 null
 */
function normalizeModelItem(item) {
  if (!item || typeof item.id !== "string" || !item.id.trim()) {
    return null;
  }

  const id = item.id.trim();
  const preset = DEFAULT_MODELS[id];
  const contextLimit =
    typeof item.context_length === "number" && item.context_length > 0
      ? item.context_length
      : preset?.limit?.context;
  const outputLimit =
    typeof item.max_output_tokens === "number" && item.max_output_tokens > 0
      ? item.max_output_tokens
      : preset?.limit?.output;

  const model = {
    id,
    name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : (preset?.name ?? id),
  };

  if (contextLimit || outputLimit) {
    model.limit = {};
    if (contextLimit) model.limit.context = contextLimit;
    if (outputLimit) model.limit.output = outputLimit;
  }

  if (item.capabilities && typeof item.capabilities === "object") {
    if (typeof item.capabilities.reasoning === "boolean") {
      model.reasoning = item.capabilities.reasoning;
    }
    if (typeof item.capabilities.tool_calling === "boolean") {
      model.tool_call = item.capabilities.tool_calling;
    }
  }

  return model;
}

/**
 * 从 FreeAI 的 /models 接口动态拉取当前账号可用模型
 * @param {string} apiKey 用户的 FreeAI API Key
 * @param {typeof fetch} fetchImpl 用于发起请求的 fetch 实现（便于测试注入）
 * @returns {Promise<Record<string, object>>} 合并预设模型后的模型映射表
 */
async function fetchFreeAIModels(apiKey, fetchImpl = fetch) {
  const models = cloneDefaultModels();

  if (!apiKey) {
    return models;
  }

  try {
    const response = await fetchImpl(`${BASE_URL}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      return models;
    }

    const payload = await response.json();
    if (Array.isArray(payload?.data)) {
      for (const item of payload.data) {
        const normalized = normalizeModelItem(item);
        if (normalized) {
          models[normalized.id] = normalized;
        }
      }
    } else if (payload?.models && typeof payload.models === "object") {
      for (const [id, item] of Object.entries(payload.models)) {
        const normalized = normalizeModelItem({ id, ...item });
        if (normalized) {
          models[normalized.id] = normalized;
        }
      }
    }
  } catch {
    // 网络异常或接口不可达时优雅降级，保留预设的自动路由模型
  }

  return models;
}

/**
 * 创建带 Bearer 鉴权的请求转发函数
 * @param {string} apiKey 用户的 FreeAI API Key
 * @param {typeof fetch} fetchImpl 底层 fetch 实现
 * @returns {typeof fetch} 包装后的 fetch 函数
 */
function createAuthorizedFetch(apiKey, fetchImpl = fetch) {
  return async (input, init = {}) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${apiKey}`);
    }
    return fetchImpl(input, {
      ...init,
      headers,
    });
  };
}

/**
 * Magpie / OpenCode FreeAI 插件入口函数
 * 支持通过 API Key 认证接入 FreeAI OpenAI 兼容接口
 * @returns {Promise<object>} 插件钩子对象
 */
export async function FreeAIPlugin() {
  return {
    // 注册 FreeAI 供应商基础配置与默认模型
    config: async (cfg) => {
      cfg.provider ??= {};
      const existing = cfg.provider[PROVIDER_ID] ?? {};

      cfg.provider[PROVIDER_ID] = {
        ...existing,
        name: existing.name ?? PROVIDER_NAME,
        npm: existing.npm ?? "@ai-sdk/openai-compatible",
        api: existing.api ?? BASE_URL,
        models: {
          ...cloneDefaultModels(),
          ...(existing.models ?? {}),
        },
      };
    },

    // 定义 FreeAI 认证钩子（API Key 模式）
    auth: {
      provider: PROVIDER_ID,

      // 支持的登录方式：在 Magpie UI 或 CLI 中提示用户输入 API Key
      methods: [
        {
          type: "api",
          label: "FreeAI API Key",
        },
      ],

      // 根据已保存的凭证构建 AI SDK 与网关所需的请求配置
      loader: async (getAuth) => {
        const auth = await getAuth();
        if (!auth || auth.type !== "api" || !auth.key) {
          return {};
        }

        const apiKey = auth.key.trim();
        if (!apiKey) {
          return {};
        }

        return {
          baseURL: BASE_URL,
          apiKey,
          fetch: createAuthorizedFetch(apiKey),
        };
      },
    },

    // 定义供应商动态模型拉取钩子（Magpie 规范要求位于顶层 provider.models）
    provider: {
      id: PROVIDER_ID,

      // 登录后动态拉取账户下可用的 FreeAI 模型列表
      models: async (provider, { auth } = {}) => {
        const apiKey = auth?.type === "api" && typeof auth.key === "string" ? auth.key.trim() : "";
        if (!apiKey) {
          return provider?.models ?? cloneDefaultModels();
        }
        return fetchFreeAIModels(apiKey);
      },
    },
  };
}

export default FreeAIPlugin;
export {
  PROVIDER_ID,
  PROVIDER_NAME,
  BASE_URL,
  DEFAULT_MODELS,
  fetchFreeAIModels,
  createAuthorizedFetch,
};
