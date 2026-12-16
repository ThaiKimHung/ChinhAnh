const TIMEOUT_MS = 2000;

/** A real graphics card for WebGPU (not one imitated by the processor), or null. */
export async function graphicsCard() {
  // Some drivers never answer.
  const tooLate = new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS, null));
  try {
    const adapter = await Promise.race([navigator.gpu?.requestAdapter(), tooLate]);
    return !adapter || adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter ? null : adapter;
  } catch {
    return null;
  }
}

export const hasGraphicsCard = async () => !!await graphicsCard();
