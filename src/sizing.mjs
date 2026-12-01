const HOURS_PER_MONTH = 730;

const BYTES_PER_PARAM = {
  fp32: 4.0,
  fp16: 2.0,
  bf16: 2.0,
  fp8: 1.0,
  int8: 1.0,
  q8_0: 1.06,
  q4_k_m: 0.6,
  int4: 0.55,
};

const KV_BYTES_PER_ELEMENT = {
  fp16: 2.0,
  fp8: 1.0,
  int8: 1.0,
};

const TIER_DESK_FEE_BPS = {
  open: 100,
  verified: 75,
  priority: 50,
  institutional: 0,
};

const HARDWARE_TEMPLATES = [
  { gpuModel: "RTX 3090", vramPerGpuGb: 24, validCounts: [1, 2, 4] },
  { gpuModel: "RTX 4090", vramPerGpuGb: 24, validCounts: [1, 2, 4, 8] },
  { gpuModel: "L40S", vramPerGpuGb: 48, validCounts: [1, 2, 4, 8] },
  { gpuModel: "A100 SXM", vramPerGpuGb: 80, validCounts: [1, 2, 4, 8] },
  { gpuModel: "H100 SXM", vramPerGpuGb: 80, validCounts: [1, 2, 4, 8] },
  { gpuModel: "H200", vramPerGpuGb: 141, validCounts: [1, 2, 4, 8] },
  { gpuModel: "B200", vramPerGpuGb: 192, validCounts: [1, 2, 4, 8] },
];

