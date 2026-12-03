# `@latens/mcp-server`

Read-only **Model Context Protocol (`MCP`)** JSON-RPC 2.0 stdio server for autonomous AI agents querying paginated GPU compute supply, genuine 15-minute GPU price history, deterministic LLM VRAM sizing, multi-offer TCO ranking, and on-chain `$LTNS` wallet standing on **LATENS** ([https://latens.trade](https://latens.trade)).

## Exposed Read-Only Tools

| Tool Name | Purpose | Read-Only |
| :- | :- | :- |
| `latens_list_gpu_offers` | Paginated search across 8 clouds with `model`, `min_vram_gb`, `max_price_per_gpu_usd`, `provider`, `category`, `sort` (`price_asc` default), `offset`, `limit`, and `all: true` (auto-paginates up to 500 offers) | `true` |
| `latens_list_gpu_models` | List indexed GPU models with min/median hourly pricing and active provider counts | `true` |
| `latens_get_price_history` | Query genuine recorded 15-minute, hourly, or daily min/median/max GPU price series across `24h`, `7d`, and `30d` windows (zero backfill or interpolation) | `true` |
| `latens_calculate_compute_cost` | Deterministic compute + persistent storage + outbound egress rental cost calculator | `true` |
| `latens_estimate_llm_vram` | Deterministic local LLM VRAM estimator and multi-GPU hardware sizing for inference, LoRA, and full fine-tuning | `true` |
| `latens_compare_offer_tco` | Rank live GPU offers by full TCO (compute + storage + egress) with optional `$LTNS` Private Desk fee schedules | `true` |
| `latens_get_provider_sync_status` | Verify synchronization freshness, adapter health across 8 GPU networks, `totalOffers` vs `filteredOffers` counts, and caller `$LTNS` tier | `true` |
| `latens_get_token_standing` | Inspect live on-chain `$LTNS` balance on Robinhood Chain (`4663`), active tier, OTC fee bps, and API RPM | `true` |

## Example: Querying Real GPU Price History

Tool call (`latens_get_price_history`):

```json
{
  "name": "latens_get_price_history",
  "arguments": {
    "model": "H100",
    "window": "24h",
    "interval": "15m"
  }
}
```

Example response shape:

```json
{
  "object": "gpu_price_history",
  "read_only": true,
  "model": "H100",
  "window": "24h",
  "interval": "15m",
  "category": "all",
  "first_recorded_at": "2026-12-01T21:15:00Z",
  "coverage_hours": 0.25,
  "points": [
    {
      "t": "2026-12-01T21:15:00Z",
      "min": 1.7344,
      "median": 2.39,
      "max": 3.29,
      "offers": 13,
      "providers": 4
    }
  ]
}
```

## Example: Full Index Pagination (`all: true`)

```json
{
  "name": "latens_list_gpu_offers",
  "arguments": {
    "sort": "price_asc",
    "all": true
  }
}
```

When `available_only` is `true` (default), paging through all offers yields the exact count reported in `status.summary.filteredOffers` (while `status.summary.totalOffers` also includes currently unavailable catalog listings).

## $LTNS Throughput Scaling (`X-Latens-Wallet`)

Set `LATENS_WALLET` to an EVM wallet holding `$LTNS` (`0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9` on Robinhood Chain `4663`) to automatically attach `X-Latens-Wallet` on every Agent API request and scale rate limits from `60` up to `600` read RPM (`900` RPM on `/calculate`). No private key is ever used or requested.

## Security Invariants

1. **Zero Wallet Custody**: The MCP server never holds private keys or signs transactions. Read-only discovery tools carry `readOnlyHint: true`, while `x402` execution tools (`latens_x402_request_quote`, `latens_x402_settle_execution`) enforce explicit `max_spend_usd` caps and require a caller-broadcast Robinhood Chain (`4663`) `tx_hash`.
2. **Confidentiality Isolation**: This server communicates exclusively with `/api/v1/agent/*` and `/api/token/standing` and has zero access to encrypted Private Compute Desk RFQs or browser sessions.
3. **Zero Runtime Dependencies**: Pure Node.js ESM with no third-party dependencies.

## MCP Client Configuration (Primary: `npx`)

```json
{
  "mcpServers": {
    "latens": {
      "command": "npx",
      "args": ["-y", "@latens/mcp-server"],
      "env": {
        "LATENS_API_URL": "https://latens.trade",
        "LATENS_WALLET": "0x..."
      }
    }
  }
}
```

## Local Setup via `git clone`

```bash
git clone https://github.com/LatensRbh/latens-mcp.git
cd latens-mcp
npm test
```

```json
{
  "mcpServers": {
    "latens": {
      "command": "node",
      "args": ["/path/to/latens-mcp/src/server.mjs"],
      "env": {
        "LATENS_API_URL": "https://latens.trade",
        "LATENS_WALLET": "0xYourRobinhoodChainWalletAddress"
      }
    }
  }
}
```

## Links

- Live Platform: [https://latens.trade](https://latens.trade)
- OpenAPI 3.1 Specification: [https://latens.trade/api/v1/openapi.json](https://latens.trade/api/v1/openapi.json)
- Utility & Tier Inspector: [https://latens.trade/utility](https://latens.trade/utility)
- Changelog & Atom Feed: [https://latens.trade/changelog](https://latens.trade/changelog) · [https://latens.trade/feed.xml](https://latens.trade/feed.xml)
- Documentation: [https://latens.trade/docs](https://latens.trade/docs)
- X (Twitter): [@LatensCompute](https://x.com/LatensCompute)

## License

MIT
