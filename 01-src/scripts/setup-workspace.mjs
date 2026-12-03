import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));
const dependencies = join(project, '90-依赖');
await mkdir(dependencies, { recursive: true });
await mkdir(join(project, '02-产物', '23-构建与归档'), { recursive: true });
for (const name of ['package.json', 'package-lock.json']) {
  await copyFile(join(project, '01-src', name), join(dependencies, name));
}
console.log('AgentTB workspace ready. Run npm --prefix ../90-依赖 install from 01-src/.');
