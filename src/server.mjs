#!/usr/bin/env node
import readline from "node:readline";

const BASE_URL = (process.env.LATENS_API_URL || "https://latens.trade").replace(/\/+$/, "");

const TOOLS = [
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
        gpu_model: { type: "string", description: "Canonical GPU model filter (e.g. H100 SXM, A100 SXM, RTX 4090, MI300X)" },
        provider: {
          type: "string",
          enum: ["vast", "runpod", "cudo", "vultr", "akash", "lambda", "crusoe", "scaleway"],
        },
        min_vram_gb: { type: "number" },
        max_hourly_usd: { type: "number" },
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
      required: ["hourly_rate_usd", "duration_hours"],
      properties: {
        hourly_rate_usd: { type: "number", minimum: 0 },
        duration_hours: { type: "number", exclusiveMinimum: 0 },
        instance_count: { type: "integer", minimum: 1, default: 1 },
        storage_gb: { type: "number", minimum: 0, default: 0 },
        storage_cost_per_gb_month_usd: { type: "number", minimum: 0, default: 0 },
        egress_gb: { type: "number", minimum: 0, default: 0 },
        egress_cost_per_gb_usd: { type: "number", minimum: 0, default: 0 },
      },
    },
  },
  {
    name: "latens_get_provider_sync_status",
    description:
      "Read-only operational status and synchronization freshness across all 8 GPU compute networks.",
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
];

async function executeTool(name, args = {}) {
  if (name === "latens_list_gpu_offers") {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) {
      if (v !== undefined && v !== null && v !== "") {
        params.set(k, String(v));
      }
    }
    const qs = params.toString();
    const res = await fetch(`${BASE_URL}/api/v1/agent/offers${qs ? `?${qs}` : ""}`);
    return res.json();
  }

  if (name === "latens_list_gpu_models") {
    const res = await fetch(`${BASE_URL}/api/v1/agent/models`);
    return res.json();
  }

  if (name === "latens_calculate_compute_cost") {
    const res = await fetch(`${BASE_URL}/api/v1/agent/calculate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    return res.json();
  }

  if (name === "latens_get_provider_sync_status") {
    const res = await fetch(`${BASE_URL}/api/v1/agent/status`);
    return res.json();
  }

  throw new Error(`Unknown read-only tool: ${name}`);
}

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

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
        serverInfo: { name: "latens-readonly-mcp", version: "0.1.0" },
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
