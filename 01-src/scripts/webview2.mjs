import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync } from 'fflate';

const version = '1.0.4314.35';
const components = {
  'Microsoft.Web.WebView2.Core.dll': 'lib/net462/Microsoft.Web.WebView2.Core.dll',
  'Microsoft.Web.WebView2.WinForms.dll': 'lib/net462/Microsoft.Web.WebView2.WinForms.dll',
  'WebView2Loader.dll': 'build/native/x64/WebView2Loader.dll',
  'LICENSE.txt': 'LICENSE.txt',
};

export async function installWebViewSdk(root, output, licenses) {
  const cache = join(root, '..', '90-依赖', 'webview2', version);
  const names = Object.keys(components);
  const cached = await Promise.all(names.map((name) => readFile(join(cache, name)).catch(() => null)));
  if (cached.some((file) => !file)) {
    const packageName = 'microsoft.web.webview2';
    const url = 'https://api.nuget.org/v3-flatcontainer/' + packageName + '/' + version + '/' + packageName + '.' + version + '.nupkg';
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error('Microsoft WebView2 SDK download returned HTTP ' + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 48 * 1024 * 1024) throw new Error('Microsoft WebView2 SDK is larger than expected');
    const fromPackage = Object.values(components);
    const entries = unzipSync(bytes, { filter: ({ name }) => fromPackage.includes(name) });
    await mkdir(cache, { recursive: true });
    for (const name of names) {
      if (!entries[components[name]]) throw new Error('The Microsoft package does not include ' + name);
      await writeFile(join(cache, name), entries[components[name]]);
    }
  }
  for (const name of names.filter((file) => file.endsWith('.dll'))) await copyFile(join(cache, name), join(output, name));
  await copyFile(join(cache, 'LICENSE.txt'), join(licenses, 'Microsoft.Web.WebView2-' + version + '-LICENSE.txt'));
  return ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'].map((file) => join(cache, file));
}
