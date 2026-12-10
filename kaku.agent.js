// Runs in Magpie's embedded JavaScript engine: no Node APIs or dependencies.
export const agent = {
  id: "kaku",
  name: "Kaku",
  icon: "https://raw.githubusercontent.com/tw93/Kaku/V0.30.0/assets/logo.png",
  bin: "kaku",
  dir: "~/.config/kaku",
  config: "~/.config/kaku/assistant.toml",
  format: "toml",
  model: "chat_model",
  ua: ["kaku"],
  notice: "Restart Kaku (including existing k / kaku chat sessions) to load the new settings. Simple and Deep Model both follow Magpie.",
};

export function connect({ gateway, model } = {}) {
  // Fail before Magpie writes anything; never include credentials in errors.
  if (!gateway || typeof gateway.v1 !== "string" ||
      !/^https?:\/\/\S+\/v1\/?$/.test(gateway.v1)) {
    throw new Error("Kaku requires a Magpie gateway.v1 HTTP(S) URL ending in /v1.");
  }
  if (typeof gateway.key !== "string" || !gateway.key.trim()) {
    throw new Error("Kaku requires a non-empty Magpie gateway key.");
  }
  if (!model || typeof model.id !== "string" || !model.id.trim()) {
    throw new Error("Select a Magpie model before connecting Kaku.");
  }

  // Prefer native Responses when advertised, otherwise use the gateway's
  // Chat Completions adapter. Do not infer wire formats from model names.
  const endpoints = Array.isArray(model.native_endpoints) ? model.native_endpoints : [];
  const apiMode = endpoints.includes("/v1/responses") ? "responses" : "chat_completions";

  // Magpie writes chat_model itself and stashes/restores every key below.
  return {
    enabled: true,
    auth_type: "api_key",
    api_key: gateway.key,
    base_url: gateway.v1.replace(/\/$/, ""),
    api_mode: apiMode,
    model: model.id,
    // Legacy fast_model takes precedence over model in Kaku 0.30.0.
    fast_model: model.id,
    memory_curator_model: model.id,
    // Keep old provider IDs from overriding the selected model in the picker.
    chat_model_choices: [model.id],
    // Do not forward the previous provider's credentials/custom headers.
    custom_headers: [],
    // Hosted search is not portable across all Magpie providers.
    native_web_search: false,
  };
}
