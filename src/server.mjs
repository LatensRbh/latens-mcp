#!/usr/bin/env node
import readline from "node:readline";
import { estimateLlmVramRequirements, rankOffersByTco } from "./sizing.mjs";

const BASE_URL = (process.env.LATENS_API_URL || "https://latens.trade").replace(/\/+$/, "");
const DEFAULT_WALLET = (process.env.LATENS_WALLET || "").trim();

function buildHeaders(extra = {}, walletOverride = "") {
  const headers = { Accept: "application/json", ...extra };
  const candidate = (walletOverride || DEFAULT_WALLET).trim();
  if (/^0x[a-fA-F0-9]{40}$/.test(candidate)) {
    headers["X-Latens-Wallet"] = candidate;
  }
  return headers;
}

export const TOOLS = [
  {
    name: "latens_list_gpu_offers",
    description:
      "Read-only discovery of normalized GPU offers across Vast.ai, Runpod, CUDO Compute, Vultr Cloud GPU, Akash Network, Lambda Cloud, Crusoe Cloud, and Scaleway.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        model: {
          type: "string",
          description: "Canonical GPU model filter (e.g. H100 SXM, A100 SXM, RTX 4090, MI300X)",
        },
        gpu_model: {
          type: "string",
          description: "Alias for model",
        },
        provider: {
          type: "string",
          enum: ["all", "vast", "runpod", "cudo", "vultr", "akash", "lambda", "crusoe", "scaleway"],
        },
        category: {
          type: "string",
          enum: [
            "all",
            "all_dedicated",
            "dedicated_instance",
            "secure_pod",
            "community_pod",
            "cloud_vm",
            "bare_metal",
            "decentralized_lease",
            "interruptible_spot",
          ],
        },
        min_vram_gb: { type: "number" },
        max_price_per_gpu_usd: { type: "number" },
        max_hourly_usd: { type: "number", description: "Alias for max_price_per_gpu_usd" },
        gpu_count: { type: "integer", minimum: 1 },
        region: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 15 },
      },
    },
  },
  {
    name: "latens_list_gpu_models",
    description:
      "Read-only summary of indexed GPU hardware models, VRAM capacities, and minimum/median USD hourly rates.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "latens_calculate_compute_cost",
    description:
      "Deterministic GPU rental total cost calculation combining hourly compute, persistent storage amortization, and outbound network egress.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["duration_hours"],
      properties: {
        offer_id: { type: "string", description: "Normalized offer ID from latens_list_gpu_offers" },
        gpu_model: { type: "string" },
        hourly_price_per_gpu_usd: { type: "number", minimum: 0 },
        hourly_rate_usd: { type: "number", minimum: 0, description: "Alias for hourly_price_per_gpu_usd" },
        duration_hours: { type: "number", exclusiveMinimum: 0 },
        gpu_count: { type: "integer", minimum: 1, default: 1 },
        instance_count: { type: "integer", minimum: 1, description: "Alias for gpu_count" },
        storage_gb: { type: "number", minimum: 0, default: 0 },
        storage_cost_per_gb_month_usd: { type: "number", minimum: 0 },
        egress_gb: { type: "number", minimum: 0, default: 0 },
        egress_cost_per_gb_usd: { type: "number", minimum: 0 },
        additional_flat_fees_usd: { type: "number", minimum: 0, default: 0 },
      },
    },
  },
  {
    name: "latens_estimate_llm_vram",
    description:
      "Deterministic local LLM VRAM and multi-GPU hardware sizing estimator for inference, LoRA fine-tuning, and full fine-tuning across fp32, fp16, bf16, fp8, int8, q8_0, q4_k_m, and int4 precisions.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      required: ["parameter_count_billions"],
      properties: {
        parameter_count_billions: {
          type: "number",
          exclusiveMinimum: 0,
          description: "Model parameter count in billions (e.g. 8, 14, 32, 70, 405)",
        },
        quantization: {
          type: "string",
          enum: ["fp32", "fp16", "bf16", "fp8", "int8", "q8_0", "q4_k_m", "int4"],
          default: "bf16",
        },
        mode: {
          type: "string",
          enum: ["inference", "lora_finetune", "full_finetune"],
          default: "inference",
        },
        context_length: { type: "integer", minimum: 512, default: 8192 },
        batch_size: { type: "integer", minimum: 1, default: 1 },
        kv_cache_quantization: {
          type: "string",
          enum: ["fp16", "fp8", "int8"],
          default: "fp16",
        },
        headroom_pct: { type: "number", minimum: 5, maximum: 50, default: 15 },
      },
    },
  },
  {
    name: "latens_compare_offer_tco",
    description:
      "Fetch live normalized GPU offers and rank them deterministically by total cost of ownership (compute + persistent storage + outbound egress) with optional $LTNS OTC Desk fee schedule.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["duration_hours"],
      properties: {
        model: { type: "string", description: "Optional canonical GPU model filter" },
        min_total_vram_gb: { type: "number", minimum: 0 },
        duration_hours: { type: "number", exclusiveMinimum: 0 },
        storage_gb: { type: "number", minimum: 0, default: 0 },
        egress_gb: { type: "number", minimum: 0, default: 0 },
        confirmed_only: { type: "boolean", default: true },
        holder_tier: {
          type: "string",
          enum: ["open", "verified", "priority", "institutional"],
          default: "open",
        },
        settlement_asset: {
          type: "string",
          enum: ["USDG", "LTNS", "ETH", "USD"],
          default: "USDG",
        },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
  },
  {
    name: "latens_get_provider_sync_status",
    description:
      "Read-only operational status, synchronization freshness across all 8 GPU compute networks, and $LTNS caller tier metadata.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "latens_get_token_standing",
    description:
      "Verify live on-chain $LTNS balance on Robinhood Chain (4663) for any EVM wallet and inspect its active holder tier, OTC Desk fee bps, AI Broker quota, and Agent API RPM.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "42-character EVM address (0x...) on Robinhood Chain. Defaults to LATENS_WALLET if set.",
        },
        refresh: {
          type: "boolean",
          default: false,
        },
      },
    },
  },
];

