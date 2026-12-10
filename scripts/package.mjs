import { execFileSync } from 'node:child_process';
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { stagePortableRuntime } from './portable-package.mjs';
import pkg from '../package.json' with { type: 'json' };

const root = fileURLToPath(new URL('../', import.meta.url));
const skills = [
  'setup',
  'scout',
  'fit',
  'discuss',
  'build',
  'prove',
  'write-up',
  'post',
  'morning',
];

function httpsEndpoint(value) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw new Error(
      'Use an HTTPS endpoint without embedded credentials, query, or fragment.',
    );
  }
  return url.href;
}

async function writeCatalog(marketplace, name, catalogName, sourcePath) {
  const file = '.agents/plugins/marketplace.json';
  await mkdir(path.dirname(path.join(marketplace, file)), { recursive: true });
  const catalog = {
    name: catalogName,
    interface: { displayName: 'dropped.' },
    plugins: [{
      name,
      source: { source: 'local', path: sourcePath },
      category: 'Developer Tools',
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
    }],
  };
  await writeFile(path.join(marketplace, file), JSON.stringify(catalog, null, 2) + '\n');
  return file;
}

export async function packagePlugin(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      local: { type: 'boolean' },
      portable: { type: 'boolean' },
      url: { type: 'string' },
      'tunnel-id': { type: 'string' },
      auth: { type: 'string' },
      'authorization-url': { type: 'string' },
      'token-url': { type: 'string' },
      'client-id': { type: 'string' },
      'registration-url': { type: 'string' },
      output: { type: 'string' },
    },
  });
  if (
    [values.local, values.portable, values.url, values['tunnel-id']].filter(Boolean).length !== 1
  ) {
    throw new Error(
      'Choose --local, --portable, --url <your hosted MCP endpoint>, or --tunnel-id <your verified tunnel ID>.',
    );
  }
  let connection;
  if (values.local || values.portable) {
    if (values.auth) throw new Error('--auth applies to remote connections.');
    const entry = path.join(root, 'src/server.mjs');
    await access(entry);
    connection = {
      type: 'stdio',
      command: 'node',
      // Preserve the main module's path when the client installs under a symlink.
      args: values.portable
        ? ['--preserve-symlinks-main', '${PLUGIN_ROOT}/runtime/src/server.mjs', '--stdio']
        : [entry, '--stdio'],
    };
  } else {
    const authMode = values.auth || 'api_key';
    let auth;
    if (authMode === 'api_key') {
      auth = { type: 'api_key', headerScheme: 'bearer' };
    } else if (authMode === 'oauth') {
      const clientId = values['client-id'];
      const registration = values['registration-url'];
      if (clientId && registration)
        throw new Error('Choose a registered client or dynamic registration.');
      const client = clientId
        ? { mode: 'provided', clientId }
        : { mode: registration ? 'dcr' : 'cimd' };
      auth = {
        type: 'oauth',
        authorizationUrl: httpsEndpoint(values['authorization-url']),
        tokenUrl: httpsEndpoint(values['token-url']),
        client,
      };
      if (registration) auth.registrationUrl = httpsEndpoint(registration);
    } else {
      throw new Error('Supported auth modes are api_key and oauth.');
    }
    const extensions = { 'com.openai': { auth } };
    connection = { type: 'streamable-http', extensions };
    if (values.url) {
      connection.url = httpsEndpoint(values.url);
    } else {
      if (!/^tunnel_[a-z0-9]{32}$/.test(values['tunnel-id']))
        throw new Error('Invalid secure tunnel ID.');
      extensions['com.openai'].tunnelId = values['tunnel-id'];
    }
  }
  const output = path.resolve(
    values.output ||
      path.join(
        root,
        'dist',
        values.portable ? 'dropped-chatgpt-portable.zip' :
          values.local ? 'dropped-chatgpt-local.zip' : 'dropped-chatgpt.zip',
      ),
  );
  if (path.extname(output) !== '.zip')
    throw new Error('Output must be a .zip.');
  await mkdir(path.dirname(output), { recursive: true });
  const stage = await mkdtemp(path.join(tmpdir(), 'dropped-plugin-'));
  const outputStage = await mkdtemp(
    path.join(path.dirname(output), '.dropped-pack-'),
  );
  try {
    const files = [
      'plugin.json',
      'assets/icon.png',
      'assets/monogram.png',
      ...skills.map((name) => 'skills/' + name + '/SKILL.md'),
    ];
    for (const file of files) {
      const target = path.join(stage, file);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(root, 'plugin', file), target);
    }
    const manifest = JSON.parse(
      await readFile(path.join(stage, 'plugin.json'), 'utf8'),
    );
    if (manifest.name !== 'dropped-chatgpt' || manifest.version !== pkg.version)
      throw new Error('Unexpected plugin identity.');
    for (const name of skills) {
      const source = await readFile(
        path.join(stage, 'skills', name, 'SKILL.md'),
        'utf8',
      );
      if (!source.startsWith('---\nname: ' + name + '\ndescription: '))
        throw new Error('Invalid skill metadata for ' + name);
    }
    const mcp = {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: { dropped: connection },
    };
    await writeFile(
      path.join(stage, 'mcp.json'),
      JSON.stringify(mcp, null, 2) + '\n',
    );
    if (values.portable) {
      files.push(...await stagePortableRuntime(root, stage));
      files.push(await writeCatalog(stage, manifest.name, 'dropped-portable', './'));
    }
    const archive = path.join(outputStage, 'package.zip');
    const entries = [...files, 'mcp.json'].sort();
    if (values.portable) {
      // Stable timestamps and modes make the ZIP reproducible from the lockfile.
      const timestamp = new Date('2000-01-01T00:00:00Z');
      for (const file of entries) {
        const filename = path.join(stage, file);
        await chmod(filename, 0o644);
        await utimes(filename, timestamp, timestamp);
      }
    }
    execFileSync('zip', ['-X', '-q', archive, '-@'], {
      cwd: stage, input: entries.join('\n') + '\n', env: { ...process.env, TZ: 'UTC' },
    });
    execFileSync('unzip', ['-tq', archive]);
    const archived = execFileSync('unzip', ['-Z1', archive], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .sort();
    if (archived.join('\n') !== entries.join('\n'))
      throw new Error('Unexpected files in package.');
    if (values.local) {
      // Keep the install catalog outside the ZIP. It only describes a local source.
      const marketplace = path.join(
        path.dirname(output),
        'dropped-local-marketplace',
      );
      const pluginDir = path.join(marketplace, 'plugins', manifest.name);
      for (const file of entries) {
        const destination = path.join(pluginDir, file);
        await mkdir(path.dirname(destination), { recursive: true });
        await copyFile(path.join(stage, file), destination);
      }
      await writeCatalog(marketplace, manifest.name, 'dropped-local', './plugins/' + manifest.name);
    }
    await rename(archive, output);
    return output;
  } finally {
    await Promise.all([
      rm(stage, { recursive: true, force: true }),
      rm(outputStage, { recursive: true, force: true }),
    ]);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  packagePlugin(process.argv.slice(2))
    .then(console.log)
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
