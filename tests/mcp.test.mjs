import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executeTool } from "../src/server.mjs";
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

test("latens_list_gpu_offers supports all=true multi-page pagination and sort", async () => {
  const seenUrls = [];
  const mockOffers = Array.from({ length: 215 }, (_, idx) => ({
    id: `offer-${idx + 1}`,
    price_per_gpu_usd: Number((1 + idx * 0.01).toFixed(2)),
  }));

  const mockFetch = async (url) => {
    seenUrls.push(String(url));
    const parsed = new URL(String(url));
    const offset = Number(parsed.searchParams.get("offset") || "0");
    const limit = Number(parsed.searchParams.get("limit") || "50");
    const slice = mockOffers.slice(offset, offset + limit);
    const nextOffset = offset + slice.length < mockOffers.length ? offset + slice.length : null;

    return new Response(
      JSON.stringify({
        object: "gpu_offer_list",
        read_only: true,
        sort: parsed.searchParams.get("sort") || "price_asc",
        offset,
        limit,
        count: slice.length,
        total: mockOffers.length,
        next_offset: nextOffset,
        data: slice,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const result = await executeTool(
    "latens_list_gpu_offers",
    { sort: "price_asc", all: true },
    mockFetch
  );

  assert.equal(result.count, 215);
  assert.equal(result.total, 215);
  assert.equal(result.pages_fetched, 3);
  assert.equal(result.next_offset, null);
  assert.equal(result.truncated, false);
  assert.equal(seenUrls.length, 3);
  assert.ok(seenUrls[0].includes("offset=0"));
  assert.ok(seenUrls[1].includes("offset=100"));
  assert.ok(seenUrls[2].includes("offset=200"));
});

test("latens_get_price_history calls /api/v1/agent/models/history with model, window, interval", async () => {
  let calledUrl = "";
  const mockFetch = async (url) => {
    calledUrl = String(url);
    return new Response(
      JSON.stringify({
        object: "gpu_price_history",
        read_only: true,
        model: "H100",
        window: "24h",
        interval: "15m",
        first_recorded_at: "2026-12-01T21:15:00Z",
        coverage_hours: 0.25,
        points: [
          { t: "2026-12-01T21:15:00Z", min: 1.7344, median: 2.39, max: 3.29, offers: 13, providers: 4 },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const res = await executeTool(
    "latens_get_price_history",
    { model: "H100", window: "24h", interval: "15m" },
    mockFetch
  );

  assert.ok(calledUrl.includes("/api/v1/agent/models/history?"));
  assert.ok(calledUrl.includes("model=H100"));
  assert.ok(calledUrl.includes("window=24h"));
  assert.ok(calledUrl.includes("interval=15m"));
  assert.equal(res.object, "gpu_price_history");
  assert.equal(res.points.length, 1);
});

test("MCP stdio JSON-RPC server initializes v1.4.0, lists 11 tools including x402 execution, and executes latens_estimate_llm_vram", async () => {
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
  assert.equal(responses[0].result.serverInfo.version, "1.4.0");
  assert.equal(responses[1].result.tools.length, 11);
  assert.ok(responses[1].result.tools.every((t) => t.annotations?.destructiveHint === false));
  assert.ok(responses[1].result.tools.some((t) => t.name === "latens_get_price_history"));
  assert.ok(responses[1].result.tools.some((t) => t.name === "latens_x402_request_quote"));
  assert.ok(responses[1].result.tools.some((t) => t.name === "latens_x402_settle_execution"));

  const payload = JSON.parse(responses[2].result.content[0].text);
  assert.equal(payload.deterministic, true);
  assert.ok(payload.recommended_vram_gb < 24);
});
