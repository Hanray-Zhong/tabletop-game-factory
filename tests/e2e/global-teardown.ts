import fs from 'node:fs/promises';

export default async function globalTeardown(): Promise<void> {
  const dataDir = process.env.TGF_E2E_DATA_DIR;
  if (dataDir) {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
