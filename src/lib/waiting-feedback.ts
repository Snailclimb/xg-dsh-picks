export async function withWaitingFeedback<T>(work: () => Promise<T>, show: () => void): Promise<T> {
  let shownAt: number | undefined;
  const timeout = setTimeout(() => {
    shownAt = performance.now();
    show();
  }, 300);

  try {
    return await work();
  } finally {
    clearTimeout(timeout);
    const remaining = shownAt === undefined ? 0 : 500 - (performance.now() - shownAt);
    if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  }
}
