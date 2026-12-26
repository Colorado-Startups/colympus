// SPDX-License-Identifier: Apache-2.0
// Synced from Colorado-Startups/character-kit runtime/crusoe/ (canonical source once v1.8.0 releases).

export type CrusoeVmState = 'running' | 'stopped' | 'deleted';

export interface CrusoeCostEstimate {
  readonly workspaceGib: number;
  readonly osDiskGb: number;
  readonly hourlyGpuUsd: number;
  readonly monthlyDiskUsd: number;
}

export const CRUSOE_L40S_SPEC = Object.freeze({
  vmType: 'l40s-48gb.1x',
  vramGb: 48,
  hourlyUsd: 1.5,
  diskMonthlyUsdPerGib: 0.08,
  osDiskGb: 128,
  locations: Object.freeze(['us-east1-a', 'us-southcentral1-a'] as const),
  comfyBind: '127.0.0.1:8188',
  verifiedDate: '2026-12-25',
});

export function computeWorkspaceDiskGib(modelGib: number): number {
  const safeGib = Number.isFinite(modelGib) && modelGib > 0 ? modelGib : 0;
  return Math.max(150, Math.ceil((safeGib * 1.2 + 80) / 50) * 50);
}

export function estimateCrusoeCosts(modelGib: number, state: CrusoeVmState = 'running'): CrusoeCostEstimate {
  const workspaceGib = computeWorkspaceDiskGib(modelGib);
  const osDiskGb = CRUSOE_L40S_SPEC.osDiskGb;
  if (state === 'deleted') {
    return { workspaceGib: 0, osDiskGb: 0, hourlyGpuUsd: 0, monthlyDiskUsd: 0 };
  }
  const monthlyDiskUsd = Number(
    ((workspaceGib + osDiskGb) * CRUSOE_L40S_SPEC.diskMonthlyUsdPerGib).toFixed(2),
  );
  return {
    workspaceGib,
    osDiskGb,
    hourlyGpuUsd: state === 'running' ? CRUSOE_L40S_SPEC.hourlyUsd : 0,
    monthlyDiskUsd,
  };
}