export async function executeTool(name, args = {}) {
  if (name === "latens_estimate_llm_vram") {
    return estimateLlmVramRequirements(args);
  }

  if (name === "latens_compare_offer_tco") {
    const params = new URLSearchParams();
    if (args.model) params.set("model", String(args.model));
    params.set("available_only", "true");
    params.set("limit", "100");
    const res = await fetch(`${BASE_URL}/api/v1/agent/offers?${params.toString()}`, {
      headers: buildHeaders(),
    });
    const raw = await res.json();
    const offers = raw.data ?? raw.offers ?? [];
    return rankOffersByTco(offers, args);
  }

  if (name === "latens_list_gpu_offers") {
    const params = new URLSearchParams();
    const resolvedModel = args.model ?? args.gpu_model;
    const resolvedMaxPrice = args.max_price_per_gpu_usd ?? args.max_hourly_usd;
    if (resolvedModel) params.set("model", String(resolvedModel));
    if (args.provider) params.set("provider", String(args.provider));
    if (args.category) params.set("category", String(args.category));
    if (args.min_vram_gb !== undefined) params.set("min_vram_gb", String(args.min_vram_gb));
    if (resolvedMaxPrice !== undefined) params.set("max_price_per_gpu_usd", String(resolvedMaxPrice));
    if (args.gpu_count !== undefined) params.set("gpu_count", String(args.gpu_count));
    if (args.region) params.set("region", String(args.region));
    if (args.limit !== undefined) params.set("limit", String(args.limit));

    const qs = params.toString();
    const res = await fetch(`${BASE_URL}/api/v1/agent/offers${qs ? `?${qs}` : ""}`, {
      headers: buildHeaders(),
    });
    return res.json();
  }

  if (name === "latens_list_gpu_models") {
    const res = await fetch(`${BASE_URL}/api/v1/agent/models`, {
      headers: buildHeaders(),
    });
    return res.json();
  }

  if (name === "latens_calculate_compute_cost") {
    const payload = {
      offer_id: args.offer_id,
      gpu_model: args.gpu_model,
      gpu_count: args.gpu_count ?? args.instance_count ?? 1,
      duration_hours: args.duration_hours,
      hourly_price_per_gpu_usd: args.hourly_price_per_gpu_usd ?? args.hourly_rate_usd,
      storage_gb: args.storage_gb ?? 0,
      storage_cost_per_gb_month_usd: args.storage_cost_per_gb_month_usd,
      egress_gb: args.egress_gb ?? 0,
      egress_cost_per_gb_usd: args.egress_cost_per_gb_usd,
      additional_flat_fees_usd: args.additional_flat_fees_usd ?? 0,
    };
    const res = await fetch(`${BASE_URL}/api/v1/agent/calculate`, {
      method: "POST",
      headers: buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  if (name === "latens_get_provider_sync_status") {
    const res = await fetch(`${BASE_URL}/api/v1/agent/status`, {
      headers: buildHeaders(),
    });
    return res.json();
  }

  if (name === "latens_get_token_standing") {
    const params = new URLSearchParams();
    const target = String(args.address || DEFAULT_WALLET || "").trim();
    if (target) params.set("address", target);
    if (args.refresh) params.set("refresh", "1");
    const qs = params.toString();
    const res = await fetch(`${BASE_URL}/api/token/standing${qs ? `?${qs}` : ""}`, {
      headers: buildHeaders({}, target),
    });
    return res.json();
  }

  throw new Error(`Unknown read-only tool: ${name}`);
}

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

export function startStdioServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (req.method === "initialize") {
      sendJsonRpc({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "latens-readonly-mcp", version: "1.2.0" },
        },
      });
      return;
    }

    if (req.method === "tools/list") {
      sendJsonRpc({
        jsonrpc: "2.0",
        id: req.id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (req.method === "tools/call") {
      try {
        const data = await executeTool(req.params?.name, req.params?.arguments);
        sendJsonRpc({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          },
        });
      } catch (err) {
        sendJsonRpc({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : "Tool execution failed",
              },
            ],
          },
        });
      }
      return;
    }

    if (req.id !== undefined) {
      sendJsonRpc({
        jsonrpc: "2.0",
        id: req.id,
        result: {},
      });
    }
  });
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("server.mjs")) {
  startStdioServer();
}
