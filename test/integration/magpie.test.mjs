import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const binary = process.env.MAGPIE_BIN || (process.platform === "darwin"
  ? "/Applications/magpie.app/Contents/MacOS/magpie" : "magpie");
const python = process.env.PYTHON || "python3";

function parseToml(text) {
  const result = spawnSync(python, ["-c", "import sys,json,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read())))"], {
    input: text, encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return JSON.parse(result.stdout);
}

// All data is synthetic. HOME/XDG and even the gateway address are isolated.
// No gateway, real provider, account discovery or paid model request is needed.
test("real Magpie: load, connect, switch, restore, create and reject broken TOML", { timeout: 180000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "magpie-kaku-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const reserved = createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    reserved.once("error", reject);
    reserved.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => reserved.close(resolve)));
  const addr = `127.0.0.1:${reserved.address().port}`;
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    TMPDIR: home,
    MAGPIE_ADDR: addr,
    MAGPIE_NO_ACCOUNTS: "1",
    NO_PROXY: "127.0.0.1,localhost",
    LANG: "en_US.UTF-8",
    TERM: "dumb",
  };
  function run(command, args, extraEnv = {}) {
    return new Promise((resolve, reject) => {
      const child = execFile(command, args, { cwd: root, env: { ...env, ...extraEnv }, timeout: 30000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${command} ${args.join(" ")} failed: ${error.message}\n${stdout}\n${stderr}`));
        else resolve(stdout + stderr);
      });
      child.stdin?.end();
    });
  }
  function magpie(...args) { return run(binary, args); }
  function install() { return run("sh", [join(root, "scripts/install.sh")], { MAGPIE_BIN: binary }); }
  const config = join(home, ".config/kaku/assistant.toml");
  await assert.rejects(run("sh", [join(root, "scripts/install.sh")], { MAGPIE_BIN: join(home, "missing-magpie") }));
  await assert.rejects(readFile(config), { code: "ENOENT" }, "a missing Magpie binary must not create config");
  await mkdir(dirname(config), { recursive: true });
  const original = `# Keep this user's comment.
enabled = false
model = "old-simple"
chat_model = "old-deep"
fast_model = "legacy-fast"
base_url = "https://old.example/v1"
api_key = "synthetic-old-key"
auth_type = "codex"
api_mode = "responses"
chat_model_choices = ["old-deep", "another-old-model"]
custom_headers = ["X-Old-Provider-Secret: synthetic-secret"]
native_web_search = true
memory_curator_model = "old-curator"
chat_tools_enabled = false
web_search_provider = "brave"
web_search_api_key = "synthetic-search-key"
auto_fix_ignored_exit_codes = [2, 130]

[user_settings]
keep = "untouched"
`;
  const expectedOriginal = parseToml(original);
  await writeFile(config, original, { mode: 0o600 });

  await install();
  const plugins = await magpie("plugin", "--json");
  assert.match(plugins, /kaku/);
  assert.equal(await readFile(config, "utf8"), original, "install alone must not change Kaku");
  assert.match(await magpie("agents"), /kaku/i);

  // list=off avoids fetching a provider's model catalog. Both URLs point to our
  // reserved local port, so an accidental request cannot reach the real gateway.
  await magpie("provider", "add", "kaku-fixture", `url=http://${addr}/v1`, "key=synthetic-upstream-key", "models=first,second", "list=off");
  await magpie("provider", "add", "kaku-responses", `responses=http://${addr}/v1`, "key=synthetic-responses-key", "models=reasoner", "list=off");

  for (const [ref, mode] of [
    ["kaku-fixture/first", "chat_completions"],
    ["kaku-responses/reasoner", "responses"],
    ["kaku-fixture/second", "chat_completions"],
  ]) {
    await magpie("kaku", ref);
    const raw = await readFile(config, "utf8");
    const parsed = parseToml(raw);
    for (const key of ["model", "chat_model", "fast_model", "memory_curator_model"]) assert.equal(parsed[key], ref, key);
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.auth_type, "api_key");
    assert.equal(parsed.api_mode, mode);
    assert.equal(parsed.base_url, `http://${addr}/v1`);
    assert.match(parsed.api_key, /^magpie-/);
    assert.equal((await stat(config)).mode & 0o777, 0o600, "existing credentials remain owner-only");
    assert.deepEqual(parsed.chat_model_choices, [ref]);
    assert.deepEqual(parsed.custom_headers, []);
    assert.equal(parsed.native_web_search, false);
    for (const key of ["chat_tools_enabled", "web_search_provider", "web_search_api_key", "auto_fix_ignored_exit_codes", "user_settings"]) {
      assert.deepEqual(parsed[key], expectedOriginal[key], key);
    }
    assert.match(raw, /# Keep this user's comment\./);
  }

  // An unrelated setting edited while connected must also survive disconnect.
  await writeFile(config, (await readFile(config, "utf8")).replace('keep = "untouched"', 'keep = "edited while connected"'));
  await magpie("kaku", "disconnect");
  const restored = await readFile(config, "utf8");
  assert.deepEqual(parseToml(restored), { ...expectedOriginal, user_settings: { keep: "edited while connected" } });
  assert.match(restored, /# Keep this user's comment\./);
  assert.ok(!restored.includes("magpie-"));

  // Keys created for a minimal config must disappear when disconnected.
  const minimal = '# Minimal config\nchat_tools_enabled = false\n';
  await writeFile(config, minimal);
  await magpie("kaku", "kaku-fixture/first");
  assert.equal(parseToml(await readFile(config, "utf8")).chat_model, "kaku-fixture/first");
  await magpie("kaku", "disconnect");
  assert.deepEqual(parseToml(await readFile(config, "utf8")), parseToml(minimal));

  // Secure installation creates a private empty file before Magpie writes a key.
  // Raw Magpie 0.1.6032 creates absent TOML files as 0644; use the installer.
  await rm(config);
  await install();
  assert.equal(await readFile(config, "utf8"), "");
  assert.equal((await stat(config)).mode & 0o777, 0o600);
  await magpie("kaku", "kaku-fixture/first");
  assert.equal(parseToml(await readFile(config, "utf8")).enabled, true);
  assert.equal((await stat(config)).mode & 0o777, 0o600, "new credentials are owner-only");
  await magpie("kaku", "disconnect");
  const afterNew = await readFile(config, "utf8").catch((e) => { if (e.code === "ENOENT") return ""; throw e; });
  assert.deepEqual(parseToml(afterNew), {});

  const broken = 'model = "unterminated\n';
  await writeFile(config, broken);
  await assert.rejects(magpie("kaku", "kaku-fixture/first"));
  assert.equal(await readFile(config, "utf8"), broken, "malformed TOML must not be overwritten");
  t.diagnostic("Verified using the installed Magpie binary, with synthetic config in an isolated temporary HOME.");
});
