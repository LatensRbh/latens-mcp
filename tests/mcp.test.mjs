import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { estimateLlmVramRequirements, rankOffersByTco } from "../src/sizing.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, "../src/server.mjs");

test("estimateLlmVramRequirements computes deterministic memory budgets and GPU layouts", () => {
  const res = estimateLlmVramRequirements({
    parameter_count_billions: 70,
    quantization: "q4_k_m",
    mode: "inference",
    context_length: 8192,
  });
  assert.equal(res.deterministic, true);
  assert.ok(res.recommended_vram_gb > 40);
  assert.ok(res.recommended_vram_gb < 80);
  assert.ok(res.recommended_configs.some((c) => c.gpu_model === "H100 SXM" && c.gpu_count === 1));
});

test("rankOffersByTco excludes unavailable listings and ranks by total compute + storage + egress", () => {
  const offers = [
    {
      id: "vast:cheap",
      provider: "vast",
      gpu_model: "A100 PCIe",
      gpu_count: 1,
      total_vram_gb: 80,
      region: "Bulgaria, BG",
      price_precision: "confirmed_offer",
      product_category: "dedicated_instance",
      availability_status: "available",
      hourly_price_usd: 0.93,
      storage_cost_per_gb_month_usd: 0.2,
      egress_cost_per_gb_usd: 0.004,
      source_url: "https://cloud.vast.ai",
    },
    {
      id: "vultr:high",
      provider: "vultr",
      gpu_model: "A100 PCIe",
      gpu_count: 1,
      total_vram_gb: 80,
      region: "New Jersey, US",
      price_precision: "confirmed_offer",
      product_category: "cloud_vm",
      availability_status: "available",
      hourly_price_usd: 2.6,
      storage_cost_per_gb_month_usd: 0.1,
      egress_cost_per_gb_usd: 0.01,
      source_url: "https://vultr.com",
    },
    {
      id: "cloud:oos",
      provider: "lambda",
      gpu_model: "H100 SXM",
      gpu_count: 8,
      total_vram_gb: 640,
      region: "Mumbai, IN",
      price_precision: "catalog_starting",
      product_category: "cloud_vm",
      availability_status: "unavailable",
      hourly_price_usd: 31.92,
      source_url: "https://cloud.lambda.com",
    },
  ];

  const ranked = rankOffersByTco(offers, {
    duration_hours: 72,
    min_total_vram_gb: 80,
    storage_gb: 500,
    egress_gb: 200,
    confirmed_only: true,
    holder_tier: "priority",
    settlement_asset: "LTNS",
  });

  assert.equal(ranked.eligible_count, 2);
  assert.equal(ranked.ranked[0].offer_id, "vast:cheap");
  assert.equal(ranked.effective_desk_fee_bps, 35);
  assert.ok(ranked.spread_multiplier > 2);
});

test("MCP stdio JSON-RPC server initializes v1.2.0, lists 7 read-only tools, and executes latens_estimate_llm_vram", async () => {
  const child = spawn(process.execPath, [serverPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) responses.push(JSON.parse(line));
    }
  });

  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "latens_estimate_llm_vram",
        arguments: {
          parameter_count_billions: 8,
          quantization: "q4_k_m",
          mode: "inference",
        },
      },
    },
  ];

  for (const req of requests) {
    child.stdin.write(`${JSON.stringify(req)}\n`);
  }
  child.stdin.end();

  await new Promise((resolve, reject) => {
    child.on("close", resolve);
    child.on("error", reject);
  });

  assert.equal(responses.length, 3);
  assert.equal(responses[0].result.serverInfo.version, "1.2.0");
  assert.equal(responses[1].result.tools.length, 7);
  assert.ok(responses[1].result.tools.every((t) => t.annotations?.readOnlyHint === true));

  const payload = JSON.parse(responses[2].result.content[0].text);
  assert.equal(payload.deterministic, true);
  assert.ok(payload.recommended_vram_gb < 24);
});
