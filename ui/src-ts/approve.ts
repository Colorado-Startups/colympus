import { createCharacterKitIpc, verifyApprovalEnvelope } from '@colorado-startups/character-kit/app';

async function initApprovalWindow(): Promise<void> {
  const payloadEl = document.getElementById('approvalPayloadPre') as HTMLElement;
  const digestEl = document.getElementById('approvalDigestCode') as HTMLElement;
  const badgeEl = document.getElementById('digestBadge') as HTMLElement;
  const approveBtn = document.getElementById('approveBtn') as HTMLButtonElement;
  const denyBtn = document.getElementById('denyBtn') as HTMLButtonElement;

  const ipc = createCharacterKitIpc();
  let expectedHex = '';

  try {
    const env = await ipc.approveReady();
    const checked = await verifyApprovalEnvelope(env);
    payloadEl.textContent = env.payload;
    digestEl.textContent = checked.computedHex;
    expectedHex = checked.expectedHex;
    if (checked.verified) {
      badgeEl.textContent = 'SHA-256 Verified';
      approveBtn.disabled = false;
    } else {
      badgeEl.textContent = 'Digest Mismatch';
      approveBtn.disabled = true;
    }
  } catch (err) {
    payloadEl.textContent = `Unable to load pending action: ${err instanceof Error ? err.message : String(err)}`;
    badgeEl.textContent = 'Error';
  }

  approveBtn.addEventListener('click', async () => {
    approveBtn.disabled = true;
    await ipc.approveAnswer(true, expectedHex);
  });

  denyBtn.addEventListener('click', async () => {
    await ipc.approveAnswer(false, expectedHex);
  });
}

void initApprovalWindow();