export function roundUsd(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function estimateLlmVramRequirements(input) {
  const paramsB = Number(input?.parameter_count_billions ?? input?.parameterCountBillions);
  if (!Number.isFinite(paramsB) || paramsB <= 0) {
    throw new RangeError("parameter_count_billions must be greater than zero.");
  }

  const quantization = String(input?.quantization || "bf16").toLowerCase();
  const bytesPerParam = BYTES_PER_PARAM[quantization];
  if (!bytesPerParam) {
    throw new TypeError(`Unsupported quantization: ${quantization}`);
  }

  const mode = String(input?.mode || "inference").toLowerCase();
  const contextLength = Math.max(512, Math.floor(Number(input?.context_length ?? input?.contextLength ?? 8192)));
  const batchSize = Math.max(1, Math.floor(Number(input?.batch_size ?? input?.batchSize ?? 1)));
  const kvQuant = String(input?.kv_cache_quantization ?? input?.kvCacheQuantization ?? "fp16").toLowerCase();
  const kvBytes = KV_BYTES_PER_ELEMENT[kvQuant] ?? 2.0;
  const headroomPct = Math.min(50, Math.max(5, Number(input?.headroom_pct ?? input?.headroomPct ?? 15)));

  const weightsGb = (paramsB * 1e9 * bytesPerParam) / 1024 ** 3;
  const estimatedLayers = Math.max(24, Math.round(14 * Math.pow(paramsB, 0.42)));
  const kvHiddenDim = Math.max(512, Math.round(320 * Math.pow(paramsB, 0.34)));
  const kvCacheGb = (2 * estimatedLayers * kvHiddenDim * contextLength * batchSize * kvBytes) / 1024 ** 3;

  let trainingOverheadGb = 0;
  if (mode === "lora_finetune") {
    const adapterStatesGb = (paramsB * 1e9 * 0.025 * 16) / 1024 ** 3;
    const activationsGb = paramsB * 0.14 * Math.sqrt(contextLength / 4096) * Math.sqrt(batchSize);
    trainingOverheadGb = adapterStatesGb + activationsGb;
  } else if (mode === "full_finetune") {
    const optimizerAndGradsGb = (paramsB * 1e9 * 14) / 1024 ** 3;
    const activationsGb = paramsB * 0.25 * Math.sqrt(contextLength / 4096) * Math.sqrt(batchSize);
    trainingOverheadGb = optimizerAndGradsGb + activationsGb;
  }

  const cudaContextGb = 1.5;
  const rawTotalGb = weightsGb + kvCacheGb + trainingOverheadGb + cudaContextGb;
  const runtimeOverheadGb = cudaContextGb + rawTotalGb * (headroomPct / 100);
  const recommendedVramGb = roundUsd(weightsGb + kvCacheGb + trainingOverheadGb + runtimeOverheadGb, 2);

  const recommendedConfigs = [];
  for (const tpl of HARDWARE_TEMPLATES) {
    const gpuCount = tpl.validCounts.find((c) => c * tpl.vramPerGpuGb >= recommendedVramGb);
    if (!gpuCount) continue;
    const totalVramGb = gpuCount * tpl.vramPerGpuGb;
    recommendedConfigs.push({
      gpu_model: tpl.gpuModel,
      gpu_count: gpuCount,
      vram_per_gpu_gb: tpl.vramPerGpuGb,
      total_vram_gb: totalVramGb,
      estimated_utilization_pct: roundUsd((recommendedVramGb / totalVramGb) * 100, 1),
    });
  }

  recommendedConfigs.sort((a, b) =>
    a.gpu_count !== b.gpu_count ? a.gpu_count - b.gpu_count : a.total_vram_gb - b.total_vram_gb
  );

  return {
    deterministic: true,
    parameter_count_billions: paramsB,
    quantization,
    mode,
    context_length: contextLength,
    batch_size: batchSize,
    kv_cache_quantization: kvQuant,
    weights_gb: roundUsd(weightsGb, 2),
    kv_cache_gb: roundUsd(kvCacheGb, 2),
    training_overhead_gb: roundUsd(trainingOverheadGb, 2),
    runtime_overhead_gb: roundUsd(runtimeOverheadGb, 2),
    minimum_vram_gb: roundUsd(rawTotalGb, 2),
    recommended_vram_gb: recommendedVramGb,
    recommended_configs: recommendedConfigs,
  };
}

export function rankOffersByTco(offers, options = {}) {
  const durationHours = Number(options.duration_hours ?? options.durationHours);
  if (!Number.isFinite(durationHours) || durationHours <= 0) {
    throw new RangeError("duration_hours must be greater than zero.");
  }

  const minTotalVramGb = Math.max(0, Number(options.min_total_vram_gb ?? options.minTotalVramGb ?? 0));
  const storageGb = Math.max(0, Number(options.storage_gb ?? options.storageGb ?? 0));
  const egressGb = Math.max(0, Number(options.egress_gb ?? options.egressGb ?? 0));
  const confirmedOnly = Boolean(options.confirmed_only ?? options.confirmedOnly ?? false);
  const availableOnly = options.available_only !== undefined ? Boolean(options.available_only) : true;
  const holderTier = String(options.holder_tier ?? options.holderTier ?? "open").toLowerCase();
  const settlementAsset = String(options.settlement_asset ?? options.settlementAsset ?? "USDG").toUpperCase();
  const limit = Math.min(50, Math.max(1, Math.floor(Number(options.limit ?? 10))));

  const baseFeeBps = TIER_DESK_FEE_BPS[holderTier] ?? 100;
  const effectiveDeskFeeBps = Math.max(0, baseFeeBps - (settlementAsset === "LTNS" ? 15 : 0));

  const eligible = (Array.isArray(offers) ? offers : []).filter((o) => {
    if (!o || typeof o !== "object") return false;
    if (availableOnly && o.availability_status === "unavailable") return false;
    if (confirmedOnly && o.price_precision !== "confirmed_offer") return false;
    if (Number(o.total_vram_gb || 0) < minTotalVramGb) return false;
    return Number(o.hourly_price_usd || 0) > 0;
  });

  const ranked = eligible.map((o) => {
    const computeUsd = Number(o.hourly_price_usd) * durationHours;
    const storageRate = Number(o.storage_cost_per_gb_month_usd ?? 0.1);
    const storageUsd = storageGb * (storageRate / HOURS_PER_MONTH) * durationHours;
    const egressRate = Number(o.egress_cost_per_gb_usd ?? 0);
    const egressUsd = egressGb * egressRate;
    const totalUsd = computeUsd + storageUsd + egressUsd;
    const deskFeeUsd = totalUsd * (effectiveDeskFeeBps / 10_000);

    return {
      offer_id: o.id,
      provider: o.provider,
      gpu_model: o.gpu_model,
      gpu_count: o.gpu_count,
      total_vram_gb: o.total_vram_gb,
      region: o.region,
      price_precision: o.price_precision,
      product_category: o.product_category,
      hourly_price_usd: roundUsd(Number(o.hourly_price_usd), 4),
      compute_subtotal_usd: roundUsd(computeUsd, 4),
      storage_subtotal_usd: roundUsd(storageUsd, 4),
      egress_subtotal_usd: roundUsd(egressUsd, 4),
      total_estimated_usd: roundUsd(totalUsd, 4),
      effective_hourly_usd: roundUsd(totalUsd / durationHours, 4),
      desk_fee_bps: effectiveDeskFeeBps,
      estimated_desk_fee_usd: roundUsd(deskFeeUsd, 4),
      total_with_desk_fee_usd: roundUsd(totalUsd + deskFeeUsd, 4),
      source_url: o.source_url,
    };
  });

  ranked.sort((a, b) => a.total_estimated_usd - b.total_estimated_usd);

  const cheapest = ranked[0]?.total_estimated_usd ?? 0;
  const mostExpensive = ranked[ranked.length - 1]?.total_estimated_usd ?? 0;
  const spreadMultiplier =
    cheapest > 0 && mostExpensive > 0 ? roundUsd(mostExpensive / cheapest, 2) : 1;

  return {
    deterministic: true,
    duration_hours: durationHours,
    evaluated_count: Array.isArray(offers) ? offers.length : 0,
    eligible_count: ranked.length,
    holder_tier: holderTier,
    settlement_asset: settlementAsset,
    effective_desk_fee_bps: effectiveDeskFeeBps,
    cheapest_total_usd: cheapest,
    most_expensive_total_usd: mostExpensive,
    spread_multiplier: spreadMultiplier,
    ranked: ranked.slice(0, limit).map((item) => ({
      ...item,
      savings_vs_most_expensive_usd: roundUsd(Math.max(0, mostExpensive - item.total_estimated_usd), 4),
    })),
  };
}
