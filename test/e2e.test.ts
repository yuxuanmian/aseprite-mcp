import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
// End to end through the command MCP clients launch: `aseprite-mcp` (stdio proxy) starts the daemon
// detached and pipes JSON-RPC to it. The daemon runs the fake runtime (test/fixtures/fake-program.ts).
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { encodePng } from "../src/codecs.ts";
import {
  BIN,
  isolatedEnv,
  serve,
  waitForHealth,
} from "./fixtures/daemon-env.ts";

const proxyClient = async (env: Record<string, string>) => {
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(
    new StdioClientTransport({
      args: [BIN],
      command: process.execPath,
      env,
      stderr: "pipe",
    })
  );
  return client;
};

test("the stdio proxy starts a daemon, lists both local tools and inlines views", async (t) => {
  const ctx = await isolatedEnv();
  t.after(() => ctx.cleanup());
  assert.equal(
    await fetch(`${ctx.base}/health`).catch(() => null),
    null,
    "no daemon before the proxy runs"
  );

  const config = path.join(ctx.dir, "references.json");
  const source = path.join(ctx.dir, "art");
  mkdirSync(source);
  writeFileSync(
    config,
    JSON.stringify({
      libraries: { leaf: { files: ["leaf.png"], source } },
    })
  );
  writeFileSync(
    path.join(source, "leaf.png"),
    encodePng(1, 1, new Uint8Array([44, 170, 99, 255]))
  );
  const client = await proxyClient({
    ...ctx.env,
    ASEPRITE_MCP_REFERENCES: config,
  });
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["execute", "reference"]
  );

  const indexed = await client.callTool({
    arguments: { op: "scan", scope: "leaf.png" },
    name: "reference",
  });
  assert.ok(!indexed.isError);
  const page = await client.callTool({
    arguments: { op: "find", options: { preview: true, rect: [0, 0, 1, 1] } },
    name: "reference",
  });
  const blocks = page.content as { type: string }[];
  assert.deepEqual(
    blocks.map((x) => x.type),
    ["text", "image", "image"]
  );
  const res = await client.callTool({
    arguments: { code: "view" },
    name: "execute",
  });
  const [text, image] = (res as { content: { text: string }[] }).content;
  const envelope = JSON.parse(text?.text ?? "");
  assert.equal(envelope.ok, true);
  assert.deepEqual(image, {
    data: readFileSync(envelope.images[0]).toString("base64"),
    mimeType: "image/png",
    type: "image",
  });

  const { pid } = await waitForHealth(ctx.base);
  await client.close();
  const { pid: pidAfter } = await waitForHealth(ctx.base);
  assert.equal(pidAfter, pid, "the daemon outlives the proxy");
});

test("the proxy reuses a running daemon instead of starting another", async (t) => {
  const ctx = await isolatedEnv();
  t.after(() => ctx.cleanup());
  const daemon = serve(ctx.env);
  await waitForHealth(ctx.base);

  const client = await proxyClient(ctx.env);
  const res = await client.callTool({
    arguments: { code: "1" },
    name: "execute",
  });
  assert.deepEqual(
    JSON.parse((res as { content: { text: string }[] }).content[0]?.text ?? "")
      .value,
    {
      code: "1",
      connected: false,
    }
  );
  const { pid } = await waitForHealth(ctx.base);
  assert.equal(pid, daemon.child.pid);
  await client.close();
});

test("status and stop talk to the daemon", async (t) => {
  const ctx = await isolatedEnv();
  t.after(() => ctx.cleanup());
  const run = (cmd: string) =>
    spawnSync(process.execPath, [BIN, cmd], {
      encoding: "utf-8",
      env: ctx.env,
    });

  assert.equal(run("status").status, 1, "status fails without a daemon");
  const daemon = serve(ctx.env);
  await waitForHealth(ctx.base);
  const status = run("status");
  assert.equal(status.status, 0);
  assert.equal(JSON.parse(status.stdout).pid, daemon.child.pid);
  assert.match(run("stop").stdout, /Stopped/u);
  const { code } = await daemon.exited;
  assert.equal(code, 0);
});
