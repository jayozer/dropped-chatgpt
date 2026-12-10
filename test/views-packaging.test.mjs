import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { packagePlugin } from '../scripts/package.mjs';
const jsonEntry = (zip, file) =>
  JSON.parse(execFileSync('unzip', ['-p', zip, file], { encoding: 'utf8' }));

test('real local package points to the checkout and contains exactly the nine declared skills', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dropped-package-test-'));
  try {
    const file = await packagePlugin([
      '--local',
      '--output',
      join(dir, 'local.zip'),
    ]);
    const { dropped } = jsonEntry(file, 'mcp.json').mcpServers;
    assert.equal(dropped.type, 'stdio');
    assert.equal(dropped.cwd, undefined);
    assert.ok(dropped.args[0].endsWith('/src/server.mjs'));
    const files = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' })
      .trim()
      .split('\n');
    assert.equal(files.filter((x) => x.endsWith('SKILL.md')).length, 9);
    const listing = jsonEntry(file, 'plugin.json').extensions['com.openai'].interface;
    for (const asset of [listing.logo, listing.composerIcon]) {
      assert.ok(files.includes(asset.replace(/^\.\//, '')));
    }
    const market = join(dir, 'dropped-local-marketplace');
    const catalog = JSON.parse(
      await readFile(join(market, '.agents/plugins/marketplace.json'), 'utf8'),
    );
    assert.equal(catalog.name, 'dropped-local');
    const extracted = join(market, catalog.plugins[0].source.path);
    assert.deepEqual(
      JSON.parse(await readFile(join(extracted, 'mcp.json'), 'utf8')),
      jsonEntry(file, 'mcp.json'),
    );
    const fit = execFileSync('unzip', ['-p', file, 'skills/fit/SKILL.md'], {
      encoding: 'utf8',
    });
    const morning = execFileSync(
      'unzip',
      ['-p', file, 'skills/morning/SKILL.md'],
      { encoding: 'utf8' },
    );
    assert.match(fit, /up to three verified outstanding ideas/i);
    assert.match(morning, /one worthwhile verified recommendation/);
    assert.match(morning, /sync_x_bookmarks/);
    assert.ok(
      morning.indexOf('dropped_verify_fit') <
        morning.indexOf('dropped_morning'),
    );
    assert.equal(
      jsonEntry(file, 'plugin.json').extensions['com.openai'].onboardingSkill,
      './skills/setup/SKILL.md',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('remote archive connects to the supplied endpoint without packaging secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dropped-package-test-'));
  try {
    const file = await packagePlugin([
      '--url',
      'https://unit.test/mcp',
      '--output',
      join(dir, 'remote.zip'),
    ]);
    const { dropped } = jsonEntry(file, 'mcp.json').mcpServers;
    assert.equal(dropped.url, 'https://unit.test/mcp');
    assert.deepEqual(dropped.extensions['com.openai'].auth, {
      type: 'api_key',
      headerScheme: 'bearer',
    });
    await assert.rejects(packagePlugin([]), /Choose/);
    await assert.rejects(
      packagePlugin(['--url', 'https://user:secret@unit.test/mcp']),
      /credentials/,
    );
    await assert.rejects(
      packagePlugin(['--tunnel-id', 'unknown']),
      /tunnel ID/,
    );
    await assert.rejects(
      packagePlugin(['--url', 'https://unit.test/mcp', '--auth', 'oauth']),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('OAuth remote config carries only public authorization metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dropped-package-test-'));
  try {
    const file = await packagePlugin([
      '--url',
      'https://unit.test/mcp',
      '--auth',
      'oauth',
      '--authorization-url',
      'https://login.unit.test/authorize',
      '--token-url',
      'https://login.unit.test/token',
      '--client-id',
      'public-client',
      '--output',
      join(dir, 'oauth.zip'),
    ]);
    assert.deepEqual(
      jsonEntry(file, 'mcp.json').mcpServers.dropped.extensions['com.openai']
        .auth,
      {
        type: 'oauth',
        authorizationUrl: 'https://login.unit.test/authorize',
        tokenUrl: 'https://login.unit.test/token',
        client: { mode: 'provided', clientId: 'public-client' },
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test('portable ZIP runs its own stdio server from a relocated installation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dropped-portable-test-'));
  try {
    const archive = await packagePlugin(['--portable', '--output', join(dir, 'release.zip')]);
    const extracted = join(dir, 'extracted release');
    execFileSync('unzip', ['-q', archive, '-d', extracted]);
    assert.equal(jsonEntry(archive, '.agents/plugins/marketplace.json').plugins[0].source.path, './');
    const server = jsonEntry(archive, 'mcp.json').mcpServers.dropped;
    assert(server.args.includes('${PLUGIN_ROOT}/runtime/src/server.mjs'));
    const home = join(dir, 'private home');
    await mkdir(home);
    const args = server.args.map((arg) => arg.replace('${PLUGIN_ROOT}', extracted));
    const client = new Client({ name: 'package-test', version: '1' });
    const transport = new StdioClientTransport({
      command: server.command, args, cwd: dir, env: { HOME: home, PATH: process.env.PATH },
    });
    try {
      await client.connect(transport);
      assert.equal(client.getServerVersion().name, 'dropped-chatgpt');
      const { tools } = await client.listTools();
      for (const tool of tools) {
        for (const hint of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) {
          assert.equal(typeof tool.annotations?.[hint], 'boolean', tool.name + ' must declare ' + hint);
        }
      }
      const hints = Object.fromEntries(tools.map(tool => [tool.name, tool.annotations]));
      assert.deepEqual(hints.get_repo_evidence, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      assert.deepEqual(hints.dropped_note, { readOnlyHint: false, destructiveHint: false, openWorldHint: false });
      assert.deepEqual(hints.sync_x_bookmarks, { readOnlyHint: false, destructiveHint: true, openWorldHint: false });
      for (const name of ['dropped_read_source', 'dropped_approve_build', 'dropped_auto_run', 'retry_run', 'dropped_merge']) {
        assert.deepEqual(hints[name], { readOnlyHint: false, destructiveHint: true, openWorldHint: true }, name);
      }
      const inbox = await client.callTool({ name: 'dropped_list_ideas', arguments: {} });
      assert.deepEqual(inbox.structuredContent.ideas, []);
      const { resources } = await client.listResources();
      assert(resources.some((resource) => resource.uri.startsWith('ui://dropped/')));
    } finally {
      await client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
