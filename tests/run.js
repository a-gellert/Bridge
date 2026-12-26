// Headless test runner for the pure-Lua game core (physics, blueprint, levels, progress).
// Usage:  cd tests && npm install && node run.js [file.lua ...]
// Runs every tests/test_*.lua by default (~8 s) with the LuaJIT that ships inside Defold (tools/lua.js).
// Without Defold, or with LUA=fengari, the same files run in fengari (Lua 5.3 in JavaScript, ~2 min):
// then the suite is spread over child processes and test_levels.lua (a physics run of all 160 levels)
// is split into LEVEL_SHARDS parts that together cover every level.
//   JOBS=n  parallel processes (default: half of the CPU threads)    SHARD=i/n  one part of test_levels.lua
const path = require("path");
const fs = require("fs");
const native = require("../tools/lua");

const ROOT = path.resolve(__dirname, "..").replace(/\\/g, "/");
const LEVEL_SHARDS = 16;
const args = process.argv.slice(2);
if (native.luajit()) {
  runNative(args.length ? args : testFiles());
} else if (!args.length) {
  runAll();
} else {
  runFiles(args);
}

function testFiles() {
  return fs.readdirSync(__dirname).filter((f) => /^test_.*\.lua$/.test(f)).sort();
}

function runNative(files) {
  let failed = 0;
  for (const f of files) {
    const t0 = Date.now();
    const r = native.run(path.isAbsolute(f) ? f : path.join(__dirname, f));
    process.stdout.write(r.out);
    console.log(`${r.ok ? "ok  " : "FAIL"} ${f} (${Date.now() - t0} ms)`);
    if (!r.ok) failed++;
  }
  process.exit(failed ? 1 : 0);
}

// Full suite: one child process per job, heavy level shards first, output printed per finished job.
function runAll() {
  const { spawn } = require("child_process");
  const cpus = require("os").cpus().length;
  const limit = Math.max(1, Number(process.env.JOBS) || Math.floor(cpus / 2));
  const jobs = [];
  for (let i = 1; i <= LEVEL_SHARDS; i++) jobs.push({ file: "test_levels.lua", shard: `${i}/${LEVEL_SHARDS}` });
  for (const f of testFiles()) {
    if (f !== "test_levels.lua") jobs.push({ file: f });
  }
  // the long single-file tests start early so they never become the tail
  jobs.sort((a, b) => (b.file === "test_runtime.lua") - (a.file === "test_runtime.lua"));
  const t0 = Date.now();
  let failed = 0, running = 0, next = 0;
  const pump = () => {
    while (running < limit && next < jobs.length) {
      const job = jobs[next++];
      running++;
      const child = spawn(process.execPath, [__filename, job.file], {
        cwd: __dirname, env: { ...process.env, SHARD: job.shard || "" },
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      child.on("close", (code) => {
        running--;
        if (code !== 0) failed++;
        process.stdout.write((job.shard ? `[${job.shard}] ` : "") + out);
        if (next >= jobs.length && running === 0) {
          console.log(`${jobs.length - failed}/${jobs.length} jobs ok in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
          process.exit(failed ? 1 : 0);
        }
        pump();
      });
    }
  };
  pump();
}

function runFiles(files) {
  const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");
  let failed = 0;
  for (const f of files) {
    const L = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(L);
    const boot = `
      package.path = "${ROOT}/?.lua;${ROOT}/tests/?.lua;" .. package.path
      math.atan2 = math.atan2 or math.atan
      SHARD = ${JSON.stringify(process.env.SHARD || "")}
    `;
    if (lauxlib.luaL_dostring(L, to_luastring(boot)) !== lua.LUA_OK) throw new Error("boot failed");
    // readfile(path) -> string|nil (fengari has no io.open under node)
    lua.lua_pushcfunction(L, (L) => {
      const p = to_jsstring(lauxlib.luaL_checkstring(L, 1));
      try { lua.lua_pushstring(L, to_luastring(fs.readFileSync(p, "utf8"))); } catch (e) { lua.lua_pushnil(L); }
      return 1;
    });
    lua.lua_setglobal(L, to_luastring("readfile"));
    // writefile(path, string) for tools that dump data (scene previews)
    lua.lua_pushcfunction(L, (L) => {
      fs.writeFileSync(to_jsstring(lauxlib.luaL_checkstring(L, 1)), to_jsstring(lauxlib.luaL_checkstring(L, 2)));
      return 0;
    });
    lua.lua_setglobal(L, to_luastring("writefile"));
    const file = path.isAbsolute(f) ? f : path.join(__dirname, f);
    const t0 = Date.now();
    const status = lauxlib.luaL_dofile(L, to_luastring(file.replace(/\\/g, "/")));
    if (status !== lua.LUA_OK) {
      failed++;
      console.log(`FAIL ${f}: ${to_jsstring(lua.lua_tostring(L, -1))}`);
    } else {
      console.log(`ok   ${f} (${Date.now() - t0} ms)`);
    }
  }
  process.exit(failed ? 1 : 0);
}
