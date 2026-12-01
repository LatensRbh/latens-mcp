# `@latens/mcp-server`

Read-only **Model Context Protocol (`MCP`)** JSON-RPC 2.0 stdio server for autonomous AI agents querying live normalized GPU compute supply, deterministic LLM VRAM sizing, multi-offer TCO ranking, and on-chain `$LTNS` wallet standing on **LATENS** ([https://latens.trade](https://latens.trade)).

## Exposed Read-Only Tools

| Tool Name | Purpose | Read-Only |
| :- | :- | :- |
| `latens_list_gpu_offers` | Filter normalized GPU offers across 8 clouds by model, VRAM, category, provider, and max USD/hr | `true` |
| `latens_list_gpu_models` | List indexed GPU models with min/median hourly pricing and active provider counts | `true` |
| `latens_calculate_compute_cost` | Deterministic compute + persistent storage + outbound egress rental cost calculator | `true` |
| `latens_estimate_llm_vram` | Deterministic local LLM VRAM estimator and multi-GPU hardware sizing for inference, LoRA, and full fine-tuning | `true` |
| `latens_compare_offer_tco` | Rank live GPU offers by full TCO (compute + storage + egress) with optional `$LTNS` Private Desk fee schedules | `true` |
| `latens_get_provider_sync_status` | Verify synchronization freshness, adapter health across 8 GPU networks, and caller `$LTNS` tier | `true` |
| `latens_get_token_standing` | Inspect live on-chain `$LTNS` balance on Robinhood Chain (`4663`), active tier, OTC fee bps, and API RPM | `true` |

## $LTNS Throughput Scaling (`X-Latens-Wallet`)

Set `LATENS_WALLET` to an EVM wallet holding `$LTNS` (`0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9` on Robinhood Chain `4663`) to automatically attach `X-Latens-Wallet` on every Agent API request and scale rate limits from `60` up to `600` read RPM (`900` RPM on `/calculate`). No private key is ever used or requested.

## Security Invariants

1. **Zero Spend Authority**: All exposed tools carry `readOnlyHint: true` and `destructiveHint: false`. The server cannot provision instances, sign transactions, or spend funds.
2. **Confidentiality Isolation**: This server communicates exclusively with the public stateless `/api/v1/agent/*` and `/api/token/standing` surfaces and has zero access to encrypted Private Compute Desk RFQs or wallet sessions.

## Quick Setup (Zero Dependencies)

```bash
git clone https://github.com/LatensRbh/latens-mcp.git
cd latens-mcp
npm test
```

## MCP Client Configuration (Cursor / Claude Desktop)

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
- Utility & Tier Inspector: [https://latens.trade/utility](https://latens.trade/utility)
- Changelog & Atom Feed: [https://latens.trade/changelog](https://latens.trade/changelog) · [https://latens.trade/feed.xml](https://latens.trade/feed.xml)
- Documentation: [https://latens.trade/docs](https://latens.trade/docs)
- X (Twitter): [@LatensCompute](https://x.com/LatensCompute)

## License

MIT
