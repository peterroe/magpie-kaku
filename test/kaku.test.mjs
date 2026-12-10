import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { agent, connect } from "../kaku.agent.js";

const gateway = Object.freeze({ url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "fixture-key-not-real" });
const model = Object.freeze({ id: "provider/model-with/slash", name: "Test model" });

test("package declares an agent-only module, no provider entry or dependencies", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.magpie.agent, "./kaku.agent.js");
  assert.equal(pkg.magpie.icon, agent.icon);
  for (const key of ["main", "exports", "dependencies", "devDependencies"]) assert.equal(pkg[key], undefined);
  assert.ok(pkg.files.includes("kaku.agent.js"));
});

test("targets Kaku's TOML and uses the Deep Model as the Magpie selector", () => {
  assert.equal(agent.id, "kaku");
  assert.equal(agent.name, "Kaku");
  assert.equal(agent.icon, "https://raw.githubusercontent.com/tw93/Kaku/V0.30.0/assets/logo.png");
  assert.equal(agent.config, "~/.config/kaku/assistant.toml");
  assert.equal(agent.format, "toml");
  assert.equal(agent.model, "chat_model");
  assert.equal(agent.prefix, undefined);
});

test("connect returns only the intended reversible keys with full model IDs", () => {
  assert.deepEqual(connect({ gateway, model }), {
    enabled: true, auth_type: "api_key", api_key: gateway.key,
    base_url: gateway.v1, api_mode: "chat_completions",
    model: model.id, fast_model: model.id, memory_curator_model: model.id,
    chat_model_choices: [model.id], custom_headers: [], native_web_search: false,
  });
  assert.equal(connect({ gateway, model }).chat_model, undefined, "Magpie owns the descriptor's model field");
});

for (const [label, endpoints, expected] of [
  ["chat only", ["/v1/chat/completions"], "chat_completions"],
  ["Responses only", ["/v1/responses"], "responses"],
  ["both", ["/v1/chat/completions", "/v1/responses"], "responses"],
  ["Anthropic adapter", ["/v1/messages"], "chat_completions"],
  ["unknown", [], "chat_completions"],
  ["missing", undefined, "chat_completions"],
  ["malformed", "/v1/responses", "chat_completions"],
]) {
  test("API mode: " + label, () => {
    assert.equal(connect({ gateway, model: { ...model, native_endpoints: endpoints } }).api_mode, expected);
  });
}

test("does not infer API mode from a provider or model name", () => {
  assert.equal(connect({ gateway, model: { id: "codex/future-model" } }).api_mode, "chat_completions");
});

test("accepts gateway ports, HTTPS and path prefixes without adding /v1 twice", () => {
  for (const url of ["http://127.0.0.1:4567/v1/", "https://gateway.example/proxy/v1", "http://[::1]:3425/v1"]) {
    assert.equal(connect({ gateway: { ...gateway, v1: url }, model }).base_url, url.replace(/\/$/, ""));
  }
});

test("rejects absent or invalid gateway/model before writing", () => {
  assert.throws(() => connect(), /gateway/);
  for (const v1 of [undefined, "", "ftp://host/v1", "http://host", "http://host/v1?bad=1"]) {
    assert.throws(() => connect({ gateway: { ...gateway, v1 }, model }), /gateway/);
  }
  for (const key of [undefined, "", "   ", 123]) {
    assert.throws(() => connect({ gateway: { ...gateway, key }, model }), /key/);
  }
  for (const bad of [undefined, null, {}, { id: "" }, { id: "  " }, { id: 5 }]) {
    assert.throws(() => connect({ gateway, model: bad }), /Select a Magpie model/);
  }
});

test("fresh output per call and frozen inputs are not mutated", () => {
  const first = connect({ gateway, model });
  first.chat_model_choices.push("other");
  const second = connect({ gateway, model });
  assert.deepEqual(second.chat_model_choices, [model.id]);
  const switched = connect({ gateway, model: { id: "group/my-routing-group", native_endpoints: ["/v1/responses"] } });
  for (const key of ["model", "fast_model", "memory_curator_model"]) assert.equal(switched[key], "group/my-routing-group");
  assert.equal(switched.api_mode, "responses");
});
