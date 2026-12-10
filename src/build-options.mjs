import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { dockerChatGPTHome, localChatGPTStatus } from './subscription-runner.mjs';

export const buildProviders = ['local_chatgpt', 'docker_api', 'docker_chatgpt'];

export function checkProviderId(provider) {
  if (!buildProviders.includes(provider)) throw new Error('Choose a listed build method.');
  return provider;
}

export async function buildOptions(ctx) {
  const env = ctx.env || {};
  const ownDesktop = ctx.local === true && ctx.owner === (env.DROPPED_OWNER_ID || 'owner');
  let config = {};
  if (env.DROPPED_WORKER_CONFIG) {
    try {
      config = JSON.parse(readFileSync(env.DROPPED_WORKER_CONFIG, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Check the worker configuration file.');
    }
  }
  const signedIn = ownDesktop && await localChatGPTStatus(env);
  const pinnedImage = /(?:^|@)sha256:[a-f0-9]{64}$/.test(config.builderImage || '');
  const hasGateway = Boolean(pinnedImage && config.modelBaseUrl && config.builderNetwork && config.model);
  let dockerAccount = false;
  if (ownDesktop && pinnedImage && env.DROPPED_DOCKER_CODEX_HOME) {
    try {
      const directory = await dockerChatGPTHome(env);
      dockerAccount = (await stat(path.join(directory, 'auth.json'))).isFile();
    } catch { /* The worker verifies the dedicated login again before building. */ }
  }
  return {
    defaultProvider: 'local_chatgpt',
    automaticDefault: 'docker_api',
    providers: [
      {
        id: 'local_chatgpt', label: 'Build with my ChatGPT plan', available: Boolean(signedIn),
        detail: signedIn ? 'Uses the signed-in Codex client on this computer and your plan limits.' :
          ownDesktop ? 'Sign in with ChatGPT using codex login on the worker computer.' : 'Available from the local desktop plugin.',
      },
      {
        id: 'docker_api', label: 'Docker with an API key', available: hasGateway,
        detail: hasGateway ? 'Uses the configured gateway and bills its OpenAI API project.' : 'Configure the Docker model gateway and project API key on the worker.',
      },
      {
        id: 'docker_chatgpt', label: 'Docker with a ChatGPT plan', available: dockerAccount,
        detail: dockerAccount ? 'Uses a dedicated ChatGPT sign-in on your personal Docker worker for private repositories.' : 'Requires a separately configured personal Docker worker with its own ChatGPT sign-in.',
      },
    ],
  };
}

export async function requireBuildProvider(ctx, provider) {
  checkProviderId(provider);
  const options = await (ctx.services?.buildOptions || buildOptions)(ctx);
  const choice = options.providers.find(item => item.id === provider);
  if (!choice?.available) throw new Error(choice?.detail || 'This build method is unavailable.');
}
