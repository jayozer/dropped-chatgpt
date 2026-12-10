import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';

// Only these first-party files belong in a distributable runtime.
const runtimeFiles = [
  'package.json', 'package-lock.json', 'plugin/assets/icon.png', 'plugin/assets/monogram.png',
  'src/auth.mjs', 'src/build-options.mjs', 'src/config.mjs',
  'src/local-capture.mjs', 'src/providers.mjs', 'src/run-benchmark.mjs',
  'src/run-executor.mjs', 'src/run-store.mjs', 'src/server.mjs',
  'src/source.mjs', 'src/store.mjs', 'src/subscription-runner.mjs',
  'src/taste-review.mjs', 'src/tool-annotations.mjs', 'src/tools.mjs', 'src/views.mjs',
  'src/worker.mjs', 'src/workspace-home.mjs', 'src/repository-name.mjs', 'src/public-demo.mjs',
  'ui/bridge.js', 'ui/fonts.css', 'ui/review.js', 'ui/taste.js',
  'ui/workspace.css', 'ui/workspace.html', 'ui/workspace.js',
  'scripts/connect-github.mjs', 'scripts/import-capture.mjs', 'scripts/setup-local.mjs', 'scripts/setup-x.mjs',
  'scripts/replay-jevzero.mjs', 'examples/jevzero/plan.json', 'examples/jevzero/jevzero-adapter.mjs', 'examples/jevzero/results.json',
  'worker/compose.yaml', 'worker/Dockerfile', 'worker/gateway.mjs',
  'docs/providers.md', 'docs/worker.md',
];

export async function stagePortableRuntime(root, stage) {
  const runtime = path.join(stage, 'runtime');
  for (const file of runtimeFiles) {
    const target = path.join(runtime, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, file), target);
  }

  // Install the locked production tree in the staging directory. The host's
  // node_modules, npm configuration, and private workspace files stay outside it.
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-bin-links',
    '--no-audit', '--no-fund', '--prefer-offline'], { cwd: runtime, stdio: 'pipe' });

  const entries = runtimeFiles.map((file) => 'runtime/' + file);
  const modules = path.join(runtime, 'node_modules');
  for (const item of await readdir(modules, { recursive: true, withFileTypes: true })) {
    if (item.isDirectory()) continue;
    if (!item.isFile()) throw new Error('Unexpected non-file in production dependencies: ' + item.name);
    const relative = path.relative(modules, path.join(item.parentPath, item.name));
    if (relative !== '.package-lock.json') entries.push('runtime/node_modules/' + relative);
  }

  await copyFile(path.join(root, 'docs', 'local-install.md'), path.join(stage, 'INSTALL.md'));
  return [...entries, 'INSTALL.md'];
}
