#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { estimateLlmVramRequirements, rankOffersByTco } from "./sizing.mjs";

const BASE_URL = (process.env.LATENS_API_URL || "https://latens.trade").replace(/\/+$/, "");
const DEFAULT_WALLET = (process.env.LATENS_WALLET || "").trim();
const MAX_ALL_OFFERS_CAP = 500;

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
      "Read-only paginated discovery of normalized GPU offers across Vast.ai, Runpod, CUDO Compute, Vultr Cloud GPU, Akash Network, Lambda Cloud, Crusoe Cloud, and Scaleway. Sorted by price_asc by default. Set all=true to auto-paginate up to 500 matching offers.",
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
        available_only: {
          type: "boolean",
          default: true,
          description: "When true (default), returns currently available offers matching status.summary.filteredOffers.",
        },
        sort: {
          type: "string",
          enum: ["price_asc", "price_desc", "vram_desc"],
          default: "price_asc",
          description: "Deterministic sort order. Default is price_asc.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          default: 0,
          description: "Zero-based pagination offset.",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 15 },
        all: {
          type: "boolean",
          default: false,
          description: "When true, automatically paginates through all matching pages up to 500 offers.",
        },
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
    name: "latens_get_price_history",
    description:
      "Read-only historical GPU pricing time series (min, median, max USD/GPU/hr, offer count, provider count) recorded in 15-minute UTC buckets with hourly and daily rollups. Never backfills or interpolates missing intervals.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["model"],
      properties: {
        model: {
          type: "string",
          description: "GPU model name or family (e.g. H100, H100 SXM, A100 SXM, RTX 4090)",
        },
        window: {
          type: "string",
          enum: ["24h", "7d", "30d"],
          default: "24h",
          description: "Historical lookback window.",
        },
        interval: {
          type: "string",
          enum: ["15m", "1h", "1d"],
          default: "15m",
          description: "Time bucket aggregation interval.",
        },
        category: {
          type: "string",
          enum: [
            "all",
            "dedicated_instance",
            "secure_pod",
            "community_pod",
            "cloud_vm",
            "bare_metal",
            "decentralized_lease",
            "interruptible_spot",
          ],
          default: "all",
          description: "Optional product category filter (defaults to all).",
        },
      },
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
      "Read-only operational status, synchronization freshness across all 8 GPU compute networks, inventory counts (totalOffers vs filteredOffers), and $LTNS caller tier metadata.",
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
  {
    name: "latens_x402_request_quote",
    description:
      "Request an HTTP 402 (x402) payment-gated GPU execution quote on Robinhood Chain (4663) in $LTNS, USDG, or native ETH with hard maxSpendUsd ceiling protection. Does not move funds on its own.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["ssh_public_key"],
      properties: {
        wallet_address: {
          type: "string",
          description: "Agent EVM wallet address (0x...) on Robinhood Chain 4663.",
        },
        offer_id: { type: "string", description: "Optional Vast.ai offer ID (e.g. vast:12345)." },
        gpu_model: { type: "string", description: "Desired GPU model if offer_id is omitted (e.g. RTX 4090, A100, H100)." },
        gpu_count: { type: "integer", minimum: 1, default: 1 },
        duration_hours: { type: "integer", minimum: 1, maximum: 168, default: 2 },
        disk_gb: { type: "integer", minimum: 20, maximum: 500, default: 80 },
        payment_asset: { type: "string", enum: ["LTNS", "USDG", "ETH"], default: "LTNS" },
        ssh_public_key: { type: "string", description: "OpenSSH Ed25519 or RSA public key." },
        max_spend_usd: { type: "number", default: 25 },
      },
    },
  },
  {
    name: "latens_x402_settle_execution",
    description:
      "Submit a confirmed Robinhood Chain (4663) transaction hash via X-Payment header to verify settlement and provision the dedicated SSH GPU container.",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["quote_id", "tx_hash"],
      properties: {
        quote_id: { type: "string" },
        tx_hash: { type: "string" },
        wallet_address: { type: "string" },
      },
    },
  },
  {
    name: "latens_x402_get_rental_status",
    description:
      "Poll live SSH host, port, and container status for an x402-provisioned GPU lease using its Bearer rentalAccessToken.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["rental_id", "rental_access_token"],
      properties: {
        rental_id: { type: "string" },
        rental_access_token: { type: "string" },
      },
    },
  },
];

function buildOffersParams(args, overrides = {}) {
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
  if (args.available_only !== undefined) {
    params.set("available_only", args.available_only ? "true" : "false");
  }
  if (args.sort) params.set("sort", String(args.sort));

  const offset = overrides.offset !== undefined ? overrides.offset : args.offset;
  const limit = overrides.limit !== undefined ? overrides.limit : args.limit;
  if (offset !== undefined) params.set("offset", String(offset));
  if (limit !== undefined) params.set("limit", String(limit));
  return params;
}

