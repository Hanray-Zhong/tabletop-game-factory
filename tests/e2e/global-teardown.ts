import fs from 'node:fs/promises';

export default async function globalTeardown(): Promise<void> {
  const dataDir = process.env.TGF_E2E_DATA_DIR;
  if (dataDir && process.env.TGF_E2E_OWN_DATA_DIR === '1') {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
