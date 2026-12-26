// Native LuaJIT for tests and level tools. Defold ships the interpreter inside its own jar
// (packages/defold-*.jar, the same LuaJIT the engine uses), so there is nothing to install:
// the exe is unpacked once into build/luajit/. All 160 level simulations take ~3 s with it
// against several minutes in fengari (Lua in JavaScript), with identical results.
//   LUA=fengari   ignore it          DEFOLD=path   Defold folder (same variable as build_poki.sh)
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const BOOT = path.join(__dirname, "lua_boot.lua");
const INNER = "libexec/x86_64-win32/luajit-64.exe";

function find() {
  if (process.env.LUA === "fengari" || process.platform !== "win32") return null;
  for (const base of [process.env.DEFOLD, "D:/Programs/Defold", "C:/Program Files (x86)/Defold", "C:/Defold"]) {
    const dir = base && path.join(base, "packages");
    if (!dir || !fs.existsSync(dir)) continue;
    const names = fs.readdirSync(dir);
    const jar = names.find((n) => /^defold-.*\.jar$/.test(n));
    const jdk = names.filter((n) => n.startsWith("jdk-")).sort().pop();
    if (!jar || !jdk) continue;
    const out = path.join(ROOT, "build/luajit", jar.replace(/\.jar$/, "").slice(0, 20));
    const exe = path.join(out, INNER);
    if (!fs.existsSync(exe)) {
      fs.mkdirSync(out, { recursive: true });
      spawnSync(path.join(dir, jdk, "bin/jar.exe"), ["xf", path.join(dir, jar), INNER], { cwd: out });
    }
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

let cached;
// Path of the native interpreter, or null when Defold is not installed here.
function luajit() {
  if (cached === undefined) cached = find();
  return cached;
}

// Runs one Lua file with the project modules on package.path. Returns { ok, out }.
function run(file, opts = {}) {
  const r = spawnSync(luajit(), [BOOT, ROOT.replace(/\\/g, "/"), file.replace(/\\/g, "/"), ...(opts.args || [])], {
    cwd: opts.cwd || path.join(ROOT, "tests"), env: { ...process.env, ...opts.env }, input: opts.input,
    encoding: "utf8", maxBuffer: 1 << 28,
  });
  return { ok: r.status === 0, out: (r.stdout || "").replace(/\r\n/g, "\n") + (r.stderr || "").replace(/\r\n/g, "\n") };
}

module.exports = { luajit, run, ROOT, BOOT };
