export const poolLimit = 1;
export function acquireConnection(active) {
  if (active >= poolLimit) throw new Error('Database connection pool exhausted');
  return {release() {}};
}