export async function executeTool(name, args = {}, fetchImpl = fetch) {
  if (name === "latens_estimate_llm_vram") {
    return estimateLlmVramRequirements(args);
  }

  if (name === "latens_compare_offer_tco") {
    const params = new URLSearchParams();
    if (args.model) params.set("model", String(args.model));
    params.set("available_only", "true");
    params.set("limit", "100");
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/offers?${params.toString()}`, {
      headers: buildHeaders(),
    });
    const raw = await res.json();
    const offers = raw.data ?? raw.offers ?? [];
    return rankOffersByTco(offers, args);
  }

  if (name === "latens_list_gpu_offers") {
    if (args.all === true) {
      const cap = MAX_ALL_OFFERS_CAP;
      const startOffset =
        typeof args.offset === "number" && args.offset > 0
          ? Math.floor(args.offset)
          : 0;
      const collected = [];
      let currentOffset = startOffset;
      let pagesFetched = 0;
      let lastMeta = null;

      while (collected.length < cap) {
        const remaining = cap - collected.length;
        const pageLimit = Math.min(100, remaining);
        const params = buildOffersParams(args, {
          offset: currentOffset,
          limit: pageLimit,
        });
        const res = await fetchImpl(`${BASE_URL}/api/v1/agent/offers?${params.toString()}`, {
          headers: buildHeaders(),
        });
        const page = await res.json();
        if (!res.ok) {
          return page;
        }
        pagesFetched += 1;
        lastMeta = page;
        const items = page.data ?? page.offers ?? [];
        collected.push(...items);

        if (
          page.next_offset === null ||
          page.next_offset === undefined ||
          items.length === 0
        ) {
          currentOffset = null;
          break;
        }
        currentOffset = page.next_offset;
      }

      const total = lastMeta?.total ?? collected.length;
      const truncated = currentOffset !== null && startOffset + collected.length < total;
      return {
        object: lastMeta?.object ?? "gpu_offer_list",
        read_only: true,
        execution_permitted: false,
        generated_at: lastMeta?.generated_at ?? new Date().toISOString(),
        last_synced_at: lastMeta?.last_synced_at ?? null,
        has_stale_data: Boolean(lastMeta?.has_stale_data),
        sort: lastMeta?.sort ?? args.sort ?? "price_asc",
        offset: startOffset,
        count: collected.length,
        total,
        next_offset: truncated ? currentOffset : null,
        pages_fetched: pagesFetched,
        truncated,
        data: collected,
      };
    }

    const params = buildOffersParams(args);
    const qs = params.toString();
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/offers${qs ? `?${qs}` : ""}`, {
      headers: buildHeaders(),
    });
    return res.json();
  }

  if (name === "latens_list_gpu_models") {
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/models`, {
      headers: buildHeaders(),
    });
    return res.json();
  }

  if (name === "latens_get_price_history") {
    const model = String(args.model || "").trim();
    if (!model) {
      throw new Error("model is required for latens_get_price_history");
    }
    const params = new URLSearchParams();
    params.set("model", model);
    if (args.window) params.set("window", String(args.window));
    if (args.interval) params.set("interval", String(args.interval));
    if (args.category) params.set("category", String(args.category));

    const res = await fetchImpl(
      `${BASE_URL}/api/v1/agent/models/history?${params.toString()}`,
      {
        headers: buildHeaders(),
      }
    );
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
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/calculate`, {
      method: "POST",
      headers: buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  if (name === "latens_get_provider_sync_status") {
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/status`, {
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
    const res = await fetchImpl(`${BASE_URL}/api/token/standing${qs ? `?${qs}` : ""}`, {
      headers: buildHeaders({}, target),
    });
    return res.json();
  }

  if (name === "latens_x402_request_quote") {
    const wallet = String(args.wallet_address || DEFAULT_WALLET || "").trim();
    const payload = {
      walletAddress: wallet || undefined,
      offerId: args.offer_id,
      gpuModel: args.gpu_model,
      gpuCount: args.gpu_count ?? 1,
      durationHours: args.duration_hours ?? 2,
      diskGb: args.disk_gb ?? 80,
      paymentAsset: args.payment_asset ?? "LTNS",
      sshPublicKey: args.ssh_public_key,
      maxSpendUsd: args.max_spend_usd ?? 25,
    };
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/execute`, {
      method: "POST",
      headers: buildHeaders({ "Content-Type": "application/json" }, wallet),
      body: JSON.stringify(payload),
    });
    return res.json();
  }

  if (name === "latens_x402_settle_execution") {
    const wallet = String(args.wallet_address || DEFAULT_WALLET || "").trim();
    const xPayment = Buffer.from(
      JSON.stringify({
        quoteId: args.quote_id,
        txHash: args.tx_hash,
        payer: wallet || undefined,
      }),
      "utf8"
    ).toString("base64");
    const res = await fetchImpl(`${BASE_URL}/api/v1/agent/execute`, {
      method: "POST",
      headers: buildHeaders(
        { "Content-Type": "application/json", "X-Payment": xPayment },
        wallet
      ),
      body: JSON.stringify({}),
    });
    return res.json();
  }

  if (name === "latens_x402_get_rental_status") {
    const token = String(args.rental_access_token || "").replace(/^Bearer\s+/i, "").trim();
    const res = await fetchImpl(
      `${BASE_URL}/api/v1/agent/rentals/${encodeURIComponent(String(args.rental_id))}`,
      {
        headers: buildHeaders({ Authorization: `Bearer ${token}` }),
      }
    );
    return res.json();
  }

  throw new Error(`Unknown tool: ${name}`);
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
          serverInfo: { name: "latens-mcp", version: "1.4.0" },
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

function isDirectCliExecution() {
  if (!process.argv[1]) return false;
  try {
    const currentFile = fs.realpathSync(fileURLToPath(import.meta.url));
    const entryFile = fs.realpathSync(process.argv[1]);
    return currentFile === entryFile;
  } catch {
    return process.argv[1].endsWith("server.mjs");
  }
}

if (isDirectCliExecution()) {
  startStdioServer();
}
